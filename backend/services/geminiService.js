const { trackUsage } = require('../utils/trackUsage');
const { refundReservation } = require('./quotaService');
const { GoogleGenAI } = require("@google/genai");
const { AiError } = require('../utils/aiError');
const { GEMINI_CALLS, parseAndValidate } = require('./geminiSchemas');
const { buildTailorInput, applyTailorPatch } = require('./resumePatch');
const { KEYWORD_INPUT_CHARS } = require('./jobKeywords');
const { ADVICE_TEXT_CHARS, ADVICE_JD_CHARS } = require('../shared/limits');

const MAX_ADVICE_ITEMS = 6;

const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-3.8-flash";

// Overall deadline across both the initial attempt and any retry + backoff.
// emailService and turnstileService already bound their upstream calls this
// way; without it a wedged Gemini request held the client's HTTP response open
// until the client gave up (HTTP 499). Structured JSON resume parsing and
// tailoring on thinking-enabled Flash models routinely take 30-60s, so default
// to 90s — enough headroom for a single attempt while keeping even a retried
// sequence inside Vercel's external rewrite proxy timeout. One AbortSignal
// carries that deadline into every attempt (see callGeminiWithRetry).
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 90000;
const GEMINI_RETRY_BACKOFF_MS = Number(process.env.GEMINI_RETRY_BACKOFF_MS) || 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Our own deadline firing. @google/genai surfaces an aborted request as a
// DOMException named 'AbortError' (observed live); a signal aborted with a
// timeout reason can also surface as 'TimeoutError'.
const isAbortError = (error) => Boolean(error) && (
  error.name === 'AbortError' || error.name === 'TimeoutError'
);

// Retry only failures a second attempt can plausibly fix: Google-side 503
// ("high demand... usually temporary") and network-level failures (fetch
// failed / ECONNRESET and friends). Everything else is not retried:
//  - other HTTP statuses (400/safety/etc.) fail identically on retry and
//    would just burn quota;
//  - our own timeout abort — an attempt that already ran GEMINI_TIMEOUT_MS
//    is unlikely to finish in another, and retrying it would exceed the
//    overall deadline.
const isRetryableGeminiError = (error) => {
  if (!error || isAbortError(error)) return false;
  // The SDK's ApiError carries the upstream HTTP status.
  if (typeof error.status === 'number') return error.status === 503;
  const text = [
    error.message,
    error.cause && error.cause.message,
    error.cause && error.cause.code,
  ].filter(Boolean).join(' ');
  if (/abort/i.test(text)) return false;
  return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|socket hang up|network/i.test(text);
};

// Runs `attempt(signal)` with one overall deadline of GEMINI_TIMEOUT_MS that
// covers the first attempt, the backoff wait and the single retry. The signal
// aborts when the deadline passes; the attempt must hand it to the SDK. The
// retry is skipped when the time left is no more than the backoff.
const callGeminiWithRetry = async (attempt) => {
  const deadline = Date.now() + GEMINI_TIMEOUT_MS;
  const remaining = () => Math.max(0, deadline - Date.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);
  try {
    try {
      return await attempt(controller.signal);
    } catch (error) {
      if (!isRetryableGeminiError(error)) throw error;
      if (remaining() <= GEMINI_RETRY_BACKOFF_MS) throw error;
      await sleep(GEMINI_RETRY_BACKOFF_MS);
      if (remaining() <= 0 || controller.signal.aborted) throw error;
      return await attempt(controller.signal);
    }
  } finally {
    clearTimeout(timer);
  }
};

// The shared-key client is reused; a user's own key gets its own client.
let defaultClient = null;
const getClient = (apiKey) => {
  if (apiKey) return new GoogleGenAI({ apiKey });
  if (!defaultClient) defaultClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return defaultClient;
};

// How much the model may "think" before answering, per call type (each
// GEMINI_CALLS entry names one). Each constant is the object sent as
// config.thinkingConfig. Measured against gemini-3.8-flash, which accepts a
// token budget (0 switches thinking off) and the levels LOW/MEDIUM/HIGH but
// rejects MINIMAL. With no setting at all the model chooses for itself: a
// one-line bullet rewrite spent 470-790 thinking tokens for ~45 of output.
//   micro - short rewrites; no thinking.
//   heavy - parsing, tailoring, analysis; thinking capped at 1,024 tokens.
const THINKING_MICRO = { thinkingBudget: 0 };
const THINKING_HEAVY = { thinkingBudget: 1024 };
const THINKING_CONFIGS = { micro: THINKING_MICRO, heavy: THINKING_HEAVY };

