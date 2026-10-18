import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Config } from '../config.js';
import { awaitBudget, startJob, type JobOutcome, type JobRecord, type JobStore, type RunQueue } from '../jobs.js';
import { PolicyError } from '../policy.js';
import { logRun } from '../runlog.js';
import { runAgy, type RunResult } from '../runner.js';
import { createWorkspace, removeWorkspace, type AgentName, type AllowedTool, type Workspace } from '../workspace.js';

export interface BridgeContext {
  cfg: Config;
  store: JobStore;
  queue: RunQueue;
  log: (msg: string) => void;
}

/** For tool descriptions: which directories the bridge refuses, if any are configured. */
export function blockedSentence(cfg: Config): string {
  return cfg.blockedDirs.length ? `Paths under ${cfg.blockedDirs.join(' or ')} are refused.` : '';
}

export function text(body: string, isError = false): CallToolResult {
  return { content: [{ type: 'text', text: body }], ...(isError ? { isError: true } : {}) };
}

/** Policy refusals are answered immediately instead of becoming failed jobs. */
export function refusal(e: unknown): CallToolResult {
  if (e instanceof PolicyError) return text(e.message, true);
  throw e;
}

export function modelSlug(cfg: Config, choice: 'flash' | 'pro' | undefined, deep = false): string {
  if (choice === 'pro') return cfg.modelPro;
  return deep ? cfg.modelFlashDeep : cfg.modelFlash;
}

export function footer(run: RunResult, jobId: string): string {
  return `---\nGemini \`${run.model}\` · ${Math.round(run.durationSeconds || run.wallMs / 1000)} s · ${run.usage.total_tokens.toLocaleString('en-GB')} tokens · conversation \`${run.conversationId || 'n/a'}\` · job \`${jobId}\``;
}

export function failureMessage(run: RunResult): string {
  const hints: Partial<Record<RunResult['status'], string>> = {
    timeout: 'Try a narrower question, or depth "quick".',
    denied: 'agy wanted a permission headless mode cannot grant.',
    agent_mismatch: 'Check that templates/.agents/agents/ is intact.',
    guard_missing: 'Check templates/.agents/hooks.json.',
    wrong_account: 'Sign agy in with the right account: run agy, then /logout.',
  };
  const partial = run.response ? `\n\nPartial output recovered:\n\n${run.response}` : '';
  return `Gemini run ${run.status}: ${run.error ?? 'unknown error'}${hints[run.status] ? ` ${hints[run.status]}` : ''}${partial}`;
}

export interface AgyJobSpec {
  agent: AgentName;
  model: string;
  prompt: string;
  printTimeoutSec: number;
  allow: AllowedTool[];
  /** Runs after the workspace exists, before agy starts; may rewrite the prompt (e.g. to point at a copied input). */
  prepare?: (ws: Workspace) => string | void;
}

/**
 * One agy run inside a fresh workspace: records pid, usage and conversation on the job, logs runs.jsonl,
 * deletes the workspace on success and keeps it after a failure for debugging.
 */
export async function runInWorkspace(ctx: BridgeContext, job: JobRecord, spec: AgyJobSpec): Promise<RunResult> {
  const ws = createWorkspace(ctx.cfg, job.id, spec.allow);
  let prompt = spec.prompt;
  try {
    prompt = spec.prepare?.(ws) ?? prompt;
  } catch (e) {
    removeWorkspace(ws);
    throw e;
  }
  const run = await runAgy(ctx.cfg, {
    agent: spec.agent,
    model: spec.model,
    prompt,
    printTimeoutSec: spec.printTimeoutSec,
    workspace: ws,
    onSpawn: (pid) => ctx.store.update(job.id, { agy_pid: pid }),
  });
  ctx.store.update(job.id, { conversation_id: run.conversationId || undefined, usage: run.usage });
  try {
    logRun(ctx.cfg, job.id, job.tool, run);
  } catch (e) {
    ctx.log(`runs.jsonl write failed: ${(e as Error).message}`);
  }
  if (run.ok) removeWorkspace(ws);
  else ctx.log(`job ${job.id} ${run.status}: ${run.error}; workspace kept at ${ws.dir}`);
  return run;
}

/**
 * Every tool call is a job. Wait up to the sync budget; if it finishes, answer inline, otherwise hand
 * back the job id and let it keep running in the background.
 */
export async function runAsJob(
  ctx: BridgeContext,
  tool: string,
  params: Record<string, unknown>,
  label: string,
  work: (job: JobRecord) => Promise<JobOutcome>,
): Promise<CallToolResult> {
  const { job, done } = startJob(ctx.store, ctx.queue, tool, params, work);
  const finished = await awaitBudget(done, ctx.cfg.syncBudgetMs);
  if (!finished) {
    return text(
      [
        `${label} is still running as job \`${job.id}\` (status: running).`,
        `Poll it with gemini_job { "job_id": "${job.id}" } every minute or two; it keeps going in the background.`,
      ].join('\n'),
    );
  }
  return jobResultText(finished);
}

export function jobResultText(job: JobRecord): CallToolResult {
  if (job.status === 'succeeded') return text(job.result ?? (job.result_path ? `Done: ${job.result_path}` : 'Done.'));
  if (job.status === 'failed') return text(`Job \`${job.id}\` failed: ${job.error ?? 'unknown error'}`, true);
  return text(`Job \`${job.id}\` is ${job.status}.`);
}
