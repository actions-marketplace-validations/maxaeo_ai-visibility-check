// Orchestrates one action run. All side effects (fetch, clock, output) are injectable for tests.
import fs from 'node:fs';
import path from 'node:path';
import { parseInputs, InputError } from './inputs.mjs';
import { createClient, ApiError, UnknownOutcomeError, parseMessage } from './api.mjs';
import { runJobs, stopMessage } from './runner.mjs';
import { analyzeAnswer } from './analyze.mjs';
import { renderSummary, renderAbort, upsertIssue, issueMarker, CONSOLE_URL } from './report.mjs';

function escapeCommand(text) {
  return String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function createLogger(write) {
  return {
    info: (m) => write(`${m}\n`),
    warn: (m) => write(`::warning::${escapeCommand(m)}\n`),
    error: (m) => write(`::error::${escapeCommand(m)}\n`),
    debug: (m) => write(`::debug::${escapeCommand(m)}\n`),
    mask: (m) => write(`::add-mask::${escapeCommand(m)}\n`),
  };
}

function appendFile(file, text) {
  if (file) fs.appendFileSync(file, text);
}

function setOutput(env, log, name, value) {
  if (env.GITHUB_OUTPUT) appendFile(env.GITHUB_OUTPUT, `${name}=${value}\n`);
  else log.info(`output ${name}=${value}`);
}

export function buildReport(inputs, jobs, estimate, stop, generatedAt) {
  const target = { brandNames: inputs.brandNames, competitors: inputs.competitors, domains: inputs.domains };
  const results = jobs.map((job) => {
    const t = job.task || {};
    const status = job.state === 'done' ? t.status : job.state;
    const row = {
      question: job.question,
      platform: job.platform,
      status,
      task_id: t.task_id || '',
      share_link: '',
      credits: 0,
      error: job.error || '',
    };
    if (job.state === 'done' && t.status === 'succeeded') {
      const raw = t.raw_result || {};
      const answer = t.answer || raw.rawContent || '';
      Object.assign(row, analyzeAnswer({ answer, references: raw.references }, target), {
        share_link: t.share_link || raw.shareLink || '',
        credits: Number(t.credits) || 0,
        answer,
        references: (Array.isArray(raw.references) ? raw.references : []).map((r) => ({
          rank: r.rank,
          title: r.title || '',
          url: r.url || '',
          domain: r.domain || '',
          ...(r.cited === undefined ? {} : { cited: r.cited }),
        })),
      });
    } else if (job.state === 'done') {
      const msg = parseMessage(t.error_message);
      row.error = [t.error_code, msg].filter(Boolean).join(': ') || row.error;
    }
    return row;
  });

  const answered = results.filter((r) => r.status === 'succeeded');
  const mentioned = answered.filter((r) => r.mentioned).length;
  return {
    generated_at: generatedAt,
    brand: inputs.brand,
    brand_aliases: inputs.brandNames.slice(1),
    domains: inputs.domains,
    competitors: inputs.competitors.map((c) => c.name),
    platforms: [...new Set(jobs.map((j) => j.platform))],
    questions: inputs.questions,
    credits_estimate: estimate,
    credits_used: results.reduce((s, r) => s + r.credits, 0),
    answered: answered.length,
    mentioned,
    mention_rate: answered.length ? Math.round((mentioned / answered.length) * 1000) / 10 : null,
    stop_reason: stop ? stop.message : '',
    results,
  };
}

export async function run({
  env = process.env,
  fetch = globalThis.fetch,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  write = (s) => process.stdout.write(s),
  pollMs,
} = {}) {
  const log = createLogger(write);
  const fail = (message) => {
    log.error(message);
    return { exitCode: 1, message };
  };

  let inputs;
  try {
    inputs = parseInputs(env);
  } catch (err) {
    if (err instanceof InputError) return fail(err.message);
    throw err;
  }
  log.mask(inputs.apiKey);
  if (!inputs.apiKey.startsWith('gdev_')) log.warn('api-key does not start with "gdev_". Check that the secret holds a MaxAEO Developer API key.');

  const origin = new URL(inputs.baseUrl).origin;
  const pricingUrl = `${origin}/developers/pricing`;
  const consoleUrl = origin.includes('maxaeo.cn') ? `${origin}/developers/` : CONSOLE_URL;
  const client = createClient({ baseUrl: inputs.baseUrl, apiKey: inputs.apiKey, fetch, sleep, log });
  const stopAndSummarize = (message) => {
    appendFile(env.GITHUB_STEP_SUMMARY, renderAbort(message));
    return fail(message);
  };

  // 1. Platforms and prices (free).
  let platformsEnt;
  try {
    platformsEnt = await client.platforms();
  } catch (err) {
    if (err instanceof ApiError) return stopAndSummarize(stopMessage(err.ret, err.detail, pricingUrl, consoleUrl));
    if (err instanceof UnknownOutcomeError) return stopAndSummarize(`Cannot reach the MaxAEO API at ${inputs.baseUrl}: ${err.message}`);
    throw err;
  }
  const items = Array.isArray(platformsEnt.items) ? platformsEnt.items : [];
  if (!items.length) return stopAndSummarize('The API returned no platforms. Developer API billing may not be enabled for this account.');
  const byId = new Map(items.map((i) => [String(i.platform).toLowerCase(), i]));

  const unknown = inputs.platforms.filter((p) => !byId.has(p));
  if (unknown.length) {
    return stopAndSummarize(`Unknown platform id: ${unknown.join(', ')}. Available: ${[...byId.keys()].join(', ')}.`);
  }
  const platforms = [];
  for (const p of inputs.platforms) {
    const info = byId.get(p);
    if (info.platform_status === 'maintenance') {
      log.warn(`Skipping ${p}: under maintenance.`);
      continue;
    }
    if (info.platform_status === 'degraded') log.info(`Note: ${p} is degraded right now (slower or occasional failures).`);
    platforms.push(p);
  }
  if (!platforms.length) return stopAndSummarize('All selected platforms are under maintenance. Nothing to run.');

  // 2. Credit estimate. Only successful tasks are charged, so this is the most the run can cost.
  const n = inputs.questions.length;
  let estimate = 0;
  log.info(`Credit estimate (${n} question${n === 1 ? '' : 's'}, standard priority P2):`);
  for (const p of platforms) {
    const price = Number(byId.get(p).p2_credits) || 0;
    estimate += price * n;
    log.info(`  ${p}: ${n} x ${price} = ${price * n}`);
  }
  log.info(`  total: up to ${estimate} credits (max-credits: ${inputs.maxCredits}). Failed tasks are not charged.`);
  if (estimate > inputs.maxCredits) {
    return stopAndSummarize(
      `Estimated cost ${estimate} credits is above max-credits (${inputs.maxCredits}). Nothing was submitted. Raise max-credits or use fewer questions or platforms.`,
    );
  }

  // 3. Submit and poll.
  const jobs = [];
  for (const question of inputs.questions) for (const platform of platforms) jobs.push({ question, platform });
  const { stop } = await runJobs({
    client,
    jobs,
    now,
    sleep,
    log,
    timeoutMs: inputs.timeoutMinutes * 60_000,
    pricingUrl,
    consoleUrl,
    ...(pollMs ? { pollMs } : {}),
  });

  // 4. Report.
  const report = buildReport(inputs, jobs, estimate, stop, new Date(now()).toISOString());
  fs.mkdirSync(path.dirname(inputs.resultsFile), { recursive: true });
  fs.writeFileSync(inputs.resultsFile, JSON.stringify(report, null, 2));
  const summary = renderSummary(report);
  appendFile(env.GITHUB_STEP_SUMMARY, summary);

  log.info('');
  log.info(
    report.mention_rate === null
      ? 'No answers received.'
      : `Mention rate: ${report.mention_rate}% (${report.mentioned} of ${report.answered} answers). Credits used: ${report.credits_used}.`,
  );
  for (const r of report.results) {
    if (r.status === 'timed_out') log.warn(`${r.platform} "${r.question}": timed out (task id ${r.task_id}, may still finish).`);
    else if (r.status !== 'succeeded') log.warn(`${r.platform} "${r.question}": ${r.status}${r.error ? ` (${r.error})` : ''}`);
  }
  log.info(`Results file: ${inputs.resultsFile}`);
  setOutput(env, log, 'mention-rate', report.mention_rate === null ? '' : String(report.mention_rate));
  setOutput(env, log, 'results-file', inputs.resultsFile);

  if (inputs.createIssue) {
    if (!env.GITHUB_REPOSITORY) {
      log.warn('create-issue is true but GITHUB_REPOSITORY is not set. Skipping the issue.');
    } else {
      try {
        const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : '';
        const issue = await upsertIssue({
          fetch,
          token: inputs.githubToken,
          apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
          repo: env.GITHUB_REPOSITORY,
          title: inputs.issueTitle,
          body: summary + (runUrl ? `\n[Workflow run](${runUrl})\n` : ''),
          marker: issueMarker(inputs.brand),
        });
        log.info(`Issue #${issue.number} ${issue.action}: ${issue.url}`);
      } catch (err) {
        log.warn(`Could not create or update the issue: ${err.message}. The workflow needs "permissions: issues: write".`);
      }
    }
  }

  if (stop) return { ...fail(stop.message), report };
  if (inputs.failBelow !== null) {
    if (report.mention_rate === null) return { ...fail(`fail-below is ${inputs.failBelow}% but no answers were received.`), report };
    if (report.mention_rate < inputs.failBelow) {
      return { ...fail(`Mention rate ${report.mention_rate}% is below fail-below (${inputs.failBelow}%).`), report };
    }
  }
  return { exitCode: 0, report };
}
