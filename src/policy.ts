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
