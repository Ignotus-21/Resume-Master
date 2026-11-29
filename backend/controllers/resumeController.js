const mongoose = require('mongoose');
const Resume = require('../models/Resume');
const MasterProfile = require('../models/MasterProfile');
const Job = require('../models/Job');
const { tailorResume, tailorResumeWithJobMeta, getRecommendations, getResumeAdvice } = require('../services/geminiService');
const { MAX_TERMS, MAX_TERM_CHARS } = require('../services/jobKeywords');
const { compileLatex } = require('../services/latexService');
const { render } = require('../services/latex/render');
const compileCache = require('../services/compileCache');
const { enforceGeminiQuota } = require('../utils/geminiGate');
const {
  MAX_JD_TEXT_LENGTH,
  ADVICE_TEXT_CHARS,
  ADVICE_JD_CHARS,
  capJobDescription,
  isJobDescriptionText,
} = require('../shared/limits');
const { validateDesign, TEMPLATE_IDS, DEFAULT_DESIGN, SECTION_KEYS } = require('../shared/resume');
const { respondError } = require('../utils/aiError');
const { profileToContent } = require('../services/resumePatch');

// LaTeX is never a stored truth for structured resumes — it's derived here
// on the way out. Ejected docs (mode 'latex') and unmigrated legacy rows
// return their frozen source instead.
const withLatex = (resumeDoc) => {
  const obj = resumeDoc.toObject ? resumeDoc.toObject() : { ...resumeDoc };
  if (obj.mode === 'latex' && obj.latexSource) {
    obj.latex = obj.latexSource;
  } else if (obj.content) {
    obj.latex = render(obj.content, validateDesign(obj.design), obj.templateId);
  } else if (obj.latexCode) {
    // Pre-v2 row that scripts/migrateResumesV2.js hasn't touched yet.
    obj.latex = obj.latexCode;
    obj.mode = 'latex';
    obj.latexSource = obj.latexCode;
  }
  return obj;
};

const safeTemplateId = (templateId) =>
  TEMPLATE_IDS.includes(templateId) ? templateId : 'sheets';


const profileHasContent = (profileDoc) => {
  const profile = profileDoc.toObject ? profileDoc.toObject() : profileDoc;
  if (profile.user?.name?.trim()) return true;
  return SECTION_KEYS.some((key) => {
    const v = profile[key];
    if (key === 'skills') return v && Object.values(v).some((list) => Array.isArray(list) && list.length > 0);
    return Array.isArray(v) && v.length > 0;
  });
};

