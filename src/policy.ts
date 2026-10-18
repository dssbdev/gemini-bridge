import { realpathSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

export class PolicyError extends Error {}

const norm = (p: string) => resolve(p).toLowerCase();

function isInside(file: string, root: string): boolean {
  const f = norm(file);
  const r = norm(root);
  return f === r || f.startsWith(r.endsWith(sep) ? r : r + sep);
}

/** Refuses relative paths and anything under a blocked directory, checking both the given and the real path. */
export function assertAllowedPath(path: string, blockedDirs: string[]): string {
  if (!isAbsolute(path)) throw new PolicyError(`Path must be absolute: ${path}`);
  const candidates = [resolve(path)];
  try {
    candidates.push(realpathSync.native(path));
  } catch {}
  for (const dir of blockedDirs) {
    if (candidates.some((c) => isInside(c, dir))) {
      throw new PolicyError(`Refused: ${path} is under ${dir}, a blocked directory (BLOCKED_DIRS). Its content never goes to Gemini.`);
    }
  }
  return resolve(path);
}

/** Catches blocked paths pasted into free text (a question or prompt), whichever slash style is used. */
export function assertNoBlockedPathInText(text: string, blockedDirs: string[]): void {
  const t = text.toLowerCase().replace(/\//g, '\\');
  for (const dir of blockedDirs) {
    const d = resolve(dir).toLowerCase();
    if (t.includes(d + '\\') || t.endsWith(d)) {
      throw new PolicyError(`Refused: the text references ${dir}, a blocked directory (BLOCKED_DIRS). Its content never goes to Gemini.`);
    }
  }
}

const YOUTUBE = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i;

/** Only http(s). YouTube is refused up front: agy gets a bot-check page and burns ~90k tokens finding out. */
export function assertReadableUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PolicyError(`Not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new PolicyError(`Only http(s) URLs are supported: ${raw}`);
  if (YOUTUBE.test(url.hostname)) {
    throw new PolicyError('YouTube is out of scope: agy only gets a "Sign in to confirm you\'re not a bot" page, not the video.');
  }
  return url;
}
