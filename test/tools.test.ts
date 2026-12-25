import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { runLogPath } from '../src/runlog.js';
import { createServer, instructions } from '../src/server.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
let client: Client;

async function connect(over: Partial<Config> = {}) {
  const { server } = createServer({ ...t.cfg, ...over }, () => {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join('\n'), isError: !!r.isError };
}

const jobIdOf = (text: string) => text.match(/`(g-\d{8}-\d{6}-[0-9a-f]{6})`/)?.[1];

beforeEach(async () => {
  t = makeTestEnv();
  await connect();
});
afterEach(async () => {
  await client.close();
  t.cleanup();
});

describe('tool registration', () => {
  it('exposes the six tools with the routing rules in their descriptions', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(['gemini_ask', 'gemini_image', 'gemini_job', 'gemini_quota', 'gemini_read', 'gemini_research']);
    const research = tools.find((x) => x.name === 'gemini_research')!;
    expect(research.description).toContain("Web research on your Google AI Pro quota (Gemini + Google Search).");
    for (const name of ['gemini_research', 'gemini_ask', 'gemini_read', 'gemini_image']) {
      expect(tools.find((x) => x.name === name)!.description, name).toMatch(/never work code, client or customer data/);
    }
  });

  it('takes the content rule, blocked dirs and image dir from the config', async () => {
    await client.close();
    const blocked = join(t.root, 'Clients');
    await connect({ contentRule: 'Never send anything about Project X.', blockedDirs: [blocked] });
    const { tools } = await client.listTools();
    for (const name of ['gemini_research', 'gemini_ask', 'gemini_read', 'gemini_image']) {
      expect(tools.find((x) => x.name === name)!.description, name).toContain('Never send anything about Project X.');
    }
    expect(tools.find((x) => x.name === 'gemini_read')!.description).toContain(`Paths under ${blocked} are refused.`);
    expect(tools.find((x) => x.name === 'gemini_image')!.description).toContain(`save it in ${t.cfg.imageDir} as`);
    expect(instructions({ ...t.cfg, blockedDirs: [blocked] })).toContain(`Nothing from ${blocked}.`);
    expect(instructions({ ...t.cfg, blockedDirs: [] })).not.toContain('Nothing from');
  });
});

