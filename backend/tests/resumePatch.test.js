// The merge rules of patch-style tailoring (services/resumePatch.js).
const { profileToContent, buildTailorInput, applyTailorPatch } = require('../services/resumePatch');
const { SECTION_KEYS } = require('../shared/resume');
const { profile } = require('../shared/fixtureProfile');

// The fixture exercises every section; freeze a pristine copy to compare with.
const content = () => profileToContent(JSON.parse(JSON.stringify(profile)));
const silent = () => {};

describe('profileToContent', () => {
  it('keeps user and every section present on the profile', () => {
    const c = content();
    expect(c.user).toEqual(profile.user);
    expect(SECTION_KEYS).toHaveLength(11);
    for (const key of SECTION_KEYS) {
      if (profile[key] !== undefined) expect(c[key]).toEqual(profile[key]);
    }
  });

  it('strips Mongo bookkeeping at every depth and accepts a document with toObject()', () => {
    const doc = {
      toObject: () => ({
        _id: 'p1', __v: 3, owner: 'u1', createdAt: new Date(), updatedAt: new Date(),
        user: { name: 'Ada', _id: 'u' },
        experience: [{ _id: 'e1', company: 'X', bulletPoints: ['a'] }],
      }),
    };
    expect(profileToContent(doc)).toEqual({
      user: { name: 'Ada' },
      experience: [{ company: 'X', bulletPoints: ['a'] }],
    });
  });
});

describe('buildTailorInput', () => {
  it('sends experience, projects and skills only', () => {
    const { promptContent } = buildTailorInput(content());
    expect(Object.keys(promptContent).sort()).toEqual(['experience', 'projects', 'skills']);
    expect(promptContent.skills).toEqual(profile.skills);
  });

  it('gives every bullet an id: e<entry>b<bullet> and p<entry>b<bullet>, from 0', () => {
    const { promptContent, idMap, bulletCount } = buildTailorInput(content());
    expect(promptContent.experience[0].bulletPoints).toEqual([
      { id: 'e0b0', text: profile.experience[0].bulletPoints[0] },
      { id: 'e0b1', text: profile.experience[0].bulletPoints[1] },
    ]);
    expect(promptContent.experience[1].bulletPoints).toEqual([
      { id: 'e1b0', text: profile.experience[1].bulletPoints[0] },
    ]);
    expect(promptContent.projects[0].bulletPoints).toEqual([
      { id: 'p0b0', text: profile.projects[0].bulletPoints[0] },
    ]);
    expect(idMap).toEqual({
      e0b0: { section: 'experience', entry: 0, bullet: 0 },
      e0b1: { section: 'experience', entry: 0, bullet: 1 },
      e1b0: { section: 'experience', entry: 1, bullet: 0 },
      p0b0: { section: 'projects', entry: 0, bullet: 0 },
    });
    expect(bulletCount).toBe(4);
  });

  it('keeps the other fields of each entry so the model has context', () => {
    const { promptContent } = buildTailorInput(content());
    expect(promptContent.experience[0]).toMatchObject({ company: 'Analytical Engines Ltd', role: 'Senior Software Engineer' });
    expect(promptContent.projects[0]).toMatchObject({ title: 'Difference Engine', techStack: ['Brass', 'Steam'] });
  });

  it('reports the longest bullet length', () => {
    const { longestBullet } = buildTailorInput(content());
    expect(longestBullet).toBe(Math.max(
      ...profile.experience.flatMap((e) => e.bulletPoints).concat(profile.projects.flatMap((p) => p.bulletPoints)).map((b) => b.length)
    ));
  });

  it('handles missing sections, entries without bulletPoints, and non-string bullets', () => {
    expect(buildTailorInput({ user: { name: 'A' } })).toEqual({
      promptContent: { experience: [], projects: [] }, idMap: {}, bulletCount: 0, longestBullet: 0,
    });
    const odd = buildTailorInput({ experience: [{ company: 'X' }, { company: 'Y', bulletPoints: [null, 'ok'] }] });
    expect(odd.promptContent.experience[0].bulletPoints).toEqual([]);
    expect(odd.promptContent.experience[1].bulletPoints).toEqual([{ id: 'e1b0', text: '' }, { id: 'e1b1', text: 'ok' }]);
    expect(odd.bulletCount).toBe(2);
  });

  it('does not change the content it is given', () => {
    const c = content();
    const before = JSON.stringify(c);
    const { promptContent } = buildTailorInput(c);
    promptContent.experience[0].company = 'changed';
    promptContent.skills.languages.push('changed');
    expect(JSON.stringify(c)).toBe(before);
  });
});

