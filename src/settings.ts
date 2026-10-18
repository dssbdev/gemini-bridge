import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The only permission the bridge needs in print mode. Commands and file writes stay soft-denied. */
export const READ_URL_RULE = 'read_url(*)';

/**
 * Merges `enableTelemetry: false` and the read_url allow rule into agy's settings.json, keeping every
 * other key. Runs before each spawn: interactive agy sessions rewrite this file and were seen dropping
 * the telemetry key. Refuses to touch a file it cannot parse, since telemetry state would be unknown.
 */
export function ensureAgySettings(agyAppDir: string): { path: string; changed: boolean } {
  const path = join(agyAppDir, 'settings.json');
  let settings: Record<string, unknown> = {};
  if (existsSync(path)) {
    const raw = readFileSync(path, 'utf8');
    if (raw.trim() !== '') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        throw new Error(`agy settings.json is not valid JSON (${(e as Error).message}); fix ${path} before running the bridge.`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`agy settings.json is not a JSON object: ${path}`);
      settings = parsed as Record<string, unknown>;
    }
  }

  let changed = false;
  if (settings.enableTelemetry !== false) {
    settings.enableTelemetry = false;
    changed = true;
  }
  const perms = settings.permissions && typeof settings.permissions === 'object' && !Array.isArray(settings.permissions)
    ? (settings.permissions as Record<string, unknown>)
    : {};
  const allow = Array.isArray(perms.allow) ? [...perms.allow] : [];
  if (!allow.includes(READ_URL_RULE)) {
    allow.push(READ_URL_RULE);
    changed = true;
  }
  if (changed) {
    settings.permissions = { ...perms, allow };
    mkdirSync(agyAppDir, { recursive: true });
    const tmp = `${path}.bridge-${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
    renameSync(tmp, path);
  }
  return { path, changed };
}
