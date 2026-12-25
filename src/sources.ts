import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolEvent } from './runner.js';

/** A result link from search_web: the site's name and Google's redirect to the page. */
export interface SearchSource {
  label: string;
  url: string;
}

export interface Sources {
  /** Links the searches returned. agy has no tool for opening pages, so none of them was read. */
  found: SearchSource[];
  queries: string[];
  /** URLs the model cited in its answer. */
  cited: string[];
  /** Cited URLs that appear in no search result: made up, or garbled in copying. */
  unverified: string[];
}

/** Comparison key: no scheme, `www.`, fragment, tracking params or trailing slash; host lowercased. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/i.test(k)) u.searchParams.delete(k);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const query = u.searchParams.toString();
    return `${host}${path}${query ? `?${query}` : ''}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

/** http(s) URLs in a markdown text, from links and bare text, in order of first appearance. */
export function extractUrls(markdown: string): string[] {
  const found = new Set<string>();
  const re = /https?:\/\/[^\s<>"'`\]()]+(?:\([^\s<>"'`()]*\)[^\s<>"'`\]()]*)*/g;
  for (const m of markdown.matchAll(re)) found.add(m[0].replace(/[.,;:!?*_]+$/, ''));
  return [...found];
}

/**
 * Sources come from tool events, not from the model's own list: the queries from search_web, and the links
 * from the results agy saved under brain/<conversation>/.system_generated/steps/<n>/output.txt.
 */
export function collectSources(events: ToolEvent[], opts: { brainDir: string; response: string }): Sources {
  const queries: string[] = [];
  const found = new Map<string, SearchSource>();
  const known = new Set<string>();
  for (const e of events) {
    if (e.name !== 'search_web') continue;
    const q = e.params.query;
    if (typeof q === 'string' && !queries.includes(q)) queries.push(q);
    if (e.state !== 'DONE') continue;
    const file = join(opts.brainDir, '.system_generated', 'steps', String(e.stepIndex), 'output.txt');
    if (!existsSync(file)) continue;
    const output = readFileSync(file, 'utf8');
    for (const url of extractUrls(output)) known.add(normalizeUrl(url));
    for (const m of output.matchAll(/^\[\d+\]\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gm)) found.set(m[2]!, { label: m[1]!, url: m[2]! });
  }
  const cited = extractUrls(opts.response);
  return { found: [...found.values()], queries, cited, unverified: cited.filter((c) => !known.has(normalizeUrl(c))) };
}

/** The sites behind the search results, once each, for a short summary. */
export function siteNames(src: Sources): string[] {
  return [...new Set(src.found.map((s) => s.label))];
}

/** Markdown blocks shared by inline answers and saved reports. `links: false` names the sites only. */
export function renderSources(src: Sources, opts: { links?: boolean } = {}): string {
  const parts: string[] = ['## Search results used', ''];
  if (src.found.length) {
    const list = opts.links === false ? siteNames(src).join(', ') : src.found.map((s) => `- [${s.label}](${s.url})`).join('\n');
    parts.push('_From Google search summaries. Gemini did not open these pages, so check key facts at the source._', '', list);
  } else parts.push('_No search results were recorded; the answer rests on what the model already knew._');
  if (src.unverified.length) {
    parts.push('', '**Cited but not in any search result (unverified):**', '', src.unverified.map((u) => `- ${u}`).join('\n'));
  }
  parts.push('', '## Search queries', '', src.queries.length ? src.queries.map((q) => `- ${q}`).join('\n') : '_None._');
  return parts.join('\n');
}
