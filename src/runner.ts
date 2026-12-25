import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { childEnv, type Config } from './config.js';
import type { AgentName, Workspace } from './workspace.js';

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cache_read_tokens: number;
  total_tokens: number;
}

export interface DeniedAction {
  action: string;
  display_name?: string;
}

/** The `--output-format json` envelope; stream-json's `result` event carries the same fields. */
export interface Envelope {
  conversation_id: string;
  status: string;
  response: string;
  error?: string;
  /** Why a turn ended early: print_timeout, interrupted or error. Absent after a normal finish. */
  finished_reason?: string;
  duration_seconds?: number;
  num_turns?: number;
  usage?: Usage;
  structured_output?: unknown;
  denied_actions?: DeniedAction[];
  command?: { name: string; data: unknown };
}

export interface ToolEvent {
  stepIndex: number;
  name: string;
  /** Last state seen: ACTIVE, DONE or ERROR. */
  state: string;
  params: Record<string, unknown>;
  output?: string;
  error?: { type?: string; message?: string };
}

export type RunStatus = 'ok' | 'error' | 'timeout' | 'denied' | 'empty' | 'agent_mismatch' | 'guard_missing' | 'wrong_account';

export interface RunResult {
  status: RunStatus;
  ok: boolean;
  response: string;
  responseSource: 'envelope' | 'transcript' | 'none';
  conversationId: string;
  usage: Usage;
  durationSeconds: number;
  wallMs: number;
  exitCode: number | null;
  toolEvents: ToolEvent[];
  deniedActions: DeniedAction[];
  error?: string;
  stderr: string;
  agent: AgentName;
  model: string;
}

export interface RunSpec {
  agent: AgentName;
  model: string;
  prompt: string;
  printTimeoutSec: number;
  workspace: Workspace;
  /** Parent env for the child; scrubbed before use. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  onSpawn?: (pid: number) => void;
}

export const ZERO_USAGE: Usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };

/** Longer prompts go through stdin (`--input-format stream-json`) to stay clear of the 32k command-line limit. */
export const MAX_ARGV_PROMPT_CHARS = 24_000;

const PRINT_TIMEOUT_RE = /print timeout after/i;

/** agy 1.2 logs "consumerOAuth: authenticated successfully as <email>", 1.3 "OAuth: …". */
const SIGNED_IN_RE = /authenticated successfully as ([^\s@]+@[^\s,;]+?)[.,;]?(?=\s|$)/gim;

/** Accounts agy's log says it signed in as, lowercased. agy doesn't log this on every run (silent auth). */
export function loggedAccounts(logFile: string): string[] {
  if (!existsSync(logFile)) return [];
  return [...readFileSync(logFile, 'utf8').matchAll(SIGNED_IN_RE)].map((m) => m[1]!.toLowerCase());
}

/** The first logged account that isn't the configured one, if any. No configured account: never a mismatch. */
export function accountMismatch(cfg: Config, logFile: string): string | undefined {
  if (!cfg.agyAccount) return undefined;
  const want = cfg.agyAccount.toLowerCase();
  return loggedAccounts(logFile).find((a) => a !== want);
}

function wrongAccountError(cfg: Config, seen: string): string {
  return `agy is signed in as ${seen}, not ${cfg.agyAccount} (AGY_ACCOUNT). Run agy, then /logout, and sign in with ${cfg.agyAccount}.`;
}

/** Parses a `--output-format json` stdout: the last line that is a JSON object with a status. */
export function parseJsonEnvelope(stdout: string): Envelope | undefined {
  const lines = stdout.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const j = JSON.parse(line);
      if (j && typeof j === 'object' && typeof j.status === 'string') return j as Envelope;
    } catch {}
  }
  return undefined;
}

/** Folds stream-json events as they arrive. */
export class StreamState {
  init?: { cwd?: string; agent?: string; model?: string; tools?: string[] };
  result?: Envelope;
  conversationId = '';
  readonly tools = new Map<number, ToolEvent>();
  firstModelUsage?: Usage;
  private buffer = '';

