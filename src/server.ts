import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';
import { JobStore, RunQueue } from './jobs.js';
import type { BridgeContext } from './tools/common.js';
import { registerAsk } from './tools/ask.js';
import { registerImage } from './tools/image.js';
import { registerJob } from './tools/job.js';
import { registerQuota } from './tools/quota.js';
import { registerRead } from './tools/read.js';
import { registerResearch } from './tools/research.js';

export const VERSION = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export function instructions(cfg: Config): string {
  return [
    'Delegates work to Gemini on your Google AI Pro subscription through the official Antigravity CLI. No API key, no billing; it shares one quota (check gemini_quota).',
    'Use gemini_research for web research and current information, gemini_read for local files (PDFs, audio, video, images), gemini_image for images, gemini_ask for a second opinion.',
    'Gemini cannot see this conversation: pass all context in the arguments. Calls that run long return a job id; poll gemini_job.',
    cfg.contentRule,
    ...(cfg.blockedDirs.length ? [`Nothing from ${cfg.blockedDirs.join(' or ')}.`] : []),
  ].join(' ');
}

export function createServer(cfg: Config, log: (msg: string) => void = (m) => process.stderr.write(`[gemini-bridge] ${m}\n`)): { server: McpServer; ctx: BridgeContext } {
  const ctx: BridgeContext = { cfg, store: new JobStore(join(cfg.bridgeHome, 'jobs')), queue: new RunQueue(), log };
  const server = new McpServer({ name: 'gemini', version: VERSION }, { instructions: instructions(cfg) });
  registerResearch(server, ctx);
  registerAsk(server, ctx);
  registerRead(server, ctx);
  registerImage(server, ctx);
  registerJob(server, ctx);
  registerQuota(server, ctx);
  return { server, ctx };
}
