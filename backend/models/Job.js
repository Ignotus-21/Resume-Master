const mongoose = require('mongoose');

const keywordMetaSchema = new mongoose.Schema({
  terms: {
    type: [{
      _id: false,
      term: String,
      aliases: [String],
      priority: { type: String, enum: ['must', 'nice'] },
    }],
    default: undefined,
  },
}, { _id: false });

const jobSchema = new mongoose.Schema({
  owner: { type: String, required: true, index: true },
  company: { type: String, required: true },
  role: { type: String, required: true },
  jdText: { type: String }, // The full job description
  jobUrl: { type: String },
  status: { 
    type: String, 
    enum: ['Applied', 'Interviewing', 'Rejected', 'Offer', 'Wishlist'],
    default: 'Wishlist' 
  },
  dateApplied: { type: Date },
  keywords: [String], // Extracted from JD
  keywordMeta: { type: keywordMetaSchema, default: undefined },
}, {
  timestamps: true,
});

const Job = mongoose.model('Job', jobSchema);
module.exports = Job;
