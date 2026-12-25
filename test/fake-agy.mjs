// Stand-in for agy.exe in tests: replays envelopes and stream-json logs recorded from real agy runs.
// Run as `node fake-agy.mjs <agy args>`. Behaviour comes from the environment:
//   FAKE_AGY_MODE    ok | research | read | readrefused | image | empty | hang | error | timeout | denied | unguarded | canary | noguard | env | echo
//   FAKE_AGY_APPDIR  stands in for agy's app dir; brain/<conversation>/ artifacts are written there
//   FAKE_AGY_SLOW_MS delay before answering (sync-budget tests)
//   FAKE_AGY_ARGLOG  file that receives one JSON line with the args and stdin of each call
//   FAKE_AGY_ACCOUNT account written to --log-file the way agy logs its sign-in (unset: no sign-in line)
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIX = fileURLToPath(new URL('./fixtures/', import.meta.url));
const mode = process.env.FAKE_AGY_MODE || 'ok';
const appDir = process.env.FAKE_AGY_APPDIR || join(process.cwd(), '.fake-appdir');
const args = process.argv.slice(2);

function flag(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
const format = flag('--output-format') || 'text';
const viaStdin = args.includes('-p=');
let prompt = viaStdin ? '' : flag('-p');

const out = (line) => process.stdout.write(typeof line === 'string' ? line + '\n' : JSON.stringify(line) + '\n');
const fixture = (name) => readFileSync(join(FIX, name), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function guardLog() {
  const dir = join(process.cwd(), '.agents');
  if (mode === 'noguard' || !existsSync(dir)) return;
  appendFileSync(join(dir, 'guard.log'), JSON.stringify({ ts: new Date().toISOString(), event: 'PreInvocation', out: {}, payload: { fake: true } }) + '\n');
}

/** Replays a recorded stream; each tool call that finished gets the guard.log line the real guard would have written. */
function replay(name, { guarded = true } = {}) {
  guardLog();
  const text = fixture(name);
  for (const line of guarded ? text.split('\n').filter(Boolean) : []) {
    const s = JSON.parse(line).step_update;
    if (s?.step_type !== 'tool' || s.state !== 'DONE') continue;
    appendFileSync(join(process.cwd(), '.agents', 'guard.log'), JSON.stringify({ event: 'PreToolUse', tool: s.tool_info.name, out: { decision: 'allow' } }) + '\n');
  }
  process.stdout.write(text);
}

function copyBrain(conversationId) {
  const src = join(FIX, 'brain', conversationId);
  const dest = join(appDir, 'brain', conversationId);
  mkdirSync(dest, { recursive: true });
  cpSync(src, dest, { recursive: true });
  return dest;
}

function streamResult(cid, response, extra = {}) {
  return { event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response, duration_seconds: 1.5, num_turns: 1, usage: { input_tokens: 3000, output_tokens: 40, thinking_tokens: 20, cache_read_tokens: 0, total_tokens: 3040 }, ...extra } };
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

async function main() {
  let stdin = '';
  if (viaStdin) {
    stdin = await readStdin();
    try {
      const msg = JSON.parse(stdin.trim().split('\n')[0]);
      prompt = typeof msg.message?.content === 'string' ? msg.message.content : '';
    } catch {}
  }
  if (process.env.FAKE_AGY_ARGLOG) appendFileSync(process.env.FAKE_AGY_ARGLOG, JSON.stringify({ args, cwd: process.cwd(), stdinBytes: stdin.length }) + '\n');
  const logFile = flag('--log-file');
  if (logFile) {
    const signIn = process.env.FAKE_AGY_ACCOUNT ? `I1018 19:43:08.642375       1 server_oauth.go:209] OAuth: authenticated successfully as ${process.env.FAKE_AGY_ACCOUNT}\n` : '';
    appendFileSync(logFile, `I1018 19:43:07.825125      25 server.go:1684] Language server version: 1.3.5\n${signIn}`);
  }

  if (prompt === '/usage') {
    out(fixture('usage.json').trim());
    return 0;
  }
  if (process.env.FAKE_AGY_SLOW_MS) await sleep(Number(process.env.FAKE_AGY_SLOW_MS));
  const cid = 'fake0000-0000-4000-8000-000000000001';
  const init = { event: 'init', conversation_id: cid, init: { cwd: process.cwd(), agent: flag('--agent'), model: flag('--model'), tools: ['search_web', 'run_command'], permission_mode: 'request-review' } };

  switch (mode) {
    case 'ok':
    case 'noguard':
      guardLog();
      if (format === 'json') {
        out(fixture('json-ok.json').trim());
        return 0;
      }
      out(init);
      out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 0, state: 'DONE', step_type: 'user_input' } });
      out({ event: 'step_update', step_update: { conversation_id: cid, step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'OK\n', usage: { input_tokens: 3218, output_tokens: 6, thinking_tokens: 5, cache_read_tokens: 0, total_tokens: 3224 } } });
      out(streamResult(cid, 'OK\n'));
      return 0;
    case 'research':
      copyBrain('c63686c0-0062-42b5-aac4-660ad71b0baf');
      replay('stream-research.jsonl');
      return 0;
    case 'read':
      replay('stream-read.jsonl');
      return 0;
    case 'readrefused':
      replay('stream-read-refused.jsonl');
      return 0;
    case 'unguarded':
      // Recorded with a guard script that crashed on PreToolUse: agy ran the shell command anyway.
      replay('stream-unguarded.jsonl', { guarded: false });
      return 0;
    case 'image': {
      const imageCid = 'ac1162a1-09b4-4aac-8d93-91a1a5ba533e';
      const dir = copyBrain(imageCid);
      const image = join(dir, 'red_circle_graphic_1791134025507.jpg');
      writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]));
      // The recorded output names the real brain dir; point it at the stand-in.
      const step = join(dir, '.system_generated', 'steps', '6', 'output.txt');
      writeFileSync(step, readFileSync(step, 'utf8').replace(/saved at .+?\.jpg\./, `saved at ${image}.`));
      replay('stream-image.jsonl');
      return 0;
    }
    case 'empty': {
      guardLog();
      const logs = join(appDir, 'brain', cid, '.system_generated', 'logs');
      mkdirSync(logs, { recursive: true });
      writeFileSync(
        join(logs, 'transcript.jsonl'),
        [
          { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>` },
          { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'search_web', args: { query: 'x' } }] },
          { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Recovered from the transcript.' },
        ].map((l) => JSON.stringify(l)).join('\n') + '\n',
      );
      out(init);
      out(streamResult(cid, ''));
      return 0;
    }
    case 'hang':
      guardLog();
      out(init);
      setInterval(() => {}, 1000);
      return new Promise(() => {});
    case 'error':
      out(fixture('json-error.json').trim());
      process.stderr.write('error: invalid model selection (--model "gemini-9-nonexistent")\n');
      return 1;
    case 'timeout':
      guardLog();
      out(init);
      out({ event: 'result', result: { conversation_id: cid, status: 'ERROR', response: '', error: 'print timeout after 4s with the turn still in progress; the response is partial', duration_seconds: 0, num_turns: 1, usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 }, finished_reason: 'print_timeout' } });
      process.stderr.write(fixture('timeout.stderr.txt'));
      return 3;
    case 'denied':
      replay('stream-denied.jsonl');
      process.stderr.write(fixture('stream-denied.stderr.txt'));
      return 0;
    case 'canary':
      // A real run on agy's default agent (every tool, ~11.7k-token first step): what an unloaded agent looks like.
      guardLog();
      process.stdout.write(fixture('stream-ok.jsonl'));
      setInterval(() => {}, 1000);
      return new Promise(() => {});
    case 'env': {
      guardLog();
      const keys = Object.keys(process.env).filter((k) => /GEMINI|GOOGLE/i.test(k));
      const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH');
      out(init);
      out(streamResult(cid, JSON.stringify({ keys, pathHead: (process.env[pathKey] || '').split(';')[0] })));
      return 0;
    }
    case 'echo':
      guardLog();
      out(init);
      out(streamResult(cid, `ECHO:${prompt}`));
      return 0;
    default:
      process.stderr.write(`fake-agy: unknown mode ${mode}\n`);
      return 2;
  }
}

main().then((code) => {
  if (typeof code === 'number') process.exitCode = code;
});