// GEMINI_MODEL can point at a model that refuses these values (some models
// cannot switch thinking off). Google answers that with a 400 naming the
// thinking setting. Rather than fail every AI feature, the call is repeated
// once without the setting and the setting stays off for this process.
let thinkingConfigSupported = true;
const isThinkingConfigRejected = (error) =>
  Boolean(error) && error.status === 400 && /thinking/i.test(String(error.message));

const UNAVAILABLE_MESSAGE = 'The AI service is currently unavailable. Please try again shortly.';

// Google rejecting the key itself. Observed live with an invalid key:
// ApiError { status: 400 } whose message is the JSON error body containing
// reason "API_KEY_INVALID" ("API key not valid. Please pass a valid API key.").
// 401/403 cover a revoked key or one whose project cannot use the API.
const isKeyRejectedError = (error) => {
  if (!error || typeof error.status !== 'number') return false;
  if (error.status === 401 || error.status === 403) return true;
  return error.status === 400 && /API_KEY_INVALID|API key not valid/i.test(String(error.message));
};

// Turns whatever the call threw into the AiError the controllers send.
//  - user's own key rejected  -> 400 BYOK_KEY_REJECTED (the user can fix it)
//  - Google rate-limits the shared key -> 429 QUOTA_EXCEEDED, the code the
//    frontend already turns into the quota pop-up
//  - anything else -> 502 AI_UNAVAILABLE, as before
const toAiError = (error, { byok }) => {
  if (error instanceof AiError) return error;
  if (byok && isKeyRejectedError(error)) {
    return new AiError('Your Gemini API key was rejected. Update it in Settings.', {
      code: 'BYOK_KEY_REJECTED',
      status: 400,
      cause: error,
    });
  }
  if (!byok && error && error.status === 429) {
    return new AiError('The shared AI quota is used up for now. Try again later, or add your own Gemini API key in Settings.', {
      code: 'QUOTA_EXCEEDED',
      status: 429,
      cause: error,
    });
  }
  return new AiError(UNAVAILABLE_MESSAGE, { code: 'AI_UNAVAILABLE', cause: error });
};

// Every Gemini call goes through here. Structured output (responseMimeType +
// responseSchema) means the model decodes straight into the call's schema —
// no prose, no markdown fences, so nothing here ever strips ``` from a
// response; a payload that still needs that is a schema bug to chase, not a
// case to handle. parseAndValidate then rejects anything schema-adjacent but
// wrong (see geminiSchemas.js).
//
// trackUsage — which trues up the quota reservation to real cost — runs only
// AFTER the payload is proven usable. Any failure before that (upstream
// error, unreadable JSON, schema violation) lands in the catch with the
// reservation still outstanding, so refundReservation gives it back and the
// user isn't charged for a response they never got to use.
// One line per Gemini call, on success and on failure. `durationMs` covers the
// whole call including the retry wait. Token fields come from usageMetadata
// and are 0 when the call failed before a response arrived. `thoughts` are the
// model's thinking tokens; they are billed (see utils/trackUsage.js), so
// in + out + thoughts is what the call cost the user's allowance.
const logGeminiCall = ({ label, service, ok, durationMs, usage, byok }) => {
  const u = usage || {};
  console.log(
    `[gemini] label=${String(label).replace(/\s+/g, '_')} service=${service || 'none'} model=${MODEL_NAME}` +
    ` ok=${ok} durationMs=${durationMs}` +
    ` in=${u.promptTokenCount || 0} out=${u.candidatesTokenCount || 0} thoughts=${u.thoughtsTokenCount || 0}` +
    ` byok=${Boolean(byok)}`
  );
};

