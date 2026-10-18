import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { PolicyError, assertNoBlockedPathInText, assertReadableUrl } from '../policy.js';
import { brainDir } from '../runner.js';
import { collectSources, formatSourceLine } from '../sources.js';
import { checkInputFile, copyInput } from '../workspace.js';
import { blockedSentence, failureMessage, footer, modelSlug, refusal, runAsJob, runInWorkspace, type BridgeContext } from './common.js';

export const readShape = {
  path: z.string().min(3).optional().describe('Absolute path of a local file (PDF, audio, video, image, text). Max 200 MB.'),
  url: z.string().min(8).optional().describe('An http(s) URL to read instead of a file. YouTube is not supported.'),
  question: z.string().min(3).max(20_000).describe('What to extract or answer from the file or page.'),
  model: z.enum(['flash', 'pro']).default('flash').describe('pro only when the user explicitly asks.'),
};

export function readDescription(cfg: Config): string {
  return [
    'Have Gemini read one local file or one web page and answer a question about it, on your Google AI Pro quota.',
    'Handles PDFs, audio (transcription), video (what is shown and said), images and web pages, natively and multimodally — use it to save Claude context on large or media files.',
    'Give exactly one of `path` (absolute; copied into a scratch workspace; max 200 MB) or `url` (http/https). YouTube links do not work.',
    blockedSentence(cfg),
    cfg.contentRule,
  ].filter(Boolean).join(' ');
}

export function registerRead(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_read', { title: 'Gemini reads a file or URL', description: readDescription(ctx.cfg), inputSchema: readShape }, async ({ path, url, question, model }) => {
    let source: string;
    let kind: 'file' | 'url';
    try {
      if (!!path === !!url) throw new PolicyError('Give exactly one of `path` or `url`.');
      assertNoBlockedPathInText(question, ctx.cfg.blockedDirs);
      if (path) {
        source = checkInputFile(ctx.cfg, path);
        kind = 'file';
      } else {
        source = assertReadableUrl(url!).toString();
        kind = 'url';
      }
    } catch (e) {
      return refusal(e);
    }
    const slug = modelSlug(ctx.cfg, model);

    return runAsJob(ctx, 'gemini_read', { [kind === 'file' ? 'path' : 'url']: source, question, model: slug }, `Gemini read of ${source}`, async (job) => {
      const run = await runInWorkspace(ctx, job, {
        agent: 'reader',
        model: slug,
        printTimeoutSec: 600,
        prompt: '',
        allow: kind === 'file' ? ['view_file'] : ['read_url_content', 'view_file'],
        prepare: (ws) => {
          if (kind === 'url') {
            return `Read ${source} with read_url_content (open the saved page with view_file if you need more of it), then answer this question about it:\n\n${question}`;
          }
          const copied = copyInput(ctx.cfg, ws, source);
          return [
            `Open the file ${copied} with view_file, then answer this question about it:`,
            '',
            question,
            '',
            'For audio or video, base the answer on the actual content: transcribe speech and describe what is shown, with rough timestamps where useful.',
          ].join('\n');
        },
      });
      if (!run.ok) throw new Error(failureMessage(run));
      const lines = [run.response.trim(), '', `Read: ${source}`];
      if (kind === 'url') {
        const sources = collectSources(run.toolEvents, { brainDir: brainDir(ctx.cfg, run.conversationId), response: run.response });
        if (!sources.read.length) lines.push('', '⚠️ No successful read_url_content call was recorded; the answer may not come from the page.');
        else lines.push('', 'Pages read:', ...sources.read.map(formatSourceLine));
      } else if (!run.toolEvents.some((e) => e.name === 'view_file' && e.state === 'DONE')) {
        lines.push('', '⚠️ No successful view_file call was recorded; the answer may not come from the file.');
      }
      lines.push('', footer(run, job.id));
      return { result: lines.join('\n') };
    });
  });
}
