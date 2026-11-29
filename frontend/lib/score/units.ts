import {
  DEFAULT_DESIGN,
  type ResumeContent,
  type ResumeDocument,
  type SectionKey,
} from '../resumeSchema';
import { bulletFaults, hasDigit } from './bulletChecks';
import { ADVICE_TEXT_CHARS } from './constants';
import type { Basics, BulletInfo, ContentUnitsResult, TextUnit, UnitKind } from './types';

const SECTION_LABELS_MAP: ReadonlyMap<string, string> = new Map<string, string>([
  ['experience', 'Experience'],
  ['education', 'Education'],
  ['projects', 'Projects'],
  ['skills', 'Skills'],
  ['certificates', 'Certifications'],
  ['achievements', 'Achievements'],
  ['publications', 'Publications'],
  ['volunteering', 'Volunteering'],
  ['patents', 'Patents'],
  ['hobbies', 'Interests'],
  ['customSections', 'Additional'],
]);

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function pushText(units: TextUnit[], section: string, kind: UnitKind, value: unknown): void {
  if (!isNonBlank(value)) return;
  units.push({ section, kind, text: value.trim() });
}

/**
 * Extract scored text units, counted bullets (preserving original `entry` and
 * `index` without renumbering across blanks), and the 6 basics from structured
 * resume content. Hidden sections, blank strings, `experience[].keywords`, and
 * contact details (`user.*`) produce zero keyword units.
 */
export function contentToUnits(
  content: ResumeContent | null | undefined,
  hiddenSections?: readonly SectionKey[] | null,
): ContentUnitsResult {
  const hidden = new Set<SectionKey>(hiddenSections ?? []);
  const units: TextUnit[] = [];
  const bullets: BulletInfo[] = [];

  if (!hidden.has('experience')) {
    const experience = content?.experience ?? [];
    for (let entry = 0; entry < experience.length; entry++) {
      const item = experience[entry];
      if (!item) continue;
      pushText(units, 'experience', 'text', item.role);
      pushText(units, 'experience', 'text', item.company);
      pushText(units, 'experience', 'text', item.location);

      const points = item.bulletPoints ?? [];
      for (let index = 0; index < points.length; index++) {
        const raw = points[index];
        if (!isNonBlank(raw)) continue;
        const text = raw.trim();
        units.push({ section: 'experience', kind: 'bullet', text });
        bullets.push({
          section: 'experience',
          entry,
          index,
          text,
          faults: bulletFaults(text),
          hasDigit: hasDigit(text),
        });
      }
    }
  }

  if (!hidden.has('education')) {
    for (const item of content?.education ?? []) {
      if (!item) continue;
      pushText(units, 'education', 'text', item.institution);
      pushText(units, 'education', 'text', item.degree);
      pushText(units, 'education', 'text', item.fieldOfStudy);
      for (const course of item.coursework ?? []) {
        pushText(units, 'education', 'text', course);
      }
    }
  }

  if (!hidden.has('projects')) {
    const projects = content?.projects ?? [];
    for (let entry = 0; entry < projects.length; entry++) {
      const item = projects[entry];
      if (!item) continue;
      pushText(units, 'projects', 'text', item.title);
      pushText(units, 'projects', 'text', item.description);
      for (const tech of item.techStack ?? []) {
        pushText(units, 'projects', 'skill', tech);
      }

      const points = item.bulletPoints ?? [];
      for (let index = 0; index < points.length; index++) {
        const raw = points[index];
        if (!isNonBlank(raw)) continue;
        const text = raw.trim();
        units.push({ section: 'projects', kind: 'bullet', text });
        bullets.push({
          section: 'projects',
          entry,
          index,
          text,
          faults: bulletFaults(text),
          hasDigit: hasDigit(text),
        });
      }
    }
  }

  if (!hidden.has('skills')) {
    const skills = content?.skills;
    if (skills) {
      for (const bucket of [skills.languages, skills.frameworks, skills.tools, skills.other]) {
        for (const item of bucket ?? []) {
          pushText(units, 'skills', 'skill', item);
        }
      }
    }
  }

  if (!hidden.has('certificates')) {
    for (const item of content?.certificates ?? []) {
      if (!item) continue;
      pushText(units, 'certificates', 'text', item.name);
      pushText(units, 'certificates', 'text', item.issuer);
    }
  }

  if (!hidden.has('achievements')) {
    for (const item of content?.achievements ?? []) {
      if (!item) continue;
      pushText(units, 'achievements', 'text', item.title);
      pushText(units, 'achievements', 'text', item.description);
    }
  }

  if (!hidden.has('publications')) {
    for (const item of content?.publications ?? []) {
      if (!item) continue;
      pushText(units, 'publications', 'text', item.title);
      pushText(units, 'publications', 'text', item.description);
    }
  }

  if (!hidden.has('volunteering')) {
    for (const item of content?.volunteering ?? []) {
      if (!item) continue;
      pushText(units, 'volunteering', 'text', item.role);
      pushText(units, 'volunteering', 'text', item.organization);
      pushText(units, 'volunteering', 'text', item.description);
    }
  }

  if (!hidden.has('patents')) {
    for (const item of content?.patents ?? []) {
      if (!item) continue;
      pushText(units, 'patents', 'text', item.title);
      pushText(units, 'patents', 'text', item.number);
      pushText(units, 'patents', 'text', item.description);
    }
  }

  if (!hidden.has('hobbies')) {
    for (const hobby of content?.hobbies ?? []) {
      pushText(units, 'hobbies', 'text', hobby);
    }
  }

  if (!hidden.has('customSections')) {
    for (const section of content?.customSections ?? []) {
      if (!section) continue;
      pushText(units, 'customSections', 'text', section.title);
      for (const item of section.items ?? []) {
        if (!item) continue;
        pushText(units, 'customSections', 'text', item.title);
        pushText(units, 'customSections', 'text', item.subtitle);
        pushText(units, 'customSections', 'text', item.description);
        for (const b of item.bullets ?? []) {
          pushText(units, 'customSections', 'text', b);
        }
      }
    }
  }

  const educationPresent =
    !hidden.has('education') &&
    (content?.education ?? []).some((e) =>
      Boolean(e && (isNonBlank(e.institution) || isNonBlank(e.degree))),
    );

  const skillsObj = content?.skills;
  const skillsPresent =
    !hidden.has('skills') &&
    Boolean(
      skillsObj &&
        [skillsObj.languages, skillsObj.frameworks, skillsObj.tools, skillsObj.other].some(
          (bucket) => (bucket ?? []).some(isNonBlank),
        ),
    );

  const basics: Basics = {
    name: isNonBlank(content?.user?.name)
      ? { present: true }
      : { present: false, reason: 'missing' },
    email: isNonBlank(content?.user?.email)
      ? { present: true }
      : { present: false, reason: 'missing' },
    phone: isNonBlank(content?.user?.phone)
      ? { present: true }
      : { present: false, reason: 'missing' },
    education: educationPresent
      ? { present: true }
      : { present: false, reason: hidden.has('education') ? 'hidden' : 'missing' },
    skills: skillsPresent
      ? { present: true }
      : { present: false, reason: hidden.has('skills') ? 'hidden' : 'missing' },
    bullet:
      bullets.length > 0
        ? { present: true }
        : {
            present: false,
            reason:
              hidden.has('experience') && hidden.has('projects') ? 'hidden' : 'missing',
          },
  };

  return { units, bullets, basics };
}

