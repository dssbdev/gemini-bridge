import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolEvent } from './runner.js';

export interface SourceRead {
  /** URL passed to read_url_content (often a Google grounding redirect). */
  requested: string;
  /** The page's real URL where it could be worked out offline. */
  url?: string;
  via: 'direct' | 'canonical' | 'search-label' | 'unresolved';
  /** Domain label from search results, for redirects whose page gave no canonical URL. */
  label?: string;
  stepIndex: number;
}

export interface Sources {
  read: SourceRead[];
  queries: string[];
  /** URLs the model cited in its answer. */
  cited: string[];
  /** Cited URLs that match no page actually read. */
  unverified: string[];
}

export function isGroundingRedirect(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.hostname === 'vertexaisearch.cloud.google.com' && u.pathname.startsWith('/grounding-api-redirect/');
  } catch {
    return false;
  }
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

/** http(s) URLs in a markdown answer, from links and bare text, in order of first appearance. */
export function extractCitedUrls(markdown: string): string[] {
  const found = new Set<string>();
  const re = /https?:\/\/[^\s<>"'`\]()]+(?:\([^\s<>"'`()]*\)[^\s<>"'`\]()]*)*/g;
  for (const m of markdown.matchAll(re)) {
    const url = m[0].replace(/[.,;:!?*_]+$/, '');
    if (!isGroundingRedirect(url)) found.add(url);
  }
  return [...found];
}

export function canonicalFromHtml(html: string): string | undefined {
  const patterns = [
    /<link\b[^>]*\brel=["']?canonical["']?[^>]*\bhref=["']([^"']+)["']/i,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']?canonical["']?/i,
    /<meta\b[^>]*\bproperty=["']og:url["'][^>]*\bcontent=["']([^"']+)["']/i,
    /<meta\b[^>]*\bcontent=["']([^"']+)["'][^>]*\bproperty=["']og:url["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    const url = m?.[1]?.trim().replace(/&amp;/g, '&');
    if (url && /^https?:\/\//i.test(url) && !isGroundingRedirect(url)) return url;
  }
  return undefined;
}

function readHead(path: string, bytes = 256 * 1024): string {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Maps grounding-redirect URLs to the domain labels that search_web printed next to them. */
function searchLabels(stepsDir: string, events: ToolEvent[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const e of events) {
    if (e.name !== 'search_web' || e.state !== 'DONE') continue;
    const file = join(stepsDir, String(e.stepIndex), 'output.txt');
    if (!existsSync(file)) continue;
    for (const m of readFileSync(file, 'utf8').matchAll(/\[\d+\]\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) {
      labels.set(m[2]!, m[1]!);
    }
  }
  return labels;
}

/**
 * Sources come from tool events, not from the model's own list: pages from successful read_url_content
 * calls (authoritative) and queries from search_web. Grounding redirects are resolved offline from the
 * page agy saved under brain/<conversation>/.system_generated/steps/<n>/content.md.
 */
export function collectSources(events: ToolEvent[], opts: { brainDir: string; response: string }): Sources {
  const stepsDir = join(opts.brainDir, '.system_generated', 'steps');
  const labels = searchLabels(stepsDir, events);

  const queries: string[] = [];
  for (const e of events) {
    const q = e.params.query;
    if (e.name === 'search_web' && typeof q === 'string' && !queries.includes(q)) queries.push(q);
  }

  const read: SourceRead[] = [];
  const seen = new Set<string>();
  for (const e of events) {
    if (e.name !== 'read_url_content' || e.state !== 'DONE') continue;
    const requested = String(e.params.Url ?? e.params.url ?? '');
    if (!requested) continue;
    let source: SourceRead;
    if (!isGroundingRedirect(requested)) source = { requested, url: requested, via: 'direct', stepIndex: e.stepIndex };
    else {
      const file = join(stepsDir, String(e.stepIndex), 'content.md');
      const canonical = existsSync(file) ? canonicalFromHtml(readHead(file)) : undefined;
      const label = labels.get(requested);
      source = canonical
        ? { requested, url: canonical, via: 'canonical', label, stepIndex: e.stepIndex }
        : { requested, via: label ? 'search-label' : 'unresolved', label, stepIndex: e.stepIndex };
    }
    const key = source.url ? normalizeUrl(source.url) : requested;
    if (seen.has(key)) continue;
    seen.add(key);
    read.push(source);
  }

  const readKeys = new Set(read.filter((r) => r.url).map((r) => normalizeUrl(r.url!)));
  const cited = extractCitedUrls(opts.response);
  const unverified = cited.filter((c) => !readKeys.has(normalizeUrl(c)));
  return { read, queries, cited, unverified };
}

export function formatSourceLine(s: SourceRead): string {
  if (s.url) return s.via === 'canonical' ? `- ${s.url} (via Google search redirect)` : `- ${s.url}`;
  return `- ${s.label ?? 'unknown site'} (Google search redirect; real URL not recoverable offline)`;
}

/** Markdown blocks shared by inline answers and saved reports. */
export function renderSources(src: Sources, heading = '##'): string {
  const parts: string[] = [];
  parts.push(`${heading} Sources read`, '', src.read.length ? src.read.map(formatSourceLine).join('\n') : '_No pages were read; the answer rests on search summaries only._');
  if (src.unverified.length) {
    parts.push('', '**Cited but never read (unverified):**', '', src.unverified.map((u) => `- ${u}`).join('\n'));
  }
  parts.push('', `${heading} Search queries`, '', src.queries.length ? src.queries.map((q) => `- ${q}`).join('\n') : '_None._');
  return parts.join('\n');
}
