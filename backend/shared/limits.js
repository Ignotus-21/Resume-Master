// Input size limits shared by every controller that forwards user text to
// Gemini. One definition, so the handlers cannot drift apart.

// Longest job description sent to Gemini, in characters.
const MAX_JD_TEXT_LENGTH = 20000;

// Longest mock-interview answer accepted, in characters (after trimming).
const MAX_ANSWER_LENGTH = 5000;

// Caps a job description that is about to be sent to Gemini.
//
// The controllers resolve the description from a saved Job when a job id is
// sent, and saved descriptions have no length limit of their own. Checking
// only the request body therefore never fires on that path. This is applied
// to the RESOLVED text instead. It truncates rather than rejects: a user
// cannot easily fix a job they saved earlier, and the first 20,000 characters
// of a posting carry what tailoring needs.
const capJobDescription = (text) =>
  typeof text === 'string' && text.length > MAX_JD_TEXT_LENGTH
    ? text.slice(0, MAX_JD_TEXT_LENGTH)
    : text;

module.exports = { MAX_JD_TEXT_LENGTH, MAX_ANSWER_LENGTH, capJobDescription };
