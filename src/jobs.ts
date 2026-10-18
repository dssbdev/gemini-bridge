import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Usage } from './runner.js';

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface JobRecord {
  id: string;
  tool: string;
  params: Record<string, unknown>;
  status: JobStatus;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  /** The bridge process that owns the job; recovery uses it to spot orphans. */
  bridge_pid: number;
  agy_pid?: number;
  conversation_id?: string;
  usage?: Usage;
  /** The text the tool returns once done. */
  result?: string;
  /** Saved file (vault note or image), when there is one. */
  result_path?: string;
  error?: string;
}

const ID_RE = /^g-\d{8}-\d{6}-[0-9a-f]{6}$/;

export function newJobId(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `g-${stamp}-${randomBytes(3).toString('hex')}`;
}

export function isPidAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function writeAtomic(path: string, data: string): void {
  const tmp = `${path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, data);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (e) {
      // Windows can briefly refuse a rename while another process reads the target.
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

/** Jobs persist as one JSON file each, so the Claude Code and Claude Desktop instances can read each other's jobs. */
export class JobStore {
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private path(id: string): string {
    if (!ID_RE.test(id)) throw new Error(`Invalid job id: ${id}`);
    return join(this.dir, `${id}.json`);
  }

  create(tool: string, params: Record<string, unknown>): JobRecord {
    const job: JobRecord = { id: newJobId(), tool, params, status: 'queued', created_at: new Date().toISOString(), bridge_pid: process.pid };
    writeAtomic(this.path(job.id), JSON.stringify(job, null, 2));
    return job;
  }

  get(id: string): JobRecord | undefined {
    let path: string;
    try {
      path = this.path(id);
    } catch {
      return undefined;
    }
    if (!existsSync(path)) return undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        return JSON.parse(readFileSync(path, 'utf8')) as JobRecord;
      } catch (e) {
        if (attempt >= 3) throw e;
      }
    }
  }

  update(id: string, patch: Partial<JobRecord>): JobRecord {
    const current = this.get(id);
    if (!current) throw new Error(`No such job: ${id}`);
    const next = { ...current, ...patch, id };
    writeAtomic(this.path(id), JSON.stringify(next, null, 2));
    return next;
  }

  list(): JobRecord[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => this.get(f.slice(0, -5)))
      .filter((j): j is JobRecord => !!j);
  }

  /** At startup: unfinished jobs whose owning bridge is gone failed with it. Their agy run is killed if still alive. */
  recover(isAlive: (pid: number | undefined) => boolean = isPidAlive, kill?: (pid: number) => void): JobRecord[] {
    const failed: JobRecord[] = [];
    for (const job of this.list()) {
      if ((job.status !== 'running' && job.status !== 'queued') || isAlive(job.bridge_pid)) continue;
      if (job.agy_pid && isAlive(job.agy_pid)) kill?.(job.agy_pid);
      failed.push(this.update(job.id, { status: 'failed', error: 'bridge restarted', finished_at: new Date().toISOString() }));
    }
    return failed;
  }
}

/** One agy run at a time per bridge process. */
export class RunQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

export interface JobOutcome {
  result: string;
  result_path?: string;
}

/** Creates a job and queues its work. `done` resolves with the final record and never rejects. */
export function startJob(
  store: JobStore,
  queue: RunQueue,
  tool: string,
  params: Record<string, unknown>,
  work: (job: JobRecord) => Promise<JobOutcome>,
): { job: JobRecord; done: Promise<JobRecord> } {
  const job = store.create(tool, params);
  const finish = (patch: Partial<JobRecord>): JobRecord => {
    const final = { finished_at: new Date().toISOString(), ...patch };
    try {
      return store.update(job.id, final);
    } catch (e) {
      // The caller still gets an answer even if the job file cannot be written.
      return { ...job, ...final, error: [patch.error, `job store write failed: ${(e as Error).message}`].filter(Boolean).join('; ') };
    }
  };
  const done = queue
    .run(async () => {
      store.update(job.id, { status: 'running', started_at: new Date().toISOString() });
      return work(store.get(job.id) ?? job);
    })
    .then(
      (outcome) => finish({ status: 'succeeded', ...outcome }),
      (err: unknown) => finish({ status: 'failed', error: err instanceof Error ? err.message : String(err) }),
    );
  return { job, done };
}

/** Waits for the job up to the sync budget; undefined means it is still going and the caller hands back the id. */
export function awaitBudget(done: Promise<JobRecord>, budgetMs: number): Promise<JobRecord | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), budgetMs);
    done.then((job) => {
      clearTimeout(timer);
      resolve(job);
    });
  });
}
