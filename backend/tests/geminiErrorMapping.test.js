// Error mapping at the Gemini boundary after the move to @google/genai.
// The error shapes used here were captured from live calls with the real SDK:
//   invalid key -> ApiError { name: 'ApiError', status: 400, message: '<JSON
//                  body containing reason "API_KEY_INVALID">' }
//   abort       -> DOMException { name: 'AbortError' }
//   success     -> { text: '<json string>', usageMetadata: {...}, candidates }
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
jest.mock('../models/ApiUsage');
jest.mock('../models/AppConfig');
jest.mock('../models/TokenUsage');
// Route-level cases switch between a guest on the shared key and a user on
// their own key.
let mockUserKey = null;
jest.mock('../middleware/loadGeminiKey', () => (req, _res, next) => {
  if (mockUserKey) req.geminiApiKey = mockUserKey;
  next();
});

const { __generateContent, GoogleGenAI } = require('@google/genai');
const ApiUsage = require('../models/ApiUsage');
const AppConfig = require('../models/AppConfig');
const TokenUsage = require('../models/TokenUsage');
const { RESERVE_ESTIMATE } = require('../services/quotaService');
const { AiError } = require('../utils/aiError');
const gemini = require('../services/geminiService');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

const apiError = (status, body) => Object.assign(new Error(JSON.stringify(body)), { name: 'ApiError', status });
const INVALID_KEY = () => apiError(400, {
  error: {
    code: 400,
    message: 'API key not valid. Please pass a valid API key.',
    status: 'INVALID_ARGUMENT',
    details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com' }],
  },
});
const RATE_LIMITED = () => apiError(429, { error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } });
const BAD_REQUEST = () => apiError(400, { error: { code: 400, message: 'Invalid JSON payload received.', status: 'INVALID_ARGUMENT' } });

const rejected = (promise) => promise.then(
  () => { throw new Error('expected the call to reject'); },
  (e) => e
);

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
  mockUserKey = null;
  ApiUsage.updateOne.mockResolvedValue({});
  ApiUsage.findOneAndUpdate.mockResolvedValue({ count: 1, windowStart: new Date(), usedTokens: 0 });
  AppConfig.findOneAndUpdate.mockResolvedValue({ defaultTokenLimit: 15000, guestTokenLimit: 5000 });
  TokenUsage.create.mockResolvedValue({});
});

describe('a rejected user key', () => {
  it('becomes 400 BYOK_KEY_REJECTED with a message that names Settings', async () => {
    __generateContent.mockRejectedValue(INVALID_KEY());
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd', 'users-own-key'));
    expect(err).toBeInstanceOf(AiError);
    expect(err.code).toBe('BYOK_KEY_REJECTED');
    expect(err.status).toBe(400);
    expect(err.message).toBe('Your Gemini API key was rejected. Update it in Settings.');
  });

  it('is not retried', async () => {
    __generateContent.mockRejectedValue(INVALID_KEY());
    await rejected(gemini.rewriteBullet('b', 'r', 'jd', 'users-own-key'));
    expect(__generateContent).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403])('a %i on the user key is also treated as a rejected key', async (status) => {
    __generateContent.mockRejectedValue(apiError(status, { error: { code: status, message: 'denied' } }));
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd', 'users-own-key'));
    expect(err.code).toBe('BYOK_KEY_REJECTED');
  });

  it('an unrelated 400 on the user key stays AI_UNAVAILABLE', async () => {
    __generateContent.mockRejectedValue(BAD_REQUEST());
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd', 'users-own-key'));
    expect(err.code).toBe('AI_UNAVAILABLE');
    expect(err.status).toBe(502);
  });

  it('the same error on the SHARED key is not blamed on the user', async () => {
    __generateContent.mockRejectedValue(INVALID_KEY());
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd'));
    expect(err.code).toBe('AI_UNAVAILABLE');
    expect(err.status).toBe(502);
  });

  it('reaches the client as HTTP 400 with the code', async () => {
    mockUserKey = 'users-own-key';
    __generateContent.mockRejectedValue(INVALID_KEY());
    const res = await request(createApp()).post('/api/ai/rewrite-bullet').send({ bullet: 'Did stuff' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      code: 'BYOK_KEY_REJECTED',
      message: 'Your Gemini API key was rejected. Update it in Settings.',
    });
    // The user's key was the one used.
    expect(GoogleGenAI).toHaveBeenCalledWith({ apiKey: 'users-own-key' });
  });
});

