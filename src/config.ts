import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { parseEnv } from 'node:util';

export interface Config {
  /** agy executable. Tests point this at node and put fake-agy.mjs in agyPrefixArgs. */
  agyBin: string;
  agyPrefixArgs: string[];
  /** agy's app data dir: settings.json, brain/<conversation_id>/ transcripts and artifacts. */
  agyAppDir: string;
  /** The Google account agy must be signed in with. Empty: not checked. */
  agyAccount: string;
  /** Holds jobs/, work/ and runs.jsonl. */
  bridgeHome: string;
  /** Where saved research notes go (an Obsidian vault, say). Empty: research is answered inline only. */
  vaultDir: string;
  /** Folder inside vaultDir for saved research. */
  researchSubdir: string;
  imageDir: string;
  modelFlash: string;
  modelFlashDeep: string;
  modelPro: string;
  /** How long a tool call waits inline before handing back a job id. */
  syncBudgetMs: number;
  /** Hard wall clock per run is print-timeout plus this. */
  killGraceMs: number;
  /** First-step input tokens (minus the prompt) above this mean agy fell back to its default agent. */
  agentCanaryMaxTokens: number;
  maxInputBytes: number;
  /** Inputs under these directories are refused, as files or as paths pasted into text. */
  blockedDirs: string[];
  /** The sentence the tool descriptions use to tell Claude what must never be sent to Gemini. */
  contentRule: string;
  failedWorkspaceTtlDays: number;
}

/** With any of these present agy switches to API-key mode, which bills. */
export const SCRUBBED_ENV_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT'];

export const DEFAULT_RESEARCH_SUBDIR = join('50-Research', 'gemini-researches');

export const DEFAULT_CONTENT_RULE = 'Personal content only — never work code, client or customer data.';

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Fills `env` from a .env file without overriding anything already set, so the env an MCP client
 * passes wins. Returns the keys it set. A missing file is not an error.
 */
export function loadDotEnv(path: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(path)) return [];
  const parsed = parseEnv(readFileSync(path, 'utf8')) as Record<string, string>;
  const set: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] !== undefined) continue;
    env[key] = value;
    set.push(key);
  }
  return set;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = env.USERPROFILE || homedir();
  const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const blocked = (env.BLOCKED_DIRS ?? '').split(';').map((s) => s.trim()).filter(Boolean);
  return {
    agyBin: env.AGY_BIN || join(localAppData, 'agy', 'bin', 'agy.exe'),
    agyPrefixArgs: [],
    agyAppDir: env.AGY_APP_DIR || join(home, '.gemini', 'antigravity-cli'),
    agyAccount: (env.AGY_ACCOUNT ?? '').trim(),
    bridgeHome: env.BRIDGE_HOME || join(localAppData, 'gemini-bridge'),
    vaultDir: (env.VAULT_DIR ?? '').trim(),
    researchSubdir: env.RESEARCH_SUBDIR || DEFAULT_RESEARCH_SUBDIR,
    imageDir: env.IMAGE_DIR || join(home, 'Pictures', 'gemini-bridge'),
    modelFlash: env.MODEL_FLASH || 'gemini-3.8-flash-medium',
    modelFlashDeep: env.MODEL_FLASH_DEEP || 'gemini-3.8-flash-high',
    modelPro: env.MODEL_PRO || 'gemini-3.1-pro-high',
    syncBudgetMs: num(env.SYNC_BUDGET_MS, 150_000),
    killGraceMs: 60_000,
    agentCanaryMaxTokens: 8_000,
    maxInputBytes: 200 * 1024 * 1024,
    blockedDirs: blocked,
    contentRule: (env.CONTENT_RULE ?? '').trim() || DEFAULT_CONTENT_RULE,
    failedWorkspaceTtlDays: 7,
  };
}

/**
 * The env agy runs with: the parent env minus the API-key variables (matched case-insensitively, as
 * Windows does), with this node's directory first on PATH so the guard hook's `node` always resolves.
 */
export function childEnv(base: NodeJS.ProcessEnv, nodeDir = dirname(process.execPath)): Record<string, string> {
  const blocked = new Set(SCRUBBED_ENV_KEYS);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || blocked.has(k.toUpperCase())) continue;
    out[k] = v;
  }
  const pathKey = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  out[pathKey] = out[pathKey] ? `${nodeDir}${delimiter}${out[pathKey]}` : nodeDir;
  return out;
}