// One endpoint, three entry paths:
//  - jobId          -> tailor against that saved job (the original flow)
//  - jdText only    -> tailor against the pasted JD; the Job record is created
//                      here, behind the scenes, from the tailor call's job meta
//  - neither        -> instant untailored "base" resume straight from the
//                      MasterProfile: no Gemini call, no quota. This is what
//                      the import-onboarding flow lands on.
const createResumeForJob = async (req, res) => {
  const { jobId, jdText, templateId, design, parentResumeId } = req.body;

  if (typeof jdText === 'string' && jdText.length > MAX_JD_TEXT_LENGTH) {
    return res.status(400).json({ message: 'Job description is too long' });
  }

  try {
    // 1. Get Master Profile
    const profile = await MasterProfile.findOne({ owner: req.identity });
    if (!profile || !profileHasContent(profile)) {
      return res.status(404).json({
        message: 'Your Master Profile is empty. Import an existing resume or fill in your profile first.',
      });
    }

    const userName = profile.user?.name?.split(' ')[0] || 'Resume';
    const uniqueCode = Math.random().toString(36).substring(2, 6).toUpperCase();
    const buildVersionName = (companyName, jobTitle) =>
      `${userName}_${companyName}_${jobTitle}_${uniqueCode}`.replace(/[^a-zA-Z0-9_]/g, '_');

    let content;
    let job = null;
    let versionName;

    if (jobId) {
      const savedJob = await Job.findOne({ _id: jobId, owner: req.identity });
      // Capped after resolving: a saved job's description has no length
      // limit of its own, and the check above only covers the request body.
      const jobDescription = capJobDescription(
        savedJob
          ? savedJob.jdText || savedJob.role + ' at ' + savedJob.company
          : jdText
      );
      if (!jobDescription) return res.status(400).json({ message: 'Job Description is required' });

      const quotaRejection = await enforceGeminiQuota(req);
      if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

      // Tailor content: Gemini returns only rewritten bullets, which are
      // merged into the profile content (services/resumePatch.js). LaTeX is
      // rendered deterministically from the result and never LLM-authored.
      content = await tailorResume(profileToContent(profile), jobDescription, req.geminiApiKey, req);
      job = savedJob;
      versionName = buildVersionName(savedJob?.company || 'Company', savedJob?.role || 'Role');
    } else if (typeof jdText === 'string' && jdText.trim()) {
      const quotaRejection = await enforceGeminiQuota(req);
      if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

      const data = await tailorResumeWithJobMeta(profileToContent(profile), jdText, req.geminiApiKey, req);
      content = data.resume;

      // The Job record exists so downstream features (JD match, cover
      // letters, the tracker) work — the user never had to fill a job form.
      job = await Job.create({
        owner: req.identity,
        role: data.job.role || 'Role',
        company: data.job.company || 'Unknown Company',
        jdText,
        status: 'Wishlist',
      });
      versionName = buildVersionName(data.job.company || 'Unknown', data.job.role || 'Role');
    } else {
      // Base resume: the profile as-is, rendered deterministically. Instant.
      content = profileToContent(profile);
      versionName = buildVersionName('Base', 'Resume');
    }

    const resume = new Resume({
      owner: req.identity,
      job: job?._id,
      content,
      design: validateDesign(design || DEFAULT_DESIGN),
      templateId: safeTemplateId(templateId),
      mode: 'structured',
      versionName,
      parentResumeId: parentResumeId || undefined,
    });

    await resume.save();
    // The workspace reads doc.job.jdText (Match panel, bullet AI) — return it
    // populated so a freshly generated resume behaves like a reloaded one.
    if (job) resume.job = job;

    res.json(withLatex(resume));

  } catch (error) {
    console.error('Resume error:', error);
    respondError(res, error);
  }
};

const LIST_FIELDS = '_id versionName parentResumeId job updatedAt createdAt';

