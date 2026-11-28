// One static line shown wherever resume or job description text is about to
// be sent to the model. The second sentence comes from the Gemini API terms
// ("Unpaid Services" section): on the free tier Google may use submitted
// content to improve its products, and human reviewers may read it. It is
// worded so it stays true whichever key (shared or the user's own) is used.
export const GEMINI_TERMS_URL = 'https://ai.google.dev/gemini-api/terms';

export function AiPrivacyNote({ className = '' }: { className?: string }) {
  return (
    <p className={`text-xs text-[#5f6368] ${className}`}>
      AI features send your resume and job description text to Google&apos;s Gemini API. On Google&apos;s free
      tier, Google may use that text to improve its products and human reviewers may read it.{' '}
      <a href={GEMINI_TERMS_URL} target="_blank" rel="noopener noreferrer" className="text-[#1a73e8] hover:underline">
        Gemini API terms
      </a>
    </p>
  );
}
