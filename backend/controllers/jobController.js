const Job = require('../models/Job');

const ALLOWED_FIELDS = ['company', 'role', 'jdText', 'jobUrl', 'status', 'dateApplied'];

const pickAllowed = (body) => {
  const picked = {};
  for (const field of ALLOWED_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) {
      picked[field] = body[field];
    }
  }
  return picked;
};

const getJobs = async (req, res) => {
  try {
    const jobs = await Job.find({ owner: req.identity }).sort({ createdAt: -1 });
    res.json(jobs);
  } catch (error) {
    console.error('Job error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

const createJob = async (req, res) => {
  try {
    const job = new Job({ ...pickAllowed(req.body), owner: req.identity });
    const savedJob = await job.save();
    res.status(201).json(savedJob);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

const updateJob = async (req, res) => {
  try {
    const { id } = req.params;
    const picked = pickAllowed(req.body || {});
    let job;

    if (Object.prototype.hasOwnProperty.call(picked, 'jdText')) {
      if (picked.jdText !== null && typeof picked.jdText !== 'string') {
        return res.status(400).json({ message: 'Job description must be text' });
      }
      if (picked.jdText === null) {
        job = await Job.findOneAndUpdate(
          { _id: id, owner: req.identity },
          { $set: picked, $unset: { keywordMeta: 1 } },
          { new: true, runValidators: true }
        );
      } else {
        job = await Job.findOneAndUpdate(
          { _id: id, owner: req.identity, jdText: { $ne: picked.jdText } },
          { $set: picked, $unset: { keywordMeta: 1 } },
          { new: true, runValidators: true }
        );
        if (!job) {
          job = await Job.findOneAndUpdate(
            { _id: id, owner: req.identity },
            { $set: picked },
            { new: true, runValidators: true }
          );
        }
      }
    } else {
      job = await Job.findOneAndUpdate(
        { _id: id, owner: req.identity },
        { $set: picked },
        { new: true, runValidators: true }
      );
    }

    if (!job) return res.status(404).json({ message: 'Job not found' });
    res.json(job);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

const deleteJob = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Job.findOneAndDelete({ _id: id, owner: req.identity });
    if (!deleted) return res.status(404).json({ message: 'Job not found' });
    res.json({ message: 'Job deleted' });
  } catch (error) {
    console.error('Job error:', error);
    res.status(500).json({ message: 'Something went wrong' });
  }
};

module.exports = { getJobs, createJob, updateJob, deleteJob };
