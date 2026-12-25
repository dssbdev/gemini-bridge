import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runUsage, type QuotaBucket } from '../runner.js';
import { todayTotals } from '../runlog.js';
import { text, type BridgeContext } from './common.js';

export const QUOTA_DESCRIPTION =
  "Show your remaining Gemini quota on Google AI Pro (weekly and 5-hour windows, from agy /usage, which spends no quota) plus today's bridge runs and tokens. Check it before a batch of deep research; a used-up weekly limit can lock Gemini out for days.";

export function formatQuota(buckets: QuotaBucket[], totals: ReturnType<typeof todayTotals>, account?: string): string {
  const rows = buckets.map((b) => {
    const left = b.remaining_fraction === undefined ? 'unknown' : `${(b.remaining_fraction * 100).toFixed(1)}%`;
    return `| ${b.group} | ${b.window} | ${left} | ${b.reset_time ? new Date(b.reset_time).toLocaleString('en-GB') : '—'} |`;
  });
  const tools = Object.entries(totals.byTool).map(([tool, t]) => `- ${tool}: ${t.runs} run(s), ${t.tokens.toLocaleString('en-GB')} tokens`);
  return [
    '| Group | Window | Remaining | Resets |',
    '|---|---|---|---|',
    ...rows,
    '',
    ...(account ? [`agy is signed in as ${account}.`] : []),
    `Bridge runs today: ${totals.runs} (${totals.failed} failed), ${totals.tokens.toLocaleString('en-GB')} tokens.`,
    ...tools,
  ].join('\n');
}

export function registerQuota(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_quota', { title: 'Gemini quota', description: QUOTA_DESCRIPTION }, async () => {
    const cwd = join(ctx.cfg.bridgeHome, 'work', '_quota');
    mkdirSync(cwd, { recursive: true });
    try {
      const { buckets, account } = await runUsage(ctx.cfg, cwd);
      return text(formatQuota(buckets, todayTotals(ctx.cfg), account));
    } catch (e) {
      return text(`Could not read quota: ${(e as Error).message}`, true);
    }
  });
}
