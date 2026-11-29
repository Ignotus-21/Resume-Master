// Token estimates shown on priced AI buttons, derived from PR 1 live Gemini
// measurements: Math.ceil(p80 / 100) * 100 (p80 = 2nd highest of 5 samples).
// jobKeywords p80 = 2,037 -> 2,100; resumeAdvice p80 = 3,038 -> 3,100.
export const KEYWORD_TOKENS_ESTIMATE = 2100;
export const ADVICE_TOKENS_ESTIMATE = 3100;
