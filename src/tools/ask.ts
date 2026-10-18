import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { assertNoBlockedPathInText } from '../policy.js';
import { failureMessage, footer, modelSlug, refusal, runAsJob, runInWorkspace, type BridgeContext } from './common.js';

export const askShape = {
  prompt: z.string().min(1).max(200_000).describe('Everything Gemini needs: it cannot see this conversation and has no tools.'),
  model: z.enum(['flash', 'pro']).default('flash').describe('pro only when the user explicitly asks.'),
};

export function askDescription(cfg: Config): string {
  return [
    'Ask Gemini directly (no tools, no web) on your Google AI Pro quota: second opinions, rewrites, quick reasoning, critique of a plan or a draft.',
    'Gemini cannot see this conversation, so include the full context in `prompt`. Flash by default; use pro only when the user asks.',
    cfg.contentRule,
  ].join(' ');
}

export function registerAsk(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_ask', { title: 'Ask Gemini', description: askDescription(ctx.cfg), inputSchema: askShape }, async ({ prompt, model }) => {
    try {
      assertNoBlockedPathInText(prompt, ctx.cfg.blockedDirs);
    } catch (e) {
      return refusal(e);
    }
    const slug = modelSlug(ctx.cfg, model);
    return runAsJob(ctx, 'gemini_ask', { prompt: prompt.length > 2000 ? `${prompt.slice(0, 2000)}…` : prompt, model: slug }, 'Gemini ask', async (job) => {
      const run = await runInWorkspace(ctx, job, { agent: 'asker', model: slug, prompt, printTimeoutSec: 180, allow: [] });
      if (!run.ok) throw new Error(failureMessage(run));
      return { result: `${run.response.trim()}\n\n${footer(run, job.id)}` };
    });
  });
}
