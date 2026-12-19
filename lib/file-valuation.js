// lib/file-valuation.js — File Valuation (`CONTEXT.md` File Valuation): what the lines of a file the main surface holds
// are worth to a model, in tokens, at each tier of the file's evidence, and which of them a tier shows. Every tier is the
// rendering of `renderFileEvidence`: the file's path header with the total lines the disk has now, the rows of its lines and
// a gap marker between runs; a file with no usable line is worth nothing.
//
// A is every usable attributed line. R, S and B are one fill of the file's structure model (`lib/structure-fill.js`) at each
// of `thresholds.R`, `.S` and `.B`, over the usable attributed lines. An item costs the `.length` of its attributed own rows joined by a newline; the point's chars-per-token pair prices only the rendered evidence. A tier that selects no line is worth its header alone.
// The model is the port's for a text it supports and outlines (`eligible`), else one layer in which each usable attributed line is an item, in line
// order, which fills to the head of the lines. A text the port cannot give a tree of now, its grammar not loaded or failing to load
// or its extraction throwing, takes the same layer of lines: that is the one fault caught here, and each catch is one diagnostic
// through the callback the valuation is built with, whose host writes it; nothing of it is kept, so the next valuation or
// selection of the file asks the port again. The port is `symbolPort` of `lib/symbol-outline.js`, whose grammars load on demand:
// `capture` and `lazy` take a file's text and lines at once and price R, S and B after the load of the one grammar it needs has
// ended, and A needs no grammar.
import { extname } from 'node:path';
import { FILE_FILL_THRESHOLDS } from './constants.js';
import { splitLines } from './line-align.js';
import { fillStructure } from './structure-fill.js';
import { charsToTokens } from './token-estimate.js';
import { readableText, renderFileEvidence, rowOf } from './working-tree-text.js';

const FILLED_TIERS = ['R', 'S', 'B'];
const WORTHLESS = Object.freeze({ R: 0, S: 0, B: 0, A: 0 });
const DIAGNOSTIC_SCOPE = 'file-valuation';

// A rejection or throw may carry any value, and the diagnostic that reports it must still be written.
const messageOf = error => (error instanceof Error ? error.message : String(error));
const diagnostic = (code, subject, error) => ({ scope: DIAGNOSTIC_SCOPE, code, message: `${subject}: ${messageOf(error)}` });

// The usable attributed lines of a file whose text is `text`, ascending and once each. Null when no line is usable.
function evidenceOf({ resourceKey, text, lines }) {
  const all = splitLines(text);
  const usable = [...new Set(lines)].filter(key => key >= 1 && key <= all.length).sort((a, b) => a - b);
  if (usable.length === 0) return null;
  return { resourceKey, text, all, usable };
}

// What the rendering of `numbers` (ascending) costs: the path header, their rows, and a gap marker where they do not run on.
function tokensOf({ resourceKey, all }, numbers, ctp) {
  const runs = [];
  for (const number of numbers) {
    const line = { number, text: all[number - 1] };
    if (runs.length > 0 && runs.at(-1).lines.at(-1).number === number - 1) runs.at(-1).lines.push(line);
    else runs.push({ lines: [line] });
  }
  return charsToTokens(renderFileEvidence(resourceKey, { totalLines: all.length, runs }).text, ctp);
}

// The structure model of the evidence: the port's tree where it has one to give, else one layer of the usable lines, each an item
// with no head. Only a tree the port cannot give now is reported.
function modelOf({ resourceKey, text, usable }, { symbols, onDiagnostic }) {
  const ext = extname(resourceKey);
  if (symbols?.supports(ext) && symbols.eligible?.(text) !== false) {
    try {
      const model = symbols.extract(text, ext);
      if (model != null) return model;
      throw new Error('the port gave no structure model');
    } catch (error) {
      onDiagnostic(diagnostic('tree_unavailable', resourceKey, error));
    }
  }
  return usable.map(line => ({ lines: [line], lowPriority: false, head: false, bodies: [] }));
}

// The lines, ascending, the fill of `model` at `threshold` selects of the evidence.
function filled({ all, usable }, model, threshold) {
  const costOf = lines => lines.map(number => rowOf({ number, text: all[number - 1] })).join('\n').length;
  return fillStructure(model, new Set(usable), threshold, costOf);
}

/**
 * @param {{ tree: { stat: Function, readText: Function }, symbols: ?object, limits: { fileBytes: number }, thresholds: { R: number, S: number, B: number },
 *   onDiagnostic?: (diagnostic: { scope: string, code: string, message: string }) => void }} deps
 *   `tree` is the Working Tree port; `thresholds` are the fill's at R, S and B, in UTF-16 code units. `onDiagnostic`, required beside a port, takes
 *   each tree the port could not give, as `tree_unavailable` with the file's key and the cause.
 */
