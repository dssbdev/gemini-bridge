import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { StreamState } from '../src/runner.js';
import { collectSources, extractUrls, normalizeUrl, renderSources, siteNames } from '../src/sources.js';

const BRAIN = fileURLToPath(new URL('./fixtures/brain/c63686c0-0062-42b5-aac4-660ad71b0baf', import.meta.url));

function researchRun() {
  const s = new StreamState();
  s.push(readFileSync(new URL('./fixtures/stream-research.jsonl', import.meta.url), 'utf8'));
  s.end();
  return { events: s.toolEvents(), response: s.result!.response };
}

describe('sources from stream-json tool events', () => {
  it('lists the queries and the links the searches returned', () => {
    const src = collectSources(researchRun().events, { brainDir: BRAIN, response: '' });
    expect(src.queries).toHaveLength(4);
    expect(src.queries[0]).toBe('Node.js release schedule LTS end of life 2026');
    expect(siteNames(src)).toContain('nodejs.org');
    expect(new Set(siteNames(src)).size).toBe(siteNames(src).length);
    expect(src.found.every((s) => s.url.startsWith('https://'))).toBe(true);
  });

  it('accepts every link the model really copied from a search result', () => {
    const { events, response } = researchRun();
    const src = collectSources(events, { brainDir: BRAIN, response });
    expect(src.cited.length).toBeGreaterThan(0);
    expect(src.unverified).toEqual([]);
  });

  it('flags cited URLs that no search returned, including a garbled redirect', () => {
    const { events } = researchRun();
    const real = collectSources(events, { brainDir: BRAIN, response: '' }).found[0]!.url;
    const garbled = `${real.slice(0, -6)}XXXXXX`;
    const src = collectSources(events, { brainDir: BRAIN, response: `[a](${real}) [b](${garbled}) and [x](https://example.com/made-up).` });
    expect(src.unverified).toEqual([garbled, 'https://example.com/made-up']);
    expect(renderSources(src)).toContain('**Cited but not in any search result (unverified):**\n\n- ');
  });

  it('says so when no search result was recorded, and ignores failed searches', () => {
    const { events, response } = researchRun();
    expect(renderSources(collectSources(events, { brainDir: 'C:/nonexistent-brain', response }))).toMatch(/No search results were recorded/);
    const failed = events.map((e) => ({ ...e, state: 'ERROR' }));
    expect(collectSources(failed, { brainDir: BRAIN, response: '' }).found).toEqual([]);
  });

  it('drops the link list when the answer already carries the links', () => {
    const { events, response } = researchRun();
    const src = collectSources(events, { brainDir: BRAIN, response });
    expect(renderSources(src)).toContain(`- [${src.found[0]!.label}](${src.found[0]!.url})`);
    const short = renderSources(src, { links: false });
    expect(short).toContain(siteNames(src).join(', '));
    expect(short).not.toContain('https://');
  });
});

describe('url helpers', () => {
  it('normalizes for comparison', () => {
    expect(normalizeUrl('https://www.Example.com/a/b/?utm_source=x&q=1#frag')).toBe('example.com/a/b?q=1');
    expect(normalizeUrl('http://example.com/a')).toBe(normalizeUrl('https://www.example.com/a/'));
  });

  it('extracts urls from markdown, skipping file links', () => {
    const md = 'A ([Garmin](https://garmin.com/x)). B: https://en.wikipedia.org/wiki/Foo_(bar). [f](file:///C:/x.pdf)';
    expect(extractUrls(md)).toEqual(['https://garmin.com/x', 'https://en.wikipedia.org/wiki/Foo_(bar)']);
  });
});
