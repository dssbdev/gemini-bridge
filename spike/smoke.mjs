// Live smoke test: spawns dist/index.js over stdio (as Claude Code does) against the real agy and calls
// each tool once. Usage: node spike/smoke.mjs <scratchDir> [tool ...]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// With SMOKE_REAL_DIRS=1 the server keeps its real defaults (vault, Pictures, BRIDGE_HOME).
const [scratch, ...only] = process.argv.slice(2);
const server = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const real = process.env.SMOKE_REAL_DIRS === '1';
if (!real) for (const d of ['vault', 'images', 'home']) mkdirSync(join(scratch, d), { recursive: true });

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [server],
  env: real ? { ...process.env } : { ...process.env, VAULT_DIR: join(scratch, 'vault'), IMAGE_DIR: join(scratch, 'images'), BRIDGE_HOME: join(scratch, 'home') },
  stderr: 'inherit',
});
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(transport);

const calls = {
  gemini_quota: {},
  gemini_ask: { prompt: 'In one sentence: why is the sky blue?' },
  gemini_read_file: ['gemini_read', { path: join(scratch, 'test.pdf'), question: 'What secret code does this PDF contain?' }],
  gemini_read_url: ['gemini_read', { url: 'https://www.rfc-editor.org/rfc/rfc2324.txt', question: 'Who wrote this RFC, what protocol does it define, and what does error 418 mean?' }],
  gemini_image: { prompt: 'A flat red circle centred on a plain white background', filename: 'smoke red circle' },
  gemini_research: { question: 'What are the currently supported LTS release lines of Node.js and the end-of-life date of each?', depth: 'quick' },
  gemini_research_deep: [
    'gemini_research',
    {
      question:
        'For small personal TypeScript projects (CLI tools and local MCP servers on Windows), compare Node.js 22, 24 and 26 as of late 2026: support timelines (Active/Maintenance LTS, end of life), notable runtime changes relevant to such projects (TypeScript type stripping, built-in test runner, fetch, permission model), and give a recommendation on which line to target now and when to upgrade.',
      depth: 'deep',
      title: 'Bridge test - Node.js LTS lines for personal TypeScript projects (late 2026)',
    },
  ],
};

const text = (r) => r.content.map((c) => c.text).join('\n');
for (const [key, spec] of Object.entries(calls)) {
  if (only.length && !only.includes(key)) continue;
  const [name, args] = Array.isArray(spec) ? spec : [key, spec];
  const t0 = Date.now();
  let r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
  console.log(`\n===== ${key} (${((Date.now() - t0) / 1000).toFixed(1)} s)${r.isError ? ' ERROR' : ''}\n${text(r)}`);
  // Long runs hand back a job id: poll gemini_job like Cowork would.
  const id = text(r).match(/still running as job `([^`]+)`/)?.[1];
  for (let i = 0; id && i < 60; i++) {
    await new Promise((res) => setTimeout(res, 30_000));
    r = await client.callTool({ name: 'gemini_job', arguments: { job_id: id } });
    const body = text(r);
    if (/is (running|queued)/.test(body) && !r.isError) {
      console.log(`  … ${((Date.now() - t0) / 1000).toFixed(0)} s: ${body.split('\n')[0]}`);
      continue;
    }
    console.log(`\n===== ${key} via gemini_job (${((Date.now() - t0) / 1000).toFixed(1)} s)${r.isError ? ' ERROR' : ''}\n${body}`);
    break;
  }
}
await client.close();