const generateJson = async ({ apiKey, req, service, call, label, parts }) => {
  const ai = getClient(apiKey);
  let tracked = false;
  const started = Date.now();
  let usage = null;
  let ok = false;
  try {
    const send = (withThinking) => callGeminiWithRetry((signal) => ai.models.generateContent({
      model: MODEL_NAME,
      contents: [{ role: 'user', parts }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: call.schema,
        abortSignal: signal,
        ...(withThinking ? { thinkingConfig: THINKING_CONFIGS[call.thinking] } : {}),
        ...(withThinking && call.maxOutputTokens ? { maxOutputTokens: call.maxOutputTokens } : {}),
      },
    }));
    let response;
    try {
      response = await send(thinkingConfigSupported);
    } catch (error) {
      if (!thinkingConfigSupported || !isThinkingConfigRejected(error)) throw error;
      console.error(`[gemini] model=${MODEL_NAME} rejected the thinking setting; continuing without it:`, String(error.message).slice(0, 300));
      thinkingConfigSupported = false;
      response = await send(false);
    }
    usage = response.usageMetadata || null;
    // `text` is a plain string getter in this SDK. It is undefined when the
    // reply has no text part (safety block, or the output limit hit before
    // any text): nothing usable came back, so this is "unavailable", not a
    // malformed payload.
    const text = response.text;
    if (typeof text !== 'string' || !text.trim()) {
      const finishReason = response.candidates && response.candidates[0] && response.candidates[0].finishReason;
      throw new AiError(UNAVAILABLE_MESSAGE, {
        code: 'AI_UNAVAILABLE',
        detail: `empty response (finishReason=${finishReason || 'unknown'})`,
      });
    }
    const data = parseAndValidate(text, call, label);
    if (req) { await trackUsage(req, service, response); tracked = true; }
    ok = true;
    return data;
  } catch (error) {
    if (isAbortError(error)) {
      console.error(`Gemini ${label} timed out after ${GEMINI_TIMEOUT_MS}ms (model=${MODEL_NAME}):`, error);
    } else {
      console.error(`Gemini ${label} error (model=${MODEL_NAME}):`, error.detail || error);
    }
    if (req && !tracked) await refundReservation(req).catch(() => {});
    throw toAiError(error, { byok: Boolean(apiKey) });
  } finally {
    logGeminiCall({ label, service, ok, durationMs: Date.now() - started, usage, byok: apiKey });
  }
};

const parseResumeData = async (input, apiKey, req = null) => {
  const isBuffer = Buffer.isBuffer(input);

  // The output shape is enforced by the response schema; the prompt only has
  // to carry the semantic rules the schema can't express.
  const systemInstruction = `
    You are a strict Resume Parsing Agent. Extract data from the resume into the required JSON structure.

    RULES:
    1. If a field is missing, use "" (empty string) or [] (empty array). DO NOT invent data.
    2. Standardize dates to "Month YYYY" format if possible.
    3. Categorize skills intelligently across languages, frameworks, tools, other.
    4. UNKNOWN SECTIONS: If you find sections that fit none of the named ones (e.g. "Awards", "Speaking", "Leadership"), put them in 'customSections'.
  `;

  let parts = [];
  if (isBuffer) {
      parts = [
          { text: systemInstruction },
          {
              inlineData: {
                  mimeType: "application/pdf",
                  data: input.toString("base64")
              }
          }
      ];
  } else {
      parts = [{ text: `${systemInstruction}\n\nText to parse:\n${input}` }];
  }

  return generateJson({
    apiKey,
    req,
    service: 'resume-parser',
    call: GEMINI_CALLS.resumeContent,
    label: 'resume parse',
    parts,
  });
};

// --- Tailoring ----------------------------------------------------------------
// Patch-style (see services/resumePatch.js): the model sees the experience and
// project entries with an id on every bullet and returns only the bullets it
// rewrote. Both functions take ResumeContent (profileToContent(profile)) and
// return the same shapes as before: the full content, and { job, resume }.

// A rewritten bullet may be at most this long, or twice the longest bullet
// that was sent if the user's own bullets are longer than that.
const MAX_PATCH_TEXT_LENGTH = 500;

const buildTailorPrompt = ({ promptContent, jobDescription, maxTextLength, withJobMeta }) => `
    You are an ATS Resume Optimizer.
    I have the experience and project entries of a resume (JSON) and a Job Description.
    Every bullet point is given as { "id", "text" }. 'skills' is included for context only.

    CRITICAL INSTRUCTIONS:
    1. **Tailor Descriptions**: Rewrite bullet points in 'experience' and 'projects' to highlight keywords from the Job Description.
    2. **Stay truthful**: Never invent metrics, tools, employers or scope that the entry does not state or clearly imply.
    3. **Return only what you changed**: In 'bulletPatches', return one item for each bullet you rewrote: its "id" exactly as given, and the new "text". Leave out bullets you did not change.
    4. **Bullets only**: Do not add, remove, merge or reorder bullets. Do not return skills or any other section. Each "text" is one bullet of plain text, at most ${maxTextLength} characters. Keep each bullet between 8 and 30 words.${withJobMeta ? `
    5. **Name the job**: In 'job', report the job title and company name stated in the Job Description. Use "" for the company if it is never named; never invent one.` : ''}

    Resume entries: ${JSON.stringify(promptContent)}

    Job Description: ${jobDescription}
  `;

