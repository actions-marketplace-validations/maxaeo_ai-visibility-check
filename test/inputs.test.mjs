import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseInputs, InputError, normalizeDomain, parseQuestionLines, DEFAULT_PLATFORMS, DEFAULT_BASE_URL } from '../src/inputs.mjs';
import { makeEnv, tmpDir } from './helpers.mjs';

test('parses inline questions, ignores blanks, comments and list markers, dedupes', () => {
  const env = makeEnv({ questions: '\n  What is the best CRM?\n# a comment\n- Which CRM is cheapest?\n\nWhat is the best CRM?\n' });
  const inputs = parseInputs(env);
  assert.deepEqual(inputs.questions, ['What is the best CRM?', 'Which CRM is cheapest?']);
});

test('reads questions from a text file and a JSON file relative to the workspace', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'q.txt'), 'Q one\n\n# skip\nQ two\n');
  fs.writeFileSync(path.join(dir, 'q.json'), JSON.stringify(['Q three', ' ']));
  assert.deepEqual(parseInputs(makeEnv({ questions: 'Q zero', 'questions-file': 'q.txt' }, dir)).questions, ['Q zero', 'Q one', 'Q two']);
  assert.deepEqual(parseInputs(makeEnv({ questions: '', 'questions-file': 'q.json' }, dir)).questions, ['Q three']);
});

test('bad questions-file JSON shape is an input error', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'q.json'), JSON.stringify({ q: 1 }));
  assert.throws(() => parseInputs(makeEnv({ questions: '', 'questions-file': 'q.json' }, dir)), InputError);
  assert.throws(() => parseInputs(makeEnv({ questions: '', 'questions-file': 'missing.txt' }, dir)), /Cannot read/);
});

test('defaults apply when inputs are empty', () => {
  const env = makeEnv({ platforms: '' });
  const i = parseInputs(env);
  assert.deepEqual(i.platforms, DEFAULT_PLATFORMS.split(','));
  assert.equal(i.baseUrl, DEFAULT_BASE_URL);
  assert.equal(i.maxCredits, 60);
  assert.equal(i.timeoutMinutes, 20);
  assert.equal(i.failBelow, null);
  assert.equal(i.createIssue, false);
  assert.equal(i.issueTitle, 'AI visibility report: Acme');
  assert.equal(i.resultsFile, path.join(env.GITHUB_WORKSPACE, 'ai-visibility-results.json'));
});

test('platforms are lowercased, split on commas, spaces and newlines', () => {
  const i = parseInputs(makeEnv({ platforms: 'ChatGPT, perplexity\nGemini  chatgpt' }));
  assert.deepEqual(i.platforms, ['chatgpt', 'perplexity', 'gemini']);
});

test('brand aliases, competitors with aliases, domains', () => {
  const i = parseInputs(
    makeEnv({
      'brand-aliases': 'ACME Inc, acme.io',
      competitors: 'Globex|Globex Corp\nInitech, Umbrella',
      domain: 'https://www.Acme.com/pricing, docs.acme.io',
    }),
  );
  assert.deepEqual(i.brandNames, ['Acme', 'ACME Inc', 'acme.io']);
  assert.deepEqual(i.competitors, [
    { name: 'Globex', names: ['Globex', 'Globex Corp'] },
    { name: 'Initech', names: ['Initech'] },
    { name: 'Umbrella', names: ['Umbrella'] },
  ]);
  assert.deepEqual(i.domains, ['acme.com', 'docs.acme.io']);
});

test('normalizeDomain strips scheme, path, port and www', () => {
  assert.equal(normalizeDomain('HTTPS://WWW.Example.com:8443/a?b#c'), 'example.com');
  assert.equal(normalizeDomain('example.com.'), 'example.com');
});

test('parseQuestionLines handles CRLF', () => {
  assert.deepEqual(parseQuestionLines('a\r\nb\r\n'), ['a', 'b']);
});

test('required inputs and value validation', () => {
  assert.throws(() => parseInputs(makeEnv({ 'api-key': '' })), /api-key/);
  assert.throws(() => parseInputs(makeEnv({ brand: '' })), /brand/);
  assert.throws(() => parseInputs(makeEnv({ questions: '\n# only comment\n' })), /No questions/);
  assert.throws(() => parseInputs(makeEnv({ 'fail-below': '120' })), /fail-below/);
  assert.throws(() => parseInputs(makeEnv({ 'max-credits': 'lots' })), /max-credits/);
  assert.throws(() => parseInputs(makeEnv({ 'create-issue': 'yes' })), /true or false/);
  assert.throws(() => parseInputs(makeEnv({ 'create-issue': 'true', 'github-token': '' })), /github-token/);
  assert.throws(() => parseInputs(makeEnv({ domain: 'localhost' })), /domain/);
  assert.throws(() => parseInputs(makeEnv({ questions: 'x'.repeat(4097) })), /longer than 4096/);
  assert.throws(() => parseInputs(makeEnv({ 'base-url': 'not a url' })), /base-url/);
});

test('numbers and booleans parse', () => {
  const i = parseInputs(makeEnv({ 'fail-below': '33.5', 'max-credits': '0', 'create-issue': 'True', 'github-token': 'ghs_x', 'timeout-minutes': '45' }));
  assert.equal(i.failBelow, 33.5);
  assert.equal(i.maxCredits, 0);
  assert.equal(i.createIssue, true);
  assert.equal(i.timeoutMinutes, 45);
});
