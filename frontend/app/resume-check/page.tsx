'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  Briefcase,
  ClipboardPaste,
  FileText,
  Gauge,
  Info,
  Loader2,
  Lock,
  LogIn,
  Sparkles,
  UploadCloud,
  X,
  type LucideIcon,
} from 'lucide-react';
import { AiPrivacyNote } from '@/components/AiPrivacyNote';
import { ScorePanel } from '@/components/resume/ScorePanel';
import { ApiError, apiFetch, apiJson } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { extractText } from '@/lib/extractText';
import { resolvePreselectedJobId } from '@/lib/jobPreselect';
import type { JobRef, ResumeDocument } from '@/lib/resumeSchema';
import {
  ADVICE_TEXT_CHARS,
  JOB_NOT_FOUND_MESSAGE,
  KEYWORD_INPUT_CHARS,
  MAX_FLAT_TEXT_CHARS,
  RATE_LIMIT_MESSAGE,
} from '@/lib/score/constants';
import { ADVICE_TOKENS_ESTIMATE, KEYWORD_TOKENS_ESTIMATE } from '@/lib/score/costs';
import { filterByDescription } from '@/lib/score/keywordMatch';
import {
  buildKeywordKey,
  formatDroppedKeywordsNote,
  panelLines,
  scoreResume,
} from '@/lib/score/rubric';
import type {
  AdviceEntry,
  Basics,
  BulletInfo,
  KeywordTerm,
  ResumeAdvice,
  ScoreDisplayState,
  TextUnit,
} from '@/lib/score/types';
import { resumeToUnits, textToUnits, unitsToPromptText } from '@/lib/score/units';
import { useSubmitGuard } from '@/lib/useSubmitGuard';

interface ResumeListItem {
  _id: string;
  versionName?: string;
  parentResumeId?: string | null;
  job?: { _id: string; company?: string; role?: string } | null;
  updatedAt?: string;
  createdAt?: string;
}

type ResumeSourceMode = 'saved' | 'paste' | 'upload';
type JobSourceMode = 'saved' | 'paste';

interface KwRequestState {
  loading: boolean;
  error: string | null;
  canRetry: boolean;
}

const DEFAULT_KW_STATE: KwRequestState = {
  loading: false,
  error: null,
  canRetry: true,
};

type NormalizedResumeInput =
  | { status: 'empty' }
  | { status: 'loading'; message?: string }
  | { status: 'error'; message: string }
  | {
      status: 'ready';
      resumeSourceKey: string;
      mode: 'resume' | 'flat';
      isLatex: boolean;
      units: TextUnit[] | null;
      bullets?: BulletInfo[];
      basics?: Basics;
      flatTruncated: boolean;
    };

const RESUME_TABS: ReadonlyArray<{ id: ResumeSourceMode; label: string; icon: LucideIcon }> = [
  { id: 'paste', label: 'Paste resume text', icon: ClipboardPaste },
  { id: 'saved', label: 'Saved resume', icon: FileText },
  { id: 'upload', label: 'Upload PDF or DOCX', icon: UploadCloud },
];

function formatJobOption(job: JobRef): string {
  const role = job.role?.trim() || 'Untitled role';
  const company = job.company?.trim();
  return company ? `${role} at ${company}` : role;
}

function formatResumeOption(item: ResumeListItem): string {
  const name = item.versionName?.trim() || 'Untitled resume';
  const role = item.job?.role?.trim();
  const company = item.job?.company?.trim();
  if (role && company) return `${name} (${role} at ${company})`;
  if (role) return `${name} (${role})`;
  if (company) return `${name} (${company})`;
  return name;
}

export default function ResumeCheckPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-[#5f6368]">Loading…</div>}>
      <ResumeCheckContent />
    </Suspense>
  );
}

