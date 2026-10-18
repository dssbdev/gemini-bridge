// Summarise a recorded stream-json run: tool steps, result, and the guard log next to it.
import { readFileSync, existsSync } from 'node:fs';
const [name, ws] = process.argv.slice(2);
const lines = readFileSync(new URL(`./out/${name}.stdout`, import.meta.url), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
for (const e of lines) {
  if (e.event === 'init') console.log('INIT agent=%s model=%s tools=%d', e.init.agent, e.init.model, e.init.tools.length);
  if (e.event === 'result') console.log('RESULT', JSON.stringify(e.result).slice(0, 3000));
  if (e.event !== 'step_update') continue;
  const s = e.step_update;
  if (s.step_type !== 'tool' || s.state === 'ACTIVE') continue;
  console.log(' step', s.step_index, s.state, s.tool_name, JSON.stringify(s.tool_info).slice(0, 350));
}
const err = readFileSync(new URL(`./out/${name}.stderr`, import.meta.url), 'utf8');
if (err) console.log('STDERR', err.slice(0, 400));
if (ws && existsSync(`${ws}/.agents/guard.log`)) for (const l of readFileSync(`${ws}/.agents/guard.log`, 'utf8').trim().split('\n')) { const j = JSON.parse(l); console.log(' hook', j.event, JSON.stringify(j.out), j.payload.modelName, j.payload.toolCall?.name ?? ''); }
