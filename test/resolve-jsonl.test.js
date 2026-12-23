// #8: resolveJsonl stats each path once inside a guard; newest wins; never throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, symlinkSync, utimesSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveJsonl } from '../server.js';

test('resolveJsonl: returns the newest .jsonl by mtime', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-resolve-'));
  const older = join(dir, 'a.jsonl');
  const newer = join(dir, 'b.jsonl');
  writeFileSync(older, 'x');
  writeFileSync(newer, 'y');
  const now = Date.now() / 1000; // deterministic mtimes: older = 1000s ago, newer = now.
  utimesSync(older, now - 1000, now - 1000);
  utimesSync(newer, now, now);
  assert.equal(resolveJsonl(dir), newer);
});

test('resolveJsonl: a plain file target is returned as-is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-resolve-'));
  const f = join(dir, 's.jsonl');
  writeFileSync(f, 'x');
  assert.equal(resolveJsonl(f), f);
});

test('resolveJsonl: a nonexistent target is returned as-is', () => {
  const missing = join(tmpdir(), 'sw-does-not-exist-' + Date.now(), 'nope.jsonl');
  assert.equal(resolveJsonl(missing), missing);
});

test('resolveJsonl: skips an unstattable (broken-symlink) .jsonl and never throws', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-resolve-'));
  const real = join(dir, 'real.jsonl');
  writeFileSync(real, 'x');
  // Broken symlink whose name ends in .jsonl → walk() lists it, statSync() throws on it.
  const broken = join(dir, 'broken.jsonl');
  symlinkSync(join(dir, 'no-such-target'), broken);
  let out;
  assert.doesNotThrow(() => { out = resolveJsonl(dir); });
  assert.equal(out, real, 'newest STATTABLE file wins; the broken symlink is skipped');
});

test('resolveJsonl: recurses into nested project dirs (CC layout)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-resolve-'));
  const nested = join(dir, 'projects', 'encoded-cwd');
  mkdirSync(nested, { recursive: true });
  const f = join(nested, 'session.jsonl');
  writeFileSync(f, 'x');
  assert.equal(resolveJsonl(dir), f);
});
