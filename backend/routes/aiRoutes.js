const express = require('express');
const router = express.Router();
const {
  rewriteBulletHandler,
  suggestTitlesHandler,
  bulletCoachHandler,
  jobKeywordsHandler,
} = require('../controllers/aiController');

// The general-purpose chatbot (POST /start, POST /send, GET /:sessionId) was
// removed: it passed raw user text to the model with no system instruction,
// topic scoping or output moderation. Those paths return 404, and
// tests/chatDisabled.test.js keeps them that way. The ChatSession model stays
// because account deletion still clears any stored sessions.

router.post('/rewrite-bullet', rewriteBulletHandler);
router.post('/suggest-titles', suggestTitlesHandler);
router.post('/bullet-coach', bulletCoachHandler);
router.post('/job-keywords', jobKeywordsHandler);

module.exports = router;
