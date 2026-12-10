import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { run } from '../src/main.mjs';
import { ok, apiErr, jsonResponse, fakeApi, fakeClock, makeEnv, readOutputs, capture } from './helpers.mjs';

async function go(inputs, apiOpts, envExtra = {}) {
  const env = { ...makeEnv(inputs), ...envExtra };
  const api = fakeApi(apiOpts);
  const clock = fakeClock();
  const out = capture();
  const result = await run({ env, fetch: api.fetch, now: clock.now, sleep: clock.sleep, write: out.write });
  const summary = fs.existsSync(env.GITHUB_STEP_SUMMARY) ? fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8') : '';
  return { env, api, clock, out, result, summary, outputs: readOutputs(env) };
}

const answers = (platform, query) => ({
  answer: platform === 'chatgpt' ? `For "${query}" try **Acme** or Globex.` : 'Globex is popular.',
  references: [{ rank: 1, url: 'https://www.acme.com/guide', domain: 'acme.com', cited: true }],
});

test('submit, poll, succeeded: writes summary, results file and outputs', async () => {
  const { api, result, summary, outputs, out, clock } = await go(
    { questions: 'Best CRM?\nCheapest CRM?', platforms: 'chatgpt,perplexity', domain: 'acme.com', competitors: 'Globex' },
    { answers },
  );
  assert.equal(result.exitCode, 0, out.text());
  assert.equal(api.state.count('/task/submit'), 4);
  const submit = api.state.calls.find((c) => c.endpoint === '/task/submit');
  assert.deepEqual(Object.keys(submit.body).sort(), ['platform', 'priority', 'query']);
  assert.equal(submit.body.priority, 2);
  assert.equal(submit.headers.Authorization, 'Bearer gdev_test_key_1234567890');
  assert.equal(outputs['mention-rate'], '50');
  const file = JSON.parse(fs.readFileSync(outputs['results-file'], 'utf8'));
  assert.equal(file.answered, 4);
  assert.equal(file.mentioned, 2);
  assert.equal(file.credits_used, 12);
  assert.equal(file.results[0].position, 1);
  assert.deepEqual(file.results[0].competitors_mentioned, ['Globex']);
  assert.equal(file.results[0].domain_cited, true);
  assert.match(file.results[0].share_link, /^https:\/\/share.example\//);
  assert.match(summary, /Mention rate: 50%/);
  assert.match(out.text(), /Credit estimate \(2 questions/);
  assert.match(out.text(), /total: up to 12 credits \(max-credits: 60\)/);
  assert.match(out.text(), /::add-mask::gdev_test_key_1234567890/);
  // Submits are spaced at least 0.6s apart.
  assert.ok(clock.sleeps.filter((ms) => ms > 0 && ms <= 600).length >= 3);
});

test('credit estimate above max-credits aborts before any submit', async () => {
  const questions = Array.from({ length: 6 }, (_, i) => `Question ${i}`).join('\n');
  const { api, result, summary, out } = await go({ questions, platforms: 'chatgpt,perplexity,gemini,google-ai-mode' }, {});
  assert.equal(result.exitCode, 1);
  assert.equal(api.state.count('/task/submit'), 0);
  assert.match(out.text(), /Estimated cost 72 credits is above max-credits \(60\)/);
  assert.match(summary, /Nothing was submitted/);
});

test('failed task is reported with its English error and not counted in the rate', async () => {
  const { result, outputs, summary } = await go(
    { questions: 'Q1', platforms: 'chatgpt,perplexity' },
    {
      answers: (p) =>
        p === 'perplexity'
          ? { status: 'failed', error_code: 'crawl_failed', error_message: JSON.stringify({ zh: '失败', en: 'No valid answer' }) }
          : { answer: 'Acme is good' },
    },
  );
  assert.equal(result.exitCode, 0);
  assert.equal(outputs['mention-rate'], '100');
  const file = JSON.parse(fs.readFileSync(outputs['results-file'], 'utf8'));
  const failed = file.results.find((r) => r.platform === 'perplexity');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'crawl_failed: No valid answer');
  assert.equal(failed.credits, 0);
  assert.match(summary, /Failed: crawl_failed: No valid answer/);
});

test('ret 1023 stops submitting, prints the top-up link and fails the job', async () => {
  let submits = 0;
  const { api, result, out, outputs } = await go(
    { questions: 'Q1\nQ2', platforms: 'chatgpt' },
    {
      answers: () => ({ answer: 'Acme' }),
      handlers: {
        '/task/submit': (body, state, defaults) => (++submits === 1 ? defaults['/task/submit'](body) : apiErr(1023, 'insufficient credits')),
      },
    },
  );
  assert.equal(result.exitCode, 1);
  assert.equal(api.state.count('/task/submit'), 2);
  assert.match(out.text(), /Not enough credits \(ret 1023\)\. Top up at https:\/\/maxaeo.ai\/developers\/pricing/);
  const file = JSON.parse(fs.readFileSync(outputs['results-file'], 'utf8'));
  assert.equal(file.results[0].status, 'succeeded', 'already submitted task still reported');
  assert.equal(file.results[1].status, 'not_submitted');
});

test('ret 1030 invalid key gives a clear message and submits nothing', async () => {
  const { api, result, out } = await go({}, { handlers: { '/platforms/get': () => apiErr(1030, 'invalid api key') } });
  assert.equal(result.exitCode, 1);
  assert.equal(api.state.count('/task/submit'), 0);
  assert.match(out.text(), /API key is missing, invalid, disabled or expired \(ret 1030\)/);
  assert.match(out.text(), /utm_source=github-action/);
});

test('lost submit is recovered through /task/key/list without a second submit', async () => {
  let submits = 0;
  const { api, result, outputs, out } = await go(
    { questions: '  Best CRM?  ', platforms: 'chatgpt' },
    {
      answers: () => ({ answer: 'acme wins' }),
      handlers: {
        '/task/submit': (body, state) => {
          submits++;
          state.createTask(body); // server created it, but the response is lost
          throw new TypeError('fetch failed');
        },
        '/task/key/list': (body, state) => {
          assert.equal(body.keyword, 'Best CRM?');
          assert.equal(body.platform, 'chatgpt');
          assert.equal(body.page_size, 5);
          assert.equal(typeof body.start_time, 'number');
          const items = [...state.tasks.values()].map((t) => ({ task_id: t.task_id, platform: t.platform, query: t.query, status: 'queued' }));
          return ok({ total: items.length, page: 1, page_size: 5, items });
        },
      },
    },
  );
  assert.equal(result.exitCode, 0, out.text());
  assert.equal(submits, 1);
  assert.equal(api.state.count('/task/key/list'), 1);
  assert.equal(outputs['mention-rate'], '100');
  assert.match(out.text(), /Found the submitted task task_1, no resubmit needed/);
});

test('lost submit not found in the list is resubmitted exactly once', async () => {
  let submits = 0;
  const { result, out } = await go(
    { questions: 'Q', platforms: 'chatgpt' },
    {
      answers: () => ({ answer: 'Acme' }),
      handlers: {
        '/task/submit': (body, state, defaults) => {
          submits++;
          if (submits === 1) return jsonResponse({ error: 'bad gateway' }, 502);
          return defaults['/task/submit'](body);
        },
      },
    },
  );
  assert.equal(result.exitCode, 0, out.text());
  assert.equal(submits, 2);
});

test('two unknown submit outcomes in a row stop after one resubmit', async () => {
  let submits = 0;
  const { result, outputs } = await go(
    { questions: 'Q', platforms: 'chatgpt' },
    { handlers: { '/task/submit': () => (submits++, jsonResponse({ ret: -1, msg: '{"en":"busy"}' })) } },
  );
  assert.equal(submits, 2);
  assert.equal(result.exitCode, 0);
  const file = JSON.parse(fs.readFileSync(outputs['results-file'], 'utf8'));
  assert.equal(file.results[0].status, 'error');
  assert.equal(outputs['mention-rate'], '');
});

test('ret 1024 busy backs off 15s then 30s and retries the same question', async () => {
  let submits = 0;
  const { result, clock, out } = await go(
    { questions: 'Q', platforms: 'chatgpt' },
    {
      answers: () => ({ answer: 'Acme' }),
      handlers: {
        '/task/submit': (body, state, defaults) => (++submits <= 2 ? apiErr(1024, 'too many tasks') : defaults['/task/submit'](body)),
      },
    },
  );
  assert.equal(result.exitCode, 0, out.text());
  assert.equal(submits, 3);
  assert.match(out.text(), /retrying "Q" on chatgpt in 15s/);
  assert.match(out.text(), /retrying "Q" on chatgpt in 30s/);
  assert.ok(clock.sleeps.includes(15_000));
});

test('at most 5 tasks are queued or running at once', async () => {
  const questions = Array.from({ length: 8 }, (_, i) => `Q${i}`).join('\n');
  let maxSeen = 0;
  const { result, api } = await go(
    { questions, platforms: 'chatgpt', 'max-credits': '100' },
    {
      polls: 3,
      answers: () => ({ answer: 'Acme' }),
      handlers: {
        '/task/submit': (body, state, defaults) => {
          const res = defaults['/task/submit'](body);
          const open = [...state.tasks.values()].filter((t) => t.reads < 3).length;
          maxSeen = Math.max(maxSeen, open);
          return res;
        },
      },
    },
  );
  assert.equal(result.exitCode, 0);
  assert.equal(api.state.count('/task/submit'), 8);
  assert.ok(maxSeen <= 5, `saw ${maxSeen} open tasks`);
});

test('tasks still pending at the timeout are reported as timed out', async () => {
  const { result, summary, out } = await go({ questions: 'Q', platforms: 'chatgpt', 'timeout-minutes': '1' }, { answers: () => ({ never: true }) });
  assert.equal(result.exitCode, 0);
  assert.match(summary, /Timed out \(task id task_1, may still finish\)/);
  assert.match(out.text(), /timed out \(task id task_1, may still finish\)/);
});

test('maintenance platforms are skipped with a warning, unknown platforms fail fast', async () => {
  const a = await go({ questions: 'Q', platforms: 'chatgpt,grok' }, { answers: () => ({ answer: 'Acme' }) });
  assert.equal(a.result.exitCode, 0);
  assert.match(a.out.text(), /::warning::Skipping grok: under maintenance/);
  assert.equal(a.api.state.count('/task/submit'), 1);

  const b = await go({ questions: 'Q', platforms: 'chatgtp' }, {});
  assert.equal(b.result.exitCode, 1);
  assert.match(b.out.text(), /Unknown platform id: chatgtp/);
});

test('fail-below fails the job when the rate is lower, passes otherwise', async () => {
  const opts = { answers: (p) => ({ answer: p === 'chatgpt' ? 'Acme' : 'nothing' }) };
  const low = await go({ questions: 'Q', platforms: 'chatgpt,perplexity', 'fail-below': '60' }, opts);
  assert.equal(low.result.exitCode, 1);
  assert.match(low.out.text(), /Mention rate 50%25 is below fail-below \(60%25\)/);
  const okRun = await go({ questions: 'Q', platforms: 'chatgpt,perplexity', 'fail-below': '50' }, opts);
  assert.equal(okRun.result.exitCode, 0);
});

test('create-issue creates a new issue, then updates the same one', async () => {
  const issues = [];
  const github = {
    'GET /repos/acme/site/issues': () => jsonResponse(issues),
    'POST /repos/acme/site/issues': (body) => {
      const issue = { number: 7, html_url: 'https://github.com/acme/site/issues/7', ...body };
      issues.push(issue);
      return jsonResponse(issue, 201);
    },
    'PATCH /repos/acme/site/issues/7': (body) => {
      Object.assign(issues[0], body);
      return jsonResponse(issues[0]);
    },
  };
  const envExtra = { GITHUB_REPOSITORY: 'acme/site', GITHUB_API_URL: 'https://api.github.com', GITHUB_RUN_ID: '42', GITHUB_SERVER_URL: 'https://github.com' };
  const inputs = { questions: 'Q', 'create-issue': 'true', 'github-token': 'ghs_token' };
  const first = await go(inputs, { answers: () => ({ answer: 'Acme' }), github }, envExtra);
  assert.match(first.out.text(), /Issue #7 created/);
  assert.match(issues[0].body, /^<!-- maxaeo-ai-visibility-check:acme -->/);
  assert.match(issues[0].body, /actions\/runs\/42/);
  const second = await go(inputs, { answers: () => ({ answer: 'nothing' }), github }, envExtra);
  assert.match(second.out.text(), /Issue #7 updated/);
  assert.equal(issues.length, 1);
  assert.match(issues[0].body, /Mention rate: 0%/);
  const post = first.api.state.calls.find((c) => c.endpoint === 'POST /repos/acme/site/issues');
  assert.equal(post.body.title, 'AI visibility report: Acme');
});

test('issue API errors become a warning, not a failed job', async () => {
  const github = { 'GET /repos/acme/site/issues': () => jsonResponse({ message: 'Resource not accessible by integration' }, 403) };
  const r = await go({ questions: 'Q', 'create-issue': 'true', 'github-token': 'ghs_token' }, { answers: () => ({ answer: 'Acme' }), github }, { GITHUB_REPOSITORY: 'acme/site' });
  assert.equal(r.result.exitCode, 0);
  assert.match(r.out.text(), /::warning::Could not create or update the issue.*issues: write/);
});

test('mainland base-url is used for every call and for the pricing link', async () => {
  const seen = [];
  const env = makeEnv({ 'base-url': 'https://maxaeo.cn/geoapi/geodata/developer/', questions: 'Q', platforms: 'doubao' });
  const api = fakeApi({ handlers: { '/task/submit': () => apiErr(1023, 'no credits') } });
  const clock = fakeClock();
  const out = capture();
  const fetch = (url, init) => (seen.push(url), api.fetch(url, init));
  const result = await run({ env, fetch, now: clock.now, sleep: clock.sleep, write: out.write });
  assert.equal(result.exitCode, 1);
  assert.ok(seen.every((u) => u.startsWith('https://maxaeo.cn/geoapi/geodata/developer/')));
  assert.match(out.text(), /https:\/\/maxaeo.cn\/developers\/pricing/);
});

test('HTTP 404 from a wrong base-url is reported without retries', async () => {
  const { api, result, out } = await go({}, { handlers: { '/platforms/get': () => new Response('not found', { status: 404 }) } });
  assert.equal(result.exitCode, 1);
  assert.equal(api.state.count('/platforms/get'), 1);
  assert.match(out.text(), /check base-url/);
});
