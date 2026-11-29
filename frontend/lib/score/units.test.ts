import { describe, it, expect } from 'vitest';
import { DEFAULT_DESIGN, type ResumeContent, type ResumeDocument } from '../resumeSchema';
import { contentToUnits, resumeToUnits, textToUnits, unitsToPromptText } from './units';

const richContent: ResumeContent = {
  user: {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: '555-0100',
    linkedin: 'linkedin.com/in/ada',
    github: 'github.com/ada',
    website: 'ada.dev',
    location: 'London',
    address: '12 St James Sq',
  },
  experience: [
    {
      role: 'Staff Engineer',
      company: 'Analytical Engine Co',
      location: 'London, UK',
      startDate: 'Jan 2022',
      endDate: 'Present',
      isCurrent: true,
      keywords: ['SecretUnprintedKeyword'],
      bulletPoints: [
        '   ',
        'Built distributed TypeScript services reducing p99 API latency by 42%',
        '',
        'Worked on legacy scripts',
      ],
    },
    {
      role: 'Senior Engineer',
      company: 'Babbage Labs',
      bulletPoints: ['Designed PostgreSQL partitioning strategy serving 10 million daily queries'],
    },
  ],
  education: [
    {
      institution: 'University of London',
      degree: 'B.S.',
      fieldOfStudy: 'Mathematics',
      gpa: '3.9',
      startDate: '2016',
      endDate: '2020',
      coursework: ['Distributed Systems', 'Algorithms'],
    },
  ],
  projects: [
    {
      title: 'Note G Compiler',
      description: 'Symbolic computation runtime',
      techStack: ['Rust', 'WebAssembly'],
      link: 'https://example.com/noteg',
      bulletPoints: [
        '',
        'Implemented bytecode interpreter executing 500k instructions per second reliably',
      ],
    },
  ],
  skills: {
    languages: ['TypeScript', '  '],
    frameworks: ['React'],
    tools: ['Docker'],
    other: ['GraphQL'],
  },
  certificates: [{ name: 'AWS Solutions Architect', issuer: 'Amazon', date: '2023', link: 'https://aws.amazon.com' }],
  achievements: [{ title: 'ACM Award', description: 'Top systems paper', date: '2022' }],
  publications: [{ title: 'Engine Notes', description: 'Computation theory journal', date: '2021', link: 'https://pub.example' }],
  volunteering: [{ role: 'Mentor', organization: 'Code Club', description: 'Taught Python basics', startDate: '2020', endDate: '2021' }],
  patents: [{ title: 'Fast Scheduler', number: 'US-123456', description: 'Queue balancing method', date: '2024', link: 'https://patent.example' }],
  hobbies: ['Chess', ''],
  customSections: [
    {
      title: 'Speaking',
      items: [
        {
          title: 'Systems Conf',
          subtitle: 'Keynote Speaker',
          date: '2024',
          link: 'https://conf.example',
          description: 'Talk on deterministic scoring',
          bullets: ['Presented benchmarks to 400 engineers'],
        },
      ],
    },
  ],
};