export function createFileValuation({ tree, symbols, limits, thresholds, onDiagnostic }) {
  if (symbols != null && typeof onDiagnostic !== 'function') throw new Error('file valuation invariant: a symbol port needs an onDiagnostic callback');
  const deps = { symbols, onDiagnostic };

  function valueOfEvidence(evidence, ctp) {
    const model = modelOf(evidence, deps);
    const value = { A: tokensOf(evidence, evidence.usable, ctp) };
    for (const tier of FILLED_TIERS) value[tier] = tokensOf(evidence, filled(evidence, model, thresholds[tier]), ctp);
    return { R: value.R, S: value.S, B: value.B, A: value.A };
  }

  function capture({ resourceKey, lines, ctp }) {
    const worthless = { needs: null, value: () => WORTHLESS };
    const stat = tree.stat(resourceKey);
    if (stat === null || !stat.isFile) return worthless;
    const judged = readableText(tree, resourceKey, stat, limits);
    if (judged.status !== 'readable') return worthless;
    const evidence = evidenceOf({ resourceKey, text: judged.text, lines: [...lines] });
    if (evidence === null) return worthless;
    const ext = extname(resourceKey);
    // A text the port never outlines has no tree to wait for.
    const outlined = symbols?.supports(ext) === true && symbols.eligible?.(judged.text) !== false;
    return {
      needs: outlined && symbols.loaded?.(ext) === false ? ext : null,
      value: () => valueOfEvidence(evidence, ctp),
    };
  }

  return {
    /**
     * `lines` are the line keys the surface holds of `resourceKey`; those outside `1..total` of the file as the disk has
     * it are dropped. A file that is missing, is not a file or cannot be read, or has no usable line, is worth zero.
     * @returns {{ R: number, S: number, B: number, A: number }}
     */
    valueOf: request => capture(request).value(),

    /**
     * What `valueOf` answers, split where it first needs the grammar: the text, the lines and the policy are taken here, and `value()` prices from them alone,
     * the file and the caller's lines read no more. `needs` is the extension of the grammar the port supports and has not loaded when a line is usable and the text is one the port outlines (`eligible`), else null;
     * `value()` with that grammar still missing prices R, S and B as a file with no tree and reports the tree it could not have.
     * @returns {{ needs: ?string, value: () => { R: number, S: number, B: number, A: number } }}
     */
    capture,

    /**
     * The line numbers, ascending, that `tier` shows of the file whose readable text the caller has just read, which are the lines
     * of the rendering its value prices: none at N, every usable attributed line at A, and the fill's at R, S and B, an empty list where
     * the fill takes none. Null where the file has no usable attributed line, whatever the tier. A needs no tree, and R, S and B wait for
     * none: with the tree not to be had now they select as a file with no tree. A `threshold`, in the unit of `thresholds`, selects the
     * fill at that threshold whatever `tier` is, N and A included, which are not fills. Nothing is read here, and none is stored.
     * @returns {?number[]}
     */
    selectedLinesOf({ resourceKey, text, lines, tier, threshold }) {
      const evidence = evidenceOf({ resourceKey, text, lines });
      if (evidence === null) return null;
      if (threshold !== undefined) return filled(evidence, modelOf(evidence, deps), threshold);
      if (tier === 'N') return [];
      if (tier === 'A') return evidence.usable;
      return filled(evidence, modelOf(evidence, deps), thresholds[tier]);
    },
  };
}

/**
 * The valuation of the files a request names the held lines of, at the `FILE_FILL_THRESHOLDS`, and the selection of the
 * lines a tier shows of a file; `symbols` is the port the structure model comes from and `onDiagnostic` the callback beside it (`createFileValuation`), or null.
 * A request is `{ resources: [{ resourceKey, lines }], ctp }`: the line keys the surface holds of each file, which is none for a file held with no line.
 * @param {{ tree: object, symbols: ?object, limits: object, onDiagnostic?: Function }} deps
 */
export function createFileValues({ tree, symbols, limits, onDiagnostic }) {
  const valuation = createFileValuation({ tree, symbols, limits, thresholds: FILE_FILL_THRESHOLDS, onDiagnostic });

  // One capture for each of the request's resources, in its order.
  const captureAll = ({ resources, ctp }) => resources.map(({ resourceKey, lines }) => ({ resourceKey, ...valuation.capture({ resourceKey, lines, ctp }) }));

  const lazy = typeof symbols?.load === 'function' && typeof symbols.loaded === 'function'
    ? {
      /** Starts the load of the grammar a file at `resourceKey` would be valued through, with no read and no wait; a refusal is the valuation's to meet, not the warm-up's. */
      warm(resourceKey) {
        const ext = extname(resourceKey);
        if (symbols.supports(ext) && !symbols.loaded(ext)) symbols.load(ext).catch(() => {});
      },
      /**
       * `valueFiles` taken in two steps: the files are read and captured now, `wait` is null when no grammar is needed, else a function that starts the loads of the grammars the files with a usable line need and answers the promise that resolves once each load has ended,
       * a load that fails reported under its extension and cause and kept no further, and `settle()` prices the entries from what was captured, a file whose grammar did not load as one with no tree.
       * @returns {{ wait: ?(() => Promise<void>), settle: () => { resourceKey: string, R: number, S: number, B: number, A: number }[] }}
       */
      prepare(request) {
        const captured = captureAll(request);
        const needed = [...new Set(captured.map(({ needs }) => needs).filter(ext => ext !== null))];
        return {
          wait: needed.length === 0 ? null : () => Promise.all(needed.map(ext => symbols.load(ext).catch((error) => {
            onDiagnostic(diagnostic('grammar_load_failed', ext, error));
          }))).then(() => {}),
          settle: () => captured.map(({ resourceKey, value }) => ({ resourceKey, ...value() })),
        };
      },
    }
    : null;

  return {
    /**
     * An entry `{ resourceKey, R, S, B, A }` for each resource of the request, in its order, the shape of a `file-values` record's `values`;
     * a resource held with no line is worth zero.
     * @returns {{ resourceKey: string, R: number, S: number, B: number, A: number }[]}
     */
    valueFiles: request => captureAll(request).map(({ resourceKey, value }) => ({ resourceKey, ...value() })),
    /** `selectedLinesOf` of the valuation `valueFiles` prices by, the same thresholds and port. */
    selectedLinesOf: valuation.selectedLinesOf,
    /** `{ warm, prepare }` over a port that loads its grammars on demand (`load` and `loaded` beside `supports` and `extract`), else null. */
    lazy,
  };
}
