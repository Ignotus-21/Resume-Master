// The job-description cap is applied to the description AFTER it is resolved.
// When a job id is sent, the handlers use the saved job's description, which
// has no length limit of its own; the frontend always sends a job id. A check
// on the request body alone therefore never fired on the path the app uses.
const request = require('supertest');

jest.mock('../services/geminiService', () => ({
  tailorResume: jest.fn(),
  tailorResumeWithJobMeta: jest.fn(),
  getRecommendations: jest.fn(),
  parseResumeData: jest.fn(),
  generateCoverLetter: jest.fn(),
  generateInterviewQuestions: jest.fn(),
  evaluateInterviewAnswer: jest.fn(),
}));
// Mock Interview requires the user's own key.
jest.mock('../middleware/loadGeminiKey', () => (req, _res, next) => {
  req.geminiApiKey = 'user-key';
  next();
});
jest.mock('../utils/geminiGate', () => ({
  enforceGeminiQuota: jest.fn().mockResolvedValue(null),
}));
jest.mock('../models/MasterProfile');
jest.mock('../models/Job');
jest.mock('../models/CoverLetter');
jest.mock('../models/InterviewSession');
jest.mock('../models/Resume', () =>
  jest.fn().mockImplementation(function (doc) {
    Object.assign(this, doc);
    this.save = jest.fn().mockResolvedValue(this);
    this.toObject = () => {
      const { save, toObject, ...rest } = this;
      return rest;
    };
  })
);

const gemini = require('../services/geminiService');
const MasterProfile = require('../models/MasterProfile');
const Job = require('../models/Job');
const CoverLetter = require('../models/CoverLetter');
const InterviewSession = require('../models/InterviewSession');
const { MAX_JD_TEXT_LENGTH, MAX_ANSWER_LENGTH, capJobDescription } = require('../shared/limits');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

const LONG_JD = 'j'.repeat(30000);
const SHORT_JD = 'Build and run backend services.';

const makeProfile = () => {
  const profile = {
    _id: 'p1',
    user: { name: 'Ada Lovelace' },
    experience: [{ company: 'Engines Ltd', role: 'Engineer', bulletPoints: ['Built things'] }],
  };
  profile.toObject = () => {
    const { toObject, ...rest } = profile;
    return rest;
  };
  return profile;
};

describe('limits module', () => {
  it('uses the agreed limits', () => {
    expect(MAX_JD_TEXT_LENGTH).toBe(20000);
    expect(MAX_ANSWER_LENGTH).toBe(5000);
  });

  it('truncates only text over the limit and leaves everything else untouched', () => {
    expect(capJobDescription(LONG_JD)).toHaveLength(20000);
    expect(capJobDescription('x'.repeat(20000))).toHaveLength(20000);
    expect(capJobDescription(SHORT_JD)).toBe(SHORT_JD);
    expect(capJobDescription(undefined)).toBeUndefined();
    expect(capJobDescription(null)).toBeNull();
    expect(capJobDescription('')).toBe('');
  });

  it('keeps the start of the text', () => {
    const text = 'START' + 'x'.repeat(30000) + 'END';
    const capped = capJobDescription(text);
    expect(capped.startsWith('START')).toBe(true);
    expect(capped.endsWith('END')).toBe(false);
  });
});

