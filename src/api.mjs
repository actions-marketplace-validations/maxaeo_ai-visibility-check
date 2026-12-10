// Minimal MaxAEO Developer API client. Every endpoint is POST with a JSON object body.

export const USER_AGENT = 'ai-visibility-check/1.0.0 (github-action)';

// The API answered with ret != 1. No task was created (except for ret -1, handled as unknown).
export class ApiError extends Error {
  constructor(ret, message, endpoint) {
    super(`${endpoint} returned ret ${ret}: ${message}`);
    this.ret = ret;
    this.detail = message;
    this.endpoint = endpoint;
  }
}

// We cannot tell whether the server processed the request (network error, timeout, 5xx, ret -1).
export class UnknownOutcomeError extends Error {}

// msg and error_message are JSON strings like {"zh":"...","en":"..."}.
export function parseMessage(msg) {
  if (msg === undefined || msg === null || msg === '') return '';
  if (typeof msg === 'object') return msg.en || msg.zh || JSON.stringify(msg);
  try {
    const obj = JSON.parse(msg);
    if (obj && typeof obj === 'object') return obj.en || obj.zh || String(msg);
  } catch {
    // not JSON, use as is
  }
  return String(msg);
}

// The API returns a "...-trace-id" response header that helps MaxAEO support find a request.
function traceId(headers) {
  if (!headers || typeof headers.forEach !== 'function') return '';
  let id = '';
  headers.forEach((value, key) => {
    if (!id && /trace-id$/i.test(key)) id = value;
  });
  return id;
}

export function createClient({ baseUrl, apiKey, fetch, sleep, log, timeoutMs = 90_000 }) {
  async function call(endpoint, body) {
    const started = Date.now();
    let res;
    try {
      res = await fetch(baseUrl + endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new UnknownOutcomeError(`${endpoint}: request failed (${err.message})`);
    }
    const trace = traceId(res.headers);
    if (res.status === 404 || res.status === 405) {
      // The request never reached the API. Safe to treat as a definite error.
      throw new ApiError(`HTTP ${res.status}`, `endpoint not found, check base-url (${baseUrl})`, endpoint);
    }
    let text;
    try {
      text = await res.text();
    } catch (err) {
      throw new UnknownOutcomeError(`${endpoint}: reading response failed (${err.message})`);
    }
    if (res.status !== 200) throw new UnknownOutcomeError(`${endpoint}: HTTP ${res.status}`);
    let json;
    try {
      json = JSON.parse(text); // Content-Type may be text/plain, parse anyway
    } catch {
      throw new UnknownOutcomeError(`${endpoint}: response is not JSON`);
    }
    const ent = json?.data?.ent;
    log.debug(`${endpoint} ret=${json?.ret} ${Date.now() - started}ms${ent?.task_id ? ` task=${ent.task_id}` : ''}${trace ? ` trace=${trace}` : ''}`);
    if (json?.ret === 1) return ent ?? {};
    if (json?.ret === -1) throw new UnknownOutcomeError(`${endpoint}: service unavailable (${parseMessage(json.msg)})`);
    throw new ApiError(json?.ret, parseMessage(json?.msg) || 'unknown error', endpoint);
  }

  // Read-only endpoints: retry unknown outcomes with 2s, 4s, 8s backoff.
  async function query(endpoint, body) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call(endpoint, body);
      } catch (err) {
        if (!(err instanceof UnknownOutcomeError) || attempt >= 3) throw err;
        log.debug(`${err.message}, retrying`);
        await sleep(2000 * 2 ** attempt);
      }
    }
  }

  return {
    platforms: () => query('/platforms/get', {}),
    // Not idempotent. Never retried here; the caller decides.
    submit: (platform, question) => call('/task/submit', { platform, query: question, priority: 2 }),
    getTask: (taskId) => query('/task/get', { task_id: taskId }),
    listTasks: (body) => query('/task/key/list', body),
  };
}