// The static schema check plus the limits that depend on what was sent.
const tailorCallFor = (baseCall, { bulletCount, maxTextLength }) => ({
  ...baseCall,
  check: (d) =>
    baseCall.check(d) ||
    (d.bulletPatches.length > bulletCount
      ? `bulletPatches has ${d.bulletPatches.length} items but only ${bulletCount} bullets were sent`
      : null) ||
    (d.bulletPatches.every((p) => p.text.length <= maxTextLength)
      ? null
      : `a bullet patch is longer than ${maxTextLength} characters`),
});

const tailorResume = async (content, jobDescription, apiKey, req = null) => {
  const input = buildTailorInput(content);
  if (input.bulletCount === 0) {
    // Nothing the model could rewrite: no call, and the reservation the
    // controller took for this request is given back.
    if (req) await refundReservation(req).catch(() => {});
    return applyTailorPatch(content, [], input.idMap, () => {});
  }
  const maxTextLength = Math.max(MAX_PATCH_TEXT_LENGTH, input.longestBullet * 2);
  const data = await generateJson({
    apiKey,
    req,
    service: 'resume-tailor',
    call: tailorCallFor(GEMINI_CALLS.tailorPatch, { bulletCount: input.bulletCount, maxTextLength }),
    label: 'resume tailor',
    parts: [{ text: buildTailorPrompt({ promptContent: input.promptContent, jobDescription, maxTextLength, withJobMeta: false }) }],
  });
  return applyTailorPatch(content, data.bulletPatches, input.idMap);
};

// Paste-a-JD fast path: same tailoring as tailorResume, but the response also
// carries the job's role/company so the caller can create the Job record
// without a second Gemini call. Returns { job: { role, company }, resume }.
// Called even when the profile has no bullets, because the job's role and
// company come from this call.
const tailorResumeWithJobMeta = async (content, jobDescription, apiKey, req = null) => {
  const input = buildTailorInput(content);
  const maxTextLength = Math.max(MAX_PATCH_TEXT_LENGTH, input.longestBullet * 2);
  const data = await generateJson({
    apiKey,
    req,
    service: 'resume-tailor',
    call: tailorCallFor(GEMINI_CALLS.tailorPatchWithJobMeta, { bulletCount: input.bulletCount, maxTextLength }),
    label: 'resume tailor with job meta',
    parts: [{ text: buildTailorPrompt({ promptContent: input.promptContent, jobDescription, maxTextLength, withJobMeta: true }) }],
  });
  return {
    job: data.job,
    resume: applyTailorPatch(content, data.bulletPatches, input.idMap, input.bulletCount === 0 ? () => {} : undefined),
  };
};

// v2 invariant: Gemini NEVER emits LaTeX. It does JSON->JSON content
// operations only; rendering is backend/services/latex/render.js. The old
// generateLatex() lived here — do not reintroduce anything like it.

const rewriteBullet = async (bullet, roleContext, jobDescription, apiKey, req = null) => {
  const prompt = `
    You are a resume writing coach. Rewrite the resume bullet point below.

    RULES:
    1. Produce exactly 3 alternative rewrites: one tighter, one more metric-driven, one more impact-focused.
    2. Keep every rewrite truthful to the original — never invent metrics, tools, or scope that are not stated or clearly implied.
    3. Strong action verb first, no first person, no trailing period unless the original had one.

    Role context: ${roleContext || 'not specified'}
    ${jobDescription ? `Target job description (optimize keyword relevance): ${jobDescription}` : ''}

    Bullet: ${bullet}
  `;

  const data = await generateJson({
    apiKey,
    req,
    service: 'bullet-rewrite',
    call: GEMINI_CALLS.rewriteBullet,
    label: 'bullet rewrite',
    parts: [{ text: prompt }],
  });
  return data.rewrites;
};

