const request = require('supertest');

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
jest.mock('../models/Job');
jest.mock('../utils/geminiGate', () => ({
  enforceGeminiQuota: jest.fn(),
}));
jest.mock('../utils/trackUsage', () => ({
  trackUsage: jest.fn(),
}));
jest.mock('../services/quotaService', () => ({
  refundReservation: jest.fn(),
}));

const { __generateContent } = require('@google/genai');
const Job = require('../models/Job');
const { enforceGeminiQuota } = require('../utils/geminiGate');
const { trackUsage } = require('../utils/trackUsage');
const { refundReservation } = require('../services/quotaService');
const { GEMINI_CALLS } = require('../services/geminiSchemas');
const { MAX_JD_TEXT_LENGTH } = require('../shared/limits');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

const JOB_ID = '65f000000000000000000001';
const FIVE_TERMS = [
  { term: 'Node.js', aliases: ['Node'], priority: 'must' },
  { term: 'PostgreSQL', aliases: ['Postgres'], priority: 'must' },
  { term: 'Docker', aliases: [], priority: 'must' },
  { term: 'TypeScript', aliases: ['TS'], priority: 'nice' },
  { term: 'Redis', aliases: [], priority: 'nice' },
];
const FOUR_TERMS = FIVE_TERMS.slice(0, 4);

const mockGeminiTerms = (terms = FIVE_TERMS) => {
  __generateContent.mockResolvedValue({
    text: JSON.stringify({ terms }),
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80, totalTokenCount: 180 },
  });
};

