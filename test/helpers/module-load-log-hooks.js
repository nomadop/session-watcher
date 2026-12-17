// The loader hook behind module-load-log.js: it runs in the loader thread and appends each loaded URL to the log file.
import { appendFileSync } from 'node:fs';

export async function load(url, context, nextLoad) {
  const log = process.env.SW_MODULE_LOAD_LOG;
  if (log) appendFileSync(log, `${url}\n`);
  return nextLoad(url, context);
}