  constructor(private readonly onFirstModelStep?: (usage: Usage) => void) {}

  push(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (line) this.line(line);
    }
  }

  end(): void {
    const rest = this.buffer.trim();
    this.buffer = '';
    if (rest) this.line(rest);
  }

  private line(line: string): void {
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      return;
    }
    if (e?.conversation_id && !this.conversationId) this.conversationId = e.conversation_id;
    if (e?.event === 'init') this.init = e.init;
    else if (e?.event === 'result') {
      this.result = e.result;
      if (e.result?.conversation_id) this.conversationId = e.result.conversation_id;
    } else if (e?.event === 'step_update') {
      const s = e.step_update ?? {};
      if (s.conversation_id && !this.conversationId) this.conversationId = s.conversation_id;
      if (s.step_type === 'tool') {
        const prev = this.tools.get(s.step_index);
        const info = s.tool_info ?? {};
        this.tools.set(s.step_index, {
          stepIndex: s.step_index,
          name: info.name ?? s.tool_name ?? prev?.name ?? '',
          state: s.state ?? prev?.state ?? '',
          params: info.parameters ?? prev?.params ?? {},
          output: info.output ?? prev?.output,
          error: info.error ?? prev?.error,
        });
      } else if (s.step_type === 'agent_response' && s.state === 'DONE' && s.usage && !this.firstModelUsage) {
        this.firstModelUsage = s.usage;
        this.onFirstModelStep?.(s.usage);
      }
    } else if (e && typeof e.status === 'string' && !e.event) {
      // A plain json envelope (e.g. /usage, or an early error before streaming starts).
      this.result = e;
    }
  }

  toolEvents(): ToolEvent[] {
    return [...this.tools.values()].sort((a, b) => a.stepIndex - b.stepIndex);
  }
}

export function brainDir(cfg: Config, conversationId: string): string {
  return join(cfg.agyAppDir, 'brain', conversationId);
}

/** Final answer from the transcript: the last planner response that has text and no tool calls. */
export function readTranscriptAnswer(cfg: Config, conversationId: string): string | undefined {
  if (!conversationId) return undefined;
  const path = join(brainDir(cfg, conversationId), '.system_generated', 'logs', 'transcript.jsonl');
  if (!existsSync(path)) return undefined;
  let answer: string | undefined;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line);
      if (j.type === 'PLANNER_RESPONSE' && typeof j.content === 'string' && j.content.trim() && !(j.tool_calls?.length > 0)) answer = j.content;
    } catch {}
  }
  return answer;
}

export function guardRan(ws: Workspace): boolean {
  if (!existsSync(ws.guardLog)) return false;
  return readFileSync(ws.guardLog, 'utf8').split(/\r?\n/).some((l) => l.includes('"event":"PreInvocation"'));
}

/**
 * Finished tool calls that guard.log has no "allow" for. agy lets a call through when the hook crashes or
 * times out, so the log is the only proof that the guard checked it.
 */
export function unguardedTools(ws: Workspace, events: ToolEvent[]): string[] {
  const allowed = new Map<string, number>();
  for (const line of existsSync(ws.guardLog) ? readFileSync(ws.guardLog, 'utf8').split(/\r?\n/) : []) {
    try {
      const j = JSON.parse(line);
      if (j.event === 'PreToolUse' && j.out?.decision === 'allow') allowed.set(j.tool, (allowed.get(j.tool) ?? 0) + 1);
    } catch {}
  }
  const unguarded: string[] = [];
  for (const e of events) {
    if (e.state === 'ERROR') continue;
    const left = allowed.get(e.name) ?? 0;
    if (left > 0) allowed.set(e.name, left - 1);
    else unguarded.push(e.name);
  }
  return unguarded;
}

export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
    else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
      resolve();
    }
  });
}

/**
 * Sent with --settings, which applies to this run only and is never saved. It is agy's own wall behind the
 * guard hook: agy would otherwise run headless jobs in Auto mode, which executes shell commands unasked.
 */
