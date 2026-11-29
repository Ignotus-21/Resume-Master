import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkFile,
  DOCX_MIME,
  EMPTY_TEXT_ERROR,
  EXTRACT_TIMEOUT_MS,
  extractText,
  FILE_TOO_LARGE_ERROR,
  joinPdfTextItems,
  MAX_FILE_BYTES,
  PDF_MIME,
  READ_FAILED_ERROR,
  TIMEOUT_ERROR,
  UNSUPPORTED_TYPE_ERROR,
  type PdfjsLoader,
} from './extractText';
import { textToUnits } from './score/units';

interface MockPage {
  items: Array<{ str?: string; hasEOL?: boolean; type?: string; id?: string }>;
}

function makeMockPdfjsLoader(pages: MockPage[], opts?: { rejectLoad?: Error }) {
  const destroy = vi.fn().mockResolvedValue(undefined);
  const getPage = vi.fn(async (pageNum: number) => ({
    getTextContent: vi.fn(async () => ({
      items: pages[pageNum - 1]?.items ?? [],
    })),
  }));
  const getDocument = vi.fn(() => ({
    promise: opts?.rejectLoad
      ? Promise.reject(opts.rejectLoad)
      : Promise.resolve({
          numPages: pages.length,
          getPage,
        }),
    destroy,
  }));
  const loader: PdfjsLoader = vi.fn(async () => ({
    getDocument,
  })) as unknown as PdfjsLoader;

  return { loader, getDocument, getPage, destroy };
}

