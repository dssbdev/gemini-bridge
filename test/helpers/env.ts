import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type Config } from '../../src/config.js';

export const FAKE_AGY = fileURLToPath(new URL('../fake-agy.mjs', import.meta.url));

export interface TestEnv {
  root: string;
  cfg: Config;
  cleanup: () => void;
}

/** A config whose agy is fake-agy.mjs and whose every directory lives under a fresh temp root. */
export function makeTestEnv(overrides: Partial<Config> = {}): TestEnv {
  const root = mkdtempSync(join(tmpdir(), 'gemini-bridge-test-'));
  const base = loadConfig({ USERPROFILE: root, LOCALAPPDATA: join(root, 'LocalAppData') });
  const cfg: Config = {
    ...base,
    agyBin: process.execPath,
    agyPrefixArgs: [FAKE_AGY],
    agyAppDir: join(root, 'agy-app'),
    bridgeHome: join(root, 'bridge-home'),
    vaultDir: join(root, 'vault'),
    imageDir: join(root, 'images'),
    killGraceMs: 1_500,
    syncBudgetMs: 20_000,
    blockedDirs: [join(root, 'Documents', 'Work'), ...loadConfig().blockedDirs],
    ...overrides,
  };
  mkdirSync(cfg.agyAppDir, { recursive: true });
  process.env.FAKE_AGY_APPDIR = cfg.agyAppDir;
  process.env.FAKE_AGY_MODE = 'ok';
  delete process.env.FAKE_AGY_SLOW_MS;
  delete process.env.FAKE_AGY_ACCOUNT;
  return { root, cfg, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