beforeAll(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterAll(() => {
  console.error.mockRestore();
  console.log.mockRestore();
});

describe('POST /api/ai/job-keywords', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    enforceGeminiQuota.mockResolvedValue(null);
    trackUsage.mockResolvedValue({});
    refundReservation.mockResolvedValue({});
    Job.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  describe('Step 1: request body validation', () => {
    it.each([
      ['neither jobId nor jdText', {}],
      ['both jobId and jdText', { jobId: JOB_ID, jdText: 'Need Node.js' }],
      ['both empty jobId and jdText', { jobId: '', jdText: 'Need Node.js' }],
      ['non-string jobId (number)', { jobId: 123 }],
      ['non-string jobId (null)', { jobId: null }],
      ['non-string jdText (null)', { jdText: null }],
      ['non-string jdText (array)', { jdText: ['Node.js'] }],
      ['non-string jdText (object)', { jdText: { text: 'Node.js' } }],
    ])('rejects %s with 400', async (_label, body) => {
      const res = await request(app).post('/api/ai/job-keywords').send(body);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Provide either jobId or jdText');
      expect(Job.findOne).not.toHaveBeenCalled();
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it.each([
      ['string "true"', 'true'],
      ['number 1', 1],
      ['null', null],
    ])('rejects non-boolean refresh (%s) with 400', async (_label, refresh) => {
      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID, refresh });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('refresh must be a boolean');
      expect(Job.findOne).not.toHaveBeenCalled();
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
    });
  });

  describe('Step 2 & 3: jobId lookup and blank JD check', () => {
    it.each(['', 'not-an-object-id', 'job1'])('returns 404 without querying DB for invalid ObjectId %j', async (badId) => {
      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: badId });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Job not found');
      expect(Job.findOne).not.toHaveBeenCalled();
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
    });

    it('returns 404 when job is not found for caller identity', async () => {
      Job.findOne.mockResolvedValue(null);
      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Job not found');
      expect(Job.findOne).toHaveBeenCalledWith({ _id: JOB_ID, owner: expect.any(String) });
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
    });

    it.each([undefined, '', '   \n\t  '])('returns 400 NO_DESCRIPTION when saved job jdText is %j', async (jdText) => {
      Job.findOne.mockResolvedValue({ _id: JOB_ID, company: 'Acme', role: 'SWE', jdText });
      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        code: 'NO_DESCRIPTION',
        message: 'Add the job description first.',
      });
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
      expect(__generateContent).not.toHaveBeenCalled();
    });
  });

  describe('Step 4: cached fast path vs retry/refresh', () => {
    it('returns cached keywordMeta with zero quota and zero Gemini calls when >=5 terms stored and !refresh', async () => {
      Job.findOne.mockResolvedValue({
        _id: JOB_ID,
        jdText: 'Backend role using Node.js and PostgreSQL',
        keywordMeta: { terms: FIVE_TERMS },
      });

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: { terms: FIVE_TERMS } });
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
      expect(__generateContent).not.toHaveBeenCalled();
      expect(Job.updateOne).not.toHaveBeenCalled();
    });

    it('calls Gemini and overwrites stored keywords when cached list has <5 terms', async () => {
      const jdText = 'Backend engineer using Node.js, PostgreSQL, Docker, TypeScript, Redis';
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText, keywordMeta: { terms: FOUR_TERMS } })
        .mockResolvedValueOnce({ _id: JOB_ID, jdText, keywordMeta: { terms: FIVE_TERMS } });
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: { terms: FIVE_TERMS } });
      expect(enforceGeminiQuota).toHaveBeenCalledTimes(1);
      expect(__generateContent).toHaveBeenCalledTimes(1);
      expect(Job.updateOne).toHaveBeenCalledWith(
        { _id: JOB_ID, owner: expect.any(String), jdText },
        { $set: { keywordMeta: { terms: FIVE_TERMS } } }
      );
    });

    it('calls Gemini and overwrites stored keywords when refresh is true even with >=5 terms', async () => {
      const jdText = 'Backend engineer using Node.js, PostgreSQL, Docker, TypeScript, Redis';
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText, keywordMeta: { terms: FIVE_TERMS } })
        .mockResolvedValueOnce({ _id: JOB_ID, jdText, keywordMeta: { terms: FIVE_TERMS } });
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID, refresh: true });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: { terms: FIVE_TERMS } });
      expect(enforceGeminiQuota).toHaveBeenCalledTimes(1);
      expect(__generateContent).toHaveBeenCalledTimes(1);
      expect(Job.updateOne).toHaveBeenCalledTimes(1);
    });
  });

  describe('Step 5 & 6: jdText validation', () => {
    it.each(['', '   \n\t  '])('returns 400 "Job description is required" for blank jdText %j', async (jdText) => {
      const res = await request(app).post('/api/ai/job-keywords').send({ jdText });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Job description is required');
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
    });

    it('returns 400 "Job description is too long" when jdText exceeds MAX_JD_TEXT_LENGTH', async () => {
      const res = await request(app)
        .post('/api/ai/job-keywords')
        .send({ jdText: 'a'.repeat(MAX_JD_TEXT_LENGTH + 1) });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Job description is too long');
      expect(enforceGeminiQuota).not.toHaveBeenCalled();
    });

    it('accepts jdText of exact MAX_JD_TEXT_LENGTH and slices prompt JD to 8,000 chars', async () => {
      const head = 'x'.repeat(8000);
      const tailMarker = 'TAIL_BEYOND_8000_CHARS';
      const jdText = head + tailMarker + 'y'.repeat(MAX_JD_TEXT_LENGTH - 8000 - tailMarker.length);
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: { terms: FIVE_TERMS } });
      expect(Job.findOne).not.toHaveBeenCalled();
      expect(Job.updateOne).not.toHaveBeenCalled();

      const promptSent = __generateContent.mock.calls[0][0].contents[0].parts[0].text;
      expect(promptSent).not.toContain(tailMarker);
      expect(promptSent).toContain(head.slice(0, 100));
    });

    it('does not reject saved job.jdText over 20,000 chars and slices it to 8,000 chars for Gemini', async () => {
      const tailMarker = 'SAVED_TAIL_PAST_8000';
      const longSavedJd = 'a'.repeat(8000) + tailMarker + 'b'.repeat(15000);
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText: longSavedJd })
        .mockResolvedValueOnce({ _id: JOB_ID, jdText: longSavedJd, keywordMeta: { terms: FIVE_TERMS } });
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(200);
      const promptSent = __generateContent.mock.calls[0][0].contents[0].parts[0].text;
      expect(promptSent).not.toContain(tailMarker);
    });
  });

  describe('Step 7 & 8: quota and Gemini error handling', () => {
    it('returns 429 QUOTA_EXCEEDED when enforceGeminiQuota rejects', async () => {
      enforceGeminiQuota.mockResolvedValue({
        status: 429,
        body: { code: 'QUOTA_EXCEEDED', message: 'Free AI quota exceeded.' },
      });

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(res.status).toBe(429);
      expect(res.body.code).toBe('QUOTA_EXCEEDED');
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it('returns 403 when enforceGeminiQuota rejects an unverified email user', async () => {
      enforceGeminiQuota.mockResolvedValue({
        status: 403,
        body: { message: 'Please verify your email to use AI features.' },
      });

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(res.status).toBe(403);
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it('returns 502 AI_BAD_RESPONSE and refunds quota when Gemini returns invalid schema (>25 terms)', async () => {
      const thirtyTerms = Array.from({ length: 30 }, (_, i) => ({
        term: `Skill${i}`,
        aliases: [],
        priority: 'must',
      }));
      mockGeminiTerms(thirtyTerms);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need skills' });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('AI_BAD_RESPONSE');
      expect(refundReservation).toHaveBeenCalledTimes(1);
    });

    it('returns 502 AI_BAD_RESPONSE and refunds quota when Gemini returns invalid schema (>4 aliases)', async () => {
      mockGeminiTerms([
        { term: 'Node.js', aliases: ['Node', 'NodeJS', 'N1', 'N2', 'N3'], priority: 'must' },
      ]);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('AI_BAD_RESPONSE');
      expect(refundReservation).toHaveBeenCalledTimes(1);
    });

    it('returns 502 AI_BAD_RESPONSE and refunds quota when Gemini returns invalid priority enum', async () => {
      mockGeminiTerms([
        { term: 'Node.js', aliases: ['Node'], priority: 'required' },
      ]);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('AI_BAD_RESPONSE');
      expect(refundReservation).toHaveBeenCalledTimes(1);
    });

    it('returns 502 AI_UNAVAILABLE and refunds quota when Gemini fails', async () => {
      __generateContent.mockRejectedValue(new Error('network error'));

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need skills' });
      expect(res.status).toBe(502);
      expect(res.body.code).toBe('AI_UNAVAILABLE');
      expect(refundReservation).toHaveBeenCalledTimes(1);
    });
  });

  describe('Step 9 & 10: save race conditions and sanitisation', () => {
    it('returns 404 when job is deleted mid-call (saveKeywords returns null)', async () => {
      const jdText = 'Need Node.js';
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText })
        .mockResolvedValueOnce(null);
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('Job not found');
    });

    it('returns 200 { keywordMeta: null } when JD was edited mid-call and keywordMeta is unset', async () => {
      const jdText = 'Old JD';
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText })
        .mockResolvedValueOnce({ _id: JOB_ID, jdText: 'Edited JD' });
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: null });
    });

    it('returns 200 { keywordMeta: { terms: [] } } when saved terms array is empty', async () => {
      const jdText = 'Short vague posting';
      Job.findOne
        .mockResolvedValueOnce({ _id: JOB_ID, jdText })
        .mockResolvedValueOnce({ _id: JOB_ID, jdText, keywordMeta: { terms: [] } });
      mockGeminiTerms([]);

      const res = await request(app).post('/api/ai/job-keywords').send({ jobId: JOB_ID });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ keywordMeta: { terms: [] } });
    });

    it('sanitises terms (trims, drops >40 chars, dedupes case-insensitively) on jdText path without saving', async () => {
      mockGeminiTerms([
        { term: '  Node.js  ', aliases: ['Node', 'node', 'x'.repeat(41), 'Node.js'], priority: 'must' },
        { term: 'node.js', aliases: ['NodeJS'], priority: 'nice' },
        { term: 'y'.repeat(41), aliases: [], priority: 'must' },
        { term: '   ', aliases: [], priority: 'must' },
        { term: 'Docker', aliases: [''], priority: 'nice' },
      ]);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js and Docker' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        keywordMeta: {
          terms: [
            { term: 'Node.js', aliases: ['Node'], priority: 'must' },
            { term: 'Docker', aliases: [], priority: 'nice' },
          ],
        },
      });
      expect(Job.updateOne).not.toHaveBeenCalled();
      expect(Job.findOne).not.toHaveBeenCalled();
    });
  });

  describe('Z1: maxOutputTokens forwarding and thinking fallback', () => {
    it('sends GEMINI_CALLS.jobKeywords.maxOutputTokens and micro thinkingConfig when withThinking is true', async () => {
      mockGeminiTerms(FIVE_TERMS);

      const res = await request(app).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(res.status).toBe(200);
      expect(GEMINI_CALLS.jobKeywords).toBeDefined();
      expect(GEMINI_CALLS.jobKeywords.maxOutputTokens).toBe(1536);

      const sentConfig = __generateContent.mock.calls[0][0].config;
      expect(sentConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
      expect(sentConfig.maxOutputTokens).toBe(1536);
    });

    it('omits maxOutputTokens on retry and subsequent calls when thinkingConfigSupported flips false', async () => {
      let isolatedApp;
      let isolatedGenerate;
      jest.isolateModules(() => {
        isolatedGenerate = require('@google/genai').__generateContent;
        const isolatedGate = require('../utils/geminiGate');
        const isolatedTrack = require('../utils/trackUsage');
        isolatedGate.enforceGeminiQuota.mockResolvedValue(null);
        isolatedTrack.trackUsage.mockResolvedValue({});
        isolatedApp = require('../app')();
      });

      const thinkingRejected = Object.assign(
        new Error('Thinking budget 0 is not supported for this model.'),
        { name: 'ApiError', status: 400 }
      );
      isolatedGenerate.mockReset();
      isolatedGenerate
        .mockRejectedValueOnce(thinkingRejected)
        .mockResolvedValue({
          text: JSON.stringify({ terms: FIVE_TERMS }),
          usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 40 },
        });

      const first = await request(isolatedApp).post('/api/ai/job-keywords').send({ jdText: 'Need Node.js' });
      expect(first.status).toBe(200);
      expect(isolatedGenerate).toHaveBeenCalledTimes(2);
      expect(isolatedGenerate.mock.calls[0][0].config.maxOutputTokens).toBeGreaterThanOrEqual(1024);
      expect(isolatedGenerate.mock.calls[1][0].config).not.toHaveProperty('thinkingConfig');
      expect(isolatedGenerate.mock.calls[1][0].config).not.toHaveProperty('maxOutputTokens');

      const second = await request(isolatedApp).post('/api/ai/job-keywords').send({ jdText: 'Need Python' });
      expect(second.status).toBe(200);
      expect(isolatedGenerate).toHaveBeenCalledTimes(3);
      expect(isolatedGenerate.mock.calls[2][0].config).not.toHaveProperty('thinkingConfig');
      expect(isolatedGenerate.mock.calls[2][0].config).not.toHaveProperty('maxOutputTokens');
    });
  });
});
