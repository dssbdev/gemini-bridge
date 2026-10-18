#!/usr/bin/env node
// Gemini bridge: a local stdio MCP server that hands work to Gemini through the official agy CLI.
// stdout is the MCP channel; everything else goes to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadConfig, loadDotEnv } from './config.js';
import { killTree } from './runner.js';
import { VERSION, createServer } from './server.js';
import { pruneWorkspaces } from './workspace.js';

/** The repo's own .env, found from the code rather than the cwd, which MCP clients don't set. */
const DOTENV = fileURLToPath(new URL('../.env', import.meta.url));

async function main(): Promise<void> {
  const fromFile = loadDotEnv(DOTENV);
  const cfg = loadConfig();
  const { server, ctx } = createServer(cfg);
  const failed = ctx.store.recover(undefined, (pid) => void killTree(pid));
  if (failed.length) ctx.log(`marked ${failed.length} orphaned job(s) failed: bridge restarted`);
  const pruned = pruneWorkspaces(cfg);
  if (pruned) ctx.log(`pruned ${pruned} old workspace(s)`);
  await server.connect(new StdioServerTransport());
  ctx.log(`ready (v${VERSION}, agy ${cfg.agyBin}, home ${cfg.bridgeHome})`);
  ctx.log(
    `.env: ${fromFile.length ? fromFile.join(', ') : 'nothing loaded'}; account: ${cfg.agyAccount || 'not checked'}; vault: ${cfg.vaultDir || 'none'}; blocked: ${cfg.blockedDirs.join('; ') || 'none'}`,
  );
}

main().catch((e) => {
  process.stderr.write(`[gemini-bridge] fatal: ${(e as Error).stack ?? e}\n`);
  process.exit(1);
});
