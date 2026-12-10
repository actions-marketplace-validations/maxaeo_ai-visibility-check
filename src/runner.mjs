// Submits question x platform jobs in a bounded pool and polls them until done or timed out.
import { ApiError, UnknownOutcomeError, parseMessage } from './api.mjs';

export const TERMINAL = new Set(['succeeded', 'failed', 'canceled']);
// These count toward the account limit of 5 concurrent tasks. "pending" does not.
const ACTIVE = new Set(['queued', 'dispatching', 'running']);
// Account-level problems: stop submitting anything else.
const STOP_CODES = new Set([1022, 1023, 1030, 1003]);

export class StopError extends Error {
  constructor(ret, message) {
    super(message);
    this.ret = ret;
  }
}

export function stopMessage(ret, detail, pricingUrl, consoleUrl) {
  switch (ret) {
    case 1023:
      return `Not enough credits (ret 1023). Top up at ${pricingUrl}, or use fewer questions or platforms.`;
    case 1030:
      return `API key is missing, invalid, disabled or expired (ret 1030). Check the api-key secret. Create a key at ${consoleUrl}`;
    case 1022:
      return `Developer API billing is not enabled for this account (ret 1022). Contact MaxAEO.`;
    case 1003:
      return `Account permission problem (ret 1003): ${detail}. Contact MaxAEO.`;
    default:
      return typeof ret === 'string' ? `${ret}: ${detail}` : `ret ${ret}: ${detail}`;
  }
}

