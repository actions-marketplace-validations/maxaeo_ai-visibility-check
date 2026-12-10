// Test helpers: virtual clock, JSON responses and a fake MaxAEO API.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function fakeClock(start = Date.UTC(2026, 10, 25, 9, 0, 0)) {
  let t = start;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

export function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
export const ok = (ent) => jsonResponse({ ret: 1, data: { ent } });
export const apiErr = (ret, en) => jsonResponse({ ret, msg: JSON.stringify({ zh: '错误', en }) });

export const PLATFORM_ITEMS = [
  { platform: 'chatgpt', region: 'overseas', platform_status: 'normal', p1_credits: 6, p2_credits: 3 },
  { platform: 'perplexity', region: 'overseas', platform_status: 'normal', p1_credits: 6, p2_credits: 3 },
  { platform: 'gemini', region: 'overseas', platform_status: 'normal', p1_credits: 6, p2_credits: 3 },
  { platform: 'google-ai-mode', region: 'overseas', platform_status: 'normal', p1_credits: 6, p2_credits: 3 },
  { platform: 'claude', region: 'overseas', platform_status: 'degraded', p1_credits: 10, p2_credits: 5 },
  { platform: 'grok', region: 'overseas', platform_status: 'maintenance', p1_credits: 6, p2_credits: 3 },
  { platform: 'doubao', region: 'domestic', platform_status: 'normal', p1_credits: 6, p2_credits: 3 },
];

/**
 * Fake API. Tasks go queued -> running -> succeeded after `polls` reads.
 * Override any endpoint with handlers[endpoint](body, state) returning a Response (or throwing).
 */
export function fakeApi({ answers = () => ({}), polls = 2, handlers = {}, github = {} } = {}) {
  const calls = [];
  const tasks = new Map();
  let seq = 0;
  const state = { calls, tasks };

  state.createTask = (body) => {
    const task = {
      task_id: `task_${++seq}`,
      platform: body.platform.toLowerCase(),
      query: body.query.trim(),
      status: 'queued',
      credits: 3,
      reads: 0,
      created_at: 0,
    };
    tasks.set(task.task_id, task);
    return task;
  };

  const defaults = {
    '/platforms/get': () => ok({ platforms: PLATFORM_ITEMS.map((i) => i.platform), items: PLATFORM_ITEMS }),
    '/task/submit': (body) => {
      const t = state.createTask(body);
      return ok({ task_id: t.task_id, status: 'queued', platform: t.platform, query: t.query, credits: 3 });
    },
    '/task/get': (body) => {
      const t = tasks.get(body.task_id);
      if (!t) return apiErr(1031, 'task not found');
      t.reads += 1;
      if (t.reads < polls) return ok({ task_id: t.task_id, status: 'running', credits: 3 });
      const a = answers(t.platform, t.query) || {};
      if (a.status && a.status !== 'succeeded') {
        return ok({ task_id: t.task_id, status: a.status, error_code: a.error_code || '', error_message: a.error_message || '', credits: 0 });
      }
      if (a.never) return ok({ task_id: t.task_id, status: 'pending', credits: 3 });
      return ok({
        task_id: t.task_id,
        status: 'succeeded',
        answer: a.answer ?? '',
        share_link: a.share_link ?? `https://share.example/${t.task_id}`,
        credits: 3,
        raw_result: { success: true, rawContent: a.answer ?? '', references: a.references },
      });
    },
    '/task/key/list': () => ok({ total: 0, page: 1, page_size: 5, items: [] }),
  };

  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (u.pathname.includes('/developer/')) {
      const endpoint = u.pathname.slice(u.pathname.indexOf('/developer/') + '/developer'.length);
      calls.push({ endpoint, body, headers: init.headers });
      const h = handlers[endpoint] || defaults[endpoint];
      return h(body, state, defaults);
    }
    const key = `${init.method} ${u.pathname}`;
    calls.push({ endpoint: key, body, url });
    const h = github[key];
    if (!h) throw new Error(`no handler for ${key}`);
    return h(body, u);
  };

  state.count = (endpoint) => calls.filter((c) => c.endpoint === endpoint).length;
  return { fetch, state };
}

export function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aivc-test-'));
}

// Builds the env the runner would pass. Keys are input names, values strings.
export function makeEnv(inputs, dir = tmpDir()) {
  const env = {
    GITHUB_WORKSPACE: dir,
    GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
    GITHUB_OUTPUT: path.join(dir, 'output.txt'),
  };
  const all = { 'api-key': 'gdev_test_key_1234567890', brand: 'Acme', questions: 'best crm tool', platforms: 'chatgpt', ...inputs };
  for (const [k, v] of Object.entries(all)) env[`INPUT_${k.toUpperCase()}`] = v;
  return env;
}

export function readOutputs(env) {
  if (!fs.existsSync(env.GITHUB_OUTPUT)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(env.GITHUB_OUTPUT, 'utf8')
      .trim()
      .split('\n')
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

export function capture() {
  const lines = [];
  return { write: (s) => lines.push(s), text: () => lines.join('') };
}
