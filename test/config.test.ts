import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONTENT_RULE, DEFAULT_RESEARCH_SUBDIR, loadConfig, loadDotEnv } from '../src/config.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

describe('config', () => {
  it('has no personal defaults: no account, no vault, nothing blocked', () => {
    const cfg = loadConfig({ USERPROFILE: 'C:\\Users\\you', LOCALAPPDATA: 'C:\\Users\\you\\AppData\\Local' });
    expect(cfg).toMatchObject({ agyAccount: '', vaultDir: '', blockedDirs: [], contentRule: DEFAULT_CONTENT_RULE, researchSubdir: DEFAULT_RESEARCH_SUBDIR });
    expect(cfg.agyBin).toBe(join('C:\\Users\\you\\AppData\\Local', 'agy', 'bin', 'agy.exe'));
    expect(cfg.imageDir).toBe(join('C:\\Users\\you', 'Pictures', 'gemini-bridge'));
  });

  it('loads .env without overriding what the MCP client passed', () => {
    const file = join(t.root, '.env');
    writeFileSync(
      file,
      ['# personal values', 'AGY_ACCOUNT=me@example.com', 'VAULT_DIR=C:\\Users\\you\\Vault', 'BLOCKED_DIRS=C:\\Users\\you\\Work;D:\\Clients', 'IMAGE_DIR=C:\\from-file'].join('\n'),
    );
    const env: NodeJS.ProcessEnv = { IMAGE_DIR: 'C:\\from-client' };
    expect(loadDotEnv(file, env).sort()).toEqual(['AGY_ACCOUNT', 'BLOCKED_DIRS', 'VAULT_DIR']);
    const cfg = loadConfig(env);
    expect(cfg.agyAccount).toBe('me@example.com');
    expect(cfg.vaultDir).toBe('C:\\Users\\you\\Vault');
    expect(cfg.blockedDirs).toEqual(['C:\\Users\\you\\Work', 'D:\\Clients']);
    expect(cfg.imageDir).toBe('C:\\from-client');
    expect(loadDotEnv(join(t.root, 'missing.env'), {})).toEqual([]);
  });

  it('.env.example documents every variable the config reads', () => {
    const source = readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8');
    const read = new Set([...source.matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]!));
    for (const os of ['USERPROFILE', 'LOCALAPPDATA']) read.delete(os);
    const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
    // Commented-out lines count: optional settings are shown as "# KEY=value".
    const documented = Object.keys(parseEnv(example.replace(/^# ?(?=[A-Z_]+=)/gm, '')));
    expect([...read].sort()).toEqual(documented.sort());
  });
});
