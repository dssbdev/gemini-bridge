import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';
import type { RunResult, Usage } from './runner.js';

export interface RunLogEntry {
  ts: string;
  job_id: string;
  tool: string;
  agent: string;
  model: string;
  status: string;
  duration_seconds: number;
  wall_seconds: number;
  usage: Usage;
  conversation_id: string;
}

export function runLogPath(cfg: Config): string {
  return join(cfg.bridgeHome, 'runs.jsonl');
}

export function logRun(cfg: Config, jobId: string, tool: string, run: RunResult): void {
  const entry: RunLogEntry = {
    ts: new Date().toISOString(),
    job_id: jobId,
    tool,
    agent: run.agent,
    model: run.model,
    status: run.status,
    duration_seconds: run.durationSeconds,
    wall_seconds: Math.round(run.wallMs / 100) / 10,
    usage: run.usage,
    conversation_id: run.conversationId,
  };
  mkdirSync(cfg.bridgeHome, { recursive: true });
  appendFileSync(runLogPath(cfg), JSON.stringify(entry) + '\n');
}

export interface DayTotals {
  runs: number;
  failed: number;
  tokens: number;
  byTool: Record<string, { runs: number; tokens: number }>;
}

/** Totals for runs logged on the local calendar day of `now`. */
export function todayTotals(cfg: Config, now = new Date()): DayTotals {
  const totals: DayTotals = { runs: 0, failed: 0, tokens: 0, byTool: {} };
  const path = runLogPath(cfg);
  if (!existsSync(path)) return totals;
  const day = now.toDateString();
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let e: RunLogEntry;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (new Date(e.ts).toDateString() !== day) continue;
    const tokens = e.usage?.total_tokens ?? 0;
    totals.runs++;
    totals.tokens += tokens;
    if (e.status !== 'ok') totals.failed++;
    const t = (totals.byTool[e.tool] ??= { runs: 0, tokens: 0 });
    t.runs++;
    t.tokens += tokens;
  }
  return totals;
}