describe('contentToUnits', () => {
  it('extracts all printed fields, excludes contact info and experience.keywords, and sets correct unit kinds', () => {
    const { units, bullets } = contentToUnits(richContent);
    const texts = units.map((u) => u.text);

    // Excluded fields
    expect(texts).not.toContain('Ada Lovelace');
    expect(texts).not.toContain('ada@example.com');
    expect(texts).not.toContain('555-0100');
    expect(texts).not.toContain('SecretUnprintedKeyword');
    expect(texts).not.toContain('https://example.com/noteg');
    expect(texts).not.toContain('https://patent.example');
    expect(texts).not.toContain('3.9');

    // Included printed fields
    expect(units).toContainEqual({ section: 'experience', kind: 'text', text: 'Staff Engineer' });
    expect(units).toContainEqual({ section: 'experience', kind: 'text', text: 'Analytical Engine Co' });
    expect(units).toContainEqual({ section: 'experience', kind: 'text', text: 'London, UK' });
    expect(units).toContainEqual({ section: 'education', kind: 'text', text: 'University of London' });
    expect(units).toContainEqual({ section: 'education', kind: 'text', text: 'B.S.' });
    expect(units).toContainEqual({ section: 'education', kind: 'text', text: 'Mathematics' });
    expect(units).toContainEqual({ section: 'education', kind: 'text', text: 'Distributed Systems' });
    expect(units).toContainEqual({ section: 'projects', kind: 'text', text: 'Note G Compiler' });
    expect(units).toContainEqual({ section: 'projects', kind: 'text', text: 'Symbolic computation runtime' });
    expect(units).toContainEqual({ section: 'projects', kind: 'skill', text: 'Rust' });
    expect(units).toContainEqual({ section: 'projects', kind: 'skill', text: 'WebAssembly' });
    expect(units).toContainEqual({ section: 'skills', kind: 'skill', text: 'TypeScript' });
    expect(units).toContainEqual({ section: 'skills', kind: 'skill', text: 'React' });
    expect(units).toContainEqual({ section: 'skills', kind: 'skill', text: 'Docker' });
    expect(units).toContainEqual({ section: 'skills', kind: 'skill', text: 'GraphQL' });
    expect(units).toContainEqual({ section: 'certificates', kind: 'text', text: 'AWS Solutions Architect' });
    expect(units).toContainEqual({ section: 'certificates', kind: 'text', text: 'Amazon' });
    expect(units).toContainEqual({ section: 'achievements', kind: 'text', text: 'ACM Award' });
    expect(units).toContainEqual({ section: 'achievements', kind: 'text', text: 'Top systems paper' });
    expect(units).toContainEqual({ section: 'publications', kind: 'text', text: 'Engine Notes' });
    expect(units).toContainEqual({ section: 'volunteering', kind: 'text', text: 'Mentor' });
    expect(units).toContainEqual({ section: 'volunteering', kind: 'text', text: 'Code Club' });
    expect(units).toContainEqual({ section: 'patents', kind: 'text', text: 'Fast Scheduler' });
    expect(units).toContainEqual({ section: 'patents', kind: 'text', text: 'US-123456' });
    expect(units).toContainEqual({ section: 'patents', kind: 'text', text: 'Queue balancing method' });
    expect(units).toContainEqual({ section: 'hobbies', kind: 'text', text: 'Chess' });

    // Custom sections: includes title, item title, subtitle, description, and bullets as 'text' (NOT counted bullets)
    expect(units).toContainEqual({ section: 'customSections', kind: 'text', text: 'Speaking' });
    expect(units).toContainEqual({ section: 'customSections', kind: 'text', text: 'Systems Conf' });
    expect(units).toContainEqual({ section: 'customSections', kind: 'text', text: 'Keynote Speaker' });
    expect(units).toContainEqual({ section: 'customSections', kind: 'text', text: 'Talk on deterministic scoring' });
    expect(units).toContainEqual({ section: 'customSections', kind: 'text', text: 'Presented benchmarks to 400 engineers' });

    // Only experience and projects bullets are counted, preserving original entry and index across blank gaps
    expect(bullets).toHaveLength(4);
    expect(bullets[0]).toMatchObject({ section: 'experience', entry: 0, index: 1, faults: [], hasDigit: true });
    expect(bullets[1]).toMatchObject({
      section: 'experience',
      entry: 0,
      index: 3,
      faults: ['weak-opener', 'too-short'],
      hasDigit: false,
    });
    expect(bullets[2]).toMatchObject({ section: 'experience', entry: 1, index: 0, faults: [], hasDigit: true });
    expect(bullets[3]).toMatchObject({ section: 'projects', entry: 0, index: 1, faults: [], hasDigit: true });
  });

  it('produces zero units and zero counted bullets for hidden sections', () => {
    const { units, bullets } = contentToUnits(richContent, [
      'experience',
      'projects',
      'skills',
      'education',
      'customSections',
      'patents',
    ]);
    const sections = new Set(units.map((u) => u.section));
    expect(sections.has('experience')).toBe(false);
    expect(sections.has('projects')).toBe(false);
    expect(sections.has('skills')).toBe(false);
    expect(sections.has('education')).toBe(false);
    expect(sections.has('customSections')).toBe(false);
    expect(sections.has('patents')).toBe(false);
    expect(sections.has('certificates')).toBe(true);
    expect(bullets).toEqual([]);
  });

  it('computes all 6 basics accurately for present, missing, and hidden cases', () => {
    const full = contentToUnits(richContent);
    expect(full.basics).toEqual({
      name: { present: true },
      email: { present: true },
      phone: { present: true },
      education: { present: true },
      skills: { present: true },
      bullet: { present: true },
    });

    // Missing contact, fieldOfStudy-only education, whitespace-only skills, 0 bullets
    const empty = contentToUnits({
      user: { name: '  ', email: '', phone: undefined },
      education: [{ fieldOfStudy: 'Computer Science' }],
      skills: { languages: ['   '], frameworks: [], tools: [], other: [] },
      experience: [{ role: 'Intern', bulletPoints: ['  '] }],
    });
    expect(empty.basics).toEqual({
      name: { present: false, reason: 'missing' },
      email: { present: false, reason: 'missing' },
      phone: { present: false, reason: 'missing' },
      education: { present: false, reason: 'missing' },
      skills: { present: false, reason: 'missing' },
      bullet: { present: false, reason: 'missing' },
    });

    // Education satisfied by institution-only or degree-only
    expect(contentToUnits({ education: [{ institution: 'MIT' }] }).basics.education).toEqual({
      present: true,
    });
    expect(contentToUnits({ education: [{ degree: 'M.S.' }] }).basics.education).toEqual({
      present: true,
    });

    // Skills satisfied by any single bucket
    expect(contentToUnits({ skills: { other: ['Figma'] } }).basics.skills).toEqual({ present: true });

    // Hidden education, hidden skills, only experience hidden (still missing!), both experience+projects hidden ('hidden')
    const oneHidden = contentToUnits(
      { experience: [{ bulletPoints: ['Built scalable backend APIs serving users daily'] }] },
      ['experience', 'education', 'skills'],
    );
    expect(oneHidden.basics.education).toEqual({ present: false, reason: 'hidden' });
    expect(oneHidden.basics.skills).toEqual({ present: false, reason: 'hidden' });
    expect(oneHidden.basics.bullet).toEqual({ present: false, reason: 'missing' });

    const bothHidden = contentToUnits(richContent, ['experience', 'projects']);
    expect(bothHidden.basics.bullet).toEqual({ present: false, reason: 'hidden' });
  });
});

