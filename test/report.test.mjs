import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSummary, cell, issueMarker } from '../src/report.mjs';

function baseReport(extra = {}) {
  return {
    generated_at: '2026-11-25T09:00:00.000Z',
    brand: 'Acme',
    domains: ['acme.com'],
    competitors: ['Globex'],
    platforms: ['chatgpt', 'perplexity'],
    credits_estimate: 12,
    credits_used: 9,
    answered: 3,
    mentioned: 2,
    mention_rate: 66.7,
    stop_reason: '',
    results: [
      { question: 'Best CRM | 2026?', platform: 'chatgpt', status: 'succeeded', mentioned: true, position: 1, brands_mentioned: 2, domain_cited: true, domain_in_sources: true, competitors_mentioned: ['Globex'], share_link: 'https://chatgpt.com/share/abc', task_id: 't1' },
      { question: 'Best CRM | 2026?', platform: 'perplexity', status: 'succeeded', mentioned: false, position: null, brands_mentioned: 1, domain_cited: false, domain_in_sources: true, competitors_mentioned: ['Globex'], share_link: '', task_id: 't2' },
      { question: 'Cheap CRM', platform: 'chatgpt', status: 'succeeded', mentioned: true, position: 2, brands_mentioned: 2, domain_cited: false, domain_in_sources: false, competitors_mentioned: [], share_link: 'https://chatgpt.com/share/def', task_id: 't3' },
      { question: 'Cheap CRM', platform: 'perplexity', status: 'timed_out', task_id: 'task_9', error: '' },
    ],
    ...extra,
  };
}

test('summary has headline, platform table and per question rows', () => {
  const md = renderSummary(baseReport());
  assert.match(md, /## AI visibility: Acme/);
  assert.match(md, /\*\*Mention rate: 66.7%\*\* \(2 of 3 answers mention Acme\)/);
  assert.match(md, /acme.com cited as a source in 1 of 3 answers/);
  assert.match(md, /Credits used: 9 \(estimate before submitting: 12\)/);
  assert.match(md, /Not counted: 1 timed out/);
  assert.match(md, /\| chatgpt \| 2 \| 2 \|/);
  assert.match(md, /\| Question \| Platform \| Mentioned \| Position \| Domain cited \| Competitors mentioned \| Answer \|/);
  assert.match(md, /\| Best CRM \\\| 2026\? \| chatgpt \| Yes \| 1 of 2 \| Yes \| Globex \| \[Open answer\]\(https:\/\/chatgpt.com\/share\/abc\) \|/);
  assert.match(md, /\| perplexity \| No \| - \| In sources, not cited \| Globex \| Answered \(no share link\) \|/);
  assert.match(md, /Timed out \(task id task_9, may still finish\)/);
  assert.doesNotMatch(md, /—/, 'no em dashes');
});

test('columns for position, domain and competitors are hidden when not configured', () => {
  const md = renderSummary(baseReport({ domains: [], competitors: [] }));
  assert.match(md, /\| Question \| Platform \| Mentioned \| Answer \|/);
  assert.doesNotMatch(md, /cited as a source/);
});

test('no answers and stop reason', () => {
  const md = renderSummary(
    baseReport({
      answered: 0,
      mentioned: 0,
      mention_rate: null,
      stop_reason: 'Not enough credits (ret 1023).',
      results: [{ question: 'Q', platform: 'chatgpt', status: 'not_submitted', error: 'Not submitted: Not enough credits' }],
    }),
  );
  assert.match(md, /No answers received/);
  assert.match(md, /> \[!WARNING\]\n> Not enough credits/);
  assert.match(md, /Not submitted: Not enough credits/);
});

test('cell escapes pipes, html and newlines, and truncates', () => {
  assert.equal(cell('a|b\nc <x>'), 'a\\|b c &lt;x>');
  assert.equal(cell('x'.repeat(300)).length, 200);
});

test('issue marker is stable per brand', () => {
  assert.equal(issueMarker('Acme Inc.'), '<!-- maxaeo-ai-visibility-check:acme-inc -->');
});