describe('checkFile', () => {
  it('accepts files up to the exact 2 MB boundary and rejects 2 MB + 1 byte', () => {
    expect(checkFile({ name: 'empty.pdf', size: 0, type: PDF_MIME })).toBeNull();
    expect(checkFile({ name: 'exact.pdf', size: MAX_FILE_BYTES, type: PDF_MIME })).toBeNull();
    expect(checkFile({ name: 'over.pdf', size: MAX_FILE_BYTES + 1, type: PDF_MIME })).toBe(
      FILE_TOO_LARGE_ERROR,
    );
  });

  it('checks file size before file type', () => {
    expect(
      checkFile({ name: 'huge.txt', size: MAX_FILE_BYTES + 100, type: 'text/plain' }),
    ).toBe(FILE_TOO_LARGE_ERROR);
  });

  it('accepts .pdf and .docx case-insensitively even when file.type is empty or missing', () => {
    expect(checkFile({ name: 'resume.pdf', size: 1024, type: '' })).toBeNull();
    expect(checkFile({ name: 'RESUME.PDF', size: 1024 })).toBeNull();
    expect(checkFile({ name: 'my.resume.v2.PDF', size: 1024, type: '' })).toBeNull();
    expect(checkFile({ name: 'resume.docx', size: 1024, type: '' })).toBeNull();
    expect(checkFile({ name: 'Resume.Docx', size: 1024 })).toBeNull();
    expect(checkFile({ name: 'C:\\Users\\Jane\\Resume.DOCX', size: 1024, type: '' })).toBeNull();
  });

  it('rejects unsupported extensions without falling back to MIME', () => {
    expect(checkFile({ name: 'resume.doc', size: 1024, type: '' })).toBe(UNSUPPORTED_TYPE_ERROR);
    expect(checkFile({ name: 'resume.doc', size: 1024, type: 'application/msword' })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
    expect(checkFile({ name: 'resume.doc', size: 1024, type: DOCX_MIME })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
    expect(checkFile({ name: 'resume.txt', size: 1024, type: PDF_MIME })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
    expect(checkFile({ name: 'scan.png', size: 1024, type: PDF_MIME })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
  });

  it('rejects filenames with trailing dots without falling back to MIME', () => {
    expect(checkFile({ name: 'resume.', size: 1024, type: '' })).toBe(UNSUPPORTED_TYPE_ERROR);
    expect(checkFile({ name: 'resume.', size: 1024, type: PDF_MIME })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
    expect(checkFile({ name: 'resume.pdf.', size: 1024, type: PDF_MIME })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
  });

  it('falls back to MIME type when the filename has no extension', () => {
    expect(checkFile({ name: 'resume', size: 1024, type: PDF_MIME })).toBeNull();
    expect(
      checkFile({ name: 'resume', size: 1024, type: 'APPLICATION/PDF; charset=binary' }),
    ).toBeNull();
    expect(checkFile({ name: 'resume', size: 1024, type: DOCX_MIME })).toBeNull();
    expect(
      checkFile({ name: 'resume', size: 1024, type: `${DOCX_MIME}; charset=utf-8` }),
    ).toBeNull();
    expect(checkFile({ name: 'resume', size: 1024, type: '' })).toBe(UNSUPPORTED_TYPE_ERROR);
    expect(checkFile({ name: 'resume', size: 1024, type: 'text/plain' })).toBe(
      UNSUPPORTED_TYPE_ERROR,
    );
  });

  it('treats leading-dot filenames as extensionless and applies MIME fallback', () => {
    expect(checkFile({ name: '.pdf', size: 1024, type: '' })).toBe(UNSUPPORTED_TYPE_ERROR);
    expect(checkFile({ name: '.pdf', size: 1024, type: PDF_MIME })).toBeNull();
  });
});

describe('joinPdfTextItems', () => {
  it('joins inline items with single spaces, emits newlines on hasEOL, ignores non-text items, and feeds textToUnits cleanly', () => {
    const page1 = joinPdfTextItems([
      { type: 'beginMarkedContent', id: 'p0' },
      { str: 'Senior ', hasEOL: false },
      { str: 'Engineer', hasEOL: true },
      { str: 'Built REST', hasEOL: true },
      { str: 'APIs with TypeScript', hasEOL: true },
      { str: '', hasEOL: true },
      { str: 'Skills:', hasEOL: false },
      { str: 'Node.js, PostgreSQL', hasEOL: false },
    ]);

    expect(page1).toBe(
      'Senior Engineer\nBuilt REST\nAPIs with TypeScript\n\nSkills: Node.js, PostgreSQL',
    );

    const units = textToUnits(`${page1}\n\nPage two experience`);
    expect(units.map((u) => u.text)).toEqual([
      'Senior Engineer Built REST APIs with TypeScript',
      'Skills: Node.js, PostgreSQL',
      'Page two experience',
    ]);
  });
});

describe('extractText', () => {
  it('rejects invalid files before reading file bytes or invoking loaders', async () => {
    const loadPdfjs = vi.fn();
    const loadMammoth = vi.fn();
    const oversized = new File([new Uint8Array(MAX_FILE_BYTES + 1)], 'big.pdf', {
      type: PDF_MIME,
    });
    const arrayBufferSpy = vi.spyOn(oversized, 'arrayBuffer');

    await expect(
      extractText(oversized, { loadPdfjs, loadMammoth }),
    ).rejects.toThrow(FILE_TOO_LARGE_ERROR);
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(loadPdfjs).not.toHaveBeenCalled();

    const unsupported = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    await expect(
      extractText(unsupported, { loadPdfjs, loadMammoth }),
    ).rejects.toThrow(UNSUPPORTED_TYPE_ERROR);
    expect(loadPdfjs).not.toHaveBeenCalled();
    expect(loadMammoth).not.toHaveBeenCalled();
  });

  it('reads all 10 pages of a 10-page PDF without truncation and destroys loadingTask', async () => {
    const pages: MockPage[] = Array.from({ length: 10 }, (_, idx) => ({
      items: [{ str: `Page ${idx + 1} content`, hasEOL: true }],
    }));
    const { loader, getPage, destroy } = makeMockPdfjsLoader(pages);
    const file = new File(['%PDF-1.4'], 'ten-pages.pdf', { type: '' });

    const result = await extractText(file, { loadPdfjs: loader });

    expect(result.truncated).toBe(false);
    expect(result.text).toBe(
      Array.from({ length: 10 }, (_, idx) => `Page ${idx + 1} content`).join('\n\n'),
    );
    expect(getPage).toHaveBeenCalledTimes(10);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('reads only the first 10 pages of a 12-page PDF, sets truncated=true, and destroys loadingTask', async () => {
    const pages: MockPage[] = Array.from({ length: 12 }, (_, idx) => ({
      items: [{ str: `Page ${idx + 1} marker`, hasEOL: true }],
    }));
    const { loader, getPage, destroy } = makeMockPdfjsLoader(pages);
    const file = new File(['%PDF-1.4'], 'twelve-pages.pdf', { type: PDF_MIME });

    const result = await extractText(file, { loadPdfjs: loader });

    expect(result.truncated).toBe(true);
    expect(result.text).toContain('Page 10 marker');
    expect(result.text).not.toContain('Page 11 marker');
    expect(result.text).not.toContain('Page 12 marker');
    expect(getPage).toHaveBeenCalledTimes(10);
    expect(getPage).not.toHaveBeenCalledWith(11);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys loadingTask and throws a friendly error when PDF parsing fails', async () => {
    const { loader, destroy } = makeMockPdfjsLoader([], {
      rejectLoad: new Error('Invalid PDF structure'),
    });
    const file = new File(['not-a-pdf'], 'corrupt.pdf', { type: PDF_MIME });

    await expect(extractText(file, { loadPdfjs: loader })).rejects.toThrow(READ_FAILED_ERROR);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('rejects scanned or blank PDFs with the empty-text message and destroys loadingTask', async () => {
    const { loader, destroy } = makeMockPdfjsLoader([
      { items: [{ str: '   ', hasEOL: true }] },
    ]);
    const file = new File(['%PDF-1.4'], 'scanned.pdf', { type: PDF_MIME });

    await expect(extractText(file, { loadPdfjs: loader })).rejects.toThrow(EMPTY_TEXT_ERROR);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('extracts DOCX text via mammoth, trims whitespace, and returns truncated=false', async () => {
    const extractRawText = vi.fn(async ({ arrayBuffer }: { arrayBuffer: ArrayBuffer }) => {
      expect(arrayBuffer.byteLength).toBeGreaterThan(0);
      return { value: '  Jane Doe\n\nSoftware Engineer  ' };
    });
    const loadMammoth = vi.fn(async () => extractRawText);

    const byExt = new File(['PK-docx'], 'resume.DOCX', { type: '' });
    const res1 = await extractText(byExt, { loadMammoth });
    expect(res1).toEqual({ text: 'Jane Doe\n\nSoftware Engineer', truncated: false });

    const byMime = new File(['PK-docx'], 'resume', { type: DOCX_MIME });
    const res2 = await extractText(byMime, { loadMammoth });
    expect(res2).toEqual({ text: 'Jane Doe\n\nSoftware Engineer', truncated: false });
  });

  it('rejects blank DOCX output and friendly-wraps mammoth errors', async () => {
    const blankFile = new File(['PK-docx'], 'blank.docx', { type: DOCX_MIME });
    await expect(
      extractText(blankFile, {
        loadMammoth: async () => async () => ({ value: ' \n\t ' }),
      }),
    ).rejects.toThrow(EMPTY_TEXT_ERROR);

    const corruptFile = new File(['bad'], 'corrupt.docx', { type: DOCX_MIME });
    await expect(
      extractText(corruptFile, {
        loadMammoth: async () => async () => {
          throw new Error('Corrupt zip');
        },
      }),
    ).rejects.toThrow(READ_FAILED_ERROR);
  });

  describe('15-second timeout and timer cleanup', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('clears the timeout timer on fast completion', async () => {
      const { loader } = makeMockPdfjsLoader([
        { items: [{ str: 'Fast resume text', hasEOL: true }] },
      ]);
      const file = new File(['%PDF-1.4'], 'fast.pdf', { type: PDF_MIME });

      const result = await extractText(file, { loadPdfjs: loader });
      expect(result).toEqual({ text: 'Fast resume text', truncated: false });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('rejects after 15 seconds, cancels loadingTask via destroy(), and leaves zero dangling timers', async () => {
      let rejectPending: ((err: Error) => void) | undefined;
      const destroy = vi.fn(async () => {
        rejectPending?.(new Error('Worker destroyed'));
      });
      const hangingLoader: PdfjsLoader = vi.fn(async () => ({
        getDocument: () => ({
          promise: new Promise<never>((_, reject) => {
            rejectPending = reject;
          }),
          destroy,
        }),
      })) as unknown as PdfjsLoader;

      const file = new File(['%PDF-1.4'], 'slow.pdf', { type: PDF_MIME });
      const promise = extractText(file, { loadPdfjs: hangingLoader });
      const assertion = expect(promise).rejects.toThrow(TIMEOUT_ERROR);

      await vi.advanceTimersByTimeAsync(EXTRACT_TIMEOUT_MS);
      await assertion;

      expect(destroy).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
