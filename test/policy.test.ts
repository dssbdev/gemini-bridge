import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { PolicyError, assertAllowedPath, assertNoBlockedPathInText, assertReadableUrl } from '../src/policy.js';
import { checkInputFile } from '../src/workspace.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

describe('personal-content rule', () => {
  it('blocks nothing by default; BLOCKED_DIRS is a ;-separated list', () => {
    expect(loadConfig({ USERPROFILE: 'C:\\Users\\you' }).blockedDirs).toEqual([]);
    expect(loadConfig({ BLOCKED_DIRS: 'C:\\Users\\you\\Documents\\Work; D:\\Clients ;' }).blockedDirs).toEqual(['C:\\Users\\you\\Documents\\Work', 'D:\\Clients']);
  });

  it('refuses Work paths in any casing or slash style, including the folder itself', () => {
    const blocked = ['C:\\Users\\you\\Documents\\Work'];
    for (const p of ['C:\\Users\\you\\Documents\\Work\\Acme\\code.ts', 'c:/users/YOU/documents/work/hub/x.pdf', 'C:\\Users\\you\\Documents\\Work', 'C:\\Users\\you\\Documents\\Personal\\..\\Work\\a.txt']) {
      expect(() => assertAllowedPath(p, blocked), p).toThrow(PolicyError);
    }
    expect(assertAllowedPath('C:\\Users\\you\\Documents\\Workout\\plan.pdf', blocked)).toMatch(/Workout/);
  });

  it('refuses relative paths', () => {
    expect(() => assertAllowedPath('notes.pdf', [])).toThrow(/absolute/);
  });

  it('refuses Work paths pasted into free text', () => {
    const blocked = ['C:\\Users\\you\\Documents\\Work'];
    expect(() => assertNoBlockedPathInText('summarise C:/Users/you/Documents/Work/Acme/spec.md please', blocked)).toThrow(PolicyError);
    expect(() => assertNoBlockedPathInText('how do I structure a work week?', blocked)).not.toThrow();
  });

  it('checks local inputs: blocked dir, missing file, size cap', () => {
    const work = join(t.root, 'Documents', 'Work');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'client.pdf'), 'x');
    expect(() => checkInputFile(t.cfg, join(work, 'client.pdf'))).toThrow(/blocked directory/);
    expect(() => checkInputFile(t.cfg, join(t.root, 'missing.pdf'))).toThrow(/Cannot read/);
    const big = join(t.root, 'big.bin');
    writeFileSync(big, Buffer.alloc(2048));
    expect(() => checkInputFile({ ...t.cfg, maxInputBytes: 1024 }, big)).toThrow(/limit is/);
    expect(checkInputFile(t.cfg, big)).toBe(big);
  });

  it('only reads http(s) urls and refuses YouTube', () => {
    expect(assertReadableUrl('https://example.com/a').hostname).toBe('example.com');
    expect(() => assertReadableUrl('file:///C:/Users/you/x.pdf')).toThrow(/http/);
    expect(() => assertReadableUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toThrow(/YouTube/);
    expect(() => assertReadableUrl('https://youtu.be/abc')).toThrow(/YouTube/);
    expect(() => assertReadableUrl('not a url')).toThrow(/valid URL/);
  });
});
