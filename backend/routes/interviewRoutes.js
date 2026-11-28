const express = require('express');
const router = express.Router();
const { start, answer, list, getById } = require('../controllers/interviewController');

// Mock Interview makes several model calls per session, so it runs only on the
// user's own Gemini key (set by middleware/loadGeminiKey.js for a signed-in
// user with a saved key). Reading past sessions needs no key.
const requireOwnKey = (req, res, next) => {
  if (req.geminiApiKey) return next();
  res.status(403).json({
    code: 'BYOK_REQUIRED',
    message: 'Sign in and add your own Gemini API key in Settings to use Mock Interview.',
  });
};

router.post('/start', requireOwnKey, start);
router.post('/answer', requireOwnKey, answer);
router.get('/', list);
router.get('/:id', getById);

module.exports = router;
