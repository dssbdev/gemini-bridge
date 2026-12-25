import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { childEnv } from '../src/config.js';
import { MAX_ARGV_PROMPT_CHARS, StreamState, loggedAccounts, parseJsonEnvelope, runAgy, runUsage } from '../src/runner.js';
import { createWorkspace } from '../src/workspace.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

function run(mode: string, opts: { prompt?: string; printTimeoutSec?: number; env?: NodeJS.ProcessEnv } = {}) {
  process.env.FAKE_AGY_MODE = mode;
  if (opts.env) opts.env.FAKE_AGY_MODE = mode;
  const ws = createWorkspace(t.cfg, `g-20261004-120000-${Math.random().toString(16).slice(2, 8)}`, ['search_web']);
  return runAgy(t.cfg, { agent: 'researcher', model: 'gemini-4-hydrogen-medium', prompt: opts.prompt ?? 'Reply OK', printTimeoutSec: opts.printTimeoutSec ?? 60, workspace: ws, env: opts.env });
}

describe('parsing', () => {
  it('parses the json envelope', () => {
    const env = parseJsonEnvelope(fixture('json-ok.json'))!;
    expect(env.status).toBe('SUCCESS');
    expect(env.response).toBe('OK\n');
    expect(env.conversation_id).toBe('c5e03636-1768-48b3-99ee-3270488e1b66');
    expect(env.usage?.total_tokens).toBe(11813);
  });

  it('parses an error envelope', () => {
    const env = parseJsonEnvelope(fixture('json-error.json'))!;
    expect(env.status).toBe('ERROR');
    expect(env.error).toMatch(/invalid model selection/);
  });

  it('folds stream-json tool events across ACTIVE and DONE updates', () => {
    const s = new StreamState();
    s.push(fixture('stream-research.jsonl'));
    s.end();
    const tools = s.toolEvents();
    expect(s.result?.status).toBe('SUCCESS');
    expect(s.conversationId).toBe('c63686c0-0062-42b5-aac4-660ad71b0baf');
    expect(tools.map((e) => e.name)).toEqual(['search_web', 'search_web', 'search_web', 'search_web']);
    expect(tools.every((e) => e.state === 'DONE')).toBe(true);
    expect(tools[0]!.params).toEqual({ query: 'Node.js release schedule LTS end of life 2026' });
  });

  it('reads the signed-in account from both agy log formats', () => {
    const log = join(t.root, 'agy.log');
    writeFileSync(
      log,
      [
        'I1004 17:53:09.983642       1 server_oauth.go:203] consumerOAuth: authenticated successfully as A@example.com',
        'I1018 19:43:08.642375       1 server_oauth.go:209] OAuth: authenticated successfully as b@example.org.',
        'I1004 18:04:25.883771       1 printmode.go:405] Print mode: silent auth succeeded',
      ].join('\n'),
    );
    expect(loggedAccounts(log)).toEqual(['a@example.com', 'b@example.org']);
    expect(loggedAccounts(join(t.root, 'missing.log'))).toEqual([]);
  });

  it('handles chunks split mid-line', () => {
    const s = new StreamState();
    const text = fixture('stream-ok.jsonl');
    for (let i = 0; i < text.length; i += 7) s.push(text.slice(i, i + 7));
    s.end();
    expect(s.result?.response).toBe('OK\n');
    expect(s.init?.tools?.length).toBe(60);
  });
});

