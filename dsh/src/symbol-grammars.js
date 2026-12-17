// dsh/src/symbol-grammars.js — the symbol port of the DSH host over the optional grammar bundles (`grammar-groups.js`), and the lifecycle that decides what the port answers for.
// A bundle provides a service that hands out its WASM files as bytes; the host reads and validates them as the service appears and withdraws them with it. A group stands only once every asset of it has loaded and passed the parser's ABI check (`loadGrammarBytes`); until then, and after the provider leaves or when a file fails, the port does not support the group's extensions and their files are valued as files with no tree (`CONTEXT.md` File Valuation). Markdown needs no grammar and is always supported.
// The port keeps the structure models it extracted (`lib/structure-cache.js`) and hands the very model back for the same text and extension while the grammars that stand are the same generation and the entry has not been evicted (`STRUCTURE_CACHE_ENTRIES`, `STRUCTURE_CACHE_CHARS`, `STRUCTURE_CACHE_LINE_CHARS`); every change of what stands, a group loading, appearing, leaving or failing, starts a new generation and drops all of them at once. A failed extraction is not kept.
// The port is synchronous and has no `load` or `loaded`, so no frame ever waits for a grammar: a watcher values whatever stands when its point is taken, and a grammar that appears later reaches only the points taken after it. Withdrawing a group only hides it; the language stays in the WASM runtime, and the same bytes are reused when a provider offers them again.
import { createHash } from 'node:crypto';
import { STRUCTURE_CACHE_CHARS, STRUCTURE_CACHE_ENTRIES, STRUCTURE_CACHE_LINE_CHARS } from '../../lib/constants.js';
import { cachedExtract } from '../../lib/structure-cache.js';
import { REGEX_EXTS, extractStructure, grammarExtensions, isOutlinable, loadGrammarBytes } from '../../lib/symbol-outline.js';
import { hostDiagnostic, writeDiagnostic } from './watcher-table.js';

// The validated language of each distinct asset the process has loaded, by the digest of its bytes.
const validated = new Map();

async function languageOf(bytes) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (!validated.has(digest)) validated.set(digest, await loadGrammarBytes(bytes));
  return validated.get(digest);
}

// Why a group is not usable: `provider-invalid` the service lacks `asset`, `asset-unreadable` the bundle could not give a file, `asset-invalid` the bytes are no grammar this parser takes. Each names the asset that failed, but never what the bundle's own error said, which may hold a path.
const failure = (reason, asset) => Object.assign(new Error(`${reason}${asset === undefined ? '' : ` ${asset}`}`), { reason, asset });

async function validate(group, provider) {
  if (typeof provider?.asset !== 'function') throw failure('provider-invalid');
  const languages = new Map();
  for (const asset of group.assets) {
    let bytes;
    try {
      bytes = await provider.asset(asset);
    } catch {
      throw failure('asset-unreadable', asset);
    }
    if (!(bytes instanceof Uint8Array)) throw failure('asset-unreadable', asset);
    try {
      languages.set(asset, await languageOf(bytes));
    } catch {
      throw failure('asset-invalid', asset);
    }
  }
  return languages;
}

/**
 * The symbol grammars of one host over `groups`.
 * `port` is the symbol port every watcher takes the structure model of a file from: `supports`, `eligible` and `extract` of `lib/symbol-outline.js`, with `extract` over the grammars that stand and refusing an extension no standing group serves.
 * `mount(ctx)` injects each group's service in a child of its own: the child begins loading the group's assets, publishes the group once all of them validate if its provider is still the current one, and withdraws it when it is disposed, so a load that finishes after the provider left or was replaced publishes nothing.
 * `state(id)` is `{ phase, reason?, asset? }`: `absent` (no provider), `loading`, `ready`, or `failed` with the reason above and the asset that failed. `settled(id)` is a promise, never rejected, of the load in flight having ended.
 * A failed validation writes one stderr line and fails nothing else: the watchers, the other groups and Markdown go on.
 *
 * @param {{ groups: { id: string, service: string, assets: string[] }[] }} options
 */
export function createSymbolGrammars({ groups }) {
  const slots = new Map(groups.map(group => [group.id, { token: null, phase: 'absent', languages: null, settled: Promise.resolve() }]));
  // Extension → language, of the groups that stand.
  let standing = new Map();
  // The generation of `standing`, bumped at each rebuild, whether or not the grammars that stand differ: the stamp of the structure cache, which a replaced grammar changes as a group's appearing or leaving does.
  let stamp = 0;
  const publish = () => {
    stamp += 1;
    extract.release();
    standing = new Map();
    for (const { phase, languages } of slots.values()) {
      if (phase === 'ready') for (const [asset, language] of languages) for (const ext of grammarExtensions(asset)) standing.set(ext, language);
    }
  };
  const reset = (slot, token, phase, extra = {}) => {
    slot.token = token;
    Object.assign(slot, { phase, languages: null, reason: undefined, asset: undefined, ...extra });
    publish();
  };

  const extract = cachedExtract((code, ext) => extractStructure(code, ext, standing.get(ext.toLowerCase())), {
    stamp: () => stamp, maxEntries: STRUCTURE_CACHE_ENTRIES, maxChars: STRUCTURE_CACHE_CHARS, lineChars: STRUCTURE_CACHE_LINE_CHARS,
  });

  return {
    groups,
    port: {
      supports: ext => REGEX_EXTS.has(ext.toLowerCase()) || standing.has(ext.toLowerCase()),
      eligible: isOutlinable,
      extract(code, ext) {
        if (!standing.has(ext.toLowerCase()) && !REGEX_EXTS.has(ext.toLowerCase())) throw new Error(`symbol extraction does not support ${ext}`);
        return extract(code, ext);
      },
    },
    mount(ctx) {
      for (const group of groups) {
        const slot = slots.get(group.id);
        ctx.inject([group.service], (child) => {
          const token = {};
          reset(slot, token, 'loading');
          slot.settled = validate(group, child[group.service]).then(
            (languages) => { if (slot.token === token) reset(slot, token, 'ready', { languages }); },
            (error) => {
              if (slot.token !== token) return;
              reset(slot, token, 'failed', { reason: error.reason, asset: error.asset });
              writeDiagnostic(null, hostDiagnostic('grammar_asset_failed', new Error(`${group.id}: ${error.message}`)));
            },
          );
          return () => {
            reset(slot, null, 'absent');
            slot.settled = Promise.resolve();
          };
        });
      }
    },
    state: (id) => {
      const { phase, reason, asset } = slots.get(id);
      return { phase, ...(reason === undefined ? {} : { reason, asset }) };
    },
    settled: id => slots.get(id).settled,
  };
}
