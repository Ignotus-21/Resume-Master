const request = require('supertest');

jest.mock('../models/Job');
const Job = require('../models/Job');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

describe('POST /api/jobs (mass-assignment whitelist)', () => {
  let app;
  let savedPayload;

  beforeEach(() => {
    app = createApp();
    savedPayload = null;
    Job.mockImplementation(function (data) {
      savedPayload = data;
      Object.assign(this, data);
      this.save = jest.fn().mockResolvedValue(this);
    });
  });

  it('strips fields that are not in the allow-list', async () => {
    const res = await request(app)
      .post('/api/jobs')
      .send({
        company: 'Acme',
        role: 'Engineer',
        isAdmin: true,
        __proto__: { polluted: true },
        someInternalField: 'hack',
      });

    expect(res.status).toBe(201);
    expect(savedPayload).toEqual({ company: 'Acme', role: 'Engineer', owner: expect.any(String) });
    expect(savedPayload.isAdmin).toBeUndefined();
    expect(savedPayload.someInternalField).toBeUndefined();
  });
});

describe('CORS allow-list', () => {
  it('rejects requests from a disallowed origin', async () => {
    const app = createApp();
    const res = await request(app)
      .get('/api/jobs')
      .set('Origin', 'http://evil.example.com');
    expect(res.status).toBe(403);
  });

  it('allows requests from the configured origin', async () => {
    Job.find.mockReturnValue({ sort: jest.fn().mockResolvedValue([]) });
    const app = createApp();
    const res = await request(app)
      .get('/api/jobs')
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
  });
});

describe('ownership scoping', () => {
  let app;
  beforeEach(() => {
    app = createApp();
  });

  it('scopes GET /api/jobs to the caller\'s own identity', async () => {
    Job.find.mockReturnValue({ sort: jest.fn().mockResolvedValue([]) });
    await request(app).get('/api/jobs');
    expect(Job.find).toHaveBeenCalledWith({ owner: expect.any(String) });
  });

  it('gives two different guest sessions two different owner identities', async () => {
    Job.find.mockReturnValue({ sort: jest.fn().mockResolvedValue([]) });

    const first = await request(app).get('/api/jobs');
    const second = await request(app).get('/api/jobs'); // no cookie sent, so a fresh guestId is issued

    const ownerA = Job.find.mock.calls[0][0].owner;
    const ownerB = Job.find.mock.calls[1][0].owner;
    expect(ownerA).not.toEqual(ownerB);
  });

  it('scopes update/delete so one identity cannot touch another identity\'s job', async () => {
    Job.findOneAndUpdate.mockResolvedValue(null);
    const res = await request(app).put('/api/jobs/000000000000000000000000').send({ status: 'Applied' });
    expect(Job.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '000000000000000000000000', owner: expect.any(String) },
      expect.any(Object),
      expect.any(Object)
    );
    expect(res.status).toBe(404); // not found because it belongs to someone else / doesn't exist
  });
});

