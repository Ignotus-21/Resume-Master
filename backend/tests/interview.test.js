const request = require('supertest');

jest.mock('../models/InterviewSession');
jest.mock('../models/MasterProfile');
jest.mock('../models/Job');
jest.mock('../models/ApiUsage');
jest.mock('../models/AppConfig');
jest.mock('../services/geminiService', () => ({
  generateInterviewQuestions: jest.fn().mockResolvedValue(['Tell me about yourself', 'Why this role?']),
  evaluateInterviewAnswer: jest.fn().mockResolvedValue({ score: 80, feedback: 'Solid answer.' }),
  parseResumeData: jest.fn(),
  tailorResume: jest.fn(),
  generateLatex: jest.fn(),
  getRecommendations: jest.fn(),
  generateCoverLetter: jest.fn(),
}));

// Mock Interview requires the user's own key; give every request one unless a
// test turns it off.
let mockUserKey = 'user-key';
jest.mock('../middleware/loadGeminiKey', () => (req, _res, next) => {
  if (mockUserKey) req.geminiApiKey = mockUserKey;
  next();
});

const InterviewSession = require('../models/InterviewSession');
const MasterProfile = require('../models/MasterProfile');
const ApiUsage = require('../models/ApiUsage');
const AppConfig = require('../models/AppConfig');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

describe('mock interview endpoints', () => {
  let app;
  beforeEach(() => {
    jest.clearAllMocks();
    mockUserKey = 'user-key';
    app = createApp();
    // Allow the shared-key quota gate (atomic flow).
    ApiUsage.updateOne.mockResolvedValue({});
    ApiUsage.findOneAndUpdate.mockResolvedValue({ count: 1, windowStart: new Date(), usedTokens: 0 });
    AppConfig.findOneAndUpdate.mockResolvedValue({ defaultTokenLimit: 15000, guestTokenLimit: 5000 });
  });

  it('start generates questions and scopes the session to the owner', async () => {
    MasterProfile.findOne.mockResolvedValue({ user: { name: 'A' } });
    InterviewSession.create.mockImplementation((doc) => Promise.resolve({ _id: 's1', ...doc }));

    const res = await request(app).post('/api/interview/start').send({ jdText: 'Frontend engineer' });
    expect(res.status).toBe(200);
    expect(res.body.questions).toHaveLength(2);
    expect(InterviewSession.create).toHaveBeenCalledWith(expect.objectContaining({ owner: expect.any(String) }));
  });

  it('start rejects when no job/JD is provided', async () => {
    const res = await request(app).post('/api/interview/start').send({});
    expect(res.status).toBe(400);
  });

  it('answer is scoped to the owner and 404s for a session you do not own', async () => {
    InterviewSession.findOne.mockReturnValue({ populate: () => Promise.resolve(null) });
    const res = await request(app).post('/api/interview/answer').send({ sessionId: 'x', question: 'Q', answer: 'A' });
    expect(res.status).toBe(404);
    expect(InterviewSession.findOne).toHaveBeenCalledWith({ _id: 'x', owner: expect.any(String) });
  });
  describe('without a user key', () => {
    const gemini = require('../services/geminiService');
    beforeEach(() => { mockUserKey = null; });

    it('start returns 403 BYOK_REQUIRED and makes no model call', async () => {
      const res = await request(app).post('/api/interview/start').send({ jdText: 'Frontend engineer' });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        code: 'BYOK_REQUIRED',
        message: 'Sign in and add your own Gemini API key in Settings to use Mock Interview.',
      });
      expect(gemini.generateInterviewQuestions).not.toHaveBeenCalled();
      expect(InterviewSession.create).not.toHaveBeenCalled();
      expect(ApiUsage.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('answer returns 403 BYOK_REQUIRED before looking up the session', async () => {
      const res = await request(app).post('/api/interview/answer').send({ sessionId: 'x', question: 'Q', answer: 'A' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('BYOK_REQUIRED');
      expect(InterviewSession.findOne).not.toHaveBeenCalled();
      expect(gemini.evaluateInterviewAnswer).not.toHaveBeenCalled();
    });

    it('past sessions can still be listed', async () => {
      InterviewSession.find.mockReturnValue({
        populate: () => ({ sort: () => Promise.resolve([{ _id: 's1', role: 'Engineer' }]) }),
      });
      const res = await request(app).get('/api/interview');
      expect(res.status).toBe(200);
      expect(res.body).toEqual([{ _id: 's1', role: 'Engineer' }]);
    });

    it('a single past session can still be opened', async () => {
      InterviewSession.findOne.mockReturnValue({ populate: () => Promise.resolve({ _id: 's1', turns: [] }) });
      const res = await request(app).get('/api/interview/s1');
      expect(res.status).toBe(200);
      expect(res.body._id).toBe('s1');
    });
  });
});