describe('job description sent to Gemini is capped after it is resolved', () => {
  let app;
  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    MasterProfile.findOne.mockResolvedValue(makeProfile());
  });

  const savedJob = (jdText) => ({ _id: 'job1', role: 'Engineer', company: 'Acme', jdText });

  describe('POST /api/resumes/generate', () => {
    beforeEach(() => {
      gemini.tailorResume.mockResolvedValue({ user: { name: 'Ada' }, experience: [] });
    });

    it('truncates a long saved job description', async () => {
      Job.findOne.mockResolvedValue(savedJob(LONG_JD));
      const res = await request(app).post('/api/resumes/generate').send({ jobId: 'job1' });
      expect(res.status).toBe(200);
      expect(gemini.tailorResume).toHaveBeenCalledTimes(1);
      expect(gemini.tailorResume.mock.calls[0][1]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('passes a short saved job description through unchanged', async () => {
      Job.findOne.mockResolvedValue(savedJob(SHORT_JD));
      await request(app).post('/api/resumes/generate').send({ jobId: 'job1' });
      expect(gemini.tailorResume.mock.calls[0][1]).toBe(SHORT_JD);
    });

    it('still rejects an oversized pasted description outright', async () => {
      const res = await request(app).post('/api/resumes/generate').send({ jdText: LONG_JD });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Job description is too long');
      expect(gemini.tailorResumeWithJobMeta).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/resumes/feedback', () => {
    beforeEach(() => {
      gemini.getRecommendations.mockResolvedValue({ matchScore: 50 });
    });

    it('truncates a long saved job description', async () => {
      Job.findOne.mockResolvedValue(savedJob(LONG_JD));
      const res = await request(app).post('/api/resumes/feedback').send({ jobId: 'job1' });
      expect(res.status).toBe(200);
      expect(gemini.getRecommendations.mock.calls[0][1]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('truncates a long pasted description', async () => {
      const res = await request(app).post('/api/resumes/feedback').send({ jdText: LONG_JD });
      expect(res.status).toBe(200);
      expect(gemini.getRecommendations.mock.calls[0][1]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('passes a short description through unchanged', async () => {
      await request(app).post('/api/resumes/feedback').send({ jdText: SHORT_JD });
      expect(gemini.getRecommendations.mock.calls[0][1]).toBe(SHORT_JD);
    });

    it('still requires a description', async () => {
      const res = await request(app).post('/api/resumes/feedback').send({});
      expect(res.status).toBe(400);
      expect(gemini.getRecommendations).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/cover-letters/generate', () => {
    beforeEach(() => {
      gemini.generateCoverLetter.mockResolvedValue('Dear hiring manager');
      CoverLetter.create.mockImplementation((d) => Promise.resolve({ _id: 'c1', ...d }));
    });

    it('truncates a long saved job description', async () => {
      Job.findOne.mockResolvedValue(savedJob(LONG_JD));
      const res = await request(app).post('/api/cover-letters/generate').send({ jobId: 'job1' });
      expect(res.status).toBe(200);
      expect(gemini.generateCoverLetter.mock.calls[0][1]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('truncates a long pasted description', async () => {
      await request(app).post('/api/cover-letters/generate').send({ jdText: LONG_JD });
      expect(gemini.generateCoverLetter.mock.calls[0][1]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('passes a short description through unchanged', async () => {
      await request(app).post('/api/cover-letters/generate').send({ jdText: SHORT_JD });
      expect(gemini.generateCoverLetter.mock.calls[0][1]).toBe(SHORT_JD);
    });
  });

  describe('POST /api/interview/start', () => {
    beforeEach(() => {
      gemini.generateInterviewQuestions.mockResolvedValue(['Why this role?']);
      InterviewSession.create.mockImplementation((d) => Promise.resolve({ _id: 's1', ...d }));
    });

    it('truncates a long saved job description', async () => {
      Job.findOne.mockResolvedValue(savedJob(LONG_JD));
      const res = await request(app).post('/api/interview/start').send({ jobId: 'job1' });
      expect(res.status).toBe(200);
      expect(gemini.generateInterviewQuestions.mock.calls[0][0]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('passes a short description through unchanged', async () => {
      await request(app).post('/api/interview/start').send({ jdText: SHORT_JD });
      expect(gemini.generateInterviewQuestions.mock.calls[0][0]).toBe(SHORT_JD);
    });
  });

  describe('POST /api/interview/answer', () => {
    const sessionWith = (jdText) => ({
      _id: 's1',
      role: 'Engineer',
      job: jdText === undefined ? undefined : { jdText },
      turns: [],
      save: jest.fn().mockResolvedValue(undefined),
    });
    const mockSession = (session) =>
      InterviewSession.findOne.mockReturnValue({ populate: () => Promise.resolve(session) });
    const send = (answer) =>
      request(app).post('/api/interview/answer').send({ sessionId: 's1', question: 'Why?', answer });

    beforeEach(() => {
      gemini.evaluateInterviewAnswer.mockResolvedValue({ score: 70, feedback: 'Fine.' });
    });

    it('truncates the session job description', async () => {
      mockSession(sessionWith(LONG_JD));
      const res = await send('Because.');
      expect(res.status).toBe(200);
      expect(gemini.evaluateInterviewAnswer.mock.calls[0][2]).toHaveLength(MAX_JD_TEXT_LENGTH);
    });

    it('falls back to the role when the session has no job', async () => {
      mockSession(sessionWith(undefined));
      await send('Because.');
      expect(gemini.evaluateInterviewAnswer.mock.calls[0][2]).toBe('Engineer');
    });

    it('rejects an answer over the limit before any lookup or Gemini call', async () => {
      mockSession(sessionWith(SHORT_JD));
      const res = await send('a'.repeat(MAX_ANSWER_LENGTH + 1));
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ message: 'Answer is too long' });
      expect(InterviewSession.findOne).not.toHaveBeenCalled();
      expect(gemini.evaluateInterviewAnswer).not.toHaveBeenCalled();
    });

    it('accepts an answer exactly at the limit', async () => {
      mockSession(sessionWith(SHORT_JD));
      const res = await send('a'.repeat(MAX_ANSWER_LENGTH));
      expect(res.status).toBe(200);
    });

    it('measures the answer after trimming surrounding whitespace', async () => {
      mockSession(sessionWith(SHORT_JD));
      const res = await send('   ' + 'a'.repeat(MAX_ANSWER_LENGTH) + '   ');
      expect(res.status).toBe(200);
    });

    it('still rejects an empty answer', async () => {
      const res = await send('   ');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('An answer is required');
    });
  });
});

// A JSON body can carry jdText as an array or object. It is truthy and has no
// string length, so it used to skip the cap and be joined into the prompt.
describe('a job description that is not text is rejected before any quota is reserved', () => {
  const { enforceGeminiQuota } = require('../utils/geminiGate');
  const big = Array.from({ length: 50 }, () => 'x'.repeat(1000));
  const savedJob = (jdText) => ({ _id: 'job1', role: 'Engineer', company: 'Acme', jdText });
  let app;
  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    MasterProfile.findOne.mockResolvedValue(makeProfile());
  });

  it.each([
    ['POST /api/resumes/feedback', '/api/resumes/feedback', () => gemini.getRecommendations],
    ['POST /api/cover-letters/generate', '/api/cover-letters/generate', () => gemini.generateCoverLetter],
    ['POST /api/interview/start', '/api/interview/start', () => gemini.generateInterviewQuestions],
  ])('%s: array jdText', async (_name, path, geminiFn) => {
    const res = await request(app).post(path).send({ jdText: big });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/must be text/i);
    expect(enforceGeminiQuota).not.toHaveBeenCalled();
    expect(geminiFn()).not.toHaveBeenCalled();
  });

  it.each([
    ['POST /api/resumes/feedback', '/api/resumes/feedback', () => gemini.getRecommendations],
    ['POST /api/cover-letters/generate', '/api/cover-letters/generate', () => gemini.generateCoverLetter],
    ['POST /api/interview/start', '/api/interview/start', () => gemini.generateInterviewQuestions],
  ])('%s: object jdText', async (_name, path, geminiFn) => {
    const res = await request(app).post(path).send({ jdText: { text: 'hello' } });
    expect(res.status).toBe(400);
    expect(enforceGeminiQuota).not.toHaveBeenCalled();
    expect(geminiFn()).not.toHaveBeenCalled();
  });

  it('a saved job is unaffected by a non-text jdText sent alongside its id', async () => {
    Job.findOne.mockResolvedValue(savedJob(SHORT_JD));
    gemini.getRecommendations.mockResolvedValue({ matchScore: 50 });
    const res = await request(app).post('/api/resumes/feedback').send({ jobId: 'job1', jdText: big });
    expect(res.status).toBe(200);
    expect(gemini.getRecommendations.mock.calls[0][1]).toBe(SHORT_JD);
  });
});
