// loadGeminiKey: a saved key that cannot be decrypted must not skip the
// lines that record whether the user's email is verified. Before the fix the
// decrypt error threw past them, so geminiGate's email-verification check saw
// undefined fields and let an unverified account through.
jest.mock('../models/User');
jest.mock('../utils/crypto', () => ({ decrypt: jest.fn() }));

const User = require('../models/User');
const { decrypt } = require('../utils/crypto');
const loadGeminiKey = require('../middleware/loadGeminiKey');
const { enforceGeminiQuota } = require('../utils/geminiGate');

const findReturns = (userDoc) =>
  User.findById.mockReturnValue({ select: jest.fn().mockResolvedValue(userDoc) });

const run = async (req) => {
  const next = jest.fn();
  await loadGeminiKey(req, {}, next);
  return next;
};

describe('loadGeminiKey', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    console.error.mockRestore();
  });

  it('does nothing for a guest', async () => {
    const req = {};
    const next = await run(req);
    expect(next).toHaveBeenCalledTimes(1);
    expect(User.findById).not.toHaveBeenCalled();
    expect(req.geminiApiKey).toBeUndefined();
  });

  it('loads the key and the verification fields for a user with a saved key', async () => {
    findReturns({ geminiApiKeyEncrypted: 'enc', emailVerified: true, passwordHash: 'h', googleId: undefined });
    decrypt.mockReturnValue('user-key');
    const req = { user: { id: 'u1' } };
    const next = await run(req);

    expect(next).toHaveBeenCalledTimes(1);
    expect(decrypt).toHaveBeenCalledWith('enc');
    expect(req.geminiApiKey).toBe('user-key');
    expect(req.user.emailVerified).toBe(true);
    expect(req.user.isEmailAccount).toBe(true);
  });

  it('does not call decrypt when no key is saved', async () => {
    findReturns({ emailVerified: false, passwordHash: 'h' });
    const req = { user: { id: 'u1' } };
    await run(req);
    expect(decrypt).not.toHaveBeenCalled();
    expect(req.geminiApiKey).toBeUndefined();
    expect(req.user.emailVerified).toBe(false);
    expect(req.user.isEmailAccount).toBe(true);
  });

  it('treats a Google-linked account as not an email account', async () => {
    findReturns({ emailVerified: true, passwordHash: 'h', googleId: 'g1' });
    const req = { user: { id: 'u1' } };
    await run(req);
    expect(req.user.isEmailAccount).toBe(false);
  });

  it('still sets the verification fields when the saved key cannot be decrypted', async () => {
    findReturns({ geminiApiKeyEncrypted: 'enc', emailVerified: false, passwordHash: 'h' });
    decrypt.mockImplementation(() => {
      throw new Error('Unsupported state or unable to authenticate data');
    });
    const req = { user: { id: 'u1' } };
    const next = await run(req);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.geminiApiKey).toBeUndefined();
    expect(req.user.emailVerified).toBe(false);
    expect(req.user.isEmailAccount).toBe(true);
  });

  it('an unverified account with an undecryptable key is still blocked by the verification gate', async () => {
    // The regression this fix closes: the gate reads the two fields above.
    findReturns({ geminiApiKeyEncrypted: 'enc', emailVerified: false, passwordHash: 'h' });
    decrypt.mockImplementation(() => {
      throw new Error('bad key');
    });
    const req = { user: { id: 'u1' } };
    await run(req);

    const rejection = await enforceGeminiQuota(req);
    expect(rejection).toMatchObject({ status: 403 });
    expect(rejection.body.message).toMatch(/verify your email/i);
  });

  it('continues without a key when the user lookup fails', async () => {
    User.findById.mockReturnValue({ select: jest.fn().mockRejectedValue(new Error('db down')) });
    const req = { user: { id: 'u1' } };
    const next = await run(req);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.geminiApiKey).toBeUndefined();
  });

  it('continues when the user no longer exists', async () => {
    findReturns(null);
    const req = { user: { id: 'u1' } };
    const next = await run(req);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.geminiApiKey).toBeUndefined();
    expect(req.user.emailVerified).toBeUndefined();
  });
});