function ResumeCheckContent() {
  const searchParams = useSearchParams();
  const requestedJobId = searchParams.get('jobId');
  const { run: runGuarded } = useSubmitGuard();
  const { user, loading: authLoading } = useAuth();

  // Loaded lists — ONLY jobs and lightweight resume metadata (never master profile).
  const [jobs, setJobs] = useState<JobRef[]>([]);
  const [resumes, setResumes] = useState<ResumeListItem[]>([]);
  const [listsLoaded, setListsLoaded] = useState(false);

  // Job source state (saved job or pasted JD held in page memory only).
  const [jobMode, setJobMode] = useState<JobSourceMode>(requestedJobId ? 'saved' : 'paste');
  const [pickedJobId, setPickedJobId] = useState<string | null>(null);
  const [pastedJd, setPastedJd] = useState('');
  const pastedJdRef = useRef('');
  const pasteReqSeqRef = useRef(0);
  const [pastedKeywords, setPastedKeywords] = useState<{
    jdText: string;
    terms: KeywordTerm[];
  } | null>(null);
  const [kwStateByKey, setKwStateByKey] = useState<Record<string, KwRequestState>>({});

  // Resume source state (saved resume, pasted text, or browser-only file upload;
  // Master Profile is never offered).
  const [resumeMode, setResumeMode] = useState<ResumeSourceMode>('paste');
  const [selectedResumeId, setSelectedResumeId] = useState('');
  const [selectedResumeDoc, setSelectedResumeDoc] = useState<ResumeDocument | null>(null);
  const [resumeLoading, setResumeLoading] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const resumeReqSeqRef = useRef(0);
  const [pastedResumeText, setPastedResumeText] = useState('');

  // Signed-in-only in-browser file upload state (never uploaded to backend).
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedText, setUploadedText] = useState('');
  const [uploadedTruncatedPages, setUploadedTruncatedPages] = useState(false);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadGen, setUploadGen] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const uploadReqSeqRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Immediately wipe any uploaded file state when a user signs out or changes.
  const currentUserId = !authLoading && user ? user.id : null;
  const [lastAuthUserId, setLastAuthUserId] = useState<string | null>(null);
  if (lastAuthUserId !== currentUserId) {
    setLastAuthUserId(currentUserId);
    setUploadedFileName(null);
    setUploadedText('');
    setUploadedTruncatedPages(false);
    setUploadLoading(false);
    setUploadError(null);
    setIsDragging(false);
  }

  useEffect(() => {
    uploadReqSeqRef.current += 1;
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [currentUserId]);

  // Written advice keyed by `${resumeSourceKey}::${jobSourceKey}`.
  const [adviceByKey, setAdviceByKey] = useState<Record<string, AdviceEntry>>({});
  const [adviceJdByKey, setAdviceJdByKey] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([
      apiFetch('/api/jobs'),
      apiFetch('/api/resumes?view=list'),
    ]).then(([jobsRes, resumesRes]) => {
      if (cancelled) return;
      if (jobsRes.status === 'fulfilled' && Array.isArray(jobsRes.value)) {
        setJobs(jobsRes.value as JobRef[]);
      }
      if (resumesRes.status === 'fulfilled' && Array.isArray(resumesRes.value)) {
        setResumes(resumesRes.value as ResumeListItem[]);
      }
      setListsLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedJobId =
    pickedJobId !== null ? pickedJobId : resolvePreselectedJobId(requestedJobId, jobs);
  const selectedJob = useMemo(
    () => (jobMode === 'saved' ? jobs.find((j) => j._id === selectedJobId) ?? null : null),
    [jobMode, jobs, selectedJobId],
  );

  const jobSourceKey =
    jobMode === 'saved' ? (selectedJob ? `saved:${selectedJob._id}` : '') : 'paste';
  const hasJob = jobMode === 'paste' ? true : Boolean(selectedJob);
  const activeJdText = jobMode === 'paste' ? pastedJd : (selectedJob?.jdText ?? '');
  const hasJd = Boolean(activeJdText.trim());

  const rawTerms = useMemo<KeywordTerm[] | null>(() => {
    if (jobMode === 'saved') {
      return Array.isArray(selectedJob?.keywordMeta?.terms)
        ? selectedJob.keywordMeta.terms
        : null;
    }
    if (pastedKeywords && pastedKeywords.jdText === pastedJd) {
      return pastedKeywords.terms;
    }
    return null;
  }, [jobMode, selectedJob, pastedKeywords, pastedJd]);

  const hasKeywordList = rawTerms !== null;

  const filteredKeywords = useMemo(() => {
    if (!rawTerms || !hasJd) return null;
    return filterByDescription(
      rawTerms,
      textToUnits(activeJdText.slice(0, KEYWORD_INPUT_CHARS)),
    );
  }, [rawTerms, hasJd, activeJdText]);

  const kwState = jobSourceKey ? (kwStateByKey[jobSourceKey] ?? DEFAULT_KW_STATE) : DEFAULT_KW_STATE;

  const handlePastedJdChange = (next: string) => {
    pasteReqSeqRef.current += 1;
    pastedJdRef.current = next;
    setPastedJd(next);
    setPastedKeywords(null);
    setKwStateByKey((prev) => ({
      ...prev,
      paste: { loading: false, error: null, canRetry: true },
    }));
  };

  const handleSelectResume = async (nextId: string) => {
    resumeReqSeqRef.current += 1;
    const seq = resumeReqSeqRef.current;
    setSelectedResumeId(nextId);
    setResumeError(null);

    if (!nextId) {
      setSelectedResumeDoc(null);
      setResumeLoading(false);
      return;
    }

    setResumeLoading(true);
    try {
      const full = (await apiFetch(`/api/resumes/${encodeURIComponent(nextId)}`)) as ResumeDocument;
      if (resumeReqSeqRef.current !== seq) return;
      setSelectedResumeDoc(full);
      setResumeLoading(false);
    } catch (err: unknown) {
      if (resumeReqSeqRef.current !== seq) return;
      setSelectedResumeDoc(null);
      setResumeLoading(false);
      setResumeError(
        err instanceof Error && err.message ? err.message : 'Failed to load resume.',
      );
    }
  };

  const handleClearUpload = () => {
    uploadReqSeqRef.current += 1;
    setUploadedFileName(null);
    setUploadedText('');
    setUploadedTruncatedPages(false);
    setUploadLoading(false);
    setUploadError(null);
    setIsDragging(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleUploadFile = async (file: File | undefined) => {
    if (!file || authLoading || !user) return;
    const seq = ++uploadReqSeqRef.current;
    setUploadError(null);
    setUploadedText('');
    setUploadedFileName(null);
    setUploadedTruncatedPages(false);
    setUploadLoading(true);
    try {
      const { text, truncated } = await extractText(file);
      if (uploadReqSeqRef.current !== seq) return;
      setUploadedFileName(file.name);
      setUploadedText(text);
      setUploadedTruncatedPages(truncated);
      setUploadGen((g) => g + 1);
      setUploadLoading(false);
    } catch (err: unknown) {
      if (uploadReqSeqRef.current !== seq) return;
      setUploadError(
        err instanceof Error && err.message ? err.message : 'Could not read this file.',
      );
      setUploadLoading(false);
    }
  };

  const normalizedResume = useMemo<NormalizedResumeInput>(() => {
    if (resumeMode === 'saved') {
      if (!selectedResumeId) return { status: 'empty' };
      if (resumeLoading) return { status: 'loading' };
      if (resumeError) return { status: 'error', message: resumeError };
      if (!selectedResumeDoc || selectedResumeDoc._id !== selectedResumeId) {
        return { status: 'loading' };
      }
      const isLatex = selectedResumeDoc.mode === 'latex';
      const unitData = resumeToUnits(selectedResumeDoc);
      return {
        status: 'ready',
        resumeSourceKey: `saved:${selectedResumeDoc._id}`,
        mode: 'resume',
        isLatex,
        units: unitData ? unitData.units : null,
        bullets: unitData?.bullets,
        basics: unitData?.basics,
        flatTruncated: false,
      };
    }

    if (resumeMode === 'upload') {
      if (authLoading || !user) return { status: 'empty' };
      if (uploadLoading) return { status: 'loading', message: 'Reading file…' };
      if (!uploadedText.trim()) return { status: 'empty' };
      const flatTruncated = uploadedText.length > MAX_FLAT_TEXT_CHARS;
      const checkedText = flatTruncated
        ? uploadedText.slice(0, MAX_FLAT_TEXT_CHARS)
        : uploadedText;
      return {
        status: 'ready',
        resumeSourceKey: `upload:${uploadGen}`,
        mode: 'flat',
        isLatex: false,
        units: textToUnits(checkedText),
        flatTruncated,
      };
    }

    if (!pastedResumeText.trim()) return { status: 'empty' };
    const flatTruncated = pastedResumeText.length > MAX_FLAT_TEXT_CHARS;
    const checkedText = flatTruncated
      ? pastedResumeText.slice(0, MAX_FLAT_TEXT_CHARS)
      : pastedResumeText;
    return {
      status: 'ready',
      resumeSourceKey: 'paste',
      mode: 'flat',
      isLatex: false,
      units: textToUnits(checkedText),
      flatTruncated,
    };
  }, [
    resumeMode,
    selectedResumeId,
    resumeLoading,
    resumeError,
    selectedResumeDoc,
    authLoading,
    user,
    uploadLoading,
    uploadedText,
    uploadGen,
    pastedResumeText,
  ]);

  const handleGetKeywords = async (opts?: { refresh?: boolean }) => {
      if (!jobSourceKey || !hasJd) return;

      if (jobMode === 'saved') {
        const targetJob = selectedJob;
        if (!targetJob) return;
        const targetJobId = targetJob._id;
        const key = `saved:${targetJobId}`;

        await runGuarded(async () => {
          setKwStateByKey((prev) => ({
            ...prev,
            [key]: { loading: true, error: null, canRetry: true },
          }));

          try {
            // Strict XOR: send ONLY jobId (and optional refresh).
            const payload = opts?.refresh
              ? { jobId: targetJobId, refresh: true }
              : { jobId: targetJobId };
            const data = (await apiJson('/api/ai/job-keywords', 'POST', payload)) as {
              keywordMeta?: { terms?: KeywordTerm[] } | null;
            };
            const nextMeta =
              data?.keywordMeta && Array.isArray(data.keywordMeta.terms)
                ? { terms: data.keywordMeta.terms }
                : null;
            setJobs((prev) =>
              prev.map((j) => (j._id === targetJobId ? { ...j, keywordMeta: nextMeta } : j)),
            );
            setKwStateByKey((prev) => ({
              ...prev,
              [key]: { loading: false, error: null, canRetry: true },
            }));
          } catch (err: unknown) {
            if (
              err instanceof ApiError &&
              err.status === 429 &&
              err.body &&
              typeof err.body === 'object' &&
              err.body.code === 'QUOTA_EXCEEDED'
            ) {
              setKwStateByKey((prev) => ({
                ...prev,
                [key]: { loading: false, error: null, canRetry: true },
              }));
              return;
            }
            if (err instanceof ApiError && err.status === 404) {
              setKwStateByKey((prev) => ({
                ...prev,
                [key]: { loading: false, error: JOB_NOT_FOUND_MESSAGE, canRetry: false },
              }));
              return;
            }
            if (err instanceof ApiError && err.status === 429) {
              setKwStateByKey((prev) => ({
                ...prev,
                [key]: { loading: false, error: RATE_LIMIT_MESSAGE, canRetry: true },
              }));
              return;
            }
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'Failed to get job keywords.';
            setKwStateByKey((prev) => ({
              ...prev,
              [key]: { loading: false, error: message, canRetry: true },
            }));
          }
        }, `kw:${key}`);
        return;
      }

      // Pasted JD branch: snapshot text & sequence to ignore stale responses.
      const jdSnapshot = pastedJd;
      const reqSeq = pasteReqSeqRef.current;

      await runGuarded(async () => {
        setKwStateByKey((prev) => ({
          ...prev,
          paste: { loading: true, error: null, canRetry: true },
        }));

        try {
          // Strict XOR: send ONLY jdText, sliced to 20,000 chars so long pastes never 400.
          const data = (await apiJson('/api/ai/job-keywords', 'POST', {
            jdText: jdSnapshot.slice(0, MAX_FLAT_TEXT_CHARS),
          })) as { keywordMeta?: { terms?: KeywordTerm[] } | null };

          if (pastedJdRef.current !== jdSnapshot || pasteReqSeqRef.current !== reqSeq) {
            return;
          }

          setPastedKeywords(
            data?.keywordMeta && Array.isArray(data.keywordMeta.terms)
              ? { jdText: jdSnapshot, terms: data.keywordMeta.terms }
              : null,
          );
          setKwStateByKey((prev) => ({
            ...prev,
            paste: { loading: false, error: null, canRetry: true },
          }));
        } catch (err: unknown) {
          if (pastedJdRef.current !== jdSnapshot || pasteReqSeqRef.current !== reqSeq) {
            return;
          }

          if (
            err instanceof ApiError &&
            err.status === 429 &&
            err.body &&
            typeof err.body === 'object' &&
            err.body.code === 'QUOTA_EXCEEDED'
          ) {
            setKwStateByKey((prev) => ({
              ...prev,
              paste: { loading: false, error: null, canRetry: true },
            }));
            return;
          }
          if (err instanceof ApiError && err.status === 404) {
            setKwStateByKey((prev) => ({
              ...prev,
              paste: { loading: false, error: JOB_NOT_FOUND_MESSAGE, canRetry: false },
            }));
            return;
          }
          if (err instanceof ApiError && err.status === 429) {
            setKwStateByKey((prev) => ({
              ...prev,
              paste: { loading: false, error: RATE_LIMIT_MESSAGE, canRetry: true },
            }));
            return;
          }
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Failed to get job keywords.';
          setKwStateByKey((prev) => ({
            ...prev,
            paste: { loading: false, error: message, canRetry: true },
          }));
        }
      }, `kw:paste:${reqSeq}`);
  };

  // Scoring & advice derivations for ready resume
  const scoreResult = useMemo(() => {
    if (normalizedResume.status !== 'ready') return null;
    return scoreResume({
      units: normalizedResume.units,
      bullets: normalizedResume.bullets,
      basics: normalizedResume.basics,
      keywords: filteredKeywords,
      mode: normalizedResume.mode,
      hasJob,
      hasJd,
    });
  }, [normalizedResume, filteredKeywords, hasJob, hasJd]);

  const promptInfo = useMemo(() => {
    if (normalizedResume.status !== 'ready' || !normalizedResume.units) {
      return { text: '', truncated: false };
    }
    return unitsToPromptText(normalizedResume.units, ADVICE_TEXT_CHARS);
  }, [normalizedResume]);

  const currentKeywordKey = useMemo(
    () => buildKeywordKey(filteredKeywords?.terms),
    [filteredKeywords],
  );

  const displayState = useMemo<ScoreDisplayState | null>(() => {
    if (normalizedResume.status !== 'ready' || !scoreResult) return null;
    return {
      isLatex: normalizedResume.isLatex,
      hasJob,
      hasJd,
      loading: kwState.loading,
      error: kwState.error,
      canRetry: kwState.canRetry,
      hasKeywordList,
      result: scoreResult,
      mode: normalizedResume.mode,
      surface: 'resume-check',
      jobSource: jobMode,
      tokenEstimate: KEYWORD_TOKENS_ESTIMATE,
    };
  }, [normalizedResume, scoreResult, hasJob, hasJd, kwState, hasKeywordList, jobMode]);

  // Empty-resume keyword status lines (allows fetching keywords BEFORE pasting resume text
  // without ever showing "0 · keywords only" or the permanent footnote).
  const emptyJobLines = useMemo(() => {
    if (normalizedResume.status !== 'empty' || !hasJob || !hasJd) return null;
    const placeholderResult = scoreResume({
      units: [],
      keywords: filteredKeywords,
      mode: 'flat',
      hasJob,
      hasJd,
    });
    return panelLines({
      isLatex: false,
      hasJob,
      hasJd,
      loading: kwState.loading,
      error: kwState.error,
      canRetry: kwState.canRetry,
      hasKeywordList,
      result: placeholderResult,
      mode: 'flat',
      surface: 'resume-check',
      jobSource: jobMode,
      tokenEstimate: KEYWORD_TOKENS_ESTIMATE,
    });
  }, [normalizedResume.status, hasJob, hasJd, filteredKeywords, kwState, hasKeywordList, jobMode]);

  const emptyDroppedNote =
    emptyJobLines && (emptyJobLines.row === 7 || emptyJobLines.row === 8)
      ? formatDroppedKeywordsNote(filteredKeywords?.dropped)
      : null;

  const adviceKey =
    normalizedResume.status === 'ready' && jobSourceKey
      ? `${normalizedResume.resumeSourceKey}::${jobSourceKey}`
      : '';
  const currentAdvice = adviceKey ? (adviceByKey[adviceKey] ?? null) : null;
  const extraAdviceStale = Boolean(
    (currentAdvice?.status === 'done' || currentAdvice?.status === 'error') &&
      currentAdvice.result &&
      adviceKey &&
      adviceJdByKey[adviceKey] !== undefined &&
      adviceJdByKey[adviceKey] !== activeJdText,
  );

  const handleGetAdvice = async () => {
    if (
      normalizedResume.status !== 'ready' ||
      normalizedResume.isLatex ||
      !hasJob ||
      !hasJd ||
      !adviceKey ||
      !promptInfo.text.trim()
    ) {
      return;
    }

    const snapKey = adviceKey;
    const snapPrompt = promptInfo.text;
    const snapTruncated = promptInfo.truncated;
    const snapKeywordKey = currentKeywordKey;
    const snapJd = activeJdText;
    const snapJobMode = jobMode;
    const snapJobId = selectedJob?._id;
    const kwMeasured = Boolean(scoreResult?.parts.keywords.measured);
    const snapFound =
      kwMeasured && scoreResult?.parts.keywords.measured
        ? scoreResult.parts.keywords.detail.found.map((t) => t.term)
        : undefined;
    const snapMissing =
      kwMeasured && scoreResult?.parts.keywords.measured
        ? scoreResult.parts.keywords.detail.missing.map((t) => t.term)
        : undefined;

    await runGuarded(async () => {
      setAdviceByKey((prev) => {
        const existing = prev[snapKey];
        return {
          ...prev,
          [snapKey]: {
            ...(existing ?? { promptText: snapPrompt, keywordKey: snapKeywordKey }),
            promptTruncated: existing?.result ? existing.promptTruncated : undefined,
            status: 'loading',
            error: undefined,
          },
        };
      });

      try {
        // Strict XOR: send ONLY jobId (saved mode) OR jdText (paste mode).
        const payload: Record<string, unknown> = {
          source: { type: 'text', text: snapPrompt },
        };
        if (snapJobMode === 'saved' && snapJobId) {
          payload.jobId = snapJobId;
        } else {
          payload.jdText = snapJd.slice(0, MAX_FLAT_TEXT_CHARS);
        }
        if (snapFound) payload.foundKeywords = snapFound;
        if (snapMissing) payload.missingKeywords = snapMissing;

        const advice = (await apiJson('/api/resumes/feedback', 'POST', payload)) as ResumeAdvice;
        setAdviceJdByKey((prev) => ({ ...prev, [snapKey]: snapJd }));
        setAdviceByKey((prev) => ({
          ...prev,
          [snapKey]: {
            status: 'done',
            result: advice,
            promptText: snapPrompt,
            promptTruncated: snapTruncated,
            keywordKey: snapKeywordKey,
          },
        }));
      } catch (err: unknown) {
        if (
          err instanceof ApiError &&
          err.status === 429 &&
          err.body &&
          typeof err.body === 'object' &&
          err.body.code === 'QUOTA_EXCEEDED'
        ) {
          setAdviceByKey((prev) => {
            const existing = prev[snapKey];
            if (existing?.result) {
              return {
                ...prev,
                [snapKey]: {
                  ...existing,
                  status: 'done',
                  error: undefined,
                },
              };
            }
            return {
              ...prev,
              [snapKey]: {
                status: 'idle',
                promptText: snapPrompt,
                keywordKey: snapKeywordKey,
                error: undefined,
              },
            };
          });
          return;
        }

        let message = 'Failed to get written advice.';
        if (err instanceof ApiError) {
          if (err.status === 404) {
            message = JOB_NOT_FOUND_MESSAGE;
          } else if (err.status === 429) {
            message = RATE_LIMIT_MESSAGE;
          } else if (err.message) {
            message = err.message;
          }
        } else if (err instanceof Error && err.message) {
          message = err.message;
        }

        setAdviceByKey((prev) => {
          const existing = prev[snapKey];
          return {
            ...prev,
            [snapKey]: {
              ...(existing ?? { promptText: snapPrompt, keywordKey: snapKeywordKey }),
              promptTruncated: existing?.result ? existing.promptTruncated : undefined,
              status: 'error',
              error: message,
            },
          };
        });
      }
    }, `advice:${snapKey}`);
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:px-6 md:py-8 space-y-6">
      {/* ------------------------------------------------ Page header */}
      <header className="space-y-1.5">
        <h1 className="flex items-center gap-2.5 text-3xl font-bold tracking-tight text-[#202124]">
          <Gauge className="h-7 w-7 text-[#1a73e8]" />
          Resume check
        </h1>
        <p className="text-sm text-[#5f6368]">
          Score your resume against a job description and see what&apos;s missing.
        </p>
      </header>

      {/* ------------------------------------------------ Two-column intake */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Job source panel */}
        <section className="rounded-2xl border border-[#dadce0] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#202124]">Job description</h2>
            <div className="flex w-fit rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-0.5">
              <button
                type="button"
                onClick={() => setJobMode('paste')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  jobMode === 'paste'
                    ? 'bg-[#1a73e8] text-white shadow-sm'
                    : 'text-[#5f6368] hover:text-[#202124]'
                }`}
              >
                <ClipboardPaste className="h-3.5 w-3.5 shrink-0" />
                Paste a job description
              </button>
              <button
                type="button"
                onClick={() => setJobMode('saved')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  jobMode === 'saved'
                    ? 'bg-[#1a73e8] text-white shadow-sm'
                    : 'text-[#5f6368] hover:text-[#202124]'
                }`}
              >
                <Briefcase className="h-3.5 w-3.5 shrink-0" />
                Saved job{jobs.length > 0 ? ` (${jobs.length})` : ''}
              </button>
            </div>
          </div>

          {jobMode === 'paste' ? (
            <div className="space-y-1.5">
              <label htmlFor="rc-paste-jd" className="sr-only">
                Paste a job description
              </label>
              <textarea
                id="rc-paste-jd"
                value={pastedJd}
                onChange={(e) => handlePastedJdChange(e.target.value)}
                rows={7}
                placeholder="Paste the job description here…"
                className="w-full rounded-xl border border-[#dadce0] bg-[#f8f9fa] px-3.5 py-2.5 text-sm text-[#202124] outline-none focus:bg-white focus:ring-2 focus:ring-[#1a73e8]/30 resize-y"
              />
            </div>
          ) : (
            <div className="space-y-2">
              <label htmlFor="rc-saved-job" className="block text-xs font-medium text-[#5f6368]">
                Saved job application
              </label>
              <select
                id="rc-saved-job"
                value={selectedJobId}
                onChange={(e) => setPickedJobId(e.target.value)}
                className="w-full rounded-xl border border-[#dadce0] bg-[#f8f9fa] px-3 py-2.5 text-sm text-[#202124] outline-none focus:bg-white focus:ring-2 focus:ring-[#1a73e8]/30"
              >
                <option value="">-- Choose a job --</option>
                {jobs.map((job) => (
                  <option key={job._id} value={job._id}>
                    {formatJobOption(job)}
                  </option>
                ))}
              </select>
              {listsLoaded && jobs.length === 0 && (
                <p className="text-xs text-[#5f6368]">
                  No saved jobs yet.{' '}
                  <Link href="/dashboard" className="text-[#1a73e8] hover:underline">
                    Add one in the Job Tracker
                  </Link>
                  , or paste a job description.
                </p>
              )}
              {selectedJob && !selectedJob.jdText?.trim() && (
                <p className="text-xs text-[#5f6368]">
                  This saved job has no description yet.{' '}
                  <Link href="/dashboard" className="text-[#1a73e8] hover:underline">
                    Add it in the Job Tracker
                  </Link>
                  .
                </p>
              )}
            </div>
          )}
        </section>

        {/* Resume source panel */}
        <section className="rounded-2xl border border-[#dadce0] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#202124]">Resume</h2>
            <div className="flex flex-wrap w-fit rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-0.5">
              {RESUME_TABS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setResumeMode(id)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    resumeMode === id
                      ? 'bg-[#1a73e8] text-white shadow-sm'
                      : 'text-[#5f6368] hover:text-[#202124]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {resumeMode === 'paste' ? (
            <div className="space-y-1.5">
              <label htmlFor="rc-paste-resume" className="sr-only">
                Paste resume text
              </label>
              <textarea
                id="rc-paste-resume"
                value={pastedResumeText}
                onChange={(e) => setPastedResumeText(e.target.value)}
                rows={7}
                placeholder="Paste your resume text here…"
                className="w-full rounded-xl border border-[#dadce0] bg-[#f8f9fa] px-3.5 py-2.5 text-sm text-[#202124] outline-none focus:bg-white focus:ring-2 focus:ring-[#1a73e8]/30 resize-y"
              />
            </div>
          ) : resumeMode === 'saved' ? (
            <div className="space-y-2">
              <label htmlFor="rc-saved-resume" className="block text-xs font-medium text-[#5f6368]">
                Saved resume version
              </label>
              <select
                id="rc-saved-resume"
                value={selectedResumeId}
                onChange={(e) => handleSelectResume(e.target.value)}
                className="w-full rounded-xl border border-[#dadce0] bg-[#f8f9fa] px-3 py-2.5 text-sm text-[#202124] outline-none focus:bg-white focus:ring-2 focus:ring-[#1a73e8]/30"
              >
                <option value="">-- Choose a resume --</option>
                {resumes.map((item) => (
                  <option key={item._id} value={item._id}>
                    {formatResumeOption(item)}
                  </option>
                ))}
              </select>
              {listsLoaded && resumes.length === 0 && (
                <p className="text-xs text-[#5f6368]">
                  No saved resumes yet.{' '}
                  <Link href="/resumes" className="text-[#1a73e8] hover:underline">
                    Create one in Resumes
                  </Link>
                  , or paste your resume text.
                </p>
              )}
            </div>
          ) : authLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-[#dadce0] bg-[#f8f9fa] px-4 py-10 text-sm text-[#5f6368]">
              <Loader2 className="h-4 w-4 animate-spin text-[#1a73e8]" />
              Checking sign-in status…
            </div>
          ) : !user ? (
            <div className="rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-5 space-y-3.5">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#dadce0] bg-white text-[#5f6368]">
                  <Lock className="h-4 w-4" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-[#202124]">
                    Sign in to upload a file, or paste your resume text.
                  </p>
                  <p className="text-xs text-[#5f6368]">
                    Uploaded files are read directly in your browser and never sent to the server.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 pl-12">
                <Link
                  href="/login"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1a73e8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#174ea6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a73e8]/40"
                >
                  <LogIn className="h-3.5 w-3.5 shrink-0" />
                  Sign in
                </Link>
                <button
                  type="button"
                  onClick={() => setResumeMode('paste')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#dadce0] bg-white px-3.5 py-2 text-xs font-medium text-[#202124] transition hover:bg-[#f1f3f4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a73e8]/40"
                >
                  <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-[#5f6368]" />
                  Paste resume text
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <input
                ref={fileInputRef}
                id="rc-upload-resume"
                type="file"
                accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleUploadFile(file);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!isDragging) setIsDragging(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setIsDragging(false);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  void handleUploadFile(file);
                }}
                className={`group flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed px-4 py-6 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a73e8]/40 ${
                  isDragging
                    ? 'border-[#1a73e8] bg-blue-50/50'
                    : 'border-[#dadce0] bg-[#f8f9fa] hover:border-[#1a73e8] hover:bg-blue-50/30'
                }`}
              >
                {uploadLoading ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin text-[#1a73e8]" />
                    <span className="text-sm font-medium text-[#202124]">
                      Extracting text in your browser…
                    </span>
                    <span className="text-xs text-[#5f6368]">
                      Select another file to replace
                    </span>
                  </>
                ) : (
                  <>
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-full border transition ${
                        isDragging
                          ? 'border-[#1a73e8]/30 bg-white text-[#1a73e8]'
                          : 'border-[#dadce0] bg-white text-[#5f6368] group-hover:border-[#1a73e8]/30 group-hover:text-[#1a73e8]'
                      }`}
                    >
                      <UploadCloud className="h-5 w-5" />
                    </div>
                    <span className="text-sm font-medium text-[#202124]">
                      {uploadedFileName
                        ? 'Replace with another PDF or DOCX'
                        : 'Choose a PDF or DOCX file'}
                    </span>
                    <span className="text-xs text-[#5f6368]">
                      or drag and drop · up to 2 MB · first 10 pages for PDF
                    </span>
                  </>
                )}
              </button>

              <p className="flex items-center gap-1.5 text-xs text-[#5f6368]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[#1e8e3e]" />
                Read in your browser — your file is never uploaded to the server.
              </p>

              {uploadedFileName && !uploadLoading && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-[#ceead6] bg-[#e6f4ea]/40 px-3.5 py-2.5">
                  <div className="flex min-w-0 items-center gap-2 text-xs text-[#202124]">
                    <FileText className="h-4 w-4 shrink-0 text-[#1e8e3e]" />
                    <span className="truncate font-medium" title={uploadedFileName}>
                      {uploadedFileName}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearUpload}
                    aria-label="Clear uploaded file"
                    className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-[#5f6368] transition hover:bg-white hover:text-[#202124] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a73e8]/40"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Clear</span>
                  </button>
                </div>
              )}

              {uploadedTruncatedPages && !uploadLoading && (
                <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
                  Only the first 10 pages were read.
                </p>
              )}

              {uploadError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[#f5c6c2] bg-[#fce8e6] p-3 text-xs text-[#a50e0e]"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d93025]" />
                  <p className="leading-relaxed">{uploadError}</p>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* ------------------------------------------------ Diagnostic results */}
      <section className="rounded-2xl border border-[#dadce0] bg-white p-5">
        {normalizedResume.status === 'empty' && (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-[#dadce0] bg-[#f8f9fa] p-4 text-sm text-[#202124]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#5f6368]" />
              <p className="leading-relaxed">
                Select a resume or paste resume text above to see your score.
              </p>
            </div>

            {hasJob && hasJd && activeJdText.length > KEYWORD_INPUT_CHARS && (
              <p className="rounded-lg border border-[#dadce0] bg-[#f8f9fa] px-3 py-2 text-xs text-[#5f6368]">
                Only the first 8,000 characters of the job description were used.
              </p>
            )}

            {emptyJobLines &&
              (emptyJobLines.row === 4 ||
                emptyJobLines.row === 5 ||
                emptyJobLines.row === 6 ||
                emptyJobLines.row === 7) && (
                <div
                  role={emptyJobLines.row === 5 ? 'alert' : undefined}
                  className={`rounded-xl border p-4 space-y-3 ${
                    emptyJobLines.row === 5
                      ? 'border-[#f5c6c2] bg-[#fce8e6] text-[#a50e0e]'
                      : 'border-[#dadce0] bg-[#f8f9fa] text-[#202124]'
                  }`}
                >
                  <div className="flex items-start gap-2.5 text-sm">
                    {emptyJobLines.row === 4 ? (
                      <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[#1a73e8]" />
                    ) : emptyJobLines.row === 5 ? (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d93025]" />
                    ) : (
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#5f6368]" />
                    )}
                    <p className="leading-relaxed">{emptyJobLines.status}</p>
                  </div>

                  {emptyJobLines.row === 7 && emptyDroppedNote && (
                    <p className="text-xs text-[#5f6368]">{emptyDroppedNote}</p>
                  )}

                  {emptyJobLines.action && (
                    <div className="space-y-2">
                      <button
                        type="button"
                        disabled={emptyJobLines.action.disabled}
                        onClick={() =>
                          handleGetKeywords({
                            refresh: emptyJobLines.action!.kind === 'retry',
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1a73e8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#174ea6] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {emptyJobLines.row === 4 ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        )}
                        {emptyJobLines.action.label}
                      </button>
                      <AiPrivacyNote />
                    </div>
                  )}
                </div>
              )}

            {emptyJobLines && emptyJobLines.row === 8 && (
              <div className="space-y-1">
                <p className="text-xs text-[#1e8e3e]">
                  Job keywords are ready. Add your resume above to calculate your score.
                </p>
                {emptyDroppedNote && (
                  <p className="text-xs text-[#5f6368]">{emptyDroppedNote}</p>
                )}
              </div>
            )}
          </div>
        )}

        {normalizedResume.status === 'loading' && (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-[#5f6368]">
            <Loader2 className="h-4 w-4 animate-spin text-[#1a73e8]" />
            {normalizedResume.message ?? 'Loading resume…'}
          </div>
        )}

        {normalizedResume.status === 'error' && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-[#f5c6c2] bg-[#fce8e6] p-4 text-sm text-[#a50e0e]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d93025]" />
            <p>{normalizedResume.message}</p>
          </div>
        )}

        {normalizedResume.status === 'ready' && displayState && (
          <ScorePanel
            displayState={displayState}
            jdLength={activeJdText.length}
            flatTextTruncated={normalizedResume.flatTruncated}
            promptText={promptInfo.text}
            promptTruncated={promptInfo.truncated}
            onFetchKeywords={handleGetKeywords}
            advice={currentAdvice}
            currentKeywordKey={currentKeywordKey}
            extraAdviceStale={extraAdviceStale}
            onFetchAdvice={handleGetAdvice}
            adviceTokenEstimate={ADVICE_TOKENS_ESTIMATE}
          />
        )}
      </section>
    </div>
  );
}
