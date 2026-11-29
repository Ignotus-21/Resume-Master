export type UnitKind = 'bullet' | 'skill' | 'text';

export interface TextUnit {
  section: string;
  kind: UnitKind;
  text: string;
}

export interface MatchWord {
  raw: string;
  lower: string;
}

export interface KeywordTerm {
  term: string;
  aliases?: string[];
  priority: 'must' | 'nice';
}

export type BulletFault = 'weak-opener' | 'too-long' | 'too-short';

export interface BulletInfo {
  section: 'experience' | 'projects';
  entry: number; // original index in content[section]
  index: number; // original index in entry.bulletPoints
  text: string;
  faults: BulletFault[];
  hasDigit: boolean;
}

export type BasicKey = 'name' | 'email' | 'phone' | 'education' | 'skills' | 'bullet';

export type Basics = Record<BasicKey, { present: boolean; reason?: 'hidden' | 'missing' }>;

export type PartName = 'keywords' | 'bullets' | 'basics';

export type UnmeasuredReason =
  | 'latex'
  | 'no-job'
  | 'no-description'
  | 'no-keywords'
  | 'few-keywords'
  | 'flat-text';

export type PartResult<D> =
  | { measured: true; ratio: number; detail: D }
  | { measured: false; reason: UnmeasuredReason };

export type KeywordPartResult =
  | { measured: true; ratio: number; detail: KeywordDetail }
  | { measured: false; reason: UnmeasuredReason; dropped?: number };

export interface KeywordDetail {
  found: KeywordTerm[];
  missing: KeywordTerm[];
  skillsOnly: KeywordTerm[]; // matched only in kind === 'skill', excluding canonical c/r/go
  dropped: number;
  mustFound: number;
  mustTotal: number;
}

export interface BulletDetail {
  n: number;
  clean: number;
  withDigit: number;
  faulty: BulletInfo[];
  tooFewBullets: boolean; // n < 6
  figureHint: boolean; // n > 0 && withDigit * 3 < n
}

export interface ScoreResult {
  available: boolean; // false in LaTeX mode
  score: number | null; // null unless available && parts.keywords.measured
  basis: PartName[]; // ['keywords', 'bullets', 'basics'] | ['keywords'] | []
  parts: {
    keywords: KeywordPartResult;
    bullets: PartResult<BulletDetail>;
    basics: PartResult<Basics>;
  };
}

export interface ResumeAdvice {
  fitSummary: string;
  strengths: string[];
  gaps: string[];
  improvements: string[];
}

export interface AdviceEntry {
  status: 'idle' | 'loading' | 'done' | 'error';
  result?: ResumeAdvice;
  error?: string;
  promptText: string;
  keywordKey: string;
  promptTruncated?: boolean;
}

export interface ScoreDisplayState {
  isLatex: boolean;
  hasJob: boolean;
  hasJd: boolean;
  loading: boolean;
  error: string | null;
  canRetry?: boolean; // default true; false on 404 so Row 5 omits retry action
  hasKeywordList: boolean;
  result: ScoreResult;
  mode: 'resume' | 'flat';
  surface?: 'workspace' | 'resume-check';
  jobSource?: 'saved' | 'paste';
  tokenEstimate?: number;
}

export interface PanelAction {
  kind: 'fetch' | 'retry';
  label: string;
  disabled: boolean;
}

export interface PanelLines {
  row: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  status: string;
  note: string | null;
  action: PanelAction | null;
  footnote: string | null;
  showStructuredBreakdown: boolean;
}

export interface ContentUnitsResult {
  units: TextUnit[];
  bullets: BulletInfo[];
  basics: Basics;
}

export interface FilteredKeywords {
  terms: KeywordTerm[];
  dropped?: number;
}

export interface ScoreResumeInput {
  units: TextUnit[] | null;
  bullets?: BulletInfo[];
  basics?: Basics;
  keywords: FilteredKeywords | null;
  mode: 'resume' | 'flat';
  hasJob?: boolean;
  hasJd?: boolean;
}
