import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JobStore, RunQueue, awaitBudget, startJob } from '../src/jobs.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
let store: JobStore;
beforeEach(() => {
  t = makeTestEnv();
  store = new JobStore(join(t.cfg.bridgeHome, 'jobs'));
});
afterEach(() => t.cleanup());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('job store', () => {
  it('persists jobs as JSON and rejects malformed ids', () => {
    const job = store.create('gemini_ask', { prompt: 'hi' });
    expect(job.id).toMatch(/^g-\d{8}-\d{6}-[0-9a-f]{6}$/);
    store.update(job.id, { status: 'running' });
    expect(store.get(job.id)?.status).toBe('running');
    expect(store.get('../../etc/passwd')).toBeUndefined();
  });

  it('can be read from another process', () => {
    const job = store.create('gemini_research', { question: 'q' });
    store.update(job.id, { status: 'succeeded', result: 'done', result_path: 'C:\\x.md' });
    const script = fileURLToPath(new URL('./helpers/read-job.ts', import.meta.url));
    const tsx = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));
    const out = execFileSync(process.execPath, [tsx, script, store.dir, job.id], { encoding: 'utf8' });
    const seen = JSON.parse(out);
    expect(seen).toMatchObject({ id: job.id, status: 'succeeded', result: 'done', result_path: 'C:\\x.md' });
  });

  it('marks unfinished jobs of a dead bridge as failed on startup, and leaves live ones alone', () => {
    const dead = store.create('gemini_research', {});
    store.update(dead.id, { status: 'running', bridge_pid: 999_999, agy_pid: 999_998 });
    const live = store.create('gemini_research', {});
    store.update(live.id, { status: 'running' });
    const killed: number[] = [];
    const failed = store.recover((pid) => pid === process.pid || pid === 999_998, (pid) => killed.push(pid));
    expect(failed.map((j) => j.id)).toEqual([dead.id]);
    expect(store.get(dead.id)).toMatchObject({ status: 'failed', error: 'bridge restarted' });
    expect(store.get(live.id)?.status).toBe('running');
    expect(killed).toEqual([999_998]);
  });
});

describe('queue and sync budget', () => {
  it('runs one job at a time', async () => {
    const queue = new RunQueue();
    const order: string[] = [];
    const a = queue.run(async () => {
      order.push('a-start');
      await sleep(80);
      order.push('a-end');
    });
    const b = queue.run(async () => {
      order.push('b-start');
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start']);
  });

  it('keeps going after a failed job', async () => {
    const queue = new RunQueue();
    const failed = startJob(store, queue, 'x', {}, async () => {
      throw new Error('boom');
    });
    const ok = startJob(store, queue, 'x', {}, async () => ({ result: 'fine' }));
    expect((await failed.done).status).toBe('failed');
    expect((await failed.done).error).toBe('boom');
    expect((await ok.done).result).toBe('fine');
  });

  it('hands off to a background job past the budget, which then completes', async () => {
    const { job, done } = startJob(store, new RunQueue(), 'gemini_research', {}, async () => {
      await sleep(300);
      return { result: 'late answer' };
    });
    expect(await awaitBudget(done, 50)).toBeUndefined();
    expect(['queued', 'running']).toContain(store.get(job.id)?.status);
    await done;
    expect(store.get(job.id)).toMatchObject({ status: 'succeeded', result: 'late answer' });
  });
});
