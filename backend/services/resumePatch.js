// Patch-style tailoring.
//
// The model used to be asked for the whole resume back, and every section
// passed through it: it could drop skills, reorder education, or invent a
// bullet. Now it is shown only the experience and project entries, with an id
// on every bullet, and returns only the bullets it rewrote. The server merges
// those into a copy of the profile content. Every other field is the user's
// own data, byte for byte.
const { SECTION_KEYS } = require('../shared/resume');

// Sections whose entries carry `bulletPoints` that tailoring may rewrite, and
// the id prefix for each. Ids are `<prefix><entry index>b<bullet index>`,
// counting from 0: e0b1 is the second bullet of the first experience entry.
const PATCHABLE_SECTIONS = [
  ['experience', 'e'],
  ['projects', 'p'],
];

// MasterProfile document -> ResumeContent: user + every IR section, with
// Mongo bookkeeping (_id/__v/timestamps) stripped so the stored content is a
// plain IR object, not a snapshot of subdocument internals.
const stripMongoKeys = (value) => {
  if (Array.isArray(value)) return value.map(stripMongoKeys);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '_id' || k === '__v' || k === 'createdAt' || k === 'updatedAt') continue;
      out[k] = stripMongoKeys(v);
    }
    return out;
  }
  return value;
};

const profileToContent = (profileDoc) => {
  const profile = profileDoc.toObject ? profileDoc.toObject() : { ...profileDoc };
  const content = { user: profile.user || {} };
  for (const key of SECTION_KEYS) {
    if (profile[key] !== undefined) content[key] = profile[key];
  }
  return stripMongoKeys(content);
};

const deepCopy = (value) => JSON.parse(JSON.stringify(value));

// What the model is shown, and how to find each bullet again.
//   promptContent - experience and projects entries with all their fields,
//                   `bulletPoints` turned into [{ id, text }], plus `skills`
//                   for context. No other section is sent.
//   idMap         - id -> { section, entry, bullet }
//   bulletCount   - number of bullets sent (the most patches that can come back)
//   longestBullet - length of the longest bullet sent, in characters
const buildTailorInput = (content) => {
  const promptContent = {};
  const idMap = {};
  let bulletCount = 0;
  let longestBullet = 0;

  for (const [section, prefix] of PATCHABLE_SECTIONS) {
    const entries = Array.isArray(content && content[section]) ? content[section] : [];
    promptContent[section] = entries.map((entry, entryIndex) => {
      const bullets = Array.isArray(entry && entry.bulletPoints) ? entry.bulletPoints : [];
      return {
        ...deepCopy(entry || {}),
        bulletPoints: bullets.map((text, bulletIndex) => {
          const id = `${prefix}${entryIndex}b${bulletIndex}`;
          idMap[id] = { section, entry: entryIndex, bullet: bulletIndex };
          bulletCount += 1;
          const str = typeof text === 'string' ? text : '';
          if (str.length > longestBullet) longestBullet = str.length;
          return { id, text: str };
        }),
      };
    });
  }
  if (content && content.skills !== undefined) promptContent.skills = deepCopy(content.skills);

  return { promptContent, idMap, bulletCount, longestBullet };
};

// Merges the model's patches into a copy of `content`. Never changes `content`.
//   - a patch whose id is not in idMap is skipped and logged
//   - when two patches share an id, the last one wins and the clash is logged
//   - a patch whose text is empty or only spaces is skipped
//   - with nothing to apply, the copy is returned unchanged and a warning logged
const applyTailorPatch = (content, patches, idMap, log = console.warn) => {
  const result = deepCopy(content);
  const list = Array.isArray(patches) ? patches : [];
  const chosen = new Map();

  for (const patch of list) {
    const id = patch && patch.id;
    const text = patch && patch.text;
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(idMap, id)) {
      log(`[tailor] skipped a patch with unknown id ${JSON.stringify(id)}`);
      continue;
    }
    if (typeof text !== 'string' || !text.trim()) continue;
    if (chosen.has(id)) log(`[tailor] duplicate patch for ${id}; using the last one`);
    chosen.set(id, text.trim());
  }

  if (chosen.size === 0) {
    log('[tailor] no usable bullet patches; returning the profile content unchanged');
    return result;
  }
  for (const [id, text] of chosen) {
    const { section, entry, bullet } = idMap[id];
    result[section][entry].bulletPoints[bullet] = text;
  }
  return result;
};

module.exports = { profileToContent, buildTailorInput, applyTailorPatch };
