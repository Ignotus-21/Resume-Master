// Every Gemini call writes one "[gemini] ..." log line, on success and on
// failure. These lines are the baseline that later latency and token work is
// measured against, so their shape is pinned here. The SDK is mocked at its
// boundary; geminiService's real code runs.
jest.mock('@google/generative-ai', () => {
  const generateContent = jest.fn();
  return {
    __generateContent: generateContent,
    GoogleGenerativeAI: jest.fn().mockImplementation(() => ({
      getGenerativeModel: jest.fn(() => ({ generateContent })),
    })),
    SchemaType: {
      STRING: 'string',
      NUMBER: 'number',
      INTEGER: 'integer',
      BOOLEAN: 'boolean',
      ARRAY: 'array',
      OBJECT: 'object',
    },
  };
});
jest.mock('../utils/trackUsage', () => ({ trackUsage: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/quotaService', () => ({ refundReservation: jest.fn().mockResolvedValue(undefined) }));

const { __generateContent } = require('@google/generative-ai');
const { trackUsage } = require('../utils/trackUsage');
const gemini = require('../services/geminiService');

const VALID = { rewrites: ['tighter', 'metric-driven', 'impact-focused'] };

const respond = (payload, usageMetadata) => {
  __generateContent.mockResolvedValue({
    response: {
      text: () => JSON.stringify(payload),
      ...(usageMetadata ? { usageMetadata } : {}),
    },
  });
};

const geminiLines = (spy) =>
  spy.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith('[gemini] '));

const fields = (line) =>
  Object.fromEntries(
    line
      .replace('[gemini] ', '')
      .split(' ')
      .map((pair) => {
        const i = pair.indexOf('=');
        return [pair.slice(0, i), pair.slice(i + 1)];
      })
  );

describe('Gemini call log line', () => {
  let logSpy;
  beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.log.mockRestore();
    console.error.mockRestore();
  });

  it('logs one line with duration and all three token counts on success', async () => {
    respond(VALID, { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 400 });
    await gemini.rewriteBullet('b', 'r', 'jd');

    const lines = geminiLines(logSpy);
    expect(lines).toHaveLength(1);
    const f = fields(lines[0]);
    expect(f).toMatchObject({
      label: 'bullet_rewrite',
      service: 'bullet-rewrite',
      ok: 'true',
      in: '120',
      out: '30',
      thoughts: '400',
      byok: 'false',
    });
    expect(f.model).toBeTruthy();
    expect(Number(f.durationMs)).toBeGreaterThanOrEqual(0);
  });

  it('keeps the exact field order, so the line can be parsed positionally', async () => {
    respond(VALID, { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 3 });
    await gemini.rewriteBullet('b', 'r', 'jd');
    expect(geminiLines(logSpy)[0]).toMatch(
      /^\[gemini\] label=\S+ service=\S+ model=\S+ ok=true durationMs=\d+ in=1 out=2 thoughts=3 byok=false$/
    );
  });

  it('reports byok=true when the call uses a user key', async () => {
    respond(VALID, { promptTokenCount: 1, candidatesTokenCount: 1 });
    await gemini.rewriteBullet('b', 'r', 'jd', 'user-supplied-key');
    expect(fields(geminiLines(logSpy)[0]).byok).toBe('true');
  });

  it('never writes the key itself into the log', async () => {
    respond(VALID, { promptTokenCount: 1, candidatesTokenCount: 1 });
    await gemini.rewriteBullet('b', 'r', 'jd', 'user-supplied-key');
    expect(geminiLines(logSpy)[0]).not.toContain('user-supplied-key');
  });

  it('logs zero token counts when the response carries no usage metadata', async () => {
    respond(VALID);
    await gemini.rewriteBullet('b', 'r', 'jd');
    expect(fields(geminiLines(logSpy)[0])).toMatchObject({ ok: 'true', in: '0', out: '0', thoughts: '0' });
  });

  it('logs thoughts=0 when the model reports no thinking tokens', async () => {
    respond(VALID, { promptTokenCount: 10, candidatesTokenCount: 5 });
    await gemini.rewriteBullet('b', 'r', 'jd');
    expect(fields(geminiLines(logSpy)[0])).toMatchObject({ in: '10', out: '5', thoughts: '0' });
  });

  it('logs ok=false with zero tokens when the call itself fails', async () => {
    __generateContent.mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 }));
    await expect(gemini.rewriteBullet('b', 'r', 'jd')).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });

    const lines = geminiLines(logSpy);
    expect(lines).toHaveLength(1);
    expect(fields(lines[0])).toMatchObject({ ok: 'false', in: '0', out: '0', thoughts: '0' });
  });

  it('logs ok=false but keeps the token counts when the response fails validation', async () => {
    // The call was paid for even though the payload is unusable.
    respond({ rewrites: 'not-an-array' }, { promptTokenCount: 50, candidatesTokenCount: 9, thoughtsTokenCount: 70 });
    await expect(gemini.rewriteBullet('b', 'r', 'jd')).rejects.toMatchObject({ code: 'AI_BAD_RESPONSE' });
    expect(fields(geminiLines(logSpy)[0])).toMatchObject({ ok: 'false', in: '50', out: '9', thoughts: '70' });
  });

  it('logging does not change billing: trackUsage still receives the SDK result as before', async () => {
    respond(VALID, { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 400 });
    const req = { user: { id: 'u1' } };
    await gemini.rewriteBullet('b', 'r', 'jd', null, req);
    expect(trackUsage).toHaveBeenCalledTimes(1);
    expect(trackUsage.mock.calls[0][0]).toBe(req);
    expect(trackUsage.mock.calls[0][1]).toBe('bullet-rewrite');
  });
});
