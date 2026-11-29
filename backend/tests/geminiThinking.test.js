// Thinking setting per call type, the fallback when a model refuses it, and
// billing of thinking tokens.
jest.mock('@google/genai', () => {
  const generateContent = jest.fn();
  return {
    __generateContent: generateContent,
    GoogleGenAI: jest.fn().mockImplementation(() => ({
      models: { generateContent },
    })),
    Type: {
      STRING: 'STRING',
      NUMBER: 'NUMBER',
      INTEGER: 'INTEGER',
      BOOLEAN: 'BOOLEAN',
      ARRAY: 'ARRAY',
      OBJECT: 'OBJECT',
    },
  };
});
jest.mock('../models/TokenUsage');
jest.mock('../models/User');
jest.mock('../models/ApiUsage');

const { __generateContent } = require('@google/genai');
const TokenUsage = require('../models/TokenUsage');
const User = require('../models/User');
const ApiUsage = require('../models/ApiUsage');
const { RESERVE_ESTIMATE } = require('../services/quotaService');
const { GEMINI_CALLS, THINKING_LEVELS } = require('../services/geminiSchemas');

const resumeContent = () => ({
  user: { name: 'Ada', email: 'a@example.com', phone: '', linkedin: '', github: '', website: '', location: '' },
  experience: [], education: [], projects: [], certificates: [], achievements: [],
  publications: [], volunteering: [], languages: [], customSections: [],
  skills: { languages: [], frameworks: [], tools: [], other: [] },
});
const respondWith = (payload, usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 5 }) =>
  __generateContent.mockResolvedValue({ text: JSON.stringify(payload), usageMetadata });
const sentConfig = (n = 0) => __generateContent.mock.calls[n][0].config;

beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => {
  console.error.mockRestore();
  console.log.mockRestore();
});
beforeEach(() => {
  jest.clearAllMocks();
  TokenUsage.create.mockResolvedValue({});
  User.findByIdAndUpdate.mockResolvedValue({});
  ApiUsage.findOneAndUpdate.mockResolvedValue({});
});

describe('every call type declares a thinking level', () => {
  it.each(Object.entries(GEMINI_CALLS))('%s', (_name, call) => {
    expect(THINKING_LEVELS).toContain(call.thinking);
  });

  it('short rewrites, jobKeywords, and resumeAdvice are micro, everything else is heavy', () => {
    const byLevel = (level) => Object.entries(GEMINI_CALLS).filter(([, c]) => c.thinking === level).map(([n]) => n).sort();
    expect(byLevel('micro')).toEqual([
      'coachBullet', 'coachQuestion', 'jobKeywords', 'resumeAdvice', 'rewriteBullet', 'suggestTitles',
    ]);
    expect(byLevel('heavy')).toEqual(expect.arrayContaining([
      'coverLetter', 'interviewEvaluation', 'interviewQuestions', 'recommendations', 'resumeContent',
    ]));
    expect(byLevel('micro').length + byLevel('heavy').length).toBe(Object.keys(GEMINI_CALLS).length);
  });
});

describe('the thinking setting sent with each service function', () => {
  const gemini = require('../services/geminiService');
  const MICRO = { thinkingBudget: 0 };
  const HEAVY = { thinkingBudget: 1024 };

  it('exports the two settings', () => {
    expect(gemini.THINKING_MICRO).toEqual(MICRO);
    expect(gemini.THINKING_HEAVY).toEqual(HEAVY);
  });

  it.each([
    ['rewriteBullet', () => gemini.rewriteBullet('Did stuff', 'SWE', 'JD'), { rewrites: ['a', 'b', 'c'] }, MICRO],
    ['suggestTitles', () => gemini.suggestTitles('Engineer', 'JD'), { titles: ['a', 'b', 'c'] }, MICRO],
    ['bulletCoach (question)', () => gemini.bulletCoach({ bullet: 'Did stuff' }), { question: 'How many?' }, MICRO],
    ['bulletCoach (bullet)', () => gemini.bulletCoach({ bullet: 'Did stuff', answer: '3' }), { bullet: 'Shipped 3' }, MICRO],
    ['extractJobKeywords', () => gemini.extractJobKeywords('Need Node.js and PostgreSQL'), { terms: [] }, MICRO],
    ['getResumeAdvice', () => gemini.getResumeAdvice({ resumeText: 'Built APIs', jobDescription: 'Need Node.js' }),
      { fitSummary: 'Good fit', strengths: [], gaps: [], improvements: [] }, MICRO],
    ['parseResumeData', () => gemini.parseResumeData('resume text'), resumeContent(), HEAVY],
    ['getRecommendations', () => gemini.getRecommendations({}, 'JD'),
      { matchScore: 70, missingSkills: [], missingKeywords: [], strengths: [], gapAnalysis: 'ok', recommendations: [] }, HEAVY],
    ['generateCoverLetter', () => gemini.generateCoverLetter({}, 'JD', {}), { body: 'Dear team' }, HEAVY],
    ['generateInterviewQuestions', () => gemini.generateInterviewQuestions('JD', {}), { questions: ['1', '2', '3', '4', '5', '6'] }, HEAVY],
    ['evaluateInterviewAnswer', () => gemini.evaluateInterviewAnswer('Q', 'A', 'JD'), { score: 80, feedback: 'Solid.' }, HEAVY],
  ])('%s', async (_name, invoke, payload, expected) => {
    respondWith(payload);
    // Only the request is under test; whether the stub payload satisfies the
    // response schema does not matter here.
    await invoke().catch(() => {});
    expect(__generateContent).toHaveBeenCalledTimes(1);
    expect(sentConfig().thinkingConfig).toEqual(expected);
  });
});

