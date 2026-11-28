// The compile lock in latexService: one Tectonic process at a time, first-in
// first-out, with a bounded waiting line. execFile is mocked and each call is
// held open until the test finishes it, so the tests control exactly which
// "process" is running.
const fs = require('fs');
const { execFile } = require('child_process');

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const { compileLatex } = require('../services/latexService');

const doc = (body) => `\\documentclass{article}\\begin{document}${body}\\end{document}`;

// Every spawned "process": { body, finish(err) }.
let running;
let inFlight;
let maxInFlight;
let startOrder;

const until = async (cond, what = 'condition') => {
  for (let i = 0; i < 400; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  running = [];
  inFlight = 0;
  maxInFlight = 0;
  startOrder = [];
  execFile.mockReset();
  execFile.mockImplementation((cmd, args, opts, cb) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    // args = ['--untrusted', '--outdir', workDir, texPath]
    const source = fs.readFileSync(args[3], 'utf8');
    const body = source.replace(/^.*\\begin\{document\}/, '').replace(/\\end\{document\}.*$/, '');
    startOrder.push(body);
    running.push({
      body,
      finish: (err) => {
        inFlight -= 1;
        cb(err || null, { stdout: '', stderr: '' });
      },
    });
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  console.error.mockRestore();
});

// Finishes spawned processes one by one until `count` have run.
const drain = async (count) => {
  for (let i = 0; i < count; i++) {
    await until(() => running.length > i, `process ${i + 1} to start`);
    running[i].finish();
  }
};

describe('compile lock', () => {
  it('never runs more than one tectonic process at a time', async () => {
    const results = [compileLatex(doc('a')), compileLatex(doc('b')), compileLatex(doc('c'))];

    await until(() => running.length === 1, 'the first process');
    await settle();
    // The other two are waiting: they have not spawned anything.
    expect(execFile).toHaveBeenCalledTimes(1);

    await drain(3);
    await Promise.all(results);
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(1);
  });

  it('starts waiting compiles in the order they arrived', async () => {
    const results = ['one', 'two', 'three', 'four'].map((b) => compileLatex(doc(b)));
    await drain(4);
    await Promise.all(results);
    expect(startOrder).toEqual(['one', 'two', 'three', 'four']);
  });

  it('a failed compile releases the slot for the next one', async () => {
    const first = compileLatex(doc('fails'));
    const second = compileLatex(doc('next'));

    await until(() => running.length === 1, 'the first process');
    running[0].finish(new Error('tectonic crashed'));
    const firstResult = await first;
    expect(firstResult.success).toBe(false);

    await until(() => running.length === 2, 'the second process');
    running[1].finish();
    const secondResult = await second;
    // No PDF is produced by the mock, so this is a normal "no output" failure,
    // not a queue error: the point is that it ran.
    expect(secondResult.error).toBeUndefined();
    expect(maxInFlight).toBe(1);
  });

  it('an error thrown before the process starts still releases the slot', async () => {
    const mkdir = jest.spyOn(fs.promises, 'mkdir').mockRejectedValueOnce(new Error('disk full'));
    const broken = await compileLatex(doc('broken'));
    mkdir.mockRestore();
    expect(broken.success).toBe(false);
    expect(broken.error).toMatch(/disk full/);
    expect(execFile).not.toHaveBeenCalled();

    // The slot is free again: the next compile starts without anything to drain.
    const next = compileLatex(doc('after'));
    await until(() => running.length === 1, 'the next process');
    running[0].finish();
    await next;
    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('refuses the 12th concurrent compile: one running plus ten waiting is the limit', async () => {
    const admitted = [];
    for (let i = 0; i < 11; i++) admitted.push(compileLatex(doc(`job${i}`)));
    await until(() => running.length === 1, 'the first process');

    const refused = await compileLatex(doc('one-too-many'));
    expect(refused).toEqual({
      success: false,
      error: 'The compile queue is full. Try again in a moment.',
    });
    // Refusing spawned nothing and did not disturb the line.
    expect(execFile).toHaveBeenCalledTimes(1);

    await drain(11);
    await Promise.all(admitted);
    expect(execFile).toHaveBeenCalledTimes(11);
    expect(startOrder).not.toContain('one-too-many');
    expect(maxInFlight).toBe(1);
  });

  it('accepts a new compile again once a waiting position frees up', async () => {
    const admitted = [];
    for (let i = 0; i < 11; i++) admitted.push(compileLatex(doc(`job${i}`)));
    await until(() => running.length === 1, 'the first process');
    expect((await compileLatex(doc('refused'))).error).toMatch(/queue is full/);

    // Finish the running one: a waiter takes the slot, leaving nine waiting.
    running[0].finish();
    await admitted[0];
    await until(() => running.length === 2, 'the second process');

    const late = compileLatex(doc('late'));
    await drain(12);
    await Promise.all([...admitted, late]);
    expect(startOrder[startOrder.length - 1]).toBe('late');
  });

  it('rejects invalid input without taking a queue position, even when the queue is full', async () => {
    const admitted = [];
    for (let i = 0; i < 11; i++) admitted.push(compileLatex(doc(`job${i}`)));
    await until(() => running.length === 1, 'the first process');

    expect((await compileLatex('')).error).toBe('LaTeX code is required');
    expect((await compileLatex(doc('\\input{/etc/passwd}'))).error).toMatch(/disallowed file-inclusion/);

    await drain(11);
    await Promise.all(admitted);
  });

  it('reports how long each compile waited for the slot', async () => {
    const first = compileLatex(doc('first'));
    const second = compileLatex(doc('second'));

    await until(() => running.length === 1, 'the first process');
    await settle(60);
    running[0].finish();
    const firstResult = await first;

    await until(() => running.length === 2, 'the second process');
    running[1].finish();
    const secondResult = await second;

    // The second compile waited at least as long as the first one was held
    // open; the first took the free slot without waiting behind anything.
    // (No tight upper bound on the first: a loaded CI machine can be slow.)
    expect(secondResult.queueWaitMs).toBeGreaterThanOrEqual(50);
    expect(firstResult.queueWaitMs).toBeLessThan(secondResult.queueWaitMs);
  });

  it('kills a timed-out process with SIGKILL so it cannot hold the slot', async () => {
    const result = compileLatex(doc('x'));
    await until(() => running.length === 1, 'the process');
    const opts = execFile.mock.calls[0][2];
    expect(opts.timeout).toBe(30000);
    expect(opts.killSignal).toBe('SIGKILL');
    running[0].finish();
    await result;
  });
});
