const mongoose = require('mongoose');
const Job = require('../models/Job');
const { enforceGeminiQuota } = require('../utils/geminiGate');
const { respondError } = require('../utils/aiError');
const { sanitiseTerms, saveKeywords, MIN_STORED_KEYWORDS } = require('../services/jobKeywords');

// --- v2 content operations: JSON in, JSON out. Never LaTeX. -----------------

const MAX_BULLET_LENGTH = 1000;
const { MAX_JD_TEXT_LENGTH: MAX_JD_LENGTH } = require('../shared/limits');

const rewriteBulletHandler = async (req, res) => {
  const { bullet, roleContext, jd } = req.body;
  if (typeof bullet !== 'string' || !bullet.trim()) {
    return res.status(400).json({ message: 'bullet is required' });
  }
  if (bullet.length > MAX_BULLET_LENGTH) {
    return res.status(400).json({ message: 'bullet is too long' });
  }
  if (typeof jd === 'string' && jd.length > MAX_JD_LENGTH) {
    return res.status(400).json({ message: 'jd is too long' });
  }
  try {
    const quotaRejection = await enforceGeminiQuota(req);
    if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

    const { rewriteBullet } = require('../services/geminiService');
    const rewrites = await rewriteBullet(bullet, roleContext, jd, req.geminiApiKey, req);
    res.json({ rewrites });
  } catch (error) {
    console.error('AI error:', error);
    respondError(res, error);
  }
};

const suggestTitlesHandler = async (req, res) => {
  const { role, jd } = req.body;
  if (typeof role !== 'string' || !role.trim()) {
    return res.status(400).json({ message: 'role is required' });
  }
  if (typeof jd !== 'string' || !jd.trim()) {
    return res.status(400).json({ message: 'jd is required' });
  }
  if (jd.length > MAX_JD_LENGTH) {
    return res.status(400).json({ message: 'jd is too long' });
  }
  try {
    const quotaRejection = await enforceGeminiQuota(req);
    if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

    const { suggestTitles } = require('../services/geminiService');
    const titles = await suggestTitles(role, jd, req.geminiApiKey, req);
    res.json({ titles });
  } catch (error) {
    console.error('AI error:', error);
    respondError(res, error);
  }
};

const bulletCoachHandler = async (req, res) => {
  const { bullet, roleContext, answer } = req.body;
  if (typeof bullet !== 'string' || !bullet.trim()) {
    return res.status(400).json({ message: 'bullet is required' });
  }
  if (bullet.length > MAX_BULLET_LENGTH || (typeof answer === 'string' && answer.length > MAX_BULLET_LENGTH * 2)) {
    return res.status(400).json({ message: 'input is too long' });
  }
  try {
    const quotaRejection = await enforceGeminiQuota(req);
    if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

    const { bulletCoach } = require('../services/geminiService');
    const result = await bulletCoach({ bullet, roleContext, answer }, req.geminiApiKey, req);
    res.json(result);
  } catch (error) {
    console.error('AI error:', error);
    respondError(res, error);
  }
};

const jobKeywordsHandler = async (req, res) => {
  const { jobId, jdText, refresh } = req.body || {};
  const hasJobId = jobId !== undefined;
  const hasJdText = jdText !== undefined;

  if (
    hasJobId === hasJdText ||
    (hasJobId && typeof jobId !== 'string') ||
    (hasJdText && typeof jdText !== 'string')
  ) {
    return res.status(400).json({ message: 'Provide either jobId or jdText' });
  }
  if (refresh !== undefined && typeof refresh !== 'boolean') {
    return res.status(400).json({ message: 'refresh must be a boolean' });
  }

  try {
    let job = null;
    let sourceJd = jdText;

    if (hasJobId) {
      if (!mongoose.Types.ObjectId.isValid(jobId)) {
        return res.status(404).json({ message: 'Job not found' });
      }
      job = await Job.findOne({ _id: jobId, owner: req.identity });
      if (!job) {
        return res.status(404).json({ message: 'Job not found' });
      }
      if (!(job.jdText || '').trim()) {
        return res.status(400).json({
          code: 'NO_DESCRIPTION',
          message: 'Add the job description first.',
        });
      }
      if (
        !refresh &&
        Array.isArray(job.keywordMeta?.terms) &&
        job.keywordMeta.terms.length >= MIN_STORED_KEYWORDS
      ) {
        return res.json({ keywordMeta: { terms: job.keywordMeta.terms } });
      }
      sourceJd = job.jdText;
    } else {
      if (!jdText.trim()) {
        return res.status(400).json({ message: 'Job description is required' });
      }
      if (jdText.length > MAX_JD_LENGTH) {
        return res.status(400).json({ message: 'Job description is too long' });
      }
    }

    const quotaRejection = await enforceGeminiQuota(req);
    if (quotaRejection) return res.status(quotaRejection.status).json(quotaRejection.body);

    const { extractJobKeywords } = require('../services/geminiService');
    const data = await extractJobKeywords(sourceJd, req.geminiApiKey, req);
    const terms = sanitiseTerms(data.terms);

    if (hasJobId) {
      const saved = await saveKeywords(job._id, req.identity, job.jdText, terms);
      if (!saved) {
        return res.status(404).json({ message: 'Job not found' });
      }
      return res.json({
        keywordMeta: Array.isArray(saved.keywordMeta?.terms)
          ? { terms: saved.keywordMeta.terms }
          : null,
      });
    }

    return res.json({ keywordMeta: { terms } });
  } catch (error) {
    console.error('AI error:', error);
    respondError(res, error);
  }
};

module.exports = {
  rewriteBulletHandler,
  suggestTitlesHandler,
  bulletCoachHandler,
  jobKeywordsHandler,
};
