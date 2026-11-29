'use client';
import { useState, useEffect, useRef, useCallback } from 'react';
import { apiFetch, apiJson, ApiError } from '@/lib/api';
import { useToast } from '@/components/ui/Toast';
import { createAutosaver, type Autosaver, type AutosaveState } from '@/lib/autosave';
import { useSubmitGuard } from '@/lib/useSubmitGuard';
import { createLatestOnlyRunner, type LatestOnlyRunner } from '@/lib/latestOnly';
import type { ResumeDocument, ResumeContent, DesignTokens, TemplateId, CompileError, JobRef } from '@/lib/resumeSchema';
import { DEFAULT_DESIGN } from '@/lib/resumeSchema';
import type { AdviceEntry, KeywordTerm, ResumeAdvice } from '@/lib/score/types';
import { JOB_NOT_FOUND_MESSAGE, RATE_LIMIT_MESSAGE } from '@/lib/score/constants';

// All data/API state for the resume workspace: list + job fetching,
// generation, the compile pipeline (debounced, one request at a time,
// cache-friendly), saving (autosave with retry), eject/revert, duplication
// and feedback. Pure UI state stays in the components.

const AUTO_COMPILE_KEY = 'rm.autoCompile';
const COMPILE_DEBOUNCE_MS = 800;
// Deliberately a separate debounce from COMPILE_DEBOUNCE_MS: how often the
// preview refreshes and how often work is persisted are unrelated concerns.
const AUTOSAVE_DEBOUNCE_MS = 1500;

