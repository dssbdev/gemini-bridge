import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { isPidAlive, type JobRecord } from '../jobs.js';
import { jobResultText, text, type BridgeContext } from './common.js';

export const jobShape = {
  job_id: z.string().min(5).describe('The id returned by gemini_research, gemini_ask, gemini_read or gemini_image.'),
};

export const JOB_DESCRIPTION =
  'Check a Gemini bridge job: status, then the result (or saved file path) once it has finished, or the error. Works for jobs started from either Claude Code or Claude Desktop/Cowork. Poll every minute or two while it is running.';

function since(iso: string | undefined): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
}

export function describePending(job: JobRecord): string {
  if (job.status === 'queued') return `Job \`${job.id}\` (${job.tool}) is queued behind another Gemini run; created ${since(job.created_at)} ago. Poll again in a minute.`;
  const owner = isPidAlive(job.bridge_pid) ? '' : ' Its bridge process is gone, so it will be marked failed when a bridge next starts.';
  return `Job \`${job.id}\` (${job.tool}) is running; started ${since(job.started_at)} ago.${owner} Poll again in a minute or two.`;
}

export function registerJob(server: McpServer, ctx: BridgeContext): void {
  server.registerTool('gemini_job', { title: 'Gemini job status', description: JOB_DESCRIPTION, inputSchema: jobShape }, async ({ job_id }) => {
    const job = ctx.store.get(job_id.trim());
    if (!job) return text(`No job with id ${job_id}.`, true);
    if (job.status === 'queued' || job.status === 'running') return text(describePending(job));
    return jobResultText(job);
  });
}
