// lib/harness/dsh/auto-entry.js — the plugin's private user message that opens an auto handoff: its source kind and the input the host builds it from.

/** The message's source kind, the plugin's own: no DSH producer writes it, and the DSH reducer reads it as any other kind, an arriving message observed as a `harness` text. */
export const AUTO_HANDOFF_KIND = 'session-watcher-auto-handoff';

/** The input of an entry message, as `createUserMessage` takes it: one text block holding `text`, whose source is the plugin's own kind and nothing else. */
export const autoEntryInput = text => ({ content: [{ type: 'text', text }], source: { kind: AUTO_HANDOFF_KIND } });
