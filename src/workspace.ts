import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, copyFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';
import { PolicyError, assertAllowedPath } from './policy.js';

export type AgentName = 'researcher' | 'reader' | 'imager' | 'asker';

/** Tools agy may run per job. The guard denies everything else, including agy's always-injected manage_task. */
export type AllowedTool = 'search_web' | 'read_url_content' | 'view_file' | 'generate_image';

export interface Workspace {
  dir: string;
  agentsDir: string;
  inputsDir: string;
  guardLog: string;
}

/** templates/ sits next to both src/ and dist/. */
export const TEMPLATES_DIR = fileURLToPath(new URL('../templates/', import.meta.url));

export function workRoot(cfg: Config): string {
  return join(cfg.bridgeHome, 'work');
}

export function createWorkspace(cfg: Config, jobId: string, allow: AllowedTool[]): Workspace {
  const dir = join(workRoot(cfg), jobId);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(TEMPLATES_DIR, '.agents'), join(dir, '.agents'), { recursive: true });
  const agentsDir = join(dir, '.agents');
  writeFileSync(join(agentsDir, 'guard-allow.json'), JSON.stringify(allow));
  return { dir, agentsDir, inputsDir: join(dir, 'inputs'), guardLog: join(agentsDir, 'guard.log') };
}

/** Personal-content and size checks for a local input; returns the resolved path. */
export function checkInputFile(cfg: Config, source: string): string {
  const path = assertAllowedPath(source, cfg.blockedDirs);
  let size: number;
  try {
    const st = statSync(path);
    if (!st.isFile()) throw new PolicyError(`Not a file: ${source}`);
    size = st.size;
  } catch (e) {
    if (e instanceof PolicyError) throw e;
    throw new PolicyError(`Cannot read ${source}: ${(e as Error).message}`);
  }
  if (size > cfg.maxInputBytes) {
    throw new PolicyError(`File is ${(size / 1024 / 1024).toFixed(1)} MB; the limit is ${Math.round(cfg.maxInputBytes / 1024 / 1024)} MB.`);
  }
  return path;
}

/** Copies a local input into the workspace so view_file never needs to leave it. */
export function copyInput(cfg: Config, ws: Workspace, source: string): string {
  const path = checkInputFile(cfg, source);
  mkdirSync(ws.inputsDir, { recursive: true });
  const dest = join(ws.inputsDir, basename(path));
  copyFileSync(path, dest);
  return dest;
}

export function removeWorkspace(ws: Workspace): void {
  rmSync(ws.dir, { recursive: true, force: true });
}

/** Failed runs keep their workspace for debugging; drop those older than the TTL. */
export function pruneWorkspaces(cfg: Config, now = Date.now()): number {
  const root = workRoot(cfg);
  if (!existsSync(root)) return 0;
  const cutoff = now - cfg.failedWorkspaceTtlDays * 24 * 3600 * 1000;
  let removed = 0;
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    try {
      if (statSync(dir).mtimeMs < cutoff) {
        rmSync(dir, { recursive: true, force: true });
        removed++;
      }
    } catch {}
  }
  return removed;
}
