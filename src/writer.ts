import { copyFileSync, constants, existsSync, linkSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Config } from './config.js';
import { renderSources, type Sources } from './sources.js';
import type { Usage } from './runner.js';

export function slugify(text: string, max = 60): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut = slug.length > max ? slug.slice(0, max).replace(/-[^-]*$/, '') || slug.slice(0, max) : slug;
  return cut || 'untitled';
}

export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function candidates(dir: string, base: string, ext: string): string[] {
  return [join(dir, `${base}${ext}`), ...Array.from({ length: 98 }, (_, i) => join(dir, `${base}-${i + 2}${ext}`))];
}

/** Hard-links (or exclusive-copies) `src` to the first free name: never overwrites, never leaves a partial file. */
function placeNoClobber(src: string, dir: string, base: string, ext: string): string {
  for (const dest of candidates(dir, base, ext)) {
    if (existsSync(dest)) continue;
    try {
      linkSync(src, dest);
      return dest;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      try {
        copyFileSync(src, dest, constants.COPYFILE_EXCL);
        return dest;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e2;
      }
    }
  }
  throw new Error(`No free file name for ${base}${ext} in ${dir}`);
}

/** Atomic write (temp file in the same dir, then link) that adds -2, -3… instead of overwriting. */
export function writeNoClobber(dir: string, base: string, ext: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${base}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, content);
  try {
    return placeNoClobber(tmp, dir, base, ext);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Moves a file to the first free name in `dir`, adding -2, -3… instead of overwriting. */
export function moveNoClobber(src: string, dir: string, base: string, ext: string): string {
  mkdirSync(dir, { recursive: true });
  for (const dest of candidates(dir, base, ext)) {
    if (existsSync(dest)) continue;
    try {
      linkSync(src, dest);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      // Different volume: copy exclusively, then drop the original.
      try {
        copyFileSync(src, dest, constants.COPYFILE_EXCL);
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw e2;
      }
    }
    try {
      unlinkSync(src);
    } catch {}
    return dest;
  }
  throw new Error(`No free file name for ${base}${ext} in ${dir}`);
}

const yamlString = (s: string) => JSON.stringify(s);

export interface ResearchDoc {
  title: string;
  report: string;
  sources: Sources;
  model: string;
  date: string;
  durationSeconds: number;
  usage: Usage;
  conversationId: string;
  jobId: string;
}

/** Drops the model's own trailing "Sources" list; the note gets the tool-event list instead. */
export function stripTrailingSources(report: string): string {
  return report.replace(/\n#{1,4}\s*Sources\b[^\n]*\n[\s\S]*$/i, '').trimEnd();
}

export function renderResearch(doc: ResearchDoc): string {
  const fm = [
    '---',
    `title: ${yamlString(doc.title)}`,
    'type: research',
    'status: inbox',
    'tags: []',
    `created: ${doc.date}`,
    `source: ${yamlString(`Gemini via agy bridge (${doc.model}, ${doc.date}), prompt by Claude`)}`,
    'distributed: false',
    'connected-to: []',
    '---',
  ].join('\n');
  const run = [
    '## Run',
    '',
    `- Model: ${doc.model}`,
    `- Duration: ${Math.round(doc.durationSeconds)} s`,
    `- Tokens: ${doc.usage.total_tokens} total (${doc.usage.input_tokens} in, ${doc.usage.output_tokens} out, ${doc.usage.thinking_tokens} thinking, ${doc.usage.cache_read_tokens} cache reads)`,
    `- conversation_id: ${doc.conversationId}`,
    `- job_id: ${doc.jobId}`,
  ].join('\n');
  return `${fm}\n\n# ${doc.title}\n\n${stripTrailingSources(doc.report)}\n\n${renderSources(doc.sources)}\n\n${run}\n`;
}

export function researchDir(cfg: Config): string {
  if (!cfg.vaultDir) throw new Error('VAULT_DIR is not set, so research cannot be saved.');
  return join(cfg.vaultDir, cfg.researchSubdir);
}

export function writeResearch(cfg: Config, doc: ResearchDoc): string {
  return writeNoClobber(researchDir(cfg), `${slugify(doc.title)}-agy`, '.md', renderResearch(doc));
}