export function runSettings(cfg: Config): string {
  const deny = ['command(*)', 'write_file(*)', ...cfg.blockedDirs.map((d) => `read_file(${d})`)];
  return JSON.stringify({ agentMode: '', permissions: { deny } });
}

function buildArgs(cfg: Config, spec: RunSpec, viaStdin: boolean): string[] {
  const common = [
    '--agent', spec.agent,
    '--model', spec.model,
    '--output-format', 'stream-json',
    '--print-timeout', `${spec.printTimeoutSec}s`,
    '--disable-slash-commands',
    '--settings', runSettings(cfg),
    '--log-file', join(spec.workspace.dir, 'agy.log'),
  ];
  // agy's -p consumes the next token, so in stdin mode it must be the empty `-p=`.
  return viaStdin
    ? [...cfg.agyPrefixArgs, '--input-format', 'stream-json', ...common, '-p=']
    : [...cfg.agyPrefixArgs, '-p', spec.prompt, ...common];
}

/** Runs one agy turn in the job workspace and classifies the outcome. Never throws for agy failures. */
export function runAgy(cfg: Config, spec: RunSpec): Promise<RunResult> {
  const viaStdin = spec.prompt.length > MAX_ARGV_PROMPT_CHARS;
  const t0 = Date.now();

  return new Promise((resolve) => {
    let canaryTripped = false;
    let hardKilled = false;
    const state = new StreamState((usage) => {
      const promptTokens = Math.ceil(spec.prompt.length / 3);
      if (usage.input_tokens - promptTokens > cfg.agentCanaryMaxTokens) {
        canaryTripped = true;
        void killTree(child.pid!);
      }
    });

    const child = spawn(cfg.agyBin, buildArgs(cfg, spec, viaStdin), {
      cwd: spec.workspace.dir,
      env: childEnv(spec.env ?? process.env),
      stdio: [viaStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    if (child.pid) spec.onSpawn?.(child.pid);
    if (viaStdin) child.stdin!.end(JSON.stringify({ event: 'user', message: { content: spec.prompt } }) + '\n');

    let stderr = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => state.push(d));
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      if (stderr.length < 64_000) stderr += d;
    });

    const hardTimer = setTimeout(() => {
      hardKilled = true;
      if (child.pid) void killTree(child.pid);
    }, spec.printTimeoutSec * 1000 + cfg.killGraceMs);

    let settled = false;
    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      state.end();
      const env = state.result;
      const conversationId = state.conversationId || env?.conversation_id || '';
      const base: RunResult = {
        status: 'ok',
        ok: true,
        response: env?.response ?? '',
        responseSource: env?.response ? 'envelope' : 'none',
        conversationId,
        usage: env?.usage ?? ZERO_USAGE,
        durationSeconds: env?.duration_seconds ?? 0,
        wallMs: Date.now() - t0,
        exitCode,
        toolEvents: state.toolEvents(),
        deniedActions: env?.denied_actions ?? [],
        stderr,
        agent: spec.agent,
        model: spec.model,
      };
      const fail = (status: RunStatus, error: string): RunResult => ({ ...base, status, ok: false, error });
      const withTranscript = (r: RunResult): RunResult => {
        if (r.response) return r;
        const text = readTranscriptAnswer(cfg, conversationId);
        return text ? { ...r, response: text, responseSource: 'transcript' } : r;
      };

      // A run that broke a safety check hands back no text, so nothing from it can be used by mistake.
      const discard = (r: RunResult, status: RunStatus, error: string): RunResult => ({ ...r, status, ok: false, response: '', responseSource: 'none', error: `${error} Result discarded.` });

      let result: RunResult;
      if (spawnError) result = fail('error', `Could not start agy (${cfg.agyBin}): ${spawnError.message}`);
      else if (canaryTripped) {
        result = fail('agent_mismatch', `agy did not load the "${spec.agent}" agent (first step used ${state.firstModelUsage?.input_tokens} input tokens, which looks like the default agent with every tool). Run killed.`);
      } else if (hardKilled) result = withTranscript(fail('timeout', `Hard timeout: killed after ${Math.round((Date.now() - t0) / 1000)} s.`));
      else if (!env) result = fail('error', `agy exited ${exitCode} without a result. ${stderr.trim().slice(-800)}`.trim());
      else if (env.finished_reason === 'print_timeout' || PRINT_TIMEOUT_RE.test(stderr)) result = withTranscript(fail('timeout', `agy print-timeout (${spec.printTimeoutSec}s) hit with the turn in progress.`));
      else if (env.status !== 'SUCCESS') result = fail('error', env.error || `agy returned status ${env.status}`);
      else if (!base.response) {
        const recovered = withTranscript(base);
        if (recovered.response) result = recovered;
        else if (base.deniedActions.length > 0) result = fail('denied', `agy soft-denied ${base.deniedActions.map((d) => d.action).join(', ')} and produced no output. ${stderr.trim()}`.trim());
        else result = fail('empty', 'agy finished with an empty response and nothing in the transcript.');
      } else result = base;

      // A guard that never ran means hooks.json failed to load, and agy fails open in that case.
      if (result.ok && (result.usage.total_tokens > 0 || result.toolEvents.length > 0) && !guardRan(spec.workspace)) {
        result = discard(result, 'guard_missing', 'The guard hook did not run (no PreInvocation in guard.log).');
      }
      const unguarded = result.ok ? unguardedTools(spec.workspace, result.toolEvents) : [];
      if (unguarded.length) {
        result = discard(result, 'guard_missing', `The guard hook did not check ${unguarded.join(', ')}.`);
      }
      // Checked last: running on the wrong account matters more than how the run went.
      const other = accountMismatch(cfg, join(spec.workspace.dir, 'agy.log'));
      if (other) result = discard(result, 'wrong_account', wrongAccountError(cfg, other));
      resolve(result);
    };

    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
  });
}

