// Loaded into a spawned owner through `--import`, it runs the owner's one-second poll on a short period, so a case that waits for a tick waits little.
const scheduled = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...args) => scheduled(fn, ms === 1000 ? 50 : ms, ...args);