describe('a model that refuses the thinking setting', () => {
  const thinkingRejected = () => Object.assign(
    new Error(JSON.stringify({ error: { code: 400, message: 'Thinking budget 0 is not supported for this model.', status: 'INVALID_ARGUMENT' } })),
    { name: 'ApiError', status: 400 }
  );
  let gemini;
  let generateContent;
  beforeEach(() => {
    // Fresh module: the "setting is unsupported" memory is per process.
    jest.isolateModules(() => {
      generateContent = require('@google/genai').__generateContent;
      gemini = require('../services/geminiService');
    });
    generateContent.mockReset();
  });

  it('repeats the call once without the setting and returns the result', async () => {
    generateContent
      .mockRejectedValueOnce(thinkingRejected())
      .mockResolvedValueOnce({ text: JSON.stringify({ rewrites: ['a', 'b', 'c'] }), usageMetadata: {} });
    await expect(gemini.rewriteBullet('b', 'r', 'jd')).resolves.toEqual(['a', 'b', 'c']);
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({ thinkingBudget: 0 });
    expect(generateContent.mock.calls[1][0].config).not.toHaveProperty('thinkingConfig');
  });

  it('later calls skip the setting without another failed attempt', async () => {
    generateContent
      .mockRejectedValueOnce(thinkingRejected())
      .mockResolvedValue({ text: JSON.stringify({ rewrites: ['a', 'b', 'c'] }), usageMetadata: {} });
    await gemini.rewriteBullet('b', 'r', 'jd');
    await gemini.rewriteBullet('b', 'r', 'jd');
    expect(generateContent).toHaveBeenCalledTimes(3);
    expect(generateContent.mock.calls[2][0].config).not.toHaveProperty('thinkingConfig');
  });

  it('an unrelated 400 is not repeated', async () => {
    generateContent.mockRejectedValue(Object.assign(new Error('Invalid JSON payload'), { name: 'ApiError', status: 400 }));
    await expect(gemini.rewriteBullet('b', 'r', 'jd')).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('if the repeat also fails, the error surfaces normally', async () => {
    generateContent
      .mockRejectedValueOnce(thinkingRejected())
      .mockRejectedValueOnce(Object.assign(new Error('boom'), { name: 'ApiError', status: 500 }));
    await expect(gemini.rewriteBullet('b', 'r', 'jd')).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(generateContent).toHaveBeenCalledTimes(2);
  });

  it('sends maxOutputTokens when thinking is supported and omits it on retry and later calls when thinking is rejected', async () => {
    generateContent
      .mockRejectedValueOnce(thinkingRejected())
      .mockResolvedValue({ text: JSON.stringify({ terms: [] }), usageMetadata: {} });

    await expect(gemini.extractJobKeywords('Need Node.js')).resolves.toEqual({ terms: [] });
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(generateContent.mock.calls[0][0].config.maxOutputTokens).toBe(1536);
    expect(generateContent.mock.calls[1][0].config).not.toHaveProperty('thinkingConfig');
    expect(generateContent.mock.calls[1][0].config).not.toHaveProperty('maxOutputTokens');

    generateContent.mockResolvedValueOnce({
      text: JSON.stringify({ fitSummary: 'Solid fit', strengths: [], gaps: [], improvements: [] }),
      usageMetadata: {},
    });
    await gemini.getResumeAdvice({ resumeText: 'Built APIs', jobDescription: 'Need Node.js' });
    expect(generateContent).toHaveBeenCalledTimes(3);
    expect(generateContent.mock.calls[2][0].config).not.toHaveProperty('thinkingConfig');
    expect(generateContent.mock.calls[2][0].config).not.toHaveProperty('maxOutputTokens');
  });
});

describe('Z1: maxOutputTokens forwarding per call type', () => {
  const gemini = require('../services/geminiService');

  it('forwards measured maxOutputTokens for jobKeywords (1536) and resumeAdvice (1280), and omits for existing calls', async () => {
    respondWith({ terms: [] });
    await gemini.extractJobKeywords('Need Node.js');
    expect(sentConfig(0).maxOutputTokens).toBe(1536);

    respondWith({ fitSummary: 'Solid fit', strengths: [], gaps: [], improvements: [] });
    await gemini.getResumeAdvice({ resumeText: 'Built APIs', jobDescription: 'Need Node.js' });
    expect(sentConfig(1).maxOutputTokens).toBe(1280);

    respondWith({ rewrites: ['a', 'b', 'c'] });
    await gemini.rewriteBullet('Did stuff', 'SWE', 'JD');
    expect(sentConfig(2)).not.toHaveProperty('maxOutputTokens');
  });
});

describe('thinking tokens are billed', () => {
  const { trackUsage } = require('../utils/trackUsage');
  const response = (usageMetadata) => ({ usageMetadata });

  it('counts thinking tokens as output and charges them', async () => {
    const req = { user: { id: 'u1' }, quotaReserved: true };
    await trackUsage(req, 'bullet-rewrite', response({
      promptTokenCount: 140, candidatesTokenCount: 50, thoughtsTokenCount: 707, totalTokenCount: 897,
    }));
    expect(TokenUsage.create).toHaveBeenCalledWith({ identity: 'u1', service: 'bullet-rewrite', inputTokens: 140, outputTokens: 757 });
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith('u1', { $inc: { usedTokens: 897 - RESERVE_ESTIMATE } });
  });

  it('a reply with no thinking tokens is charged as before', async () => {
    const req = { user: { id: 'u1' }, quotaReserved: true };
    await trackUsage(req, 'bullet-rewrite', response({ promptTokenCount: 140, candidatesTokenCount: 50, totalTokenCount: 190 }));
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith('u1', { $inc: { usedTokens: 190 - RESERVE_ESTIMATE } });
  });

  it('uses totalTokenCount when it is larger than the itemised parts', async () => {
    const req = { user: { id: 'u1' }, quotaReserved: true };
    await trackUsage(req, 'resume-tailor', response({ promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 400 }));
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith('u1', { $inc: { usedTokens: 400 - RESERVE_ESTIMATE } });
  });

  it('uses the itemised sum when totalTokenCount is missing or smaller', async () => {
    const req = { user: { id: 'u1' }, quotaReserved: true };
    await trackUsage(req, 'resume-tailor', response({ promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20 }));
    expect(User.findByIdAndUpdate).toHaveBeenLastCalledWith('u1', { $inc: { usedTokens: 170 - RESERVE_ESTIMATE } });
    const req2 = { user: { id: 'u1' }, quotaReserved: true };
    await trackUsage(req2, 'resume-tailor', response({ promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 20, totalTokenCount: 60 }));
    expect(User.findByIdAndUpdate).toHaveBeenLastCalledWith('u1', { $inc: { usedTokens: 170 - RESERVE_ESTIMATE } });
  });

  it('a guest is charged the same way', async () => {
    const req = { quotaIdentity: 'guest-1', quotaReserved: true };
    await trackUsage(req, 'bullet-rewrite', response({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 100, totalTokenCount: 115 }));
    expect(ApiUsage.findOneAndUpdate).toHaveBeenCalledWith(
      { identity: 'guest-1' },
      expect.objectContaining({ $inc: { usedTokens: 115 - RESERVE_ESTIMATE } }),
      { upsert: true }
    );
  });

  it('tokens on a user\'s own key are recorded but not charged to the shared allowance', async () => {
    const req = { user: { id: 'u1' }, geminiApiKey: 'own', quotaReserved: false };
    await trackUsage(req, 'bullet-rewrite', response({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 100 }));
    expect(TokenUsage.create).toHaveBeenCalledWith(expect.objectContaining({ outputTokens: 105 }));
    expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