export interface QuotaBucket {
  group: string;
  id: string;
  window: string;
  /** agy leaves out what it doesn't know, and the reset time of a window that hasn't been used. */
  remaining_fraction?: number;
  reset_time?: string;
}

/**
 * `agy -p /usage` is handled by the CLI itself: zero tokens, no agent, no workspace needed. Its log
 * (rewritten each call) tells which account the quota belongs to, when agy logs the sign-in.
 */
export function runUsage(cfg: Config, cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<{ buckets: QuotaBucket[]; raw: Envelope; account?: string }> {
  const logFile = join(cwd, 'agy-usage.log');
  rmSync(logFile, { force: true });
  return new Promise((resolve, reject) => {
    const child = spawn(cfg.agyBin, [...cfg.agyPrefixArgs, '-p', '/usage', '--output-format', 'json', '--print-timeout', '60s', '--log-file', logFile], {
      cwd,
      env: childEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
    let out = '';
    let err = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr!.setEncoding('utf8').on('data', (d: string) => (err += d));
    const timer = setTimeout(() => child.pid && void killTree(child.pid), 90_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const env = parseJsonEnvelope(out);
      const data = env?.command?.data as { groups?: { name: string; buckets: Omit<QuotaBucket, 'group'>[] }[] } | undefined;
      if (!env || env.status !== 'SUCCESS' || !data?.groups) {
        reject(new Error(`agy /usage failed: ${env?.error ?? (err.trim() || out.trim()).slice(0, 500)}`));
        return;
      }
      const other = accountMismatch(cfg, logFile);
      if (other) {
        reject(new Error(wrongAccountError(cfg, other)));
        return;
      }
      const buckets = data.groups.flatMap((g) =>
        g.buckets.map((b) => ({ group: g.name, id: b.id, window: b.window, remaining_fraction: b.remaining_fraction, reset_time: b.reset_time })),
      );
      resolve({ buckets, raw: env, account: loggedAccounts(logFile).at(-1) });
    });
  });
}