const getResumes = async (req, res) => {
  try {
    const { jobId, view } = req.query;
    const query = jobId ? { job: jobId, owner: req.identity } : { owner: req.identity };
    const cursor = Resume.find(query);
    const resumes = view === 'list'
      ? await cursor.select(LIST_FIELDS).populate('job', 'company role').sort({ createdAt: -1 })
      : await cursor.populate('job').sort({ createdAt: -1 });
    res.json(resumes);
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const getResumeById = async (req, res) => {
  try {
    const resume = await Resume.findOne({ _id: req.params.id, owner: req.identity }).populate('job');
    if (!resume) return res.status(404).json({ message: 'Resume not found' });
    res.json(withLatex(resume));
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const updateResume = async (req, res) => {
  try {
    const { versionName, content, design, templateId, mode, latexSource, baseUpdatedAt } = req.body;

    const resume = await Resume.findOne({ _id: req.params.id, owner: req.identity });
    if (!resume) return res.status(404).json({ message: 'Resume not found' });

    // Concurrent-edit detection (same resume open in two tabs/sessions).
    // baseUpdatedAt is the updatedAt the client loaded. When present, the
    // write is applied atomically: the Mongo filter itself requires
    // updatedAt to still equal baseUpdatedAt, so a stale save (or one of two
    // racing concurrent saves) is rejected with 409 *before* any mutation,
    // instead of being applied and merely flagged after the fact. Clients
    // that omit baseUpdatedAt keep the old unconditional last-write-wins save.
    const hasBase = typeof baseUpdatedAt === 'string' && baseUpdatedAt;
    const baseTime = hasBase ? Date.parse(baseUpdatedAt) : NaN;
    const atomicGuard = hasBase && Number.isFinite(baseTime);

    const $set = {};
    const $unset = {};
    if (typeof versionName === 'string' && versionName.trim()) $set.versionName = versionName;
    if (content && typeof content === 'object') $set.content = content;
    if (design && typeof design === 'object') $set.design = validateDesign(design);
    if (templateId) $set.templateId = safeTemplateId(templateId);

    if (mode === 'latex' && resume.mode !== 'latex') {
      // EJECT: freeze the current render (or the client-provided source) as
      // the document's truth. One-way door — visual editing and AI
      // re-tailoring are disabled until revert. The eject request commonly
      // carries content/design/templateId alongside mode:'latex' in the same
      // call (see useWorkspace.ts eject()), so render from the values this
      // same request just set — not the doc's pre-update fields — or the
      // frozen LaTeX would silently miss the change that triggered the eject.
      $set.mode = 'latex';
      $set.latexSource =
        typeof latexSource === 'string' && latexSource.trim()
          ? latexSource
          : render(
              $set.content !== undefined ? $set.content : (resume.content || {}),
              $set.design !== undefined ? $set.design : validateDesign(resume.design),
              $set.templateId !== undefined ? $set.templateId : resume.templateId
            );
    } else if (mode === 'structured' && resume.mode === 'latex') {
      // REVERT: back to content/design as truth; hand edits are discarded
      // (the client shows the explicit warning).
      $set.mode = 'structured';
      $unset.latexSource = 1;
    } else if (typeof latexSource === 'string' && resume.mode === 'latex') {
      // Saving hand edits on an already-ejected doc.
      $set.latexSource = latexSource;
    }

    let saved;
    if (atomicGuard) {
      // Always keep $set as a top-level operator key, even when empty: an
      // update document with NO top-level keys (or none starting with `$`)
      // is a MongoDB *replacement* document, not a no-op — findOneAndUpdate
      // would silently wipe the matched resume down to just its _id.
      const update = { $set };
      if (Object.keys($unset).length) update.$unset = $unset;
      saved = await Resume.findOneAndUpdate(
        { _id: resume._id, owner: req.identity, updatedAt: new Date(baseTime) },
        update,
        { new: true, runValidators: true }
      );
      if (!saved) {
        return res.status(409).json({
          message: 'This resume was changed elsewhere since you loaded it. Reload to see the latest version before saving again.',
          conflict: true,
        });
      }
    } else {
      Object.assign(resume, $set);
      if ($unset.latexSource) resume.latexSource = undefined;
      saved = await resume.save();
    }

    await saved.populate('job');
    res.json(withLatex(saved));
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const duplicateResume = async (req, res) => {
  try {
    const source = await Resume.findOne({ _id: req.params.id, owner: req.identity });
    if (!source) return res.status(404).json({ message: 'Resume not found' });

    const copy = new Resume({
      owner: source.owner,
      job: source.job,
      content: source.content,
      design: source.design,
      templateId: source.templateId,
      mode: source.mode,
      latexSource: source.latexSource,
      parentResumeId: source._id,
      versionName: `${source.versionName || 'Resume'}_copy`,
    });
    await copy.save();
    res.json(withLatex(copy));
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const deleteResume = async (req, res) => {
  try {
    const deleted = await Resume.findOneAndDelete({ _id: req.params.id, owner: req.identity });
    if (!deleted) return res.status(404).json({ message: 'Resume not found' });
    res.json({ message: 'Resume deleted' });
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const parseAdviceKeywords = (value, fieldName) => {
  if (value === undefined) return { ok: true, items: [] };
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    return { ok: false, message: `${fieldName} must be an array of strings` };
  }
  const items = value
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= MAX_TERM_CHARS)
    .slice(0, MAX_TERMS);
  return { ok: true, items };
};

const getResumeFeedback = async (req, res) => {
  const { jobId, jdText, source, foundKeywords, missingKeywords } = req.body || {};

  if (source !== undefined) {
    if (!source || typeof source !== 'object' || Array.isArray(source) || source.type !== 'text') {
      return res.status(400).json({ message: 'source must be { type: "text", text }' });
    }
    if (typeof source.text !== 'string' || !source.text.trim()) {
      return res.status(400).json({ message: 'Resume text is required' });
    }
    if (source.text.length > ADVICE_TEXT_CHARS) {
      return res.status(400).json({ message: 'Resume text is too long' });
    }

    const parsedFound = parseAdviceKeywords(foundKeywords, 'foundKeywords');
    if (!parsedFound.ok) return res.status(400).json({ message: parsedFound.message });
    const parsedMissing = parseAdviceKeywords(missingKeywords, 'missingKeywords');
    if (!parsedMissing.ok) return res.status(400).json({ message: parsedMissing.message });

    try {
      let jobDescription;
      if (jobId !== undefined) {
        if (typeof jobId !== 'string') {
          return res.status(400).json({ message: 'jobId must be a string' });
        }
        if (!mongoose.Types.ObjectId.isValid(jobId)) {
          return res.status(404).json({ message: 'Job not found' });
        }
        const job = await Job.findOne({ _id: jobId, owner: req.identity });
        if (!job) return res.status(404).json({ message: 'Job not found' });
        if (!(job.jdText || '').trim()) {
          return res.status(400).json({
            code: 'NO_DESCRIPTION',
            message: 'Add the job description first.',
          });
        }
        jobDescription = job.jdText.slice(0, ADVICE_JD_CHARS);
      } else {
        if (jdText === undefined) {
          return res.status(400).json({
            code: 'NO_DESCRIPTION',
            message: 'Add the job description first.',
          });
        }
        if (!isJobDescriptionText(jdText)) {
          return res.status(400).json({ message: 'Job description must be text' });
        }
        if (!jdText.trim()) {
          return res.status(400).json({
            code: 'NO_DESCRIPTION',
            message: 'Add the job description first.',
          });
        }
        if (jdText.length > MAX_JD_TEXT_LENGTH) {
          return res.status(400).json({ message: 'Job description is too long' });
        }
        jobDescription = jdText.slice(0, ADVICE_JD_CHARS);
      }

      const quotaRejection = await enforceGeminiQuota(req);
      if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

      const advice = await getResumeAdvice(
        {
          resumeText: source.text,
          jobDescription,
          foundKeywords: parsedFound.items,
          missingKeywords: parsedMissing.items,
        },
        req.geminiApiKey,
        req
      );
      return res.json(advice);
    } catch (error) {
      console.error('Resume error:', error);
      return respondError(res, error);
    }
  }

  try {
    const profile = await MasterProfile.findOne({ owner: req.identity });
    if (!profile) return res.status(404).json({ message: 'Master Profile not found' });

    let jobDescription = jdText;
    if (jobId) {
      const job = await Job.findOne({ _id: jobId, owner: req.identity });
      if (job) jobDescription = job.jdText || job.role + " at " + job.company;
    }

    if (!jobDescription) return res.status(400).json({ message: 'Job Description is required' });
    if (!isJobDescriptionText(jobDescription)) return res.status(400).json({ message: 'Job description must be text' });
    jobDescription = capJobDescription(jobDescription);

    const quotaRejection = await enforceGeminiQuota(req);
    if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

    const recommendations = await getRecommendations(profile, jobDescription, req.geminiApiKey, req);
    res.json(recommendations);
  } catch (error) {
    console.error('Resume error:', error);
    respondError(res, error);
  }
};

// Runs after middleware/compile.js prepareCompile (which resolved
// req.compileTex, enforced auth for raw LaTeX, and answered cache hits) and
// compileLimiter.
const compileResume = async (req, res) => {
  try {
    const started = Date.now();
    const result = await compileLatex(req.compileTex);
    console.log(`[compile] cache miss hash=${req.compileHash.slice(0, 12)} success=${result.success} durationMs=${Date.now() - started} queueWaitMs=${result.queueWaitMs ?? 0}`);
    if (result.success) {
      const payload = { pdf: result.pdf.toString('base64'), pages: result.pages };
      await compileCache.set(req.compileHash, payload);
      res.json({
        success: true,
        ...payload,
        ...(req.compileRendered ? { tex: req.compileTex } : {}),
      });
    } else {
      res.json({ success: false, errors: result.errors || [], log: result.log, error: result.error });
    }
  } catch (error) {
    console.error('Resume error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = { createResumeForJob, getResumes, getResumeById, updateResume, duplicateResume, deleteResume, getResumeFeedback, compileResume };