export async function runJobs({
  client,
  jobs,
  now,
  sleep,
  log,
  timeoutMs,
  pricingUrl,
  consoleUrl,
  pollMs = 15_000,
  submitGapMs = 600,
  maxActive = 5,
}) {
  const deadline = now() + timeoutMs;
  const knownTaskIds = new Set();
  let lastSubmitAt = -Infinity;
  let stop = null; // { ret, message }

  for (const job of jobs) {
    Object.assign(job, { state: 'waiting', notBefore: 0, busyRetries: 0, unknownCount: 0, task: null, error: '' });
  }

  const activeCount = () =>
    jobs.filter((j) => j.state === 'submitted' && ACTIVE.has(j.task.status)).length;

  function setTask(job, task) {
    job.task = task;
    job.state = 'submitted';
    job.nextPollAt = now() + pollMs;
    knownTaskIds.add(task.task_id);
    if (TERMINAL.has(task.status)) job.state = 'done';
  }

  async function findSubmitted(job) {
    const ent = await client.listTasks({
      platform: job.platform,
      keyword: job.question.slice(0, 256),
      start_time: job.firstSubmitSec,
      page_size: 5,
    });
    const items = Array.isArray(ent?.items) ? ent.items : [];
    return items.find(
      (it) =>
        it.query === job.question.trim() &&
        String(it.platform || '').toLowerCase() === job.platform &&
        !knownTaskIds.has(it.task_id),
    );
  }

  async function submit(job) {
    // A little before "now" to tolerate clock skew between the runner and the API.
    if (job.firstSubmitSec === undefined) job.firstSubmitSec = Math.floor(now() / 1000) - 30;
    for (;;) {
      try {
        const task = await client.submit(job.platform, job.question);
        log.info(`Submitted "${short(job.question)}" on ${job.platform}: ${task.task_id}`);
        setTask(job, task);
        return;
      } catch (err) {
        if (err instanceof UnknownOutcomeError) {
          job.unknownCount += 1;
          log.warn(`Submit outcome unknown for "${short(job.question)}" on ${job.platform} (${err.message}). Checking task list before any retry.`);
          let found;
          try {
            found = await findSubmitted(job);
          } catch (lookupErr) {
            job.state = 'error';
            job.error = `Submit outcome unknown and the task list lookup failed (${lookupErr.message}). Not resubmitted, to avoid a double charge.`;
            return;
          }
          if (found) {
            log.info(`Found the submitted task ${found.task_id}, no resubmit needed.`);
            setTask(job, found);
            return;
          }
          if (job.unknownCount === 1) {
            log.info('Task not found in the task list, resubmitting once.');
            continue;
          }
          job.state = 'error';
          job.error = 'Submit failed twice with an unknown outcome and no task was found.';
          return;
        }
        if (err instanceof ApiError) {
          if (err.ret === 1024 || err.ret === 1025) {
            job.busyRetries += 1;
            if (job.busyRetries > 4) {
              job.state = 'error';
              job.error = `Account busy (ret ${err.ret}) after 4 retries.`;
              return;
            }
            const wait = 15_000 * 2 ** (job.busyRetries - 1);
            log.info(`Account busy (ret ${err.ret}), retrying "${short(job.question)}" on ${job.platform} in ${wait / 1000}s.`);
            job.notBefore = now() + wait;
            return;
          }
          if (STOP_CODES.has(err.ret)) throw new StopError(err.ret, stopMessage(err.ret, err.detail, pricingUrl, consoleUrl));
          job.state = 'error';
          job.error = err.ret === 1029 ? `Platform ${job.platform} is not open or under maintenance (ret 1029).` : `ret ${err.ret}: ${err.detail}`;
          log.warn(`${job.platform}: ${job.error}`);
          return;
        }
        throw err;
      }
    }
  }

  async function poll(job) {
    try {
      const task = await client.getTask(job.task.task_id);
      job.task = task;
      if (TERMINAL.has(task.status)) {
        job.state = 'done';
        const extra = task.status === 'succeeded' ? '' : ` (${task.error_code || 'no error code'}: ${parseMessage(task.error_message)})`;
        log.info(`${job.platform} "${short(job.question)}": ${task.status}${extra}`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.ret === 1030) throw new StopError(1030, stopMessage(1030, err.detail, pricingUrl, consoleUrl));
      if (err instanceof ApiError) {
        job.state = 'error';
        job.error = `Could not read task ${job.task.task_id}: ret ${err.ret}: ${err.detail}`;
        return;
      }
      log.debug(`poll ${job.task.task_id}: ${err.message}, will try again`);
    }
    job.nextPollAt = now() + pollMs;
  }

  function stopAll(ret, message) {
    stop = { ret, message };
    for (const j of jobs) {
      if (j.state === 'waiting') {
        j.state = 'not_submitted';
        j.error = 'Not submitted: ' + message;
      }
    }
  }

  for (;;) {
    if (jobs.every((j) => j.state !== 'waiting' && j.state !== 'submitted')) break;

    if (now() >= deadline) {
      for (const j of jobs) {
        if (j.state === 'submitted') j.state = 'timed_out';
        if (j.state === 'waiting') {
          j.state = 'not_submitted';
          j.error = 'Not submitted before the timeout.';
        }
      }
      break;
    }

    // Submit while there is room in the pool.
    try {
      for (const job of jobs) {
        if (stop) break;
        if (job.state !== 'waiting' || job.notBefore > now()) continue;
        if (activeCount() >= maxActive) break;
        const gap = lastSubmitAt + submitGapMs - now();
        if (gap > 0) await sleep(gap);
        lastSubmitAt = now();
        await submit(job);
      }
    } catch (err) {
      if (!(err instanceof StopError)) throw err;
      log.error(err.message);
      stopAll(err.ret, err.message);
    }

    // Poll tasks that are due.
    try {
      for (const job of jobs) {
        if (job.state === 'submitted' && job.nextPollAt <= now()) await poll(job);
      }
    } catch (err) {
      if (!(err instanceof StopError)) throw err;
      log.error(err.message);
      stopAll(err.ret, err.message);
      for (const j of jobs) if (j.state === 'submitted') j.state = 'timed_out';
      break;
    }

    // Sleep until the next thing to do.
    let wake = deadline;
    for (const j of jobs) {
      if (j.state === 'submitted') wake = Math.min(wake, j.nextPollAt);
    }
    if (!stop && activeCount() < maxActive) {
      for (const j of jobs) {
        if (j.state === 'waiting') wake = Math.min(wake, Math.max(j.notBefore, lastSubmitAt + submitGapMs));
      }
    }
    const ms = wake - now();
    if (ms > 0) await sleep(ms);
  }

  return { stop };
}

function short(text) {
  return text.length > 60 ? text.slice(0, 57) + '...' : text;
}