describe('resumeToUnits', () => {
  it('returns null for LaTeX mode or nullish doc, and uses DEFAULT_DESIGN when design is omitted', () => {
    expect(resumeToUnits(null)).toBeNull();
    expect(resumeToUnits(undefined)).toBeNull();

    const latexDoc: ResumeDocument = {
      _id: 'r1',
      mode: 'latex',
      content: richContent,
      design: DEFAULT_DESIGN,
    };
    expect(resumeToUnits(latexDoc)).toBeNull();

    const structuredDoc: ResumeDocument = {
      _id: 'r2',
      content: richContent,
    };
    const res = resumeToUnits(structuredDoc);
    expect(res).not.toBeNull();
    expect(res?.bullets).toHaveLength(4);

    const hiddenProjectsDoc: ResumeDocument = {
      _id: 'r3',
      mode: 'structured',
      content: richContent,
      design: { ...DEFAULT_DESIGN, hiddenSections: ['projects'] },
    };
    const hiddenRes = resumeToUnits(hiddenProjectsDoc);
    expect(hiddenRes?.bullets).toHaveLength(3);
  });
});

describe('textToUnits', () => {
  it('splits on blank lines (LF, CRLF, whitespace lines), joins wrapped lines, and drops blanks', () => {
    const raw =
      '  First line\nwrapped across\r\ntwo breaks.\n\n   \nSecond paragraph\r\ncontinued here.\r\n\r\n  ';
    expect(textToUnits(raw)).toEqual([
      { section: 'text', kind: 'text', text: 'First line wrapped across two breaks.' },
      { section: 'text', kind: 'text', text: 'Second paragraph continued here.' },
    ]);
    expect(textToUnits('')).toEqual([]);
    expect(textToUnits('   \n\n  ')).toEqual([]);
  });

  it('handles large horizontal whitespace runs in linear O(N) time without ReDoS', () => {
    const spaces20k = `a${' '.repeat(20_000)}b`;
    const spaces50k = `a${' '.repeat(50_000)}b`;
    const wrapped15k = `a\nb${' '.repeat(15_000)}c`;
    const wrapped20k = `a\nb${' '.repeat(20_000)}c`;
    const leading50k = `\n${' '.repeat(50_000)}a`;

    const t0 = performance.now();
    expect(textToUnits(spaces20k)).toEqual([{ section: 'text', kind: 'text', text: spaces20k }]);
    expect(textToUnits(spaces50k)).toEqual([{ section: 'text', kind: 'text', text: spaces50k }]);
    expect(textToUnits(wrapped15k)).toEqual([
      { section: 'text', kind: 'text', text: `a b${' '.repeat(15_000)}c` },
    ]);
    expect(textToUnits(wrapped20k)).toEqual([
      { section: 'text', kind: 'text', text: `a b${' '.repeat(20_000)}c` },
    ]);
    expect(textToUnits(leading50k)).toEqual([{ section: 'text', kind: 'text', text: 'a' }]);
    const elapsedMs = performance.now() - t0;

    // Linear O(N) executes in a few milliseconds (vs >3,500ms under quadratic backtracking)
    expect(elapsedMs).toBeLessThan(200);
  });
});