const suggestTitles = async (role, jobDescription, apiKey, req = null) => {
  const prompt = `
    You are a resume coach. Suggest 3-5 job title variants for the candidate's
    role that better match the target job description.

    HONESTY GUARDRAIL: suggest only truthful variants of the SAME role — you may
    modernize wording or align vocabulary with the JD, but NEVER inflate
    seniority, scope, or responsibilities.

    Candidate's actual role: ${JSON.stringify(role)}
    Target job description: ${jobDescription}
  `;

  const data = await generateJson({
    apiKey,
    req,
    service: 'title-suggest',
    call: GEMINI_CALLS.suggestTitles,
    label: 'title suggest',
    parts: [{ text: prompt }],
  });
  return data.titles;
};

// The "Work Experience Assistant": with no answer, asks ONE follow-up
// question to extract scale/outcome/tools; with the user's answer, drafts a
// STAR-style bullet from it.
const bulletCoach = async ({ bullet, roleContext, answer }, apiKey, req = null) => {
  const prompt = answer
    ? `
    You are a resume coach. The candidate had this weak bullet: ${JSON.stringify(bullet)}
    (role: ${roleContext || 'not specified'}).
    You asked for more detail and they answered: ${JSON.stringify(answer)}

    Draft ONE strong STAR-style resume bullet using only facts from the bullet
    and their answer. Never invent metrics.
  `
    : `
    You are a resume coach. This bullet is thin: ${JSON.stringify(bullet)}
    (role: ${roleContext || 'not specified'}).

    Ask ONE short follow-up question that would extract the most valuable
    missing detail (scale, measurable outcome, or tools used).
  `;

  return generateJson({
    apiKey,
    req,
    service: 'bullet-coach',
    call: answer ? GEMINI_CALLS.coachBullet : GEMINI_CALLS.coachQuestion,
    label: 'bullet coach',
    parts: [{ text: prompt }],
  });
};

const getRecommendations = async (masterData, jobDescription, apiKey, req = null) => {
  const prompt = `
    You are an expert Career Coach and ATS Analyst.
    Analyze the Candidate's Master Profile against the provided Job Description.

    Job Description:
    ${jobDescription}

    Candidate Profile:
    ${JSON.stringify(masterData)}

    Report: a matchScore from 0-100, the skills and keywords missing from the
    profile, specific improvements to make, and a gapAnalysis summarizing fit.
  `;

  return generateJson({
    apiKey,
    req,
    service: 'other',
    call: GEMINI_CALLS.recommendations,
    label: 'recommendations',
    parts: [{ text: prompt }],
  });
};

const extractJobKeywords = async (jdText, apiKey, req = null) => {
  const clippedJd = String(jdText || '').slice(0, KEYWORD_INPUT_CHARS);
  const prompt = `
    You are a technical recruiter extracting concrete keywords from a job description.

    RULES:
    1. Extract up to 25 concrete skills, tools, technologies, frameworks, languages, platforms, or qualifications explicitly stated in the job description.
    2. Use the exact spelling from the job description for each "term" so it matches the text verbatim.
    3. Mark each "priority" as "must" (required / core qualification) or "nice" (preferred / bonus / plus).
    4. For "aliases", list up to 4 alternative names specific to this job description for the exact same technology (never a broader category); use [] when none apply.
    5. Exclude generic soft skills or filler phrases (such as "team player", "fast-paced environment", "strong communication", "self-starter").

    Job Description:
    ${clippedJd}
  `;

  return generateJson({
    apiKey,
    req,
    service: 'job-keywords',
    call: GEMINI_CALLS.jobKeywords,
    label: 'job keywords',
    parts: [{ text: prompt }],
  });
};

