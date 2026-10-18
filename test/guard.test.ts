import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TEMPLATES_DIR, createWorkspace, type AllowedTool, type Workspace } from '../src/workspace.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

/** Tool names agy 1.2.16 reports in init.tools; agent files may only list these. */
const AGY_TOOLS = ['search_web', 'read_url_content', 'view_file', 'generate_image', 'run_command', 'write_to_file', 'manage_task'];

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

function guard(ws: Workspace, event: string, payload: unknown): Record<string, unknown> {
  const out = execFileSync(process.execPath, ['guard.mjs', event], { cwd: ws.agentsDir, input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });
  return JSON.parse(out);
}

function payload(ws: Workspace, name: string, args: Record<string, unknown> = {}) {
  return { conversationId: 'c', workspacePaths: [ws.dir], artifactDirectoryPath: 'C:/Users/x/.gemini/antigravity-cli/brain/c', toolCall: { name, args }, stepIdx: 2 };
}

describe('guard hook', () => {
  const ws = (allow: AllowedTool[]) => createWorkspace(t.cfg, 'g-20261004-120000-abcdef', allow);

  it('explicitly allows allowlisted tools and denies everything else', () => {
    const w = ws(['search_web', 'read_url_content', 'view_file']);
    expect(guard(w, 'PreToolUse', payload(w, 'search_web', { query: 'q' }))).toEqual({ decision: 'allow' });
    for (const name of ['run_command', 'write_to_file', 'manage_task', 'generate_image', '']) {
      expect(guard(w, 'PreToolUse', payload(w, name))).toEqual({ decision: 'deny', reason: 'not allowlisted' });
    }
  });

  it('limits view_file to the workspace and the artifact dir', () => {
    const w = ws(['view_file']);
    expect(guard(w, 'PreToolUse', payload(w, 'view_file', { AbsolutePath: join(w.dir, 'inputs', 'a.pdf') }))).toEqual({ decision: 'allow' });
    expect(guard(w, 'PreToolUse', payload(w, 'view_file', { AbsolutePath: 'C:\\Users\\x\\.gemini\\antigravity-cli\\brain\\c\\.system_generated\\steps\\4\\content.md' }))).toEqual({ decision: 'allow' });
    for (const p of ['C:\\Windows\\win.ini', 'C:\\Users\\you\\Documents\\Work\\x.ts', join(w.dir, '..', 'other', 'x'), '']) {
      expect(guard(w, 'PreToolUse', payload(w, 'view_file', { AbsolutePath: p })).decision, p).toBe('deny');
    }
  });

  it('only lets read_url_content fetch http(s)', () => {
    const w = ws(['read_url_content']);
    expect(guard(w, 'PreToolUse', payload(w, 'read_url_content', { Url: 'https://example.com' })).decision).toBe('allow');
    expect(guard(w, 'PreToolUse', payload(w, 'read_url_content', { Url: 'file:///C:/secret.txt' })).decision).toBe('deny');
  });

  it('denies when it cannot read the payload or the allowlist', () => {
    const w = ws(['search_web']);
    expect(guard(w, 'PreToolUse', 'not json').decision).toBe('deny');
    const noList = createWorkspace(t.cfg, 'g-20261004-120000-fedcba', []);
    expect(guard(noList, 'PreToolUse', payload(noList, 'search_web')).decision).toBe('deny');
  });

  it('logs every event, and answers non-tool events with {}', () => {
    const w = ws([]);
    expect(guard(w, 'PreInvocation', { conversationId: 'c', invocationNum: 0 })).toEqual({});
    guard(w, 'PreToolUse', payload(w, 'run_command', { CommandLine: 'whoami' }));
    const log = readFileSync(w.guardLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log.map((l) => l.event)).toEqual(['PreInvocation', 'PreToolUse']);
    expect(log[1].tool).toBe('run_command');
  });
});

describe('templates', () => {
  it('hooks.json uses matcher wrappers for tool events and flat handler lists otherwise', () => {
    const hooks = JSON.parse(readFileSync(join(TEMPLATES_DIR, '.agents', 'hooks.json'), 'utf8'));
    const g = hooks['bridge-guard'];
    expect(g.PreToolUse).toEqual([{ matcher: '*', hooks: [{ type: 'command', command: 'node guard.mjs PreToolUse', timeout: 10 }] }]);
    for (const ev of ['PreInvocation', 'Stop']) {
      expect(g[ev]).toEqual([{ type: 'command', command: `node guard.mjs ${ev}`, timeout: 10 }]);
    }
  });

  it('agent files are well formed and list only known, read-only tools', () => {
    const dir = join(TEMPLATES_DIR, '.agents', 'agents');
    const files = readdirSync(dir).sort();
    expect(files).toEqual(['asker.md', 'imager.md', 'reader.md', 'researcher.md']);
    for (const f of files) {
      const text = readFileSync(join(dir, f), 'utf8');
      const fm = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
      expect(fm, f).toMatch(new RegExp(`^name: ${f.replace('.md', '')}$`, 'm'));
      expect(fm, f).toMatch(/^mainAgent: true$/m);
      const tools = fm.match(/^tools: \[(.*)\]$/m)?.[1]?.split(',').map((s) => s.trim()).filter(Boolean);
      expect(tools, f).toBeDefined();
      for (const tool of tools!) {
        expect(AGY_TOOLS, `${f}: ${tool}`).toContain(tool);
        expect(['run_command', 'write_to_file', 'manage_task'], `${f}: ${tool}`).not.toContain(tool);
      }
    }
  });
});
