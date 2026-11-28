const User = require('../models/User');
const { decrypt } = require('../utils/crypto');

// For a logged-in user, loads their BYOK Gemini key (if any) and their
// verification status so downstream handlers can gate AI on a verified email.
// No-op for guests — BYOK requires an account and guests are IP-quota-limited.
const loadGeminiKey = async (req, res, next) => {
  if (!req.user) return next();

  try {
    const user = await User.findById(req.user.id).select('geminiApiKeyEncrypted emailVerified passwordHash googleId');
    if (user) {
      // Set the verification fields first, and decrypt in its own try/catch.
      // A saved key that cannot be decrypted (expected after an
      // ENCRYPTION_KEY rotation) used to throw before these fields were set,
      // which silently skipped the email-verification check in geminiGate
      // for that request. Now such a request simply has no user key: it
      // falls back to the shared key and is quota-checked like any other.
      req.user.emailVerified = Boolean(user.emailVerified);
      // "Email account" = signed up with email/password (no Google link).
      req.user.isEmailAccount = Boolean(user.passwordHash) && !user.googleId;
      if (user.geminiApiKeyEncrypted) {
        try {
          req.geminiApiKey = decrypt(user.geminiApiKeyEncrypted);
        } catch (err) {
          console.error('Failed to decrypt the saved Gemini key; continuing without it:', err.message);
        }
      }
    }
  } catch (err) {
    console.error('Failed to load user auth state:', err);
  }
  next();
};

module.exports = loadGeminiKey;
