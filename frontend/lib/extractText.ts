import { loadPdfjs, type PdfjsModule } from './pdfjs';

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_PDF_PAGES = 10;
export const EXTRACT_TIMEOUT_MS = 15_000;

export const PDF_MIME = 'application/pdf';
export const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const FILE_TOO_LARGE_ERROR = 'File is over 2 MB';
export const UNSUPPORTED_TYPE_ERROR = 'This file type is not supported';
export const TIMEOUT_ERROR = 'Reading the file took too long.';
export const EMPTY_TEXT_ERROR =
  'No readable text was found. If it is a scanned image, use a text-based export.';
export const READ_FAILED_ERROR =
  'Could not read this file. Make sure it is a valid, unprotected PDF or DOCX.';

export type SupportedFileKind = 'pdf' | 'docx';

export interface FileLike {
  name: string;
  size: number;
  type?: string;
}

export interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
}

export interface PdfMarkedContentLike {
  type: string;
  id?: string;
}

export interface ExtractTextResult {
  text: string;
  truncated: boolean;
}

export type PdfjsLoader = () => Promise<Pick<PdfjsModule, 'getDocument'>>;
export type MammothExtractFn = (input: {
  arrayBuffer: ArrayBuffer;
}) => Promise<{ value: string }>;

export interface ExtractTextOptions {
  timeoutMs?: number;
  loadPdfjs?: PdfjsLoader;
  loadMammoth?: () => Promise<MammothExtractFn>;
}

function getExtension(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

function normaliseMime(type?: string): string {
  return (type ?? '').split(';')[0].trim().toLowerCase();
}

export function detectFileKind(file: FileLike): SupportedFileKind | null {
  const ext = getExtension(file.name);
  if (ext) {
    if (ext === '.pdf') return 'pdf';
    if (ext === '.docx') return 'docx';
    return null;
  }
  const mime = normaliseMime(file.type);
  if (mime === PDF_MIME) return 'pdf';
  if (mime === DOCX_MIME) return 'docx';
  return null;
}

/**
 * Pure file validator used before reading a file in the browser.
 * Checks size first (<= 2 MB), then extension (case-insensitive), falling back
 * to MIME type only when the filename has no extension.
 */
export function checkFile(file: FileLike): string | null {
  if (file.size > MAX_FILE_BYTES) return FILE_TOO_LARGE_ERROR;
  if (!detectFileKind(file)) return UNSUPPORTED_TYPE_ERROR;
  return null;
}

/**
 * Join PDF.js text items within a single page: items on the same line join
 * with a single space, and items marked `hasEOL: true` emit `\n`.
 */
export function joinPdfTextItems(
  items: ReadonlyArray<PdfTextItemLike | PdfMarkedContentLike>,
): string {
  const lines: string[] = [];
  let currentLine: string[] = [];

  for (const item of items) {
    if (!('str' in item) || typeof item.str !== 'string') continue;
    const part = item.str.trim();
    if (part.length > 0) {
      currentLine.push(part);
    }
    if (item.hasEOL) {
      lines.push(currentLine.join(' '));
      currentLine = [];
    }
  }
  if (currentLine.length > 0) {
    lines.push(currentLine.join(' '));
  }
  return lines.join('\n').trim();
}

async function loadMammothExtractRawText(): Promise<MammothExtractFn> {
  const mod = await import('mammoth/mammoth.browser');
  const fn =
    typeof mod.extractRawText === 'function'
      ? mod.extractRawText
      : mod.default?.extractRawText;
  if (typeof fn !== 'function') {
    throw new Error(READ_FAILED_ERROR);
  }
  return fn;
}

async function extractPdfText(
  arrayBuffer: ArrayBuffer,
  getPdfjs: PdfjsLoader,
  isCancelled: () => boolean,
  registerCancel: (cancel: () => void) => void,
): Promise<ExtractTextResult> {
  const pdfjs = await getPdfjs();
  if (isCancelled()) return { text: '', truncated: false };

  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  let destroyed = false;
  const destroyTask = async () => {
    if (destroyed) return;
    destroyed = true;
    try {
      await loadingTask.destroy();
    } catch {
      // Ignore cleanup errors on already-failed or aborted tasks.
    }
  };
  registerCancel(() => {
    void destroyTask();
  });

  try {
    const pdf = await loadingTask.promise;
    if (isCancelled()) return { text: '', truncated: false };

    const truncated = pdf.numPages > MAX_PDF_PAGES;
    const pagesToRead = Math.min(pdf.numPages, MAX_PDF_PAGES);
    const pageTexts: string[] = [];

    for (let pageNum = 1; pageNum <= pagesToRead; pageNum++) {
      if (isCancelled()) return { text: '', truncated: false };
      const page = await pdf.getPage(pageNum);
      if (isCancelled()) return { text: '', truncated: false };
      const content = await page.getTextContent();
      const pageText = joinPdfTextItems(content.items);
      if (pageText) {
        pageTexts.push(pageText);
      }
    }

    return { text: pageTexts.join('\n\n'), truncated };
  } finally {
    await destroyTask();
  }
}

/**
 * Extract plain text from a PDF or DOCX strictly inside the browser (never
 * uploading the file). Enforces size/type validation, a 10-page PDF cap, and a
 * 15-second timeout.
 */
export async function extractText(
  file: File,
  options?: ExtractTextOptions,
): Promise<ExtractTextResult> {
  const validationError = checkFile(file);
  if (validationError) {
    throw new Error(validationError);
  }
  const kind = detectFileKind(file);
  if (!kind) {
    throw new Error(UNSUPPORTED_TYPE_ERROR);
  }

  const timeoutMs = options?.timeoutMs ?? EXTRACT_TIMEOUT_MS;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelActive: (() => void) | null = null;

  const work = (async (): Promise<ExtractTextResult> => {
    let raw: ExtractTextResult;
    try {
      const arrayBuffer = await file.arrayBuffer();
      if (timedOut) throw new Error(TIMEOUT_ERROR);

      if (kind === 'pdf') {
        raw = await extractPdfText(
          arrayBuffer,
          options?.loadPdfjs ?? loadPdfjs,
          () => timedOut,
          (fn) => {
            cancelActive = fn;
          },
        );
      } else {
        const extractRawText = await (options?.loadMammoth ?? loadMammothExtractRawText)();
        if (timedOut) throw new Error(TIMEOUT_ERROR);
        const res = await extractRawText({ arrayBuffer });
        raw = {
          text: typeof res?.value === 'string' ? res.value : '',
          truncated: false,
        };
      }
    } catch (err) {
      if (timedOut) throw new Error(TIMEOUT_ERROR);
      if (err instanceof Error && err.message === READ_FAILED_ERROR) throw err;
      throw new Error(READ_FAILED_ERROR);
    }

    if (timedOut) throw new Error(TIMEOUT_ERROR);
    const trimmed = raw.text.trim();
    if (!trimmed) {
      throw new Error(EMPTY_TEXT_ERROR);
    }
    return { text: trimmed, truncated: raw.truncated };
  })();

  // Absorb late rejection if timeout wins the race.
  work.catch(() => {});

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      cancelActive?.();
      reject(new Error(TIMEOUT_ERROR));
    }, timeoutMs);
  });

  try {
    return await Promise.race([work, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
