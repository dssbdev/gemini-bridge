import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { moveNoClobber, renderResearch, researchDir, slugify, stripTrailingSources, writeNoClobber, writeResearch, type ResearchDoc } from '../src/writer.js';
import { makeTestEnv, type TestEnv } from './helpers/env.js';

let t: TestEnv;
beforeEach(() => {
  t = makeTestEnv();
});
afterEach(() => t.cleanup());

const doc = (over: Partial<ResearchDoc> = {}): ResearchDoc => ({
  title: 'Garmin Forerunner 970 vs 570: "which"?',
  report: '## Summary\n\nShort.\n\n## Details\n\nText [g](https://garmin.com/x).\n\n## Sources\n\n- https://garmin.com/x',
  sources: { read: [{ requested: 'https://garmin.com/x', url: 'https://garmin.com/x', via: 'direct', stepIndex: 4 }], queries: ['garmin 970'], cited: ['https://garmin.com/x'], unverified: [] },
  model: 'gemini-3.8-flash-high',
  date: '2026-10-04',
  durationSeconds: 80.4,
  usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 0, total_tokens: 120 },
  conversationId: 'conv-1',
  jobId: 'g-20261004-120000-abcdef',
  ...over,
});

describe('slugify', () => {
  it('makes filesystem-safe slugs', () => {
    expect(slugify('Garmin Forerunner 970 vs 570: "which"?')).toBe('garmin-forerunner-970-vs-570-which');
    expect(slugify('Café à Paris — été 2026')).toBe('cafe-a-paris-ete-2026');
    expect(slugify('???')).toBe('untitled');
    expect(slugify('a'.repeat(30) + ' ' + 'b'.repeat(40), 60)).toBe('a'.repeat(30));
  });
});

describe('research notes', () => {
  it('renders the vault frontmatter and sections', () => {
    const md = renderResearch(doc());
    expect(md).toMatch(/^---\ntitle: "Garmin Forerunner 970 vs 570: \\"which\\"\?"\ntype: research\nstatus: inbox\ntags: \[\]\ncreated: 2026-10-04\nsource: "Gemini via agy bridge \(gemini-3\.8-flash-high, 2026-10-04\), prompt by Claude"\ndistributed: false\nconnected-to: \[\]\n---\n\n# Garmin/);
    expect(md).toContain('## Sources read\n\n- https://garmin.com/x');
    expect(md).toContain('## Search queries\n\n- garmin 970');
    expect(md).toContain('- conversation_id: conv-1');
    // The model's own Sources list is replaced by the tool-event list.
    expect(md.match(/## Sources/g)).toHaveLength(1);
  });

  it('strips only a trailing Sources section', () => {
    expect(stripTrailingSources('Intro\n\n## Sources and methods\n\nx')).toBe('Intro');
    expect(stripTrailingSources('A\n\n### Sources\n- u')).toBe('A');
    expect(stripTrailingSources('No sources here')).toBe('No sources here');
  });

  it('never overwrites: a name collision gets -2, then -3', () => {
    const a = writeResearch(t.cfg, doc());
    const b = writeResearch(t.cfg, doc());
    const c = writeResearch(t.cfg, doc({ report: 'third' }));
    const dir = join(t.cfg.vaultDir, t.cfg.researchSubdir);
    expect([a, b, c].map((p) => p.slice(dir.length + 1))).toEqual([
      'garmin-forerunner-970-vs-570-which-agy.md',
      'garmin-forerunner-970-vs-570-which-agy-2.md',
      'garmin-forerunner-970-vs-570-which-agy-3.md',
    ]);
    expect(readFileSync(c, 'utf8')).toContain('third');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('saves under RESEARCH_SUBDIR, and refuses without a vault', () => {
    expect(researchDir({ ...t.cfg, researchSubdir: 'Inbox' })).toBe(join(t.cfg.vaultDir, 'Inbox'));
    expect(() => writeResearch({ ...t.cfg, vaultDir: '' }, doc())).toThrow(/VAULT_DIR is not set/);
  });

  it('writeNoClobber leaves an existing file untouched', () => {
    const dir = join(t.root, 'out');
    const first = writeNoClobber(dir, 'note', '.md', 'original');
    writeNoClobber(dir, 'note', '.md', 'new');
    expect(readFileSync(first, 'utf8')).toBe('original');
  });

  it('moveNoClobber moves and suffixes', () => {
    const src1 = join(t.root, 'a.jpg');
    const src2 = join(t.root, 'b.jpg');
    writeFileSync(src1, '1');
    writeFileSync(src2, '2');
    const d1 = moveNoClobber(src1, t.cfg.imageDir, '2026-10-04-red-circle', '.jpg');
    const d2 = moveNoClobber(src2, t.cfg.imageDir, '2026-10-04-red-circle', '.jpg');
    expect(d2).toMatch(/2026-10-04-red-circle-2\.jpg$/);
    expect(readFileSync(d1, 'utf8')).toBe('1');
    expect(readdirSync(t.root)).not.toContain('a.jpg');
  });
});