describe('runAgy against fake-agy', () => {
  it('returns the stream-json result and passes the hardening flags', async () => {
    const argLog = join(t.root, 'args.jsonl');
    process.env.FAKE_AGY_ARGLOG = argLog;
    const r = await run('ok');
    delete process.env.FAKE_AGY_ARGLOG;
    expect(r.status).toBe('ok');
    expect(r.response).toBe('OK\n');
    expect(r.responseSource).toBe('envelope');
    const args: string[] = JSON.parse(readFileSync(argLog, 'utf8').trim()).args;
    expect(args).toEqual(expect.arrayContaining(['--agent', 'researcher', '--output-format', 'stream-json', '--disable-slash-commands', '--print-timeout', '60s']));
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('sets the mode and deny rules for the run only, leaving agy\'s settings.json alone', async () => {
    const argLog = join(t.root, 'args.jsonl');
    process.env.FAKE_AGY_ARGLOG = argLog;
    await run('ok');
    delete process.env.FAKE_AGY_ARGLOG;
    const args: string[] = JSON.parse(readFileSync(argLog, 'utf8').trim()).args;
    const settings = JSON.parse(args[args.indexOf('--settings') + 1]!);
    expect(settings.agentMode).toBe('');
    expect(settings.permissions.deny).toEqual(['command(*)', 'write_file(*)', ...t.cfg.blockedDirs.map((d) => `read_file(${d})`)]);
    expect(settings.permissions.deny).toContain(`read_file(${join(t.root, 'Documents', 'Work')})`);
    expect(existsSync(join(t.cfg.agyAppDir, 'settings.json'))).toBe(false);
  });

  it('falls back to the transcript when the response is empty', async () => {
    const r = await run('empty');
    expect(r.status).toBe('ok');
    expect(r.response).toBe('Recovered from the transcript.');
    expect(r.responseSource).toBe('transcript');
  });

  it('kills a hang at print-timeout plus grace and fails cleanly', async () => {
    const t0 = Date.now();
    const r = await run('hang', { printTimeoutSec: 1 });
    expect(r.status).toBe('timeout');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Hard timeout/);
    expect(Date.now() - t0).toBeLessThan(15_000);
  });

  it('reports an error envelope', async () => {
    const r = await run('error');
    expect(r.status).toBe('error');
    expect(r.exitCode).toBe(1);
    expect(r.error).toMatch(/invalid model selection/);
  });

  it('reports a print timeout as a timeout, not as a plain error', async () => {
    const r = await run('timeout');
    expect(r.status).toBe('timeout');
    expect(r.ok).toBe(false);
  });

  it('reports soft-denied runs', async () => {
    const r = await run('denied');
    expect(r.status).toBe('denied');
    expect(r.deniedActions).toEqual([{ action: 'command', display_name: 'Bash' }]);
  });

  it('kills a run whose agent did not load (token canary)', async () => {
    const r = await run('canary', { printTimeoutSec: 60 });
    expect(r.status).toBe('agent_mismatch');
    expect(r.wallMs).toBeLessThan(15_000);
  });

  it('discards a result when the guard hook never ran', async () => {
    const r = await run('noguard');
    expect(r.status).toBe('guard_missing');
    expect(r.ok).toBe(false);
  });

  it('discards a result when a tool call got past a crashed guard', async () => {
    const r = await run('unguarded');
    expect(r.status).toBe('guard_missing');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/did not check run_command/);
    expect(r.response).toBe('');
  });

  it('discards a run that agy logged under another account than AGY_ACCOUNT', async () => {
    t.cfg.agyAccount = 'me@example.com';
    process.env.FAKE_AGY_ACCOUNT = 'work@example.org';
    const r = await run('ok');
    expect(r.status).toBe('wrong_account');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/signed in as work@example\.org, not me@example\.com \(AGY_ACCOUNT\)/);
    expect(r.response).toBe('');
    process.env.FAKE_AGY_ACCOUNT = 'ME@example.com';
    expect((await run('ok')).status).toBe('ok');
    // agy doesn't log its sign-in on every run; with no line there is nothing to compare.
    delete process.env.FAKE_AGY_ACCOUNT;
    expect((await run('ok')).status).toBe('ok');
  });

  it('leaves the account alone when AGY_ACCOUNT is unset', async () => {
    process.env.FAKE_AGY_ACCOUNT = 'anyone@example.org';
    expect((await run('ok')).status).toBe('ok');
  });

  it('scrubs API-key variables from the child env and puts this node first on PATH', async () => {
    const r = await run('env', {
      env: { ...process.env, GEMINI_API_KEY: 'x', google_api_key: 'y', GOOGLE_GENAI_USE_VERTEXAI: 'true', GOOGLE_CLOUD_PROJECT: 'p', GEMINI_OTHER: 'kept' },
    });
    const seen = JSON.parse(r.response);
    expect(seen.keys).toEqual(['GEMINI_OTHER']);
    expect(seen.pathHead.toLowerCase()).toBe(join(process.execPath, '..').toLowerCase());
  });

  it('sends long prompts over stdin instead of argv', async () => {
    const prompt = 'x'.repeat(MAX_ARGV_PROMPT_CHARS + 10);
    const r = await run('echo', { prompt });
    expect(r.response).toBe(`ECHO:${prompt}`);
    const short = await run('echo', { prompt: 'hello "quoted" \\ world' });
    expect(short.response).toBe('ECHO:hello "quoted" \\ world');
  });

  it('reads quota from /usage', async () => {
    const { buckets } = await runUsage(t.cfg, t.root);
    expect(buckets.find((b) => b.id === 'gemini-weekly')?.remaining_fraction).toBeCloseTo(0.99429, 4);
    expect(buckets).toHaveLength(4);
    // agy leaves the reset time out for a window that hasn't been used.
    expect(buckets.find((b) => b.id === '3p-weekly')?.reset_time).toBeUndefined();
  });
});

describe('childEnv', () => {
  it('removes the four API-key variables case-insensitively', () => {
    const env = childEnv({ GEMINI_API_KEY: 'a', Google_Api_Key: 'b', GOOGLE_GENAI_USE_VERTEXAI: 'c', GOOGLE_CLOUD_PROJECT: 'd', Path: 'C:\\x', HOME: 'h' }, 'C:\\node');
    expect(env).toEqual({ Path: 'C:\\node;C:\\x', HOME: 'h' });
  });
});

describe('no stray agy processes', () => {
  it('leaves no fake-agy node process behind after a hard kill', async () => {
    await run('hang', { printTimeoutSec: 1 });
    if (process.platform !== 'win32') return;
    // Match on this test's temp root (it is in --log-file) so parallel test files don't interfere.
    const filter = `$_.CommandLine -like '*fake-agy.mjs*' -and $_.CommandLine -like '*${t.root}*'`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { ${filter} } | Measure-Object).Count`], { encoding: 'utf8' });
    expect(Number(out.trim())).toBe(0);
  });
});