describe('Google rate-limiting the shared key', () => {
  it('becomes 429 QUOTA_EXCEEDED', async () => {
    __generateContent.mockRejectedValue(RATE_LIMITED());
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd'));
    expect(err).toBeInstanceOf(AiError);
    expect(err.code).toBe('QUOTA_EXCEEDED');
    expect(err.status).toBe(429);
  });

  it('is not retried', async () => {
    __generateContent.mockRejectedValue(RATE_LIMITED());
    await rejected(gemini.rewriteBullet('b', 'r', 'jd'));
    expect(__generateContent).toHaveBeenCalledTimes(1);
  });

  it('a 429 on the user\'s own key stays AI_UNAVAILABLE (the shared-quota pop-up would be wrong)', async () => {
    __generateContent.mockRejectedValue(RATE_LIMITED());
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd', 'users-own-key'));
    expect(err.code).toBe('AI_UNAVAILABLE');
  });

  it('reaches the client as HTTP 429 with the code the quota pop-up listens for, and refunds the reservation', async () => {
    __generateContent.mockRejectedValue(RATE_LIMITED());
    const res = await request(createApp()).post('/api/ai/rewrite-bullet').send({ bullet: 'Did stuff' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('QUOTA_EXCEEDED');
    const refund = ApiUsage.findOneAndUpdate.mock.calls.find(
      ([, update]) => update && update.$inc && update.$inc.usedTokens < 0
    );
    expect(refund).toBeTruthy();
    expect(refund[1].$inc.usedTokens).toBe(-RESERVE_ESTIMATE);
  });
});

describe('an empty reply', () => {
  it.each([
    ['undefined text (no text part)', undefined],
    ['an empty string', ''],
    ['whitespace only', '  \n '],
  ])('%s is AI_UNAVAILABLE, not a malformed-payload error', async (_name, text) => {
    __generateContent.mockResolvedValue({
      text,
      candidates: [{ finishReason: 'SAFETY' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 0 },
    });
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd'));
    expect(err).toBeInstanceOf(AiError);
    expect(err.code).toBe('AI_UNAVAILABLE');
    expect(err.status).toBe(502);
    expect(err.detail).toMatch(/empty response \(finishReason=SAFETY\)/);
  });

  it('refunds the reservation and records no usage', async () => {
    __generateContent.mockResolvedValue({ text: undefined, candidates: [{ finishReason: 'MAX_TOKENS' }] });
    const res = await request(createApp()).post('/api/ai/rewrite-bullet').send({ bullet: 'Did stuff' });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('AI_UNAVAILABLE');
    expect(TokenUsage.create).not.toHaveBeenCalled();
    const refund = ApiUsage.findOneAndUpdate.mock.calls.find(
      ([, update]) => update && update.$inc && update.$inc.usedTokens < 0
    );
    expect(refund[1].$inc.usedTokens).toBe(-RESERVE_ESTIMATE);
  });
});

describe('timeouts', () => {
  it.each(['AbortError', 'TimeoutError'])('an error named %s is logged as a timeout and not retried', async (name) => {
    __generateContent.mockRejectedValue(Object.assign(new Error('This operation was aborted'), { name }));
    const err = await rejected(gemini.rewriteBullet('b', 'r', 'jd'));
    expect(err.code).toBe('AI_UNAVAILABLE');
    expect(__generateContent).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/timed out after \d+ms/), expect.anything());
  });
});

describe('usage accounting with the new response shape', () => {
  it('charges the real token count read straight from response.usageMetadata', async () => {
    __generateContent.mockResolvedValue({
      text: JSON.stringify({ rewrites: ['a', 'b', 'c'] }),
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 200, totalTokenCount: 350 },
    });
    const res = await request(createApp()).post('/api/ai/rewrite-bullet').send({ bullet: 'Did stuff' });
    expect(res.status).toBe(200);
    expect(TokenUsage.create).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 120, outputTokens: 30 }));
    // Thinking tokens are still not billed in this change: 150 - reservation.
    const trueUp = ApiUsage.findOneAndUpdate.mock.calls.find(
      ([, update]) => update && update.$inc && update.$inc.usedTokens === 150 - RESERVE_ESTIMATE
    );
    expect(trueUp).toBeTruthy();
  });
});