/**
 * Extract units for a saved resume document, returning `null` when missing or
 * edited in LaTeX mode.
 */
export function resumeToUnits(
  doc: Pick<ResumeDocument, 'mode' | 'content' | 'design'> | null | undefined,
): ContentUnitsResult | null {
  if (!doc || doc.mode === 'latex') return null;
  const hiddenSections = (doc.design || DEFAULT_DESIGN).hiddenSections;
  return contentToUnits(doc.content, hiddenSections);
}

/**
 * Split flat text (JD, pasted resume, or extracted PDF/DOCX text) on blank lines
 * and join wrapped lines within each paragraph with a single space.
 */
export function textToUnits(text: string): TextUnit[] {
  if (!text) return [];
  const units: TextUnit[] = [];
  let current: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      if (current.length > 0) {
        units.push({ section: 'text', kind: 'text', text: current.join(' ') });
        current = [];
      }
    } else {
      current.push(trimmed);
    }
  }
  if (current.length > 0) {
    units.push({ section: 'text', kind: 'text', text: current.join(' ') });
  }
  return units;
}

/**
 * Format scored units into deterministic, section-labelled prompt text (excluding
 * contact details for structured resumes) bounded to `maxChars`.
 */
export function unitsToPromptText(
  units: readonly TextUnit[],
  maxChars: number = ADVICE_TEXT_CHARS,
): { text: string; truncated: boolean } {
  if (units.length === 0) {
    return { text: '', truncated: false };
  }

  const groups: Array<{ section: string; items: TextUnit[] }> = [];
  for (const unit of units) {
    const last = groups[groups.length - 1];
    if (last && last.section === unit.section) {
      last.items.push(unit);
    } else {
      groups.push({ section: unit.section, items: [unit] });
    }
  }

  const blocks = groups.map((group) => {
    if (group.section === 'text') {
      return group.items.map((u) => u.text).join('\n\n');
    }
    const label = SECTION_LABELS_MAP.get(group.section) ?? group.section;
    const lines = group.items.map((u) => (u.kind === 'bullet' ? `- ${u.text}` : u.text));
    return `${label}:\n${lines.join('\n')}`;
  });

  const full = blocks.join('\n\n');
  if (full.length > maxChars) {
    return { text: full.slice(0, maxChars), truncated: true };
  }
  return { text: full, truncated: false };
}
