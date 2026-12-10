// Action entry point.
import { run } from './main.mjs';

run()
  .then((result) => {
    process.exitCode = result.exitCode;
  })
  .catch((err) => {
    process.stdout.write(`::error::Unexpected error: ${String(err?.stack || err).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}\n`);
    process.exitCode = 1;
  });
