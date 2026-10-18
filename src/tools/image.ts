import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { z } from 'zod';
import type { Config } from '../config.js';
import { assertNoBlockedPathInText } from '../policy.js';
import { brainDir, type RunResult } from '../runner.js';
import { localDate, moveNoClobber, slugify } from '../writer.js';
import { failureMessage, footer, refusal, runAsJob, runInWorkspace, type BridgeContext } from './common.js';

const ASPECTS = {
  square: '1:1 square',
  landscape: '4:3 landscape',
  portrait: '3:4 portrait',
  wide: '16:9 widescreen',
  tall: '9:16 vertical',
} as const;

export const imageShape = {
  prompt: z.string().min(3).max(4_000).describe('What the image should show: subject, style, composition, colours.'),
  filename: z.string().min(1).max(80).optional().describe('Base name for the saved file (slugified); derived from the prompt if omitted.'),
  aspect: z.enum(['square', 'landscape', 'portrait', 'wide', 'tall']).optional().describe('Composition hint only; the image tool may still return a square image.'),
};

export function imageDescription(cfg: Config): string {
  return [
    `Generate one image with Gemini on your Google AI Pro quota and save it in ${cfg.imageDir} as <date>-<slug>.<ext> (usually 1024×1024 JPEG). Returns the file path.`,
    cfg.contentRule,
  ].join(' ');
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

/**
 * Images agy saved for this run. generate_image writes into the run's artifact dir and its step output
 * says "Generated image is saved at <path>."; the dir listing is the fallback.
 */
export function findGeneratedImages(cfg: Config, run: RunResult): string[] {
  const dir = brainDir(cfg, run.conversationId);
  const found: string[] = [];
  for (const e of run.toolEvents) {
    if (e.name !== 'generate_image' || e.state !== 'DONE') continue;
    const out = join(dir, '.system_generated', 'steps', String(e.stepIndex), 'output.txt');
    const text = existsSync(out) ? readFileSync(out, 'utf8') : (e.output ?? '');
    const m = text.match(/saved at (.+?\.(?:png|jpe?g|webp|gif))\.?\s*$/im);
    if (m && existsSync(m[1]!.trim())) found.push(m[1]!.trim());
  }
  if (found.length === 0 && run.conversationId && existsSync(dir) && run.toolEvents.some((e) => e.name === 'generate_image' && e.state === 'DONE')) {
    for (const f of readdirSync(dir)) if (IMAGE_EXT.test(f)) found.push(join(dir, f));
    found.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
  }
  return found;
}

export function registerImage(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_image', { title: 'Gemini image generation', description: imageDescription(ctx.cfg), inputSchema: imageShape }, async ({ prompt, filename, aspect }) => {
    try {
      assertNoBlockedPathInText(prompt, ctx.cfg.blockedDirs);
    } catch (e) {
      return refusal(e);
    }
    const slug = ctx.cfg.modelFlash;
    const request = [`Generate one image with generate_image.`, '', `Image: ${prompt}`, ...(aspect ? [`Compose it for a ${ASPECTS[aspect]} frame.`] : [])].join('\n');

    return runAsJob(ctx, 'gemini_image', { prompt, filename, aspect, model: slug }, 'Gemini image', async (job) => {
      const run = await runInWorkspace(ctx, job, { agent: 'imager', model: slug, prompt: request, printTimeoutSec: 300, allow: ['generate_image'] });
      if (!run.ok) throw new Error(failureMessage(run));
      const images = findGeneratedImages(ctx.cfg, run);
      const source = images.at(-1);
      if (!source) throw new Error(`No image was generated (no successful generate_image call). Gemini said: ${run.response.trim().slice(0, 500)}`);
      const ext = extname(source).toLowerCase() || '.jpg';
      const dest = moveNoClobber(source, ctx.cfg.imageDir, `${localDate()}-${slugify(filename ?? prompt, 50)}`, ext);
      // Gemini's reply names agy's temporary file; point it at the saved one.
      const caption = run.response.trim().split(basename(source)).join(basename(dest));
      return { result: [`Image saved to ${dest}`, '', caption, '', footer(run, job.id)].join('\n'), result_path: dest };
    });
  });
}