export function useWorkspace(preSelectedJobId: string | null) {
  const { showToast } = useToast();
  const { run: runGuarded, isBusy: isGuardBusy } = useSubmitGuard();

  const [resumes, setResumes] = useState<ResumeDocument[]>([]);
  const [jobs, setJobs] = useState<JobRef[]>([]);
  const [selectedJobId, setSelectedJobId] = useState(preSelectedJobId || '');
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [kwErrorByJob, setKwErrorByJob] = useState<Record<string, { message: string; canRetry: boolean }>>({});
  const [adviceByResume, setAdviceByResume] = useState<Record<string, AdviceEntry>>({});

  // The open document (editable working copy).
  const [doc, setDoc] = useState<ResumeDocument | null>(null);
  // Autosave state drives the top-bar indicator; `dirty` is derived from it.
  const [saveState, setSaveState] = useState<AutosaveState>('saved');
  const dirty = saveState !== 'saved';
  const autosaveRef = useRef<Autosaver | null>(null);
  // The autosaver reads the document through this ref at save time, so a
  // retry after more edits always persists the LATEST state, never a stale
  // snapshot captured when the save was first scheduled.
  const docRef = useRef<ResumeDocument | null>(null);
  useEffect(() => {
    docRef.current = doc;
  });

  // Compile state
  const [pdfData, setPdfData] = useState<string | null>(null);
  const [pages, setPages] = useState<number | null>(null);
  const [tex, setTex] = useState<string>(''); // what the code pane shows
  const [compileErrors, setCompileErrors] = useState<CompileError[]>([]);
  const [compileLog, setCompileLog] = useState<string | null>(null);
  const [isCompiling, setIsCompiling] = useState(false);
  const [autoCompile, setAutoCompileState] = useState(true);
  const autoCompileRef = useRef(true);
  useEffect(() => {
    autoCompileRef.current = autoCompile;
  });



  useEffect(() => {
    setAutoCompileState(localStorage.getItem(AUTO_COMPILE_KEY) !== 'off');
  }, []);

  const setAutoCompile = (on: boolean) => {
    setAutoCompileState(on);
    localStorage.setItem(AUTO_COMPILE_KEY, on ? 'on' : 'off');
  };

  const fetchResumes = useCallback(async (filterJobId = '') => {
    try {
      const url = filterJobId
        ? `/api/resumes?view=list&jobId=${encodeURIComponent(filterJobId)}`
        : '/api/resumes?view=list';
      setResumes(await apiFetch(url));
    } catch (error: any) {
      showToast(error.message || 'Failed to load resumes', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchJobs = useCallback(async () => {
    try {
      setJobs(await apiFetch('/api/jobs'));
    } catch (error: any) {
      showToast(error.message || 'Failed to load jobs', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Master Profile snapshot: the entry screens branch on whether it has any
  // content yet (import onboarding vs. straight to generate).
  const [profile, setProfile] = useState<any>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const refreshProfile = useCallback(async () => {
    try {
      setProfile(await apiFetch('/api/master'));
    } catch {
      // Non-fatal: entry screens just behave as if the profile were empty.
    } finally {
      setProfileLoaded(true);
    }
  }, []);
  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  useEffect(() => {
    fetchResumes(selectedJobId);
    fetchJobs();
  }, [selectedJobId, fetchResumes, fetchJobs]);

  useEffect(() => {
    if (preSelectedJobId) setSelectedJobId(preSelectedJobId);
  }, [preSelectedJobId]);

  // --- selection ------------------------------------------------------------

  const selectResume = useCallback(async (r: ResumeDocument | null) => {
    // Persist any pending edits on the outgoing document before switching —
    // the autosaver still points at it until the new one loads.
    await autosaveRef.current?.flush().catch(() => {});
    setCompileErrors([]);
    setCompileLog(null);
    setPdfData(null);
    setPages(null);
    if (!r) {
      setDoc(null);
      setTex('');
      return;
    }
    try {
      // Single-resume GET returns the derived `latex` and normalizes legacy rows.
      const full: ResumeDocument = await apiFetch(`/api/resumes/${r._id}`);
      if (!full.design) full.design = { ...DEFAULT_DESIGN };
      setDoc(full);
      setTex(full.mode === 'latex' ? (full.latexSource || full.latex || '') : (full.latex || ''));
    } catch (error: any) {
      showToast(error.message || 'Failed to open resume', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- editing --------------------------------------------------------------

  const patchDoc = useCallback((patch: Partial<ResumeDocument>) => {
    setDoc((d) => (d ? { ...d, ...patch } : d));
    autosaveRef.current?.notifyChange();
  }, []);

  const setContent = useCallback((updater: (c: ResumeContent) => ResumeContent) => {
    setDoc((d) => (d ? { ...d, content: updater(d.content || {}) } : d));
    autosaveRef.current?.notifyChange();
  }, []);

  const setDesign = useCallback((patch: Partial<DesignTokens>) => {
    setDoc((d) => (d ? { ...d, design: { ...(d.design || DEFAULT_DESIGN), ...patch } } : d));
    autosaveRef.current?.notifyChange();
  }, []);

  const setTemplateId = useCallback((templateId: TemplateId) => patchDoc({ templateId }), [patchDoc]);
  const setLatexSource = useCallback((latexSource: string) => {
    setDoc((d) => (d ? { ...d, latexSource } : d));
    setTex(latexSource);
    autosaveRef.current?.notifyChange();
  }, []);

  // --- compile --------------------------------------------------------------

  // Bumped whenever the open document's content is replaced from the server.
  const compileEpochRef = useRef(0);

  // One request for one document. The reply is applied only if that document
  // is still the open one, so a compile that outlives a document switch can
  // never paint the previous resume's PDF into the new one's preview.
  const runCompile = useCallback(async (d: ResumeDocument) => {
    const body =
      d.mode === 'latex'
        ? { latexCode: d.latexSource || '' }
        : { content: d.content, design: d.design, templateId: d.templateId };
    if (d.mode === 'latex' && !d.latexSource) return;
    if (d.mode !== 'latex' && !d.content) return;

    // Applied only if this is still the open document AND nothing has
    // replaced its content wholesale since the request was sent (a "Reload
    // latest" keeps the id but discards the content this PDF was built from).
    const epoch = compileEpochRef.current;
    const stillOpen = () => docRef.current?._id === d._id && compileEpochRef.current === epoch;
    try {
      const data = await apiFetch('/api/resumes/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!stillOpen()) return;
      if (data.success) {
        setPdfData(data.pdf);
        setPages(data.pages ?? null);
        if (data.tex) setTex(data.tex);
        setCompileErrors([]);
        setCompileLog(null);
      } else {
        setCompileErrors(data.errors || []);
        setCompileLog(data.log || data.error || 'Unknown compilation error');
      }
    } catch (error: any) {
      if (!stillOpen()) return;
      console.error('Compilation error:', error);
      setCompileLog(error.message || 'Failed to reach the compile server');
    }
  }, []);

  // Always compiles the latest document (read through docRef at send time).
  // One compile request per tab at a time: a change that arrives while a
  // compile is in flight produces ONE follow-up with the latest document when
  // the current request returns, never a backlog (see lib/latestOnly.ts).
  const compileRunnerRef = useRef<LatestOnlyRunner | null>(null);
  const compile = useCallback(() => {
    if (!compileRunnerRef.current) {
      compileRunnerRef.current = createLatestOnlyRunner(async () => {
        const d = docRef.current;
        if (d) await runCompile(d);
      }, setIsCompiling);
    }
    return compileRunnerRef.current.trigger();
  }, [runCompile]);

  // Debounced auto-compile on any change to what the document renders from.
  const compileKey = doc
    ? doc.mode === 'latex'
      ? `latex:${doc._id}:${doc.latexSource}`
      : `ir:${doc._id}:${doc.templateId}:${JSON.stringify(doc.content)}:${JSON.stringify(doc.design)}`
    : null;

  useEffect(() => {
    if (!doc || !autoCompile || compileKey === null) return;
    const timer = setTimeout(() => compile(), COMPILE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compileKey, autoCompile]);

  // --- persistence (autosave) -------------------------------------------------

  // The actual network save. Reads the document from docRef (latest state at
  // call time) and sends baseUpdatedAt so the server can detect that another
  // tab/session wrote this resume since we loaded it (last-write-wins, but
  // surfaced instead of silent).
  const performSave = useCallback(async () => {
    const d = docRef.current;
    if (!d) return;
    const payload: any = { versionName: d.versionName, baseUpdatedAt: d.updatedAt };
    if (d.mode === 'latex') {
      payload.latexSource = d.latexSource;
    } else {
      payload.content = d.content;
      payload.design = d.design;
      payload.templateId = d.templateId;
    }
    // The server rejects a save whose baseUpdatedAt no longer matches the
    // stored doc (someone else saved first) with 409 instead of applying it.
    // The error propagates to the autosaver, which treats a 409 as terminal
    // (see isTerminalError below) and parks at 'conflict'; the workspace then
    // shows a banner with a "Reload latest" action in place of a toast.
    const updated: ResumeDocument = await apiJson(`/api/resumes/${d._id}`, 'PUT', payload);
    // The next save must send THIS updatedAt as its baseUpdatedAt. docRef is
    // only refreshed after React renders, and a follow-up save (an edit made
    // while this request was in flight, flushed as soon as it returns) can run
    // before that render. It would then send the previous timestamp, get a
    // 409 for this tab's own write, and park the editor on a false "changed in
    // another tab" conflict. So the ref is updated here, synchronously.
    if (docRef.current && docRef.current._id === updated._id) {
      docRef.current = { ...docRef.current, updatedAt: updated.updatedAt };
    }
    // Merge only server-authoritative fields. Replacing the whole doc would
    // clobber keystrokes typed while this request was in flight; those edits
    // stay local and the autosaver persists them on its next pass.
    setDoc((cur) => (cur && cur._id === updated._id ? { ...cur, updatedAt: updated.updatedAt } : cur));
    setResumes((prev) =>
      prev.map((r) =>
        r._id === updated._id ? { ...r, versionName: updated.versionName, updatedAt: updated.updatedAt } : r
      )
    );
  }, []);

  // One autosaver per open document.
  const docId = doc?._id || null;
  useEffect(() => {
    if (!docId) {
      setSaveState('saved');
      return;
    }
    const saver = createAutosaver({
      save: performSave,
      debounceMs: AUTOSAVE_DEBOUNCE_MS,
      // A 409 means the server copy changed underneath this tab. Re-sending
      // the same stale save can never succeed, so stop instead of retrying.
      isTerminalError: (err) => err instanceof ApiError && err.status === 409,
      onStateChange: setSaveState,
    });
    autosaveRef.current = saver;
    setSaveState('saved');
    return () => {
      saver.dispose();
      if (autosaveRef.current === saver) autosaveRef.current = null;
    };
  }, [docId, performSave]);

  // The tab must not close silently while edits exist only in this tab's
  // memory — that's the one way autosave can still lose work.
  const saveStateRef = useRef(saveState);
  useEffect(() => {
    saveStateRef.current = saveState;
  });
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (saveStateRef.current !== 'saved') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  // Manual save (top-bar chip, title blur): force the autosaver to persist
  // everything now instead of waiting out the debounce.
  const save = useCallback(async () => {
    const saver = autosaveRef.current;
    if (!saver) return null;
    const ok = await saver.flush();
    if (!ok) {
      // Parked on a conflict: nothing was sent and nothing will be retried.
      // The conflict banner already explains what to do.
      if (saver.getState() !== 'conflict') {
        showToast('Save failed, your changes are kept in this tab and will be retried.', 'error');
      }
      return null;
    }
    return docRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resolve a save conflict: replace this tab's copy with the server's. The
  // unsaved edits in this tab are discarded — the banner says so before the
  // user clicks. The autosaver is only marked clean once the fetch succeeds,
  // so a failed reload leaves the conflict (and the banner) in place.
  const reloadLatest = useCallback(async () => {
    await runGuarded(async () => {
      const d = docRef.current;
      // The editing session this reload belongs to. Each open document has its
      // own autosaver, so a different one means the user left this session
      // (even if they came back to the same resume, which has the same id).
      const session = autosaveRef.current;
      if (!d || !session) return;
      try {
        const full: ResumeDocument = await apiFetch(`/api/resumes/${d._id}`);
        // Switched away meanwhile, or switched away and back: the reply
        // belongs to the old session and must not overwrite the new one's
        // edits or mark them saved.
        if (autosaveRef.current !== session || docRef.current?._id !== full._id) return;
        if (!full.design) full.design = { ...DEFAULT_DESIGN };
        session.markClean();
        // The preview, page count and compile messages were built from the
        // copy being discarded; a compile still in flight is for it too.
        compileEpochRef.current += 1;
        setPdfData(null);
        setPages(null);
        setCompileErrors([]);
        setCompileLog(null);
        // Synchronously, so a compile started below reads the server copy.
        docRef.current = full;
        setDoc(full);
        setTex(full.mode === 'latex' ? (full.latexSource || full.latex || '') : (full.latex || ''));
        setResumes((prev) =>
          prev.map((r) =>
            r._id === full._id ? { ...r, versionName: full.versionName, updatedAt: full.updatedAt } : r
          )
        );
        // With auto-compile on, rebuild the preview now. With it off, the
        // preview stays empty until the user presses Recompile.
        if (autoCompileRef.current) compile();
      } catch (error) {
        showToast(error instanceof Error && error.message ? error.message : 'Failed to reload the latest version', 'error');
      }
    }, 'reload');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runGuarded, compile]);

  const eject = useCallback(async () => {
    if (!doc) return;
    setSaving(true);
    try {
      const updated: ResumeDocument = await apiJson(`/api/resumes/${doc._id}`, 'PUT', {
        // Persist any unsaved structured edits first, then flip the mode —
        // the server freezes the render of exactly this content.
        content: doc.content,
        design: doc.design,
        templateId: doc.templateId,
        mode: 'latex',
      });
      setResumes((prev) => prev.map((r) => (r._id === updated._id ? updated : r)));
      setDoc(updated);
      setTex(updated.latexSource || '');
      // This request already persisted the full document — nothing pending.
      autosaveRef.current?.markClean();
      showToast('Ejected to LaTeX. The visual editor is disabled for this version.', 'info');
    } catch (error: any) {
      showToast(error.message || 'Failed to eject', 'error');
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const revert = useCallback(async () => {
    if (!doc) return;
    setSaving(true);
    try {
      const updated: ResumeDocument = await apiJson(`/api/resumes/${doc._id}`, 'PUT', { mode: 'structured' });
      setResumes((prev) => prev.map((r) => (r._id === updated._id ? updated : r)));
      setDoc(updated);
      setTex(updated.latex || '');
      autosaveRef.current?.markClean();
      showToast('Reverted to the structured version. LaTeX edits were discarded.', 'info');
    } catch (error: any) {
      showToast(error.message || 'Failed to revert', 'error');
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  const duplicate = useCallback(async (id: string) => {
    // Guarded per resume: a double click must not create two copies.
    await runGuarded(async () => {
      try {
        const copy: ResumeDocument = await apiJson(`/api/resumes/${id}/duplicate`, 'POST', {});
        setResumes((prev) => [copy, ...prev]);
        await selectResume(copy);
        showToast('Duplicated. You are now editing the copy.', 'success');
      } catch (error: any) {
        showToast(error.message || 'Failed to duplicate', 'error');
      }
    }, `duplicate:${id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectResume, runGuarded]);

  // Three entry paths, mirroring the backend: a saved job, a pasted JD (the
  // Job record is created server-side, behind the scenes), or neither — an
  // instant untailored base resume from the Master Profile (no AI call).
  const generate = useCallback(async (
    templateId: string,
    source: { jobId?: string; jdText?: string } = {}
  ) => {
    // Guarded: a second call while one is in flight would spend a second
    // Gemini call and create a second resume (and, for a pasted JD, a second
    // job). A skipped call resolves to null, same as a failed one.
    const result = await runGuarded(async () => {
      setGenerating(true);
      try {
        const data: ResumeDocument = await apiJson('/api/resumes/generate', 'POST', {
          ...(source.jobId ? { jobId: source.jobId } : {}),
          ...(source.jdText ? { jdText: source.jdText } : {}),
          templateId,
        });
        setResumes((prev) => [data, ...prev]);
        await selectResume(data);
        if (source.jdText) {
          // The backend created a Job from the pasted JD — pick up its name.
          fetchJobs();
          const job = data.job;
          if (job?.role) showToast(`Added "${job.role}${job.company ? ` at ${job.company}` : ''}" to your job tracker.`, 'success');
        }
        return data;
      } catch (error: any) {
        console.error('Error generating resume:', error);
        showToast(error.message || 'Failed to generate. Ensure Gemini Key is set.', 'error');
        return null;
      } finally {
        setGenerating(false);
      }
    }, 'generate');
    return result ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectResume, fetchJobs, runGuarded]);

  // --- scoring keywords & written advice ------------------------------------

  const isLoadingKeywords = useCallback(
    (jobId: string | undefined) => Boolean(jobId && isGuardBusy(`job-keywords:${jobId}`)),
    [isGuardBusy],
  );

  // Button-only keyword extraction: never marks the resume dirty or triggers
  // autosave/recompile; updates `jobs[]` and `doc.job.keywordMeta` directly.
  const fetchJobKeywords = useCallback(
    async (jobId: string, opts: { refresh?: boolean } = {}) => {
      await runGuarded(async () => {
        setKwErrorByJob((prev) => {
          if (!(jobId in prev)) return prev;
          const next = { ...prev };
          delete next[jobId];
          return next;
        });

        try {
          const payload = opts.refresh ? { jobId, refresh: true } : { jobId };
          const data = (await apiJson('/api/ai/job-keywords', 'POST', payload)) as {
            keywordMeta?: { terms?: KeywordTerm[] } | null;
          };
          const nextMeta =
            data?.keywordMeta && Array.isArray(data.keywordMeta.terms)
              ? { terms: data.keywordMeta.terms }
              : null;

          setJobs((prev) =>
            prev.map((j) => (j._id === jobId ? { ...j, keywordMeta: nextMeta } : j)),
          );
          setDoc((cur) =>
            cur?.job && cur.job._id === jobId
              ? { ...cur, job: { ...cur.job, keywordMeta: nextMeta } }
              : cur,
          );
        } catch (err: unknown) {
          if (
            err instanceof ApiError &&
            err.status === 429 &&
            err.body &&
            typeof err.body === 'object' &&
            err.body.code === 'QUOTA_EXCEEDED'
          ) {
            // apiFetch already opened QuotaModal; leave chip unstuck.
            setKwErrorByJob((prev) => {
              if (!(jobId in prev)) return prev;
              const next = { ...prev };
              delete next[jobId];
              return next;
            });
            return;
          }

          let entry: { message: string; canRetry: boolean };
          if (err instanceof ApiError && err.status === 404) {
            entry = { message: JOB_NOT_FOUND_MESSAGE, canRetry: false };
          } else if (err instanceof ApiError && err.status === 429) {
            entry = { message: RATE_LIMIT_MESSAGE, canRetry: true };
          } else {
            const message =
              err instanceof Error && err.message
                ? err.message
                : 'Failed to get job keywords.';
            entry = { message, canRetry: true };
          }

          setKwErrorByJob((prev) => ({ ...prev, [jobId]: entry }));
        }
      }, `job-keywords:${jobId}`);
    },
    [runGuarded],
  );

  // Written advice: persisted in workspace memory per resumeId so it survives
  // closing and reopening the Score panel, without saving the resume.
  const fetchResumeAdvice = useCallback(
    async (params: {
      resumeId: string;
      jobId?: string;
      promptText: string;
      promptTruncated?: boolean;
      keywordKey: string;
      foundKeywords?: string[];
      missingKeywords?: string[];
    }) => {
      const {
        resumeId,
        jobId,
        promptText,
        promptTruncated = false,
        keywordKey,
        foundKeywords,
        missingKeywords,
      } = params;
      if (!promptText.trim()) return;
      const snapTruncated = Boolean(promptTruncated);

      await runGuarded(async () => {
        setAdviceByResume((prev) => {
          const existing = prev[resumeId];
          return {
            ...prev,
            [resumeId]: {
              ...(existing ?? { promptText, keywordKey }),
              promptTruncated: existing?.result ? existing.promptTruncated : undefined,
              status: 'loading',
              error: undefined,
            },
          };
        });

        try {
          const payload: Record<string, unknown> = {
            source: { type: 'text', text: promptText },
          };
          if (jobId) payload.jobId = jobId;
          if (foundKeywords) payload.foundKeywords = foundKeywords;
          if (missingKeywords) payload.missingKeywords = missingKeywords;

          const advice = (await apiJson('/api/resumes/feedback', 'POST', payload)) as ResumeAdvice;
          setAdviceByResume((prev) => ({
            ...prev,
            [resumeId]: {
              status: 'done',
              result: advice,
              promptText,
              promptTruncated: snapTruncated,
              keywordKey,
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
            setAdviceByResume((prev) => {
              const existing = prev[resumeId];
              if (existing?.result) {
                return {
                  ...prev,
                  [resumeId]: {
                    ...existing,
                    status: 'done',
                    error: undefined,
                  },
                };
              }
              return {
                ...prev,
                [resumeId]: {
                  status: 'idle',
                  promptText,
                  keywordKey,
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

          setAdviceByResume((prev) => {
            const existing = prev[resumeId];
            return {
              ...prev,
              [resumeId]: {
                ...(existing ?? { promptText, keywordKey }),
                promptTruncated: existing?.result ? existing.promptTruncated : undefined,
                status: 'error',
                error: message,
              },
            };
          });
        }
      }, `advice:${resumeId}`);
    },
    [runGuarded],
  );

  const remove = useCallback(async (id: string) => {
    try {
      await apiFetch(`/api/resumes/${id}`, { method: 'DELETE' });
      setResumes((prev) => prev.filter((r) => r._id !== id));
      setAdviceByResume((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (doc?._id === id) await selectResume(null);
      showToast('Resume deleted', 'success');
    } catch (error: any) {
      showToast(error.message || 'Failed to delete resume', 'error');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, selectResume]);

  return {
    resumes, jobs,
    profile, profileLoaded, refreshProfile,
    selectedJobId, setSelectedJobId,
    generating, saving, dirty, saveState,
    doc, selectResume, patchDoc, setContent, setDesign, setTemplateId, setLatexSource,
    pdfData, pages, tex, compileErrors, compileLog, isCompiling,
    autoCompile, setAutoCompile, compile,
    save, reloadLatest, eject, revert, duplicate, generate, remove,
    kwErrorByJob, isLoadingKeywords, fetchJobKeywords,
    adviceByResume, fetchResumeAdvice,
  };
}