describe('gemini_research', () => {
  it('answers inline with sources taken from tool events, and logs the run', async () => {
    process.env.FAKE_AGY_MODE = 'research';
    const r = await call('gemini_research', { question: 'Which Node.js LTS lines are supported?' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('## Search results used');
    // The answer cites the links itself, so the list below it only names the sites.
    expect(r.text.split('## Search results used')[1]).toMatch(/nodejs\.org/);
    expect(r.text.split('## Search results used')[1]).not.toContain('https://');
    expect(r.text).toContain('## Search queries\n\n- Node.js release schedule LTS end of life 2026');
    const log = readFileSync(runLogPath(t.cfg), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ tool: 'gemini_research', agent: 'researcher', model: 'gemini-4-hydrogen-medium', status: 'ok', conversation_id: 'c63686c0-0062-42b5-aac4-660ad71b0baf' });
    // The workspace is deleted after success.
    expect(readdirSync(join(t.cfg.bridgeHome, 'work'))).toEqual([]);
  });

  it('deep research saves to the vault and returns path, summary and sources', async () => {
    process.env.FAKE_AGY_MODE = 'research';
    const r = await call('gemini_research', { question: 'Which Node.js LTS lines are supported?', depth: 'deep', title: 'Node LTS lines' });
    const path = join(t.cfg.vaultDir, t.cfg.researchSubdir, 'node-lts-lines-agy.md');
    expect(r.text).toContain(`Saved to ${path}`);
    // The fixture report has no Summary heading, so the opening text stands in for it.
    expect(r.text).toMatch(/## Summary\n\nAs of December 2026, there are three supported/);
    const note = readFileSync(path, 'utf8');
    expect(note).toMatch(/^---\ntitle: "Node LTS lines"\ntype: research\nstatus: inbox/);
    expect(note).toContain('source: "Gemini via agy bridge (gemini-4-hydrogen-high,');
    expect(note).toContain('## Run');
    expect(note).toMatch(/- \[nodejs\.org\]\(https:/);
    expect(r.text).toMatch(/no pages opened\) from: .*nodejs\.org/);
  });

  it('without VAULT_DIR, deep research answers inline and save "vault" is refused', async () => {
    await client.close();
    await connect({ vaultDir: '' });
    const { tools } = await client.listTools();
    expect(tools.find((x) => x.name === 'gemini_research')!.description).toContain('returns it inline (no vault is configured');
    const refused = await call('gemini_research', { question: 'Which Node.js LTS lines are supported?', save: 'vault' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/VAULT_DIR is not set/);
    expect(existsSync(runLogPath(t.cfg))).toBe(false);
    process.env.FAKE_AGY_MODE = 'research';
    const r = await call('gemini_research', { question: 'Which Node.js LTS lines are supported?', depth: 'deep' });
    expect(r.isError).toBe(false);
    expect(r.text).not.toContain('Saved to');
    expect(r.text).toContain('## Search results used');
  });

  it('hands off to a background job past the sync budget; gemini_job returns the result later', async () => {
    await client.close();
    await connect({ syncBudgetMs: 300 });
    process.env.FAKE_AGY_MODE = 'research';
    process.env.FAKE_AGY_SLOW_MS = '2500';
    const first = await call('gemini_research', { question: 'slow one' });
    const id = jobIdOf(first.text);
    expect(first.text).toMatch(/still running as job/);
    expect(id).toBeDefined();
    expect((await call('gemini_job', { job_id: id })).text).toMatch(/is (running|queued)/);
    let final = '';
    for (let i = 0; i < 40 && !final.includes('## Search results used'); i++) {
      await new Promise((r) => setTimeout(r, 250));
      final = (await call('gemini_job', { job_id: id })).text;
    }
    expect(final).toContain('## Search results used');
  });

  it('turns an agy failure into a failed job with the reason', async () => {
    process.env.FAKE_AGY_MODE = 'error';
    const r = await call('gemini_research', { question: 'anything' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/failed: Gemini run error: invalid model selection/);
    // The workspace is kept for debugging.
    expect(readdirSync(join(t.cfg.bridgeHome, 'work'))).toHaveLength(1);
  });

  it('refuses blocked paths in the question without starting agy', async () => {
    const r = await call('gemini_research', { question: `Summarise ${join(t.root, 'Documents', 'Work', 'Acme', 'notes.md')}` });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/blocked directory/);
    expect(existsSync(runLogPath(t.cfg))).toBe(false);
  });
});

describe('gemini_read', () => {
  it('copies a local file into the workspace and reads it there', async () => {
    const file = join(t.root, 'notes.pdf');
    writeFileSync(file, '%PDF-1.4 test');
    const argLog = join(t.root, 'args.jsonl');
    process.env.FAKE_AGY_MODE = 'read';
    process.env.FAKE_AGY_ARGLOG = argLog;
    const r = await call('gemini_read', { path: file, question: 'What is the secret code?' });
    delete process.env.FAKE_AGY_ARGLOG;
    expect(r.isError).toBe(false);
    expect(r.text).toContain('marmalade');
    expect(r.text).toContain(`Read: ${file}`);
    const { args } = JSON.parse(readFileSync(argLog, 'utf8').trim());
    expect(args[args.indexOf('--agent') + 1]).toBe('reader');
    expect(args[args.indexOf('-p') + 1]).toMatch(/^Open the file .*inputs\\notes\.pdf with read_file/);
  });

  it('fails when Gemini never opened the file, whatever it answered', async () => {
    const file = join(t.root, 'notes.pdf');
    writeFileSync(file, '%PDF-1.4 test');
    process.env.FAKE_AGY_MODE = 'readrefused';
    const r = await call('gemini_read', { path: file, question: 'What is the secret code?' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/never opened the file .*Gemini said: I cannot open/);
  });

  it('refuses Work paths, URLs and a missing path', async () => {
    const work = join(t.root, 'Documents', 'Work');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, 'cv.pdf'), 'x');
    expect((await call('gemini_read', { path: join(work, 'cv.pdf'), question: 'summarise' })).text).toMatch(/Refused/);
    expect((await call('gemini_read', { url: 'https://example.com/page', question: 'what happens?' })).text).toMatch(/no tool for opening web pages/);
    expect((await call('gemini_read', { question: 'which?' })).text).toMatch(/absolute `path`/);
  });
});

describe('gemini_image', () => {
  it('moves the generated file to IMAGE_DIR as <date>-<slug>.<ext>', async () => {
    process.env.FAKE_AGY_MODE = 'image';
    const r = await call('gemini_image', { prompt: 'A flat red circle on white', filename: 'Red Circle' });
    expect(r.isError).toBe(false);
    const files = readdirSync(t.cfg.imageDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}-red-circle\.jpg$/);
    expect(r.text).toContain(`Image saved to ${join(t.cfg.imageDir, files[0]!)}`);
    expect(r.text).not.toContain('red_circle_graphic_1791134025507.jpg');
  });

  it('fails when no image was generated', async () => {
    process.env.FAKE_AGY_MODE = 'ok';
    const r = await call('gemini_image', { prompt: 'anything' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No image was generated/);
  });
});

describe('gemini_ask, gemini_quota, gemini_job', () => {
  it('asks with the no-tool agent and the requested model', async () => {
    const argLog = join(t.root, 'args.jsonl');
    process.env.FAKE_AGY_MODE = 'echo';
    process.env.FAKE_AGY_ARGLOG = argLog;
    const r = await call('gemini_ask', { prompt: 'Second opinion on X', model: 'pro' });
    delete process.env.FAKE_AGY_ARGLOG;
    expect(r.text).toContain('ECHO:Second opinion on X');
    const { args } = JSON.parse(readFileSync(argLog, 'utf8').trim());
    expect(args[args.indexOf('--agent') + 1]).toBe('asker');
    expect(args[args.indexOf('--model') + 1]).toBe(t.cfg.modelPro);
  });

  it('reports quota buckets and today’s runs', async () => {
    process.env.FAKE_AGY_MODE = 'echo';
    await call('gemini_ask', { prompt: 'hi' });
    const r = await call('gemini_quota');
    expect(r.text).toMatch(/\| Gemini Models \| weekly \| 99\.4% \|/);
    expect(r.text).toContain('| Claude and GPT models | weekly | 100.0% | — |');
    expect(r.text).toMatch(/Bridge runs today: 1 \(0 failed\), 3,040 tokens\./);
    expect(r.text).not.toContain('signed in as');
  });

  it('names the signed-in account with the quota, and refuses another account’s quota', async () => {
    process.env.FAKE_AGY_ACCOUNT = 'me@example.com';
    expect((await call('gemini_quota')).text).toContain('agy is signed in as me@example.com.');
    await client.close();
    await connect({ agyAccount: 'Me@Example.com' });
    expect((await call('gemini_quota')).isError).toBe(false);
    process.env.FAKE_AGY_ACCOUNT = 'work@example.org';
    const r = await call('gemini_quota');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/signed in as work@example\.org, not Me@Example\.com \(AGY_ACCOUNT\)/);
  });

  it('says so for an unknown job id', async () => {
    const r = await call('gemini_job', { job_id: 'g-20260101-000000-000000' });
    expect(r.isError).toBe(true);
  });
});