describe('POST/PUT /api/jobs keywordMeta protections', () => {
  const JOB_ID = '65f000000000000000000009';
  let app;
  let savedPayload;

  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    savedPayload = null;
    Job.mockImplementation(function (data) {
      savedPayload = data;
      Object.assign(this, data);
      this.save = jest.fn().mockResolvedValue(this);
    });
    Job.updateOne.mockResolvedValue({ modifiedCount: 1 });
    Job.findOneAndUpdate.mockImplementation((_filter, update) =>
      Promise.resolve({ _id: JOB_ID, ...(update.$set || update) })
    );
  });

  it('strips keywords and keywordMeta on POST /api/jobs', async () => {
    const res = await request(app).post('/api/jobs').send({
      company: 'Acme',
      role: 'SWE',
      jdText: 'Node.js role',
      keywords: ['injected'],
      keywordMeta: { terms: [{ term: 'Injected', aliases: [], priority: 'must' }] },
    });

    expect(res.status).toBe(201);
    expect(savedPayload.keywords).toBeUndefined();
    expect(savedPayload.keywordMeta).toBeUndefined();
  });

  it('strips keywords and keywordMeta on PUT /api/jobs/:id', async () => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({
      company: 'Acme Updated',
      keywords: ['injected'],
      keywordMeta: { terms: [{ term: 'Injected', aliases: [], priority: 'must' }] },
    });

    expect(res.status).toBe(200);
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const updateArg = Job.findOneAndUpdate.mock.calls[0][1];
    expect(updateArg).toEqual({ $set: { company: 'Acme Updated' } });
    expect(updateArg.$set.keywords).toBeUndefined();
    expect(updateArg.$set.keywordMeta).toBeUndefined();
    expect(updateArg.$unset).toBeUndefined();
    expect(Job.updateOne).not.toHaveBeenCalled();
  });

  it('atomically updates jdText and unsets keywordMeta in a single findOneAndUpdate when string jdText changed', async () => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({
      company: 'Acme',
      jdText: 'Updated job description',
    });

    expect(res.status).toBe(200);
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Job.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: JOB_ID, owner: expect.any(String), jdText: { $ne: 'Updated job description' } },
      { $set: { company: 'Acme', jdText: 'Updated job description' }, $unset: { keywordMeta: 1 } },
      { new: true, runValidators: true }
    );
  });

  it('atomically unsets keywordMeta when PUT clears jdText to empty string', async () => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({ jdText: '' });

    expect(res.status).toBe(200);
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Job.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: JOB_ID, owner: expect.any(String), jdText: { $ne: '' } },
      { $set: { jdText: '' }, $unset: { keywordMeta: 1 } },
      { new: true, runValidators: true }
    );
  });

  it('falls back to updating without $unset when PUT sends unchanged string jdText', async () => {
    Job.findOneAndUpdate
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: JOB_ID, company: 'Acme', jdText: 'Unchanged JD' });

    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({
      company: 'Acme',
      jdText: 'Unchanged JD',
    });

    expect(res.status).toBe(200);
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(Job.findOneAndUpdate).toHaveBeenNthCalledWith(
      1,
      { _id: JOB_ID, owner: expect.any(String), jdText: { $ne: 'Unchanged JD' } },
      { $set: { company: 'Acme', jdText: 'Unchanged JD' }, $unset: { keywordMeta: 1 } },
      { new: true, runValidators: true }
    );
    expect(Job.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      { _id: JOB_ID, owner: expect.any(String) },
      { $set: { company: 'Acme', jdText: 'Unchanged JD' } },
      { new: true, runValidators: true }
    );
  });

  it('atomically unsets keywordMeta when PUT clears jdText to null', async () => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({ jdText: null });

    expect(res.status).toBe(200);
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Job.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: JOB_ID, owner: expect.any(String) },
      { $set: { jdText: null }, $unset: { keywordMeta: 1 } },
      { new: true, runValidators: true }
    );
  });

  it.each([
    ['number', 12345],
    ['array', ['arr']],
    ['object', { text: 'nested' }],
    ['boolean', true],
  ])('rejects non-string non-null jdText (%s) with 400 without touching DB', async (_label, badJd) => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({ jdText: badJd });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Job description must be text' });
    expect(Job.findOneAndUpdate).not.toHaveBeenCalled();
    expect(Job.updateOne).not.toHaveBeenCalled();
  });

  it('calls findOneAndUpdate once without $unset when PUT omits jdText (e.g. status update)', async () => {
    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({ status: 'Applied' });

    expect(res.status).toBe(200);
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(Job.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: JOB_ID, owner: expect.any(String) },
      { $set: { status: 'Applied' } },
      { new: true, runValidators: true }
    );
  });

  it('returns 400 on ValidationError without any prior Job.updateOne side effect', async () => {
    const validationErr = new Error('Validation failed: status: `INVALID` is not a valid enum value');
    validationErr.name = 'ValidationError';
    Job.findOneAndUpdate.mockRejectedValueOnce(validationErr);

    const res = await request(app).put(`/api/jobs/${JOB_ID}`).send({
      jdText: 'Changed JD',
      status: 'INVALID',
    });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Validation failed');
    expect(Job.updateOne).not.toHaveBeenCalled();
    expect(Job.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
