import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { assertNoBlockedPathInText } from '../policy.js';
import { brainDir } from '../runner.js';
import { collectSources, renderSources, siteNames } from '../sources.js';
import { localDate, stripTrailingSources, writeResearch } from '../writer.js';
import { failureMessage, footer, modelSlug, refusal, runAsJob, runInWorkspace, text, type BridgeContext } from './common.js';

export const researchShape = {
  question: z.string().min(3).max(20_000).describe('The research question, with any context Gemini needs (it cannot see this conversation).'),
  depth: z.enum(['quick', 'deep']).default('quick').describe('quick: Flash, up to 5 min, answer inline. deep: Flash at high effort, up to 20 min, structured report.'),
  save: z.enum(['none', 'vault']).optional().describe('vault saves the report as a note in the configured vault folder. Default: vault for deep when a vault is configured, otherwise none.'),
  title: z.string().min(3).max(200).optional().describe('Title for the saved note; derived from the question if omitted.'),
  model: z.enum(['flash', 'pro']).default('flash').describe('pro only when the user explicitly asks; it draws much faster on the shared quota.'),
};

export function researchDescription(cfg: Config): string {
  const deep = cfg.vaultDir
    ? 'depth "deep" writes a structured report (5–20 min) and by default saves it as a note in the vault, returning the path, a short summary and the sites found.'
    : 'depth "deep" writes a structured report (5–20 min) and returns it inline (no vault is configured, so nothing is saved).';
  return [
    `Web research on your Google AI Pro quota (Gemini + Google Search). Use for sweeps across many sources, current information, or to save Claude context. Long runs return a job id; check it with gemini_job. ${cfg.contentRule}`,
    'Gemini cannot see this conversation, so put all context in `question`.',
    `depth "quick" answers inline (usually 1–3 min). ${deep}`,
    'It works from Google search summaries and cannot open pages, so check key facts at the linked sources; links it cites that no search returned are flagged as unverified.',
  ].join(' ');
}

export function titleFromQuestion(question: string): string {
  const flat = question.replace(/\s+/g, ' ').trim().replace(/[?.!]+$/, '');
  const cut = flat.length > 100 ? flat.slice(0, 100).replace(/\s+\S*$/, '') : flat;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** The report's own "## Summary" section, else its opening paragraphs, capped at 200 words. */
export function extractSummary(report: string, maxWords = 200): string {
  const lines = report.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,3}\s*(?:Executive\s+)?Summary\b/i.test(l));
  let body: string;
  if (start >= 0) {
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^#{1,3}\s/.test(l));
    body = (end >= 0 ? rest.slice(0, end) : rest).join('\n');
  } else {
    body = report.replace(/^#.*$/gm, '');
  }
  body = body.trim().replace(/\n\s*-{3,}\s*$/, '').trim();
  const words = body.split(/\s+/).filter(Boolean);
  return words.length <= maxWords ? body : `${words.slice(0, maxWords).join(' ')} …`;
}

const CITE = 'After each factual claim, cite a source link the search returned, as [site name](link), with the link copied exactly. Do not add a list of sources at the end; it is added for you.';

export function researchPrompt(question: string, depth: 'quick' | 'deep'): string {
  if (depth === 'quick') {
    return [
      `Research question: ${question}`,
      '',
      'Run two to four focused searches with search_web. You cannot open pages, so work from what the searches return, and search again when a key fact is missing or sources disagree.',
      `Answer concisely in markdown. ${CITE} Say plainly when something could not be confirmed.`,
    ].join('\n');
  }
  return [
    `Research question: ${question}`,
    '',
    'Write a structured research report in markdown for another AI that will use it as reference material.',
    '- Start with "## Summary": at most 150 words, the key findings and the bottom line.',
    '- Then sections with "##" headings. Use tables where they help comparisons. Do not add a top-level "#" title.',
    '- You cannot open pages, so work from what search_web returns. Run many specific searches (ten or more for a broad question), aim at primary sources, and cross-check key facts across independent sites.',
    `- ${CITE} Say plainly when something could not be confirmed or sources disagree.`,
  ].join('\n');
}

export function registerResearch(server: McpServer, ctx: BridgeContext): void {
  server.registerTool(
    'gemini_research',
    { title: 'Gemini web research', description: researchDescription(ctx.cfg), inputSchema: researchShape },
    async ({ question, depth, save, title, model }) => {
      try {
        assertNoBlockedPathInText(question, ctx.cfg.blockedDirs);
      } catch (e) {
        return refusal(e);
      }
      if (save === 'vault' && !ctx.cfg.vaultDir) return text('Cannot save to the vault: VAULT_DIR is not set in the bridge config. Use save "none".', true);
      const saveTo = save ?? (depth === 'deep' && ctx.cfg.vaultDir ? 'vault' : 'none');
      const slug = modelSlug(ctx.cfg, model, depth === 'deep');
      const noteTitle = title ?? titleFromQuestion(question);
      const label = depth === 'deep' ? 'Deep Gemini research' : 'Gemini research';

      return runAsJob(ctx, 'gemini_research', { question, depth, save: saveTo, title: noteTitle, model: slug }, label, async (job) => {
        const run = await runInWorkspace(ctx, job, {
          agent: 'researcher',
          model: slug,
          prompt: researchPrompt(question, depth),
          printTimeoutSec: depth === 'deep' ? 1200 : 300,
          allow: ['search_web'],
        });
        if (!run.ok) throw new Error(failureMessage(run));
        const sources = collectSources(run.toolEvents, { brainDir: brainDir(ctx.cfg, run.conversationId), response: run.response });

        if (saveTo === 'vault') {
          const path = writeResearch(ctx.cfg, {
            title: noteTitle,
            report: run.response,
            sources,
            model: slug,
            date: localDate(),
            durationSeconds: run.durationSeconds,
            usage: run.usage,
            conversationId: run.conversationId,
            jobId: job.id,
          });
          const lines = [
            `Saved to ${path}`,
            '',
            '## Summary',
            '',
            extractSummary(run.response),
            '',
            `Based on search summaries (no pages opened) from: ${siteNames(sources).join(', ') || 'no recorded results'}. The links are in the note.`,
            ...(sources.unverified.length ? ['', `Unverified citations (in no search result): ${sources.unverified.length}; listed in the note.`] : []),
            '',
            footer(run, job.id),
          ];
          return { result: lines.join('\n'), result_path: path };
        }
        // The redirect links are long; when the answer already cites some, listing them all again only costs the caller tokens.
        const links = sources.cited.length === sources.unverified.length;
        return { result: `${stripTrailingSources(run.response)}\n\n${renderSources(sources, { links })}\n\n${footer(run, job.id)}` };
      });
    },
  );
}
