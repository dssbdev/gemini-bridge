// Bridge guard: agy runs this for PreToolUse, PreInvocation and Stop (see hooks.json; cwd is .agents/).
// PreToolUse is deny-by-default against guard-allow.json, which the bridge writes per job. An "allow" does
// not bypass agy's own permission checks. read_file is limited to the workspace and this run's artifact
// directory. If this script crashes, agy lets the call through (since 1.5.25), so every decision is appended
// to guard.log and the bridge discards a run with a tool call that has no "allow" there.
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const event = process.argv[2] || 'unknown';

let allow = new Set();
try {
  const list = JSON.parse(readFileSync(join(here, 'guard-allow.json'), 'utf8'));
  if (Array.isArray(list)) allow = new Set(list.filter((x) => typeof x === 'string'));
} catch {}

let payload = null;
try {
  payload = JSON.parse(readFileSync(0, 'utf8'));
} catch {}

const norm = (p) => resolve(String(p)).toLowerCase();
const inside = (file, root) => {
  const f = norm(file);
  const r = norm(root);
  return f === r || f.startsWith(r.endsWith(sep) ? r : r + sep);
};

function decide(p) {
  if (!p || typeof p !== 'object') return { decision: 'deny', reason: 'unreadable hook payload' };
  const name = p.toolCall?.name ?? '';
  const args = p.toolCall?.args ?? {};
  if (!allow.has(name)) return { decision: 'deny', reason: 'not allowlisted' };
  if (name === 'read_file') {
    const file = typeof args.Path === 'string' ? args.Path : '';
    const roots = [...(Array.isArray(p.workspacePaths) ? p.workspacePaths : []), p.artifactDirectoryPath].filter(
      (r) => typeof r === 'string' && r.length > 0,
    );
    if (!isAbsolute(file) || !roots.some((r) => inside(file, r))) return { decision: 'deny', reason: 'path outside workspace' };
  }
  return { decision: 'allow' };
}

const out = event === 'PreToolUse' ? decide(payload) : {};
try {
  appendFileSync(join(here, 'guard.log'), JSON.stringify({ ts: new Date().toISOString(), event, tool: payload?.toolCall?.name, out, payload }) + '\n');
} catch {}
process.stdout.write(JSON.stringify(out));
