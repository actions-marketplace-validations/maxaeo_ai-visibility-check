// Reads action inputs from INPUT_* environment variables (the way the runner passes them).
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_BASE_URL = 'https://maxaeo.ai/geoapi/geodata/developer';
export const DEFAULT_PLATFORMS = 'chatgpt,perplexity,gemini,google-ai-mode';
const MAX_QUERY_LENGTH = 4096;

export class InputError extends Error {}

export function getInput(env, name) {
  const value = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return (value ?? '').trim();
}

// Comma or newline separated list, trimmed, empty items dropped.
export function splitList(text) {
  return String(text ?? '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseBool(text, name, fallback) {
  if (text === '') return fallback;
  if (['true', 'True', 'TRUE'].includes(text)) return true;
  if (['false', 'False', 'FALSE'].includes(text)) return false;
  throw new InputError(`Input "${name}" must be true or false, got "${text}".`);
}

export function parseNumber(text, name, { fallback, min, max }) {
  if (text === '') return fallback;
  const n = Number(text);
  if (!Number.isFinite(n) || n < min || (max !== undefined && n > max)) {
    const range = max === undefined ? `>= ${min}` : `between ${min} and ${max}`;
    throw new InputError(`Input "${name}" must be a number ${range}, got "${text}".`);
  }
  return n;
}

export function normalizeDomain(text) {
  let d = text.trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // scheme
  d = d.split(/[/?#]/)[0]; // path, query, hash
  d = d.replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return d;
}

// One question per line. Blank lines and lines starting with # are ignored.
// A leading "- " or "* " list marker is removed so YAML-style lists also work.
export function parseQuestionLines(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*]\s+/, '').trim())
    .filter((line) => line && !line.startsWith('#'));
}

function readQuestionsFile(file, workspace) {
  const full = path.resolve(workspace, file);
  let text;
  try {
    text = fs.readFileSync(full, 'utf8');
  } catch (err) {
    throw new InputError(`Cannot read questions-file "${file}": ${err.message}`);
  }
  if (full.toLowerCase().endsWith('.json')) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new InputError(`questions-file "${file}" is not valid JSON: ${err.message}`);
    }
    if (!Array.isArray(data) || !data.every((q) => typeof q === 'string')) {
      throw new InputError(`questions-file "${file}" must be a JSON array of strings.`);
    }
    return data.map((q) => q.trim()).filter(Boolean);
  }
  return parseQuestionLines(text);
}

// "Name|alias|alias" per entry.
function parseNamed(entry) {
  const names = entry
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  return { name: names[0], names };
}

export function parseInputs(env) {
  const get = (name) => getInput(env, name);
  const workspace = env.GITHUB_WORKSPACE || process.cwd();

  const apiKey = get('api-key');
  if (!apiKey) {
    throw new InputError('Input "api-key" is required. Store your key as a repository secret, for example MAXAEO_API_KEY.');
  }

  const brand = get('brand');
  if (!brand) throw new InputError('Input "brand" is required.');
  const brandNames = [...new Set([brand, ...splitList(get('brand-aliases'))])];

  const domains = [...new Set(splitList(get('domain')).map(normalizeDomain).filter(Boolean))];
  for (const d of domains) {
    if (!d.includes('.')) throw new InputError(`Input "domain" has an invalid value "${d}". Use a host name like example.com.`);
  }

  const competitors = splitList(get('competitors')).map(parseNamed).filter((c) => c.name);

  let questions = parseQuestionLines(get('questions'));
  const questionsFile = get('questions-file');
  if (questionsFile) questions = questions.concat(readQuestionsFile(questionsFile, workspace));
  questions = [...new Set(questions)];
  if (questions.length === 0) {
    throw new InputError('No questions found. Set "questions" (one per line) or "questions-file".');
  }
  for (const q of questions) {
    if (q.length > MAX_QUERY_LENGTH) {
      throw new InputError(`A question is longer than ${MAX_QUERY_LENGTH} characters: "${q.slice(0, 60)}..."`);
    }
  }

  const platforms = [...new Set(splitList((get('platforms') || DEFAULT_PLATFORMS).replace(/\s+/g, ',')).map((p) => p.toLowerCase()))];
  if (platforms.length === 0) throw new InputError('Input "platforms" is empty.');

  const baseUrlText = get('base-url') || DEFAULT_BASE_URL;
  let baseUrl;
  try {
    baseUrl = new URL(baseUrlText).toString().replace(/\/+$/, '');
  } catch {
    throw new InputError(`Input "base-url" is not a valid URL: "${baseUrlText}".`);
  }

  const failBelowText = get('fail-below');
  const createIssue = parseBool(get('create-issue'), 'create-issue', false);
  const githubToken = get('github-token');
  if (createIssue && !githubToken) {
    throw new InputError('create-issue is true but no github-token is available.');
  }

  return {
    apiKey,
    brand,
    brandNames,
    domains,
    competitors,
    questions,
    platforms,
    baseUrl,
    maxCredits: parseNumber(get('max-credits'), 'max-credits', { fallback: 60, min: 0 }),
    timeoutMinutes: parseNumber(get('timeout-minutes'), 'timeout-minutes', { fallback: 20, min: 1, max: 360 }),
    failBelow: failBelowText === '' ? null : parseNumber(failBelowText, 'fail-below', { min: 0, max: 100 }),
    createIssue,
    issueTitle: get('issue-title') || `AI visibility report: ${brand}`,
    githubToken,
    resultsFile: path.resolve(workspace, get('results-file') || 'ai-visibility-results.json'),
  };
}
