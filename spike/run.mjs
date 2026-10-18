// Phase 0 spike runner: spawn agy exactly the way the MCP server will (pipes, no shell, hidden window)
// and record stdout, stderr, exit code and duration.
//
// Usage: node spike/run.mjs <name> <workspaceDir> <hardTimeoutSec> -- <agy args...>
// Outputs: spike/out/<name>.stdout, .stderr, .meta.json
import { spawn, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const AGY = process.env.AGY_BIN || join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe');
const OUT = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(OUT, { recursive: true });

const sep = process.argv.indexOf('--');
const [name, cwd, hardSec] = process.argv.slice(2, sep);
const args = process.argv.slice(sep + 1);

const env = { ...process.env };
for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT']) delete env[k];

const t0 = Date.now();
const child = spawn(AGY, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, shell: false });
let stdout = '', stderr = '', killed = false, firstByteMs = null;
child.stdout.on('data', (d) => { if (firstByteMs === null) firstByteMs = Date.now() - t0; stdout += d; });
child.stderr.on('data', (d) => { stderr += d; });
const timer = setTimeout(() => {
  killed = true;
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
}, Number(hardSec) * 1000);

child.on('close', (code, signal) => {
  clearTimeout(timer);
  const meta = { name, args, cwd, exit_code: code, signal, killed_by_hard_timeout: killed, wall_ms: Date.now() - t0, first_stdout_byte_ms: firstByteMs, stdout_bytes: Buffer.byteLength(stdout), stderr_bytes: Buffer.byteLength(stderr), pid: child.pid, started: new Date(t0).toISOString() };
  writeFileSync(join(OUT, `${name}.stdout`), stdout);
  writeFileSync(join(OUT, `${name}.stderr`), stderr);
  writeFileSync(join(OUT, `${name}.meta.json`), JSON.stringify(meta, null, 2));
  console.log(JSON.stringify(meta));
});
