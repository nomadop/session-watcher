// lib/harness/claude-code/source-driver.js — incremental Claude Code Source acquisition.
// Owns the Source cursor, file identity, pending partial row, and stale-branch replacement, and produces
// one HarnessFrame per advance. A frame's `batches` are what the measurement takes (`measurementBatchesOf`),
// its `facts` the facts of an automatic handoff that advance read (`lib/handoff-facts.js`), in row order, and
// its `nodes` the members of the surface as of that advance (`members.js`); an advance that reads facts alone,
// or only moves the members, still makes a frame. Source mutation is one-way: the host invokes `advance()`
// and applies the returned frame; nothing here calls back into the application, and the driver holds no
// descriptor between advances, so it has no rotation or close operation of its own.
//
// The locator is where the Source was last found. When the driver has none or cannot open it, `locate` is asked
// for the path of the Source now; whether what it finds is the same file is the identity check every advance
// makes, so a moved file is read on from where the driver stood. Every frame carries the locator, so the
// consumer takes a new path with the next frame the Source gives.
//
// Beside its frames it answers two facts only its reading of the file holds, for a caller that waits for the
// Source to reach a point: `hasToolResult(toolUseId)` whether a `user` row the file holds states the result of
// that call, on whatever branch, one a rewind left included; and `readToEnd` whether the last advance read the
// file to the size it had. An advance that answers null has either read to the end or failed to read, and
// only this tells the two apart.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isFactObservation } from '../../handoff-facts.js';
import { createClaudeCodeMembers } from './members.js';
import { createClaudeCodeObservationReducer, measurementBatchesOf, readClaudeCodeRows } from './transcript-observation.js';

export function createClaudeCodeSourceDriver({
  sourceLocator = null,
  locate = null,
  open = openSync,
  read = readSync,
  close = closeSync,
  stat = fstatSync,
} = {}) {
  let locator = sourceLocator;
  let offset = 0;
  let nextSourceOrdinal = 1;
  let inode = null;
  let initialized = false;
  let reducer = createClaudeCodeObservationReducer();
  let members = createClaudeCodeMembers();
  let nodes = [];
  const toolResults = new Set();
  let readToEnd = false;
  // A rebuild owed to the consumer, as `{ captureMode }`. It survives an advance that acquires nothing, so
  // an acquisition failure between the rebuild trigger and the frame it owes can neither downgrade that
  // frame to an append nor relabel a reconstruction as live capture. A null `captureMode` means the frame
  // takes the caller's mode, which is what the identity-change routes retain.
  let pendingReplace = null;
  let closeFailure = null;

  function rebuild(pendingCaptureMode = null) {
    reducer = createClaudeCodeObservationReducer();
    members = createClaudeCodeMembers();
    offset = 0;
    nextSourceOrdinal = 1;
    toolResults.clear();
    pendingReplace = { captureMode: pendingCaptureMode };
  }

  // Only a `user` row states a result: other rows repeat blocks of the request they record.
  function noteToolResults(rows) {
    for (const { entry } of rows) {
      const content = entry.type === 'user' ? entry.message?.content : null;
      if (!Array.isArray(content)) continue;
      for (const block of content) if (block?.type === 'tool_result') toolResults.add(block.tool_use_id);
    }
  }

  // The descriptor of the Source, or null where it cannot be opened this time.
  function openSource() {
    if (locator !== null) {
      try { return open(locator, 'r'); } catch { /* moved or gone: located again */ }
    }
    const found = locate?.() ?? null;
    if (found === null) return null;
    locator = found;
    try { return open(locator, 'r'); } catch { return null; }
  }

  function readSpan(fd, from, until) {
    const length = Math.max(0, until - from);
    if (length === 0) return Buffer.alloc(0);
    const buffer = Buffer.allocUnsafe(length);
    const bytes = read(fd, buffer, 0, length, from);
    return buffer.subarray(0, bytes);
  }

  // `limit` is an absolute Source byte offset bounding this advance only. Reads commit LF-terminated rows
  // only, so an unbounded advance still leaves a newline-less tail pending and a code point split across
  // advances is decoded once its row completes.
  function advance({ captureMode = 'live', limit = Infinity } = {}) {
    if (closeFailure) throw closeFailure;
    readToEnd = false;
    // A Source becomes readable once open, stat and read all complete. Until then there is no frame, no
    // observed Source, and no consumed first transition — a reducer or Projection invariant failure is a
    // different thing and is never absorbed here.
    const fd = openSource();
    if (fd === null) return null;
    try {
      let status;
      try { status = stat(fd); } catch { return null; }
      // A shrunken size or a new inode at the same path is a different Source: rebuild from the complete
      // file. The identity change itself creates no epoch — only the rebuilt topology can.
      if (status.size < offset || (inode != null && status.ino !== inode)) rebuild();
      const until = Math.min(status.size, limit);
      let chunk;
      try { chunk = readSpan(fd, offset, until); } catch { return null; }
      readToEnd = offset + chunk.length === status.size;

      const reading = readClaudeCodeRows(chunk, {
        baseOffset: offset,
        sourceOrdinal: nextSourceOrdinal,
        maxBytes: chunk.length,
      });
      if (initialized && !pendingReplace && reading.nextOffset === offset) return null;
      let appended = reducer.append(reading.rows);
      let rows = reading.rows;
      offset = reading.nextOffset;
      nextSourceOrdinal = reading.nextSourceOrdinal;
      inode = status.ino;

      if (appended.staleBranch) {
        // The branch the consumer holds is no longer canonical, so the increment is unusable: reconstruct
        // the whole Source with fresh reducer state. That reconstruction reads already-written facts, so
        // the mode it owes is replay whatever the caller was doing, and it stays owed until a frame
        // carries it — a frame built from already-written rows may not be labelled live capture.
        rebuild('replay');
        const whole = readSpan(fd, 0, until);
        const rebuilt = readClaudeCodeRows(whole, { maxBytes: whole.length });
        appended = reducer.append(rebuilt.rows);
        rows = rebuilt.rows;
        offset = rebuilt.nextOffset;
        nextSourceOrdinal = rebuilt.nextSourceOrdinal;
      }

      noteToolResults(rows);

      // The first readable advance is always a replace, including when the Source holds no complete valid
      // row. After that, only new batches, other members or an owed rebuild make a frame.
      members.take(appended.batches);
      const surface = members.membersOf(reducer.snapshot().activePath);
      const moved = surface.length !== nodes.length || surface.some((seq, at) => seq !== nodes[at]);
      if (initialized && !pendingReplace && appended.batches.length === 0 && !moved) return null;
      nodes = surface;
      const transition = initialized && !pendingReplace ? 'append' : 'replace';
      const mode = pendingReplace?.captureMode ?? captureMode;
      initialized = true;
      pendingReplace = null;
      const batches = measurementBatchesOf(appended.batches);
      const facts = appended.batches.flat().filter(isFactObservation);
      return { transition, sourceLocator: locator, batches, facts, nodes, sourceObserved: true, captureMode: mode };
    } finally {
      // Every successful open closes exactly once here. A failing close is unrecoverable state, not a
      // read result: it discards this advance's frame and no later advance reads the Source.
      try { close(fd); } catch (error) { closeFailure = error; throw error; }
    }
  }

  return {
    advance,
    hasToolResult: toolUseId => toolResults.has(toolUseId),
    get readToEnd() { return readToEnd; },
    get sourceLocator() { return locator; },
  };
}
