import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureAgySettings } from '../src/settings.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

const path = () => join(t.cfg.agyAppDir, 'settings.json');
const read = () => JSON.parse(readFileSync(path(), 'utf8'));

describe('agy settings preflight', () => {
  it('creates the file with telemetry off and the read_url rule', () => {
    expect(ensureAgySettings(t.cfg.agyAppDir).changed).toBe(true);
    expect(read()).toEqual({ enableTelemetry: false, permissions: { allow: ['read_url(*)'] } });
  });

  it('restores telemetry off after an interactive session drops it, keeping other keys', () => {
    // The shape agy left behind during the spike.
    writeFileSync(path(), JSON.stringify({ colorScheme: 'tokyo night', trustedWorkspaces: ['C:\\Users\\you'], permissions: { allow: ['command(git)'], deny: ['x'] } }));
    ensureAgySettings(t.cfg.agyAppDir);
    expect(read()).toEqual({
      colorScheme: 'tokyo night',
      trustedWorkspaces: ['C:\\Users\\you'],
      permissions: { allow: ['command(git)', 'read_url(*)'], deny: ['x'] },
      enableTelemetry: false,
    });
  });

  it('flips telemetry back off if it was turned on', () => {
    writeFileSync(path(), JSON.stringify({ enableTelemetry: true, permissions: { allow: ['read_url(*)'] } }));
    expect(ensureAgySettings(t.cfg.agyAppDir).changed).toBe(true);
    expect(read().enableTelemetry).toBe(false);
  });

  it('is idempotent', () => {
    ensureAgySettings(t.cfg.agyAppDir);
    const before = readFileSync(path(), 'utf8');
    expect(ensureAgySettings(t.cfg.agyAppDir).changed).toBe(false);
    expect(readFileSync(path(), 'utf8')).toBe(before);
  });

  it('refuses to touch a file it cannot parse', () => {
    writeFileSync(path(), '{ "enableTelemetry": false, // comment\n}');
    expect(() => ensureAgySettings(t.cfg.agyAppDir)).toThrow(/not valid JSON/);
    expect(readFileSync(path(), 'utf8')).toContain('// comment');
  });
});
