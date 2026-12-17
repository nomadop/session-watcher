// Preload (`node --import`) that records the URL of every module the process loads, one per line, into the file named by SW_MODULE_LOAD_LOG.
import { register } from 'node:module';

register('./module-load-log-hooks.js', import.meta.url);
