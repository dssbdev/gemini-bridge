import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { PolicyError, assertNoBlockedPathInText } from '../policy.js';
import { checkInputFile, copyInput } from '../workspace.js';
import { blockedSentence, failureMessage, footer, modelSlug, refusal, runAsJob, runInWorkspace, type BridgeContext } from './common.js';

export const readShape = {
  path: z.string().min(3).optional().describe('Absolute path of a local file (PDF, audio, video, image, text). Max 200 MB.'),
  url: z.string().min(8).optional().describe('Not available: agy can no longer open web pages. Download the page or file and pass it as `path`.'),
  question: z.string().min(3).max(20_000).describe('What to extract or answer from the file.'),
  model: z.enum(['flash', 'pro']).default('flash').describe('pro only when the user explicitly asks.'),
};

const URL_REFUSAL =
  'Refused: agy has no tool for opening web pages any more, so gemini_read only takes local files. Download the page or file and pass it as `path`, or use gemini_research for a web search.';

export function readDescription(cfg: Config): string {
  return [
    'Have Gemini read one local file and answer a question about it, on your Google AI Pro quota.',
    'Handles PDFs, audio (transcription), video (what is shown and said), images and saved web pages, natively and multimodally — use it to save Claude context on large or media files.',
    'Give an absolute `path` (copied into a scratch workspace; max 200 MB). Gemini cannot open URLs: download the page or file first, or use gemini_research.',
    blockedSentence(cfg),
    cfg.contentRule,
  ].filter(Boolean).join(' ');
}

export function registerRead(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_read', { title: 'Gemini reads a file', description: readDescription(ctx.cfg), inputSchema: readShape }, async ({ path, url, question, model }) => {
    let source: string;
    try {
      if (url) throw new PolicyError(URL_REFUSAL);
      if (!path) throw new PolicyError('Give the absolute `path` of a local file.');
      assertNoBlockedPathInText(question, ctx.cfg.blockedDirs);
      source = checkInputFile(ctx.cfg, path);
    } catch (e) {
      return refusal(e);
    }
    const slug = modelSlug(ctx.cfg, model);

    return runAsJob(ctx, 'gemini_read', { path: source, question, model: slug }, `Gemini read of ${source}`, async (job) => {
      const run = await runInWorkspace(ctx, job, {
        agent: 'reader',
        model: slug,
        printTimeoutSec: 600,
        prompt: '',
        allow: ['read_file'],
        prepare: (ws) =>
          [
            `Open the file ${copyInput(ctx.cfg, ws, source)} with read_file, then answer this question about it:`,
            '',
            question,
            '',
            'For audio or video, base the answer on the actual content: transcribe speech and describe what is shown, with rough timestamps where useful.',
          ].join('\n'),
      });
      if (!run.ok) throw new Error(failureMessage(run));
      // Without a successful read the answer is an apology or a guess, so the job must not count as done.
      if (!run.toolEvents.some((e) => e.name === 'read_file' && e.state === 'DONE')) {
        throw new Error(`Gemini never opened the file (no successful read_file call). Gemini said: ${run.response.trim().slice(0, 500)}`);
      }
      return { result: [run.response.trim(), '', `Read: ${source}`, '', footer(run, job.id)].join('\n') };
    });
  });
}