describe('applyTailorPatch', () => {
  const setup = () => {
    const c = content();
    return { c, ...buildTailorInput(c) };
  };

  it('replaces exactly the patched bullets, in the right entries', () => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [
      { id: 'e1b0', text: 'Built the first compiler for the payments team' },
      { id: 'p0b0', text: 'Computed tables to 31 digits at scale' },
    ], idMap, silent);
    expect(out.experience[1].bulletPoints).toEqual(['Built the first compiler for the payments team']);
    expect(out.projects[0].bulletPoints).toEqual(['Computed tables to 31 digits at scale']);
    expect(out.experience[0].bulletPoints).toEqual(profile.experience[0].bulletPoints);
  });

  it('leaves user and all eleven sections equal to the profile except the patched bullets', () => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [{ id: 'e0b1', text: 'NEW' }], idMap, silent);
    const expected = content();
    expected.experience[0].bulletPoints[1] = 'NEW';
    expect(out.user).toEqual(profile.user);
    for (const key of SECTION_KEYS) expect(out[key]).toEqual(expected[key]);
    expect(out).toEqual(expected);
    // Things the old whole-resume tailoring could change and this cannot:
    expect(out.skills).toEqual(profile.skills);
    expect(out.education).toEqual(profile.education);
    expect(out.customSections).toEqual(profile.customSections);
    expect(out.experience.map((e) => e.bulletPoints.length)).toEqual(profile.experience.map((e) => e.bulletPoints.length));
  });

  it('never changes its input', () => {
    const { c, idMap } = setup();
    const before = JSON.stringify(c);
    const out = applyTailorPatch(c, [{ id: 'e0b0', text: 'NEW' }], idMap, silent);
    expect(JSON.stringify(c)).toBe(before);
    out.experience[0].company = 'mutated copy';
    out.skills.languages.push('mutated copy');
    expect(JSON.stringify(c)).toBe(before);
  });

  it('skips and logs a patch with an unknown id', () => {
    const { c, idMap } = setup();
    const log = jest.fn();
    const out = applyTailorPatch(c, [
      { id: 'e9b9', text: 'nowhere to put this' },
      { id: 'e0b0', text: 'kept' },
    ], idMap, log);
    expect(out.experience[0].bulletPoints[0]).toBe('kept');
    expect(JSON.stringify(out)).not.toContain('nowhere to put this');
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/unknown id "e9b9"/));
  });

  it.each([
    ['a prototype key', '__proto__'],
    ['constructor', 'constructor'],
    ['a number', 7],
    ['null', null],
    ['missing', undefined],
  ])('treats %s as an unknown id', (_name, id) => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [{ id, text: 'x' }], idMap, silent);
    expect(out).toEqual(content());
  });

  it('uses the last patch when two share an id, and logs the clash', () => {
    const { c, idMap } = setup();
    const log = jest.fn();
    const out = applyTailorPatch(c, [
      { id: 'e0b0', text: 'first' },
      { id: 'e0b0', text: 'second' },
    ], idMap, log);
    expect(out.experience[0].bulletPoints[0]).toBe('second');
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/duplicate patch for e0b0/));
  });

  it.each([['empty', ''], ['only spaces', '   \n\t ']])('skips a patch whose text is %s', (_name, text) => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [{ id: 'e0b0', text }], idMap, silent);
    expect(out.experience[0].bulletPoints[0]).toBe(profile.experience[0].bulletPoints[0]);
  });

  it('a blank duplicate does not erase an earlier usable patch', () => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [{ id: 'e0b0', text: 'good' }, { id: 'e0b0', text: '  ' }], idMap, silent);
    expect(out.experience[0].bulletPoints[0]).toBe('good');
  });

  it('trims the patch text', () => {
    const { c, idMap } = setup();
    const out = applyTailorPatch(c, [{ id: 'e0b0', text: '  padded  ' }], idMap, silent);
    expect(out.experience[0].bulletPoints[0]).toBe('padded');
  });

  it.each([['an empty list', []], ['undefined', undefined], ['null', null]])(
    'with %s it returns content equal to the input and logs a warning', (_name, patches) => {
      const { c, idMap } = setup();
      const log = jest.fn();
      const out = applyTailorPatch(c, patches, idMap, log);
      expect(out).toEqual(c);
      expect(out).not.toBe(c);
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/no usable bullet patches/));
    }
  );

  it('logs the warning when every patch was unusable', () => {
    const { c, idMap } = setup();
    const log = jest.fn();
    const out = applyTailorPatch(c, [{ id: 'zz', text: 'x' }, { id: 'e0b0', text: '' }], idMap, log);
    expect(out).toEqual(c);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/no usable bullet patches/));
  });
});
