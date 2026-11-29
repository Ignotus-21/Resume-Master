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
jest.mock('../models/MasterProfile');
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
const MasterProfile = require('../models/MasterProfile');
const { enforceGeminiQuota } = require('../utils/geminiGate');
const { trackUsage } = require('../utils/trackUsage');
const { refundReservation } = require('../services/quotaService');
const { MAX_JD_TEXT_LENGTH } = require('../shared/limits');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

const JOB_ID = '65f000000000000000000002';
const ADVICE_PAYLOAD = {
  fitSummary: 'Solid backend alignment with strong Node.js and PostgreSQL depth.',
  strengths: ['Led API migration at Acme', 'Strong PostgreSQL tuning'],
  gaps: ['No Kubernetes production experience shown'],
  improvements: ['Highlight deployment scale on the billing service bullet'],
};

const mockAdviceResponse = (payload = ADVICE_PAYLOAD) => {
  __generateContent.mockResolvedValue({
    text: JSON.stringify(payload),
    usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 120, totalTokenCount: 320 },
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

describe('POST /api/resumes/feedback', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    enforceGeminiQuota.mockResolvedValue(null);
    trackUsage.mockResolvedValue({});
    refundReservation.mockResolvedValue({});
  });

  describe('source mode (written resume advice)', () => {
    it('returns { fitSummary, strengths, gaps, improvements } with jdText and zero MasterProfile lookup', async () => {
      mockAdviceResponse();

      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Looking for a backend engineer skilled in Node.js and PostgreSQL.',
        source: { type: 'text', text: 'EXPERIENCE\nBuilt Node.js APIs backed by PostgreSQL.' },
        foundKeywords: ['Node.js', 'PostgreSQL'],
        missingKeywords: ['Kubernetes'],
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(ADVICE_PAYLOAD);
      expect(MasterProfile.findOne).not.toHaveBeenCalled();
      expect(Job.findOne).not.toHaveBeenCalled();
      expect(__generateContent).toHaveBeenCalledTimes(1);
      expect(__generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({ thinkingBudget: 0 });
      expect(__generateContent.mock.calls[0][0].config.maxOutputTokens).toBe(1280);
    });

    it('resolves saved job by jobId without calling MasterProfile.findOne', async () => {
      Job.findOne.mockResolvedValue({
        _id: JOB_ID,
        company: 'Acme',
        role: 'Backend Engineer',
        jdText: 'Need Node.js, PostgreSQL, and Kubernetes.',
      });
      mockAdviceResponse();

      const res = await request(app).post('/api/resumes/feedback').send({
        jobId: JOB_ID,
        source: { type: 'text', text: 'EXPERIENCE\nBuilt Node.js services.' },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(ADVICE_PAYLOAD);
      expect(Job.findOne).toHaveBeenCalledWith({ _id: JOB_ID, owner: expect.any(String) });
      expect(MasterProfile.findOne).not.toHaveBeenCalled();
    });

    it.each([
      ['null source', null],
      ['string source', 'text'],
      ['number source', 123],
      ['boolean source', true],
      ['array source', []],
      ['empty object source', {}],
      ['wrong source.type', { type: 'pdf', text: 'Resume content' }],
    ])('rejects invalid source (%s) with 400', async (_label, source) => {
      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source,
      });

      expect(res.status).toBe(400);
      expect(MasterProfile.findOne).not.toHaveBeenCalled();
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it.each([
      ['missing text', { type: 'text' }],
      ['null text', { type: 'text', text: null }],
      ['number text', { type: 'text', text: 42 }],
      ['empty string text', { type: 'text', text: '' }],
      ['whitespace text', { type: 'text', text: '   \n\t ' }],
      ['text over 12,000 chars', { type: 'text', text: 'r'.repeat(12001) }],
    ])('rejects bad source.text (%s) with 400', async (_label, source) => {
      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source,
      });

      expect(res.status).toBe(400);
      expect(MasterProfile.findOne).not.toHaveBeenCalled();
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it('accepts exact 12,000-char source.text', async () => {
      mockAdviceResponse();
      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source: { type: 'text', text: 'r'.repeat(12000) },
      });
      expect(res.status).toBe(200);
    });

    it.each([
      ['foundKeywords null', { foundKeywords: null }],
      ['foundKeywords string', { foundKeywords: 'Node.js' }],
      ['foundKeywords non-string element', { foundKeywords: ['Node.js', 42] }],
      ['missingKeywords object', { missingKeywords: {} }],
      ['missingKeywords null element', { missingKeywords: ['Docker', null] }],
    ])('rejects invalid keyword arrays (%s) with 400', async (_label, kwField) => {
      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source: { type: 'text', text: 'Built Node.js APIs.' },
        ...kwField,
      });

      expect(res.status).toBe(400);
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it('drops blank and >40-char keywords BEFORE slicing to 25', async () => {
      mockAdviceResponse();
      const overlong = Array.from({ length: 5 }, (_, i) => `OVERLONG_${i}_` + 'x'.repeat(35)); // >40 chars
      const valid26 = Array.from({ length: 26 }, (_, i) => `KW_${String(i + 1).padStart(2, '0')}`);

      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need backend skills',
        source: { type: 'text', text: 'Built scalable services.' },
        foundKeywords: ['   ', ...overlong, ...valid26],
        missingKeywords: ['', ...overlong, ...valid26],
      });

      expect(res.status).toBe(200);
      const prompt = __generateContent.mock.calls[0][0].contents[0].parts[0].text;
      expect(prompt).not.toContain('OVERLONG_0_');
      expect(prompt).toContain('KW_01');
      expect(prompt).toContain('KW_25');
      expect(prompt).not.toContain('KW_26');
    });

    it('rejects non-string jobId with 400 and invalid/missing jobId with 404', async () => {
      const nonStr = await request(app).post('/api/resumes/feedback').send({
        jobId: 123,
        source: { type: 'text', text: 'Resume' },
      });
      expect(nonStr.status).toBe(400);
      expect(Job.findOne).not.toHaveBeenCalled();

      const badObjId = await request(app).post('/api/resumes/feedback').send({
        jobId: 'not-valid-oid',
        source: { type: 'text', text: 'Resume' },
      });
      expect(badObjId.status).toBe(404);
      expect(Job.findOne).not.toHaveBeenCalled();

      Job.findOne.mockResolvedValue(null);
      const missing = await request(app).post('/api/resumes/feedback').send({
        jobId: JOB_ID,
        source: { type: 'text', text: 'Resume' },
      });
      expect(missing.status).toBe(404);
    });

    it('returns 400 NO_DESCRIPTION when saved job has blank jdText (no role-at-company fallback)', async () => {
      Job.findOne.mockResolvedValue({
        _id: JOB_ID,
        company: 'Acme',
        role: 'Backend Engineer',
        jdText: '   ',
      });

      const res = await request(app).post('/api/resumes/feedback').send({
        jobId: JOB_ID,
        source: { type: 'text', text: 'Built APIs' },
      });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        code: 'NO_DESCRIPTION',
        message: 'Add the job description first.',
      });
      expect(__generateContent).not.toHaveBeenCalled();
    });

    it('validates jdText when jobId is omitted (blank -> NO_DESCRIPTION, non-string / >20k -> 400)', async () => {
      const missingJd = await request(app).post('/api/resumes/feedback').send({
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(missingJd.status).toBe(400);
      expect(missingJd.body).toEqual({
        code: 'NO_DESCRIPTION',
        message: 'Add the job description first.',
      });

      const blankJd = await request(app).post('/api/resumes/feedback').send({
        jdText: '   ',
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(blankJd.status).toBe(400);
      expect(blankJd.body.code).toBe('NO_DESCRIPTION');

      const nonStrJd = await request(app).post('/api/resumes/feedback').send({
        jdText: ['array'],
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(nonStrJd.status).toBe(400);

      const tooLongJd = await request(app).post('/api/resumes/feedback').send({
        jdText: 'j'.repeat(MAX_JD_TEXT_LENGTH + 1),
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(tooLongJd.status).toBe(400);
    });

    it('slices resolved JD to 8,000 chars before sending to Gemini (both jdText and >20k saved job.jdText)', async () => {
      mockAdviceResponse();
      const tailMarker = 'JD_PAST_8000_MARKER';
      const pastedJd = 'a'.repeat(8000) + tailMarker + 'b'.repeat(2000);

      const res1 = await request(app).post('/api/resumes/feedback').send({
        jdText: pastedJd,
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(res1.status).toBe(200);
      expect(__generateContent.mock.calls[0][0].contents[0].parts[0].text).not.toContain(tailMarker);

      Job.findOne.mockResolvedValue({
        _id: JOB_ID,
        company: 'Acme',
        role: 'SWE',
        jdText: 'a'.repeat(8000) + tailMarker + 'b'.repeat(15000),
      });
      const res2 = await request(app).post('/api/resumes/feedback').send({
        jobId: JOB_ID,
        source: { type: 'text', text: 'Built APIs' },
      });
      expect(res2.status).toBe(200);
      expect(__generateContent.mock.calls[1][0].contents[0].parts[0].text).not.toContain(tailMarker);
    });

    it('trims strengths, gaps, and improvements to at most 6 items post-call (does not 502)', async () => {
      mockAdviceResponse({
        fitSummary: '  Good match overall.  ',
        strengths: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'],
        gaps: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7'],
        improvements: ['i1', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7'],
      });

      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source: { type: 'text', text: 'Built Node.js APIs' },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        fitSummary: 'Good match overall.',
        strengths: ['s1', 's2', 's3', 's4', 's5', 's6'],
        gaps: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'],
        improvements: ['i1', 'i2', 'i3', 'i4', 'i5', 'i6'],
      });
    });

    it('returns 502 AI_BAD_RESPONSE and refunds quota when fitSummary is blank', async () => {
      mockAdviceResponse({
        fitSummary: '   ',
        strengths: ['s1'],
        gaps: [],
        improvements: [],
      });

      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source: { type: 'text', text: 'Built Node.js APIs' },
      });

      expect(res.status).toBe(502);
      expect(res.body.code).toBe('AI_BAD_RESPONSE');
      expect(refundReservation).toHaveBeenCalledTimes(1);
    });

    it('passes through quota rejections (429 / 403) without calling Gemini', async () => {
      enforceGeminiQuota.mockResolvedValue({
        status: 429,
        body: { code: 'QUOTA_EXCEEDED', message: 'Quota exceeded' },
      });

      const res = await request(app).post('/api/resumes/feedback').send({
        jdText: 'Need Node.js',
        source: { type: 'text', text: 'Built Node.js APIs' },
      });

      expect(res.status).toBe(429);
      expect(res.body.code).toBe('QUOTA_EXCEEDED');
      expect(__generateContent).not.toHaveBeenCalled();
    });
  });

  describe('legacy mode (no source field)', () => {
    it('preserves MasterProfile lookup, role-at-company fallback, and legacy recommendations response', async () => {
      MasterProfile.findOne.mockResolvedValue({ user: { name: 'Ada' }, experience: [] });
      Job.findOne.mockResolvedValue({ _id: 'job1', company: 'Acme', role: 'SWE', jdText: '' });
      const legacyPayload = {
        matchScore: 78,
        missingSkills: ['Docker'],
        missingKeywords: ['Kubernetes'],
        improvements: ['Add Docker experience'],
        gapAnalysis: 'Strong backend base.',
      };
      __generateContent.mockResolvedValue({
        text: JSON.stringify(legacyPayload),
        usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 80 },
      });

      const res = await request(app).post('/api/resumes/feedback').send({ jobId: 'job1' });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(legacyPayload);
      expect(MasterProfile.findOne).toHaveBeenCalledTimes(1);
    });
  });
});