const getResumeAdvice = async (
  { resumeText, jobDescription, foundKeywords = [], missingKeywords = [] },
  apiKey,
  req = null
) => {
  const clippedResume = String(resumeText || '').slice(0, ADVICE_TEXT_CHARS);
  const clippedJd = String(jobDescription || '').slice(0, ADVICE_JD_CHARS);
  const prompt = `
    You are an expert Career Coach reviewing a candidate's resume against a target job description.

    RULES:
    1. Produce a concise fitSummary, plus up to 6 strengths, up to 6 gaps, and up to 6 concrete improvements.
    2. NEVER include any numeric score, rating, or percentage (such as "75%", "8/10", or "match score") anywhere in your response.
    3. Ground every strength and improvement in the candidate's actual experience shown in the resume. NEVER invent roles, tools, employers, or metrics.
    4. The keywords listed under "Found keywords" are ALREADY present on the resume — NEVER call any of them missing.
    5. Focus "gaps" and "improvements" on meaningful missing requirements from the job description and specific ways to sharpen existing bullets.

    Job Description:
    ${clippedJd}

    Resume:
    ${clippedResume}

    Found keywords (already on the resume): ${foundKeywords.length ? foundKeywords.join(', ') : '(none provided)'}
    Missing keywords (not found on the resume): ${missingKeywords.length ? missingKeywords.join(', ') : '(none provided)'}
  `;

  const data = await generateJson({
    apiKey,
    req,
    service: 'resume-advice',
    call: GEMINI_CALLS.resumeAdvice,
    label: 'resume advice',
    parts: [{ text: prompt }],
  });
  return {
    fitSummary: data.fitSummary.trim(),
    strengths: data.strengths.slice(0, MAX_ADVICE_ITEMS),
    gaps: data.gaps.slice(0, MAX_ADVICE_ITEMS),
    improvements: data.improvements.slice(0, MAX_ADVICE_ITEMS),
  };
};

const generateCoverLetter = async (masterData, jobDescription, options, apiKey, req = null) => {
  const tone = options?.tone || 'Professional';
  const length = options?.length || 'Medium';

  const prompt = `
    You are an expert cover letter writer.
    Write a compelling, personalized cover letter for the candidate below, tailored to the job description.

    REQUIREMENTS:
    1. Tone: ${tone}.
    2. Length: ${length} (Short = ~200 words, Medium = ~320 words, Long = ~450 words).
    3. Use concrete achievements from the candidate profile that match the job's requirements.
    4. Do NOT invent facts, employers, or metrics that are not in the profile.
    5. Structure: greeting, a strong opening hook, 1-2 body paragraphs mapping experience to the role, and a confident closing with a call to action.
    6. Write plain prose — no markdown, no commentary, no placeholders like [Company] unless the info is genuinely missing.

    Candidate Profile: ${JSON.stringify(masterData)}

    Job Description: ${jobDescription}
  `;

  const data = await generateJson({
    apiKey,
    req,
    service: 'cover-letter',
    call: GEMINI_CALLS.coverLetter,
    label: 'cover letter',
    parts: [{ text: prompt }],
  });
  return data.body.trim();
};

const generateInterviewQuestions = async (jobDescription, masterData, apiKey, req = null) => {
  const prompt = `
    You are an experienced technical and behavioral interviewer.
    Based on the job description (and candidate background if provided), produce a set of realistic interview questions.

    RULES:
    1. Return 6 questions: a mix of behavioral, role-specific technical, and situational.
    2. Order them from warm-up to more challenging.

    Job Description: ${jobDescription}

    Candidate Background (optional): ${JSON.stringify(masterData || {})}
  `;

  const data = await generateJson({
    apiKey,
    req,
    service: 'interview-prep',
    call: GEMINI_CALLS.interviewQuestions,
    label: 'interview questions',
    parts: [{ text: prompt }],
  });
  return data.questions;
};

const evaluateInterviewAnswer = async (question, answer, jobDescription, apiKey, req = null) => {
  const prompt = `
    You are an interview coach. Evaluate the candidate's answer to an interview question.
    Give a score from 0-100 and 2-4 sentences of feedback: what was strong,
    what to improve, and a concrete tip.

    Question: ${question}
    Candidate's Answer: ${answer}
    Job Context: ${jobDescription || 'General role'}
  `;

  return generateJson({
    apiKey,
    req,
    service: 'interview-prep',
    call: GEMINI_CALLS.interviewEvaluation,
    label: 'interview evaluation',
    parts: [{ text: prompt }],
  });
};

module.exports = {
  THINKING_MICRO,
  THINKING_HEAVY,
  callGeminiWithRetry,
  parseResumeData,
  tailorResume,
  tailorResumeWithJobMeta,
  rewriteBullet,
  suggestTitles,
  bulletCoach,
  getRecommendations,
  extractJobKeywords,
  getResumeAdvice,
  ADVICE_JD_CHARS,
  ADVICE_TEXT_CHARS,
  generateCoverLetter,
  generateInterviewQuestions,
  evaluateInterviewAnswer,
};