describe('unitsToPromptText', () => {
  it('formats structured units with section labels, excludes contact info, and preserves flat paragraphs', () => {
    expect(unitsToPromptText([])).toEqual({ text: '', truncated: false });

    const { units } = contentToUnits(richContent);
    const structured = unitsToPromptText(units);
    expect(structured.truncated).toBe(false);
    expect(structured.text).toContain('Experience:\nStaff Engineer');
    expect(structured.text).toContain('- Built distributed TypeScript services');
    expect(structured.text).toContain('Skills:\nTypeScript');
    expect(structured.text).toContain('Additional:\nSpeaking');
    expect(structured.text).not.toContain('Ada Lovelace');
    expect(structured.text).not.toContain('ada@example.com');

    const flatUnits = textToUnits('Paragraph one.\n\nParagraph two.');
    expect(unitsToPromptText(flatUnits)).toEqual({
      text: 'Paragraph one.\n\nParagraph two.',
      truncated: false,
    });
  });

  it('sets truncated strictly when length exceeds maxChars (exact 12000 vs 12001)', () => {
    const exact = textToUnits('a'.repeat(12000));
    const exactRes = unitsToPromptText(exact);
    expect(exactRes.truncated).toBe(false);
    expect(exactRes.text).toHaveLength(12000);

    const over = textToUnits('a'.repeat(12001));
    const overRes = unitsToPromptText(over);
    expect(overRes.truncated).toBe(true);
    expect(overRes.text).toHaveLength(12000);
  });

  it('handles Object.prototype section names safely without prototype lookup', () => {
    expect(
      unitsToPromptText([{ section: 'constructor', kind: 'text', text: 'hello' }]),
    ).toEqual({ text: 'constructor:\nhello', truncated: false });
    expect(
      unitsToPromptText([{ section: 'toString', kind: 'text', text: 'world' }]),
    ).toEqual({ text: 'toString:\nworld', truncated: false });
    expect(
      unitsToPromptText([{ section: '__proto__', kind: 'text', text: 'safe' }]),
    ).toEqual({ text: '__proto__:\nsafe', truncated: false });
  });
});
