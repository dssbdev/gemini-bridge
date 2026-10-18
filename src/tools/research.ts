import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { assertNoBlockedPathInText } from '../policy.js';
import { brainDir } from '../runner.js';
import { collectSources, formatSourceLine, renderSources } from '../sources.js';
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
    ? 'depth "deep" writes a structured report (5–20 min) and by default saves it as a note in the vault, returning the path, a short summary and the sources.'
    : 'depth "deep" writes a structured report (5–20 min) and returns it inline (no vault is configured, so nothing is saved).';
  return [
    `Web research on your Google AI Pro quota (Gemini + Google Search). Use for sweeps across many sources, current information, or to save Claude context. Long runs return a job id; check it with gemini_job. ${cfg.contentRule}`,
    'Gemini cannot see this conversation, so put all context in `question`.',
    `depth "quick" answers inline (usually 1–3 min). ${deep}`,
    'Sources listed as "read" come from the pages Gemini actually fetched; URLs it cites without reading are flagged as unverified.',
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

export function researchPrompt(question: string, depth: 'quick' | 'deep'): string {
  if (depth === 'quick') {
    return [
      `Research question: ${question}`,
      '',
      'Use search_web to find relevant sources, then read the two or three most relevant pages with read_url_content (independent sources when the topic allows; no more than three pages, and view only the parts of a saved page you need).',
      'Answer concisely in markdown. Cite each factual claim inline with the URL of a page you actually read. End with a "Sources" list of the URLs you read.',
    ].join('\n');
  }
  return [
    `Research question: ${question}`,
    '',
    'Write a structured research report in markdown for another AI that will use it as reference material.',
    '- Start with "## Summary": at most 150 words, the key findings and the bottom line.',
    '- Then sections with "##" headings. Use tables where they help comparisons. Do not add a top-level "#" title.',
    '- Search broadly with several queries, read the strongest primary sources with read_url_content, and cross-check key facts across independent sources.',
    '- Cite every factual claim inline with the URL of a page you actually read. Say plainly when something could not be verified or sources disagree.',
    '- End with "## Sources" listing the URLs you read.',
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
          allow: ['search_web', 'read_url_content', 'view_file'],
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
            '## Sources read',
            '',
            sources.read.length ? sources.read.map(formatSourceLine).join('\n') : '_No pages were read._',
            ...(sources.unverified.length ? ['', `Unverified citations (cited, never read): ${sources.unverified.length}; listed in the note.`] : []),
            '',
            footer(run, job.id),
          ];
          return { result: lines.join('\n'), result_path: path };
        }
        return { result: `${stripTrailingSources(run.response)}\n\n${renderSources(sources)}\n\n${footer(run, job.id)}` };
      });
    },
  );
}
