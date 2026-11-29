// PR A: GET /api/resumes?view=list returns metadata-only rows with a slim
// populated job (company + role), while omitting view=list preserves the
// legacy full-document query for rolling-deploy compatibility.
const request = require('supertest');

jest.mock('../models/Resume');
const Resume = require('../models/Resume');

process.env.CORS_ORIGIN = 'http://localhost:3000';
const createApp = require('../app');

const LIST_FIELDS = '_id versionName parentResumeId job updatedAt createdAt';
const GUEST_COOKIE = 'guestId=guest-list-test-1';

// Fluent Mongoose Query stub: select() and populate() both return the same
// chain so callers that skip .select() (legacy default and unmodified base
// branch) resolve cleanly instead of throwing a mock-wiring TypeError.
const makeChain = (rows = []) => {
  const chain = {
    select: jest.fn(),
    populate: jest.fn(),
    sort: jest.fn().mockResolvedValue(rows),
  };
  chain.select.mockReturnValue(chain);
  chain.populate.mockReturnValue(chain);
  return chain;
};

const sampleListRows = [
  {
    _id: '65f000000000000000000010',
    versionName: 'Ada_Acme_Backend_AB12',
    parentResumeId: null,
    job: { _id: '65f000000000000000000001', company: 'Acme', role: 'Backend Engineer' },
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T01:00:00.000Z',
  },
];

describe('GET /api/resumes (?view=list projection)', () => {
  let app;
  let chain;

  beforeEach(() => {
    jest.clearAllMocks();
    app = createApp();
    chain = makeChain(sampleListRows);
    Resume.find.mockReturnValue(chain);
  });

  it('uses slim select and slim job populate when view=list is requested', async () => {
    const res = await request(app)
      .get('/api/resumes?view=list')
      .set('Cookie', GUEST_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(sampleListRows);
    expect(Resume.find).toHaveBeenCalledWith({ owner: 'guest-list-test-1' });
    expect(chain.select).toHaveBeenCalledTimes(1);
    expect(chain.select).toHaveBeenCalledWith(LIST_FIELDS);
    expect(chain.populate).toHaveBeenCalledTimes(1);
    expect(chain.populate).toHaveBeenCalledWith('job', 'company role');
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('combines jobId filter with slim select and slim job populate when view=list&jobId= is requested', async () => {
    const jobId = '65f000000000000000000001';
    const res = await request(app)
      .get(`/api/resumes?view=list&jobId=${jobId}`)
      .set('Cookie', GUEST_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(sampleListRows);
    expect(Resume.find).toHaveBeenCalledWith({ owner: 'guest-list-test-1', job: jobId });
    expect(chain.select).toHaveBeenCalledTimes(1);
    expect(chain.select).toHaveBeenCalledWith(LIST_FIELDS);
    expect(chain.populate).toHaveBeenCalledTimes(1);
    expect(chain.populate).toHaveBeenCalledWith('job', 'company role');
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('omits select and populates full job (single arg) when view is omitted', async () => {
    const res = await request(app)
      .get('/api/resumes')
      .set('Cookie', GUEST_COOKIE);

    expect(res.status).toBe(200);
    expect(res.body).toEqual(sampleListRows);
    expect(Resume.find).toHaveBeenCalledWith({ owner: 'guest-list-test-1' });
    expect(chain.select).not.toHaveBeenCalled();
    expect(chain.populate).toHaveBeenCalledTimes(1);
    expect(chain.populate).toHaveBeenCalledWith('job');
    expect(chain.populate.mock.calls[0]).toEqual(['job']);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('preserves full query with jobId filter when view is omitted', async () => {
    const jobId = '65f000000000000000000001';
    const res = await request(app)
      .get(`/api/resumes?jobId=${jobId}`)
      .set('Cookie', GUEST_COOKIE);

    expect(res.status).toBe(200);
    expect(Resume.find).toHaveBeenCalledWith({ owner: 'guest-list-test-1', job: jobId });
    expect(chain.select).not.toHaveBeenCalled();
    expect(chain.populate).toHaveBeenCalledTimes(1);
    expect(chain.populate.mock.calls[0]).toEqual(['job']);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('falls back to legacy full query for unrecognized view values', async () => {
    const res = await request(app)
      .get('/api/resumes?view=full')
      .set('Cookie', GUEST_COOKIE);

    expect(res.status).toBe(200);
    expect(chain.select).not.toHaveBeenCalled();
    expect(chain.populate).toHaveBeenCalledTimes(1);
    expect(chain.populate.mock.calls[0]).toEqual(['job']);
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });
});
