import { describe, expect, it } from 'vitest';
import { extractSummary, researchPrompt, titleFromQuestion } from '../src/tools/research.js';

// Shape of the deep report from the Phase 2 live run: summary, bold bottom line, a rule, then sections.
const REPORT = [
  '## Summary',
  '',
  'As of late 2026, Node.js 22 is in Maintenance LTS and Node.js 24 is in Active LTS.',
  '',
  '**Bottom line:** Target **Node.js 24** today.',
  '',
  '---',
  '',
  '## Release Schedules and Support Timelines',
  '',
  '| Line | EOL |',
  '|---|---|',
  '| 22 | 2027-04-30 |',
].join('\n');

describe('extractSummary', () => {
  it('returns the whole Summary section, without the closing rule or later sections', () => {
    expect(extractSummary(REPORT)).toBe('As of late 2026, Node.js 22 is in Maintenance LTS and Node.js 24 is in Active LTS.\n\n**Bottom line:** Target **Node.js 24** today.');
  });

  it('accepts an Executive Summary heading and a summary that runs to the end', () => {
    expect(extractSummary('### Executive Summary\nOne line.\nTwo lines.')).toBe('One line.\nTwo lines.');
  });

  it('falls back to the opening text and caps at the word limit', () => {
    const long = Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ');
    const s = extractSummary(`# Title\n\n${long}`, 200);
    expect(s.split(/\s+/)).toHaveLength(201);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('research prompts and titles', () => {
  it('asks deep runs for a summary section, and both depths for links from the search results', () => {
    expect(researchPrompt('q', 'deep')).toMatch(/Start with "## Summary"/);
    for (const depth of ['quick', 'deep'] as const) {
      expect(researchPrompt('q', depth)).toMatch(/cannot open pages/);
      expect(researchPrompt('q', depth)).toMatch(/cite a source link the search returned/);
    }
  });

  it('derives a title from the question', () => {
    expect(titleFromQuestion('  what are the   current Node LTS lines?  ')).toBe('What are the current Node LTS lines');
  });
});
