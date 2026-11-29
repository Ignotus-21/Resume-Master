'use client';

import {
  AlertCircle,
  CheckCircle2,
  FileWarning,
  Info,
  Loader2,
  MessageSquareText,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { AiPrivacyNote } from '@/components/AiPrivacyNote';
import { firstBulletHint } from '@/lib/score/bulletChecks';
import {
  ADVICE_STALE_NOTE,
  BASIC_MESSAGES,
  FEWER_THAN_6_BULLETS_NOTE,
  FIGURE_HINT_NOTE,
  KEYWORD_INPUT_CHARS,
  SKILLS_ONLY_NOTE,
} from '@/lib/score/constants';
import { ADVICE_TOKENS_ESTIMATE, KEYWORD_TOKENS_ESTIMATE } from '@/lib/score/costs';
import {
  formatDroppedKeywordsNote,
  formatTokenCount,
  isAdviceStale,
  panelLines,
} from '@/lib/score/rubric';
import type { AdviceEntry, BasicKey, KeywordTerm, ScoreDisplayState } from '@/lib/score/types';

export interface ScorePanelProps {
  displayState: ScoreDisplayState;
  jdLength: number;
  flatTextTruncated?: boolean;
  promptText: string;
  promptTruncated: boolean;
  onFetchKeywords: (opts: { refresh: boolean }) => void;
  advice?: AdviceEntry | null;
  currentKeywordKey: string;
  extraAdviceStale?: boolean;
  onFetchAdvice: () => void;
  adviceTokenEstimate?: number;
}

const BASIC_ORDER: readonly BasicKey[] = [
  'name',
  'email',
  'phone',
  'education',
  'skills',
  'bullet',
];

function PriorityTag({ priority }: { priority: KeywordTerm['priority'] }) {
  return priority === 'must' ? (
    <span className="shrink-0 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
      must-have
    </span>
  ) : (
    <span className="shrink-0 rounded-full bg-[#f1f3f4] border border-[#dadce0] px-2 py-0.5 text-[10px] font-medium text-[#5f6368]">
      nice-to-have
    </span>
  );
}

export function ScorePanel({
  displayState,
  jdLength,
  flatTextTruncated = false,
  promptText,
  promptTruncated,
  onFetchKeywords,
  advice,
  currentKeywordKey,
  extraAdviceStale = false,
  onFetchAdvice,
  adviceTokenEstimate = ADVICE_TOKENS_ESTIMATE,
}: ScorePanelProps) {
  const resolvedState: ScoreDisplayState = {
    ...displayState,
    tokenEstimate: displayState.tokenEstimate ?? KEYWORD_TOKENS_ESTIMATE,
  };
  const lines = panelLines(resolvedState);
  const { result, hasJob, hasJd } = resolvedState;
  const kwPart = result.parts.keywords;
  const bulPart = result.parts.bullets;
  const basPart = result.parts.basics;

  const showScoreNumber = (lines.row === 8 || lines.row === 9) && result.score !== null;
  const showJdTruncated = hasJob && hasJd && jdLength > KEYWORD_INPUT_CHARS && lines.row !== 1;
  const showFlatTruncated = flatTextTruncated && lines.row !== 1;
  const row7DroppedNote =
    lines.row === 7 && !kwPart.measured
      ? formatDroppedKeywordsNote(kwPart.dropped)
      : null;

  // Row 1 (LaTeX mode): explain availability only; no breakdown or advice.
  if (lines.row === 1) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-4">
          <div className="flex items-start gap-2.5 text-sm text-[#202124]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#5f6368]" />
            <p className="leading-relaxed">{lines.status}</p>
          </div>
        </div>
      </div>
    );
  }

  const adviceLoading = advice?.status === 'loading';
  const adviceDisabled = !hasJob || !hasJd || !promptText.trim() || adviceLoading;
  const hasDisplayedAdvice = Boolean(
    advice?.result && (advice.status === 'done' || advice.status === 'error'),
  );
  const displayedAdviceForStale =
    hasDisplayedAdvice && advice
      ? { ...advice, status: 'done' as const }
      : advice;
  const adviceStale =
    isAdviceStale(displayedAdviceForStale, promptText, currentKeywordKey) ||
    (hasDisplayedAdvice && Boolean(extraAdviceStale));
  const showAdviceTruncated =
    Boolean(advice?.result) &&
    (advice?.promptTruncated ?? (advice?.status === 'done' && Boolean(promptTruncated)));

  const missingBasics = basPart.measured
    ? BASIC_ORDER.filter((k) => !basPart.detail[k].present).map((k) => {
        const entry = basPart.detail[k];
        const message =
          entry.reason === 'hidden' && BASIC_MESSAGES[k].hidden
            ? BASIC_MESSAGES[k].hidden
            : BASIC_MESSAGES[k].missing;
        return { key: k, reason: entry.reason, message };
      })
    : [];

  return (
    <div className="space-y-5">
      {/* ------------------------------------------------ Score header / status */}
      {showScoreNumber ? (
        <section className="rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-4 space-y-2.5">
          <div className="leading-none">
            <span className="text-4xl font-bold tracking-tight text-[#202124] tabular-nums">
              {result.score}
            </span>
            {lines.row === 9 && kwPart.measured && kwPart.detail.mustTotal > 0 && (
              <span className="text-sm font-medium text-[#202124] tabular-nums">
                {' · '}must-have {kwPart.detail.mustFound}/{kwPart.detail.mustTotal}
              </span>
            )}
            {lines.row === 8 && (
              <span className="text-sm font-medium text-[#5f6368]">
                {' · '}keywords only
              </span>
            )}
          </div>
          <p className="text-xs text-[#202124] leading-relaxed">{lines.status}</p>
          {lines.note && (
            <p className="text-xs text-[#5f6368] leading-relaxed">{lines.note}</p>
          )}
          {lines.footnote && (
            <p className="pt-2 border-t border-[#dadce0] text-[11px] leading-relaxed text-[#5f6368]">
              {lines.footnote}
            </p>
          )}
        </section>
      ) : (
        <section
          role={lines.row === 5 ? 'alert' : undefined}
          className={`rounded-xl border p-4 space-y-3 ${
            lines.row === 5
              ? 'border-[#f5c6c2] bg-[#fce8e6] text-[#a50e0e]'
              : 'border-[#dadce0] bg-[#f8f9fa] text-[#202124]'
          }`}
        >
          <div className="flex items-start gap-2.5 text-sm">
            {lines.row === 4 ? (
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#1a73e8]" />
            ) : lines.row === 5 ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d93025]" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#5f6368]" />
            )}
            <p className="leading-relaxed">{lines.status}</p>
          </div>

          {row7DroppedNote && (
            <p className="text-xs text-[#5f6368]">{row7DroppedNote}</p>
          )}

          {lines.action && (
            <div className="space-y-2">
              <button
                type="button"
                disabled={lines.action.disabled}
                onClick={() =>
                  onFetchKeywords({ refresh: lines.action!.kind === 'retry' })
                }
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1a73e8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#174ea6] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {lines.row === 4 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 shrink-0" />
                )}
                {lines.action.label}
              </button>
              <AiPrivacyNote />
            </div>
          )}
        </section>
      )}

      {/* ------------------------------------------------ Input cap notices */}
      {(showFlatTruncated || showJdTruncated) && (
        <div className="space-y-1.5">
          {showFlatTruncated && (
            <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
              Only the first 20,000 characters are checked.
            </p>
          )}
          {showJdTruncated && (
            <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
              Only the first 8,000 characters of the job description were used.
            </p>
          )}
        </div>
      )}

      {/* ------------------------------------------------ Keywords breakdown */}
      {showScoreNumber && kwPart.measured && (() => {
        const { found, missing, skillsOnly, dropped } = kwPart.detail;
        const droppedNote = formatDroppedKeywordsNote(dropped);
        const skillsOnlySet = new Set(skillsOnly);
        const total = found.length + missing.length;

        return (
          <section className="rounded-xl border border-[#dadce0] bg-white p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6368]">
                Keywords
              </h3>
              <span className="text-xs font-medium text-[#202124] tabular-nums">
                {found.length}/{total} found
              </span>
            </div>

            {droppedNote && (
              <p className="text-xs text-[#5f6368]">{droppedNote}</p>
            )}

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[#202124] tabular-nums">
                Missing ({missing.length})
              </div>
              {missing.length === 0 ? (
                <p className="text-xs text-[#1e8e3e]">
                  All extracted job keywords appear in this resume.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {missing.map((item, idx) => (
                    <li
                      key={`${item.term}:${item.priority}:${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-2.5 py-1.5 text-xs"
                    >
                      <span className="flex items-center gap-1.5 text-[#202124] min-w-0">
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-[#d93025]" />
                        <span className="truncate font-medium">{item.term}</span>
                      </span>
                      <PriorityTag priority={item.priority} />
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-[#e8eaed]">
              <div className="text-xs font-semibold text-[#202124] tabular-nums">
                Found ({found.length})
              </div>
              {found.length === 0 ? (
                <p className="text-xs text-[#5f6368]">
                  None of the extracted job keywords were found yet.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {found.map((item, idx) => {
                    const isSkillsOnly = skillsOnlySet.has(item);
                    return (
                      <li
                        key={`${item.term}:${item.priority}:${idx}`}
                        className="rounded-lg border border-[#ceead6] bg-[#e6f4ea]/40 px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-[#202124] min-w-0">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#1e8e3e]" />
                            <span className="truncate font-medium">{item.term}</span>
                          </span>
                          <PriorityTag priority={item.priority} />
                        </div>
                        {isSkillsOnly && (
                          <p className="mt-1 pl-5 text-[11px] text-[#5f6368]">
                            {SKILLS_ONLY_NOTE}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>
        );
      })()}

      {/* ------------------------------------------------ Bullets breakdown */}
      {lines.showStructuredBreakdown && bulPart.measured && (
        <section className="rounded-xl border border-[#dadce0] bg-white p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6368]">
              Bullets
            </h3>
            <span className="text-xs font-medium text-[#202124] tabular-nums">
              {bulPart.detail.clean}/{bulPart.detail.n} clean
            </span>
          </div>

          {bulPart.detail.tooFewBullets && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {FEWER_THAN_6_BULLETS_NOTE}
            </p>
          )}

          {bulPart.detail.figureHint && (
            <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
              {FIGURE_HINT_NOTE}
            </p>
          )}

          {bulPart.detail.faulty.length > 0 ? (
            <ul className="space-y-2">
              {bulPart.detail.faulty.map((b) => {
                const hint = firstBulletHint(b.faults);
                return (
                  <li
                    key={`${b.section}:${b.entry}:${b.index}`}
                    className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] p-2.5 space-y-1"
                  >
                    <p className="text-xs text-[#202124] leading-relaxed">{b.text}</p>
                    {hint && (
                      <p className="text-[11px] text-[#5f6368]">{hint}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            bulPart.detail.n > 0 && (
              <p className="text-xs text-[#1e8e3e]">
                All {bulPart.detail.n} bullets pass the bullet checks.
              </p>
            )
          )}
        </section>
      )}

      {/* ------------------------------------------------ Basics breakdown */}
      {lines.showStructuredBreakdown && basPart.measured && (
        <section className="rounded-xl border border-[#dadce0] bg-white p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6368]">
              Basics
            </h3>
            <span className="text-xs font-medium text-[#202124] tabular-nums">
              {BASIC_ORDER.length - missingBasics.length}/{BASIC_ORDER.length} present
            </span>
          </div>

          {missingBasics.length === 0 ? (
            <p className="text-xs text-[#1e8e3e]">All 6 basics are present.</p>
          ) : (
            <ul className="space-y-1.5">
              {missingBasics.map((item) => (
                <li
                  key={item.key}
                  className="flex items-start gap-2 rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-2.5 py-2 text-xs text-[#202124]"
                >
                  <FileWarning className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>{item.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ------------------------------------------------ Written advice */}
      <section className="rounded-xl border border-[#dadce0] bg-white p-4 space-y-3">
        <div className="flex items-center gap-1.5">
          <MessageSquareText className="h-3.5 w-3.5 text-[#5f6368]" />
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6368]">
            Written advice
          </h3>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            disabled={adviceDisabled}
            onClick={onFetchAdvice}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3.5 py-2 text-xs font-semibold text-[#202124] transition hover:border-[#1a73e8] hover:text-[#1a73e8] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {adviceLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#1a73e8]" />
            )}
            {adviceLoading
              ? 'Getting written advice…'
              : `Get written advice (about ${formatTokenCount(adviceTokenEstimate)} tokens)`}
          </button>
          <AiPrivacyNote />
        </div>

        {showAdviceTruncated && (
          <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
            Only the first 12,000 characters were sent.
          </p>
        )}

        {advice?.status === 'error' && advice.error && (
          <div
            role="alert"
            className="rounded-lg border border-[#f5c6c2] bg-[#fce8e6] px-3 py-2 text-xs text-[#a50e0e]"
          >
            {advice.error}
          </div>
        )}

        {adviceStale && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {ADVICE_STALE_NOTE}
          </div>
        )}

        {advice?.result && (
          <div className="space-y-3 pt-1">
            {advice.result.fitSummary && (
              <div className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] p-3 text-xs leading-relaxed text-[#202124]">
                {advice.result.fitSummary}
              </div>
            )}

            {advice.result.strengths.length > 0 && (
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold text-[#1e8e3e]">Strengths</h4>
                <ul className="list-disc pl-4 space-y-1 text-xs text-[#202124] leading-relaxed">
                  {advice.result.strengths.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {advice.result.gaps.length > 0 && (
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold text-[#d93025]">Gaps</h4>
                <ul className="list-disc pl-4 space-y-1 text-xs text-[#202124] leading-relaxed">
                  {advice.result.gaps.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {advice.result.improvements.length > 0 && (
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold text-[#1a73e8]">Improvements</h4>
                <ul className="list-disc pl-4 space-y-1 text-xs text-[#202124] leading-relaxed">
                  {advice.result.improvements.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
