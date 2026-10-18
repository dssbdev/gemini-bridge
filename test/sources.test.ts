import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { StreamState } from '../src/runner.js';
import { canonicalFromHtml, collectSources, extractCitedUrls, isGroundingRedirect, normalizeUrl, renderSources } from '../src/sources.js';

const BRAIN = fileURLToPath(new URL('./fixtures/brain/ad95ff20-4d68-4f63-9526-c5b29b0939e3', import.meta.url));

function researchRun() {
  const s = new StreamState();
  s.push(readFileSync(new URL('./fixtures/stream-research.jsonl', import.meta.url), 'utf8'));
  s.end();
  return { events: s.toolEvents(), response: s.result!.response };
}

describe('sources from stream-json tool events', () => {
  it('resolves grounding redirects to the pages actually read and lists the queries', () => {
    const { events, response } = researchRun();
    const src = collectSources(events, { brainDir: BRAIN, response });
    expect(src.read.map((r) => [r.url, r.via])).toEqual([
      ['https://www.garmin.com/en-US/newsroom/press-release/sports-fitness/garmin-unveils-the-forerunner-570-and-forerunner-970-its-newest-gps-running-and-triathlon-smartwatches-for-performance-driven-athletes/', 'canonical'],
      ['https://www.dcrainmaker.com/2025/05/garmin-forerunner-970-hands-on-everything-you-need-to-know.html', 'canonical'],
      ['https://www.dcrainmaker.com/2025/05/garmin-forerunner-everything.html', 'canonical'],
    ]);
    expect(src.read[0]!.label).toBe('garmin.com');
    expect(src.queries).toEqual(['Garmin Forerunner 970 Forerunner 570', '"Forerunner 970" "Forerunner 570" site:dcrainmaker.com']);
    // Every URL the model cited in that run had really been read.
    expect(src.cited.length).toBeGreaterThan(0);
    expect(src.unverified).toEqual([]);
  });

  it('flags cited URLs that were never read', () => {
    const { events } = researchRun();
    const response = 'See https://www.dcrainmaker.com/2025/05/garmin-forerunner-everything.html/ and [x](https://example.com/made-up).';
    const src = collectSources(events, { brainDir: BRAIN, response });
    expect(src.unverified).toEqual(['https://example.com/made-up']);
  });

  it('falls back to the search label when the saved page has no canonical URL', () => {
    const { events, response } = researchRun();
    const src = collectSources(events, { brainDir: 'C:/nonexistent-brain', response });
    expect(src.read.every((r) => r.via === 'unresolved')).toBe(true);
    expect(renderSources(src)).toMatch(/Google search redirect; real URL not recoverable offline/);
  });

  it('ignores failed reads', () => {
    const events = [{ stepIndex: 2, name: 'read_url_content', state: 'ERROR', params: { Url: 'https://a.example/x' } }];
    expect(collectSources(events, { brainDir: BRAIN, response: '' }).read).toEqual([]);
  });
});

describe('url helpers', () => {
  it('normalizes for comparison', () => {
    expect(normalizeUrl('https://www.Example.com/a/b/?utm_source=x&q=1#frag')).toBe('example.com/a/b?q=1');
    expect(normalizeUrl('http://example.com/a')).toBe(normalizeUrl('https://www.example.com/a/'));
  });

  it('extracts cited urls from markdown, skipping redirects and file links', () => {
    const md = 'A ([Garmin](https://garmin.com/x)). B: https://en.wikipedia.org/wiki/Foo_(bar). [f](file:///C:/x.pdf) https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc';
    expect(extractCitedUrls(md)).toEqual(['https://garmin.com/x', 'https://en.wikipedia.org/wiki/Foo_(bar)']);
  });

  it('reads canonical or og:url from html', () => {
    expect(canonicalFromHtml('<link rel="canonical" href="https://a.com/x" />')).toBe('https://a.com/x');
    expect(canonicalFromHtml('<meta content="https://b.com/y" property="og:url">')).toBe('https://b.com/y');
    expect(canonicalFromHtml('<p>none</p>')).toBeUndefined();
    expect(isGroundingRedirect('https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZ')).toBe(true);
  });
});
