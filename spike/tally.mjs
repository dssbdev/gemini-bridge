// Tally usage across recorded spike runs and compare with /usage snapshots.
import { readFileSync, readdirSync } from 'node:fs';
const dir = new URL('./out/', import.meta.url);
const rows = [];
for (const f of readdirSync(dir).filter((f) => f.endsWith('.stdout'))) {
  const txt = readFileSync(new URL(f, dir), 'utf8').trim();
  if (!txt) continue;
  let r;
  for (const line of txt.split('\n')) { try { const j = JSON.parse(line); if (j.event === 'result') r = j.result; else if (j.status && j.usage) r = j; } catch {} }
  if (!r) continue;
  const meta = (() => { try { return JSON.parse(readFileSync(new URL(f.replace('.stdout', '.meta.json'), dir), 'utf8')); } catch { return {}; } })();
  rows.push({ run: f.replace('.stdout', ''), status: r.status, dur_s: r.duration_seconds?.toFixed?.(1), wall_s: meta.wall_ms ? (meta.wall_ms / 1000).toFixed(1) : '', in: r.usage.input_tokens, cache: r.usage.cache_read_tokens, out: r.usage.output_tokens, think: r.usage.thinking_tokens, total: r.usage.total_tokens });
}
rows.sort((a, b) => a.run.localeCompare(b.run));
console.table(rows);
const sum = rows.reduce((s, r) => s + (r.total || 0), 0);
console.log('runs', rows.length, 'total tokens', sum);
const q = (f) => Object.fromEntries(JSON.parse(readFileSync(new URL(f, dir), 'utf8')).command.data.groups.flatMap((g) => g.buckets.map((b) => [b.id, b.remaining_fraction])));
for (const f of ['usage-before.json', 'usage-batch-before.json', 'usage-batch-after.json']) console.log(f, q(f));
