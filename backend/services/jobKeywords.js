const Job = require('../models/Job');

const KEYWORD_INPUT_CHARS = 8000;
const MIN_STORED_KEYWORDS = 5;
const MAX_TERMS = 25;
const MAX_ALIASES = 4;
const MAX_TERM_CHARS = 40;

const VALID_PRIORITIES = new Set(['must', 'nice']);

// Drops (does not truncate) bad entries: trim strings; drop empty terms and
// terms/aliases over 40 chars; drop invalid priorities (not 'must'|'nice');
// dedupe terms and aliases case-insensitively (keep first); keep first 25 terms
// and first 4 aliases per term.
const sanitiseTerms = (terms) => {
  if (!Array.isArray(terms)) return [];
  const seenTerms = new Set();
  const result = [];

  for (const entry of terms) {
    if (result.length >= MAX_TERMS) break;
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.term !== 'string') continue;

    const term = entry.term.trim();
    if (!term || term.length > MAX_TERM_CHARS) continue;
    if (!VALID_PRIORITIES.has(entry.priority)) continue;

    const termKey = term.toLowerCase();
    if (seenTerms.has(termKey)) continue;
    seenTerms.add(termKey);

    const aliases = [];
    const seenAliases = new Set([termKey]);
    if (Array.isArray(entry.aliases)) {
      for (const rawAlias of entry.aliases) {
        if (aliases.length >= MAX_ALIASES) break;
        if (typeof rawAlias !== 'string') continue;
        const alias = rawAlias.trim();
        if (!alias || alias.length > MAX_TERM_CHARS) continue;
        const aliasKey = alias.toLowerCase();
        if (seenAliases.has(aliasKey)) continue;
        seenAliases.add(aliasKey);
        aliases.push(alias);
      }
    }

    result.push({ term, aliases, priority: entry.priority });
  }

  return result;
};

// Writes only if the job still has the exact description read before the call
// (protects against mid-call JD edits, while allowing retries to overwrite
// prior <5-term lists). Returns the stored job (or null if deleted mid-call).
const saveKeywords = async (jobId, owner, jdTextAtCall, terms) => {
  await Job.updateOne(
    { _id: jobId, owner, jdText: jdTextAtCall },
    { $set: { keywordMeta: { terms } } }
  );
  return Job.findOne({ _id: jobId, owner });
};

module.exports = {
  KEYWORD_INPUT_CHARS,
  MIN_STORED_KEYWORDS,
  MAX_TERMS,
  MAX_ALIASES,
  MAX_TERM_CHARS,
  sanitiseTerms,
  saveKeywords,
};
