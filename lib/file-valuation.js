// lib/file-valuation.js — File Valuation: what the lines of a file the interpreter's scratch holds are worth to a
// model, in tokens, at each tier of the file's evidence. All tiers carry the file's path header with the total lines
// the disk has now, and a file with no usable line is worth nothing.
//
// A is every attributed line as `renderFileEvidence` shows it. R is the attributed lines kept to the R budget, whole lines
// only: the first and the last stay and lines are taken in from both ends while the rendering is under the budget
// (`lib/line-clip.js`), so the reading is the rows it shows and is not held to the budget.
// S is one group per symbol instance that holds an attributed line: each line goes to the tightest instance that holds
// it, the deeper one when two spans are equal, and a line no instance holds is not counted. A group is its instance's
// `name (lines a–b)` over its own lines kept to the S budget the same way, so same-named instances are valued apart. The lines a
// group's inner groups hold are neither shown nor counted among what the clip omits, and take no room in the
// positions that decide where a gap row stands, so an inner group's occupancy is no gap while an unattributed line is.
// The declaration head, `startLine` to `headEnd` less the lines an inner group holds, is shown before the body when the
// clip does not already show it; the supplied head and the instance's name line stand outside the budget and count
// in the estimate. S is R when no port is given, the port does not support the format, the text is one it never outlines (`eligible`) or no instance holds a line;
// a port's fault goes out as it is. The port is `symbolPort` of `lib/symbol-outline.js`, whose grammars load on demand: `capture` and `lazy` take
// a file's text and lines at once and price S after the one grammar it needs is loaded, and A and R need no grammar.
//
// The lines a tier shows are the rows its estimate holds (`selectedLinesOf`): A every usable attributed line, R the lines
// `clipLines` shows, S those lines plus the declaration head lines it supplies that the attribution lacks, and N none.
import { extname } from 'node:path';
import { FILE_SCORE_BUDGETS } from './constants.js';
import { splitLines } from './line-align.js';
import { clipLines } from './line-clip.js';
import { charsToTokens } from './token-estimate.js';
import { headerOf, readableText, renderFileEvidence } from './working-tree-text.js';

const WORTHLESS = Object.freeze({ R: 0, S: 0, A: 0 });

// The keys that name a line of a file of `total` lines, ascending and once each, split into runs of consecutive numbers.
function runsOf(keys, total) {
  const usable = [...new Set(keys)].filter(key => key >= 1 && key <= total).sort((a, b) => a - b);
  const runs = [];
  for (const key of usable) {
    if (runs.length > 0 && runs.at(-1).at(-1) === key - 1) runs.at(-1).push(key);
    else runs.push([key]);
  }
  return runs;
}


const spanOf = instance => instance.endLine - instance.startLine;

// Each usable key goes to the tightest instance that holds it, the deeper one when two spans are equal; a key no
// instance holds goes to none. The groups are the instances that got a key.
function groupsOf(keys, instances) {
  const owner = new Map();
  for (const key of keys) {
    let tightest = null;
    for (const instance of instances) {
      if (instance.startLine > key || key > instance.endLine) continue;
      if (tightest === null || spanOf(instance) < spanOf(tightest)
        || (spanOf(instance) === spanOf(tightest) && instance.depth > tightest.depth)) tightest = instance;
    }
    if (tightest !== null) owner.set(key, tightest);
  }
  const groups = [...new Set(owner.values())];
  return { owner, groups };
}

// `numbers` ascending, each with the position it holds once the `claimed` lines before it, which an inner group shows,
// are taken out: what the group's own lines are judged adjacent by, so room an inner group fills is no gap.
function positioned(numbers, claimed, all) {
  let passed = 0;
  return numbers.map(number => {
    while (passed < claimed.length && claimed[passed] < number) passed++;
    return { number, position: number - passed, text: all[number - 1] };
  });
}

// The rows of one group. The lines the attribution lacks of the declaration head, which an inner group does not
// show, are `lead`: shown before the body unless the clip already shows them, and outside the budget.
function groupRows({ instance, keys, owner, all }, { budget, tokensOf }) {
  const mine = keys.filter(key => owner.get(key) === instance);
  const claimed = keys.filter(key => key >= instance.startLine && key <= instance.endLine && owner.get(key) !== instance);
  const head = [];
  for (let number = instance.startLine; number <= instance.headEnd; number++) {
    if (owner.get(number) === undefined || owner.get(number) === instance) head.push(number);
  }
  return clipLines(positioned(mine, claimed, all), { budget, tokensOf, lead: positioned(head, claimed, all) });
}

// What the tiers that stand on no grammar make of the usable attributed `lines` of a file whose text is `text`: A, R and the facts
// S stands on. Null when no line is usable.
function evidenceOf({ resourceKey, text, lines, ctp }, { budgets }) {
  const all = splitLines(text);
  const runs = runsOf(lines, all.length).map(run => ({ lines: run.map(number => ({ number, text: all[number - 1] })) }));
  if (runs.length === 0) return null;

  const keys = runs.flatMap(run => run.lines.map(line => line.number));
  const tokensOf = value => charsToTokens(value, ctp);
  const A = { tokens: tokensOf(renderFileEvidence(resourceKey, { totalLines: all.length, runs }).text), shown: keys };
  const header = headerOf(resourceKey, all.length);
  const clipped = clipLines(runs.flatMap(run => run.lines), { budget: budgets.R, tokensOf });
  const R = { tokens: tokensOf([header, ...clipped.rows].join('\n')), shown: clipped.shown };
  return { resourceKey, text, all, keys, tokensOf, header, A, R };
}

// S of that evidence: the tokens of its rendering and the lines it shows, which are R's where there is no symbol to group by.
function symbolTierOf({ resourceKey, text, all, keys, tokensOf, header, R }, { symbols, budgets }) {
  const ext = extname(resourceKey);
  if (!symbols?.supports(ext)) return R;
  const { owner, groups } = groupsOf(keys, symbols.extract(text, ext));
  if (groups.length === 0) return R;
  const parts = [];
  const shown = new Set();
  for (const instance of groups) {
    const clip = groupRows({ instance, keys, owner, all }, { budget: budgets.S, tokensOf });
    parts.push(`${instance.name} (lines ${instance.startLine}–${instance.endLine})`, ...clip.rows);
    for (const number of clip.shown) shown.add(number);
  }
  return { tokens: tokensOf([header, ...parts].join('\n')), shown: [...shown].sort((a, b) => a - b) };
}

/**
 * @param {{ tree: { stat: Function, readText: Function }, symbols: ?object, limits: { fileBytes: number }, budgets: { R: number, S: number } }} deps
 *   `tree` is the Working Tree port; `budgets.R` and `budgets.S` bound the body of R and of each group of S in tokens, softly:
 *   the headers stand outside them and the rows that carry a body past one stay (`lib/line-clip.js`).
 */
export function createFileValuation({ tree, symbols, limits, budgets }) {
  const deps = { symbols, budgets };

  function capture({ resourceKey, lines, ctp }) {
    const worthless = { needs: null, value: () => WORTHLESS };
    const stat = tree.stat(resourceKey);
    if (stat === null || !stat.isFile) return worthless;
    const judged = readableText(tree, resourceKey, stat, limits);
    if (judged.status !== 'readable') return worthless;
    const evidence = evidenceOf({ resourceKey, text: judged.text, lines: [...lines], ctp }, deps);
    if (evidence === null) return worthless;
    const ext = extname(resourceKey);
    // A text the port never outlines is priced at S as at R, so it asks for no grammar; the explicit selection keeps the port's own answer.
    const outlined = symbols?.supports(ext) === true && symbols.eligible?.(judged.text) !== false;
    return {
      needs: outlined && symbols.loaded?.(ext) === false ? ext : null,
      value: () => ({ R: evidence.R.tokens, S: (outlined ? symbolTierOf(evidence, deps) : evidence.R).tokens, A: evidence.A.tokens }),
    };
  }

  return {
    /**
     * `lines` are the line keys the scratch holds of `resourceKey`; those outside `1..total` of the file as the disk has
     * it are dropped. A file that is missing, is not a file or cannot be read, or has no usable line, is worth zero.
     * @returns {{ R: number, S: number, A: number }}
     */
    valueOf: request => capture(request).value(),

    /**
     * What `valueOf` answers, split where it first needs the grammar: the text, the lines and the policy are taken here, and `value()` prices S from them alone,
     * the file and the caller's lines read no more. `needs` is the extension of the grammar the port supports and has not loaded when a line is usable and the text is one the port outlines (`eligible`), else null; a text it never outlines is priced at S as at R;
     * `value()` with that grammar missing goes out with the port's own fault.
     * @returns {{ needs: ?string, value: () => { R: number, S: number, A: number } }}
     */
    capture,

    /**
     * The line numbers, ascending, that `tier` shows of the file whose readable text the caller has just read: none
     * at N, and at A, R and S the lines the rows of that tier's estimate are made of, the head lines S supplies among them.
     * A and R stand on no symbol, so they need no grammar. Nothing is read here, and none is stored.
     * @returns {number[]}
     */
    selectedLinesOf({ resourceKey, text, lines, tier, ctp }) {
      if (tier === 'N') return [];
      const evidence = evidenceOf({ resourceKey, text, lines, ctp }, deps);
      if (evidence === null) return [];
      const shown = tier === 'S' ? symbolTierOf(evidence, deps).shown : evidence[tier].shown;
      return [...shown].sort((a, b) => a - b);
    },
  };
}

/**
 * The valuation of the files an interpreter's scratch holds lines of, under the `FILE_SCORE_BUDGETS`, and the selection of the
 * lines a tier shows of a file; `symbols` is the port S groups by (`createFileValuation`), or null.
 * @param {{ interpreter: { heldLinesOf: Function }, tree: object, symbols: ?object, limits: object }} deps
 */
export function createFileValues({ interpreter, tree, symbols, limits }) {
  const valuation = createFileValuation({ tree, symbols, limits, budgets: FILE_SCORE_BUDGETS });

  // One capture for each of `resourceKeys` the scratch has an entry of, in the order of the keys.
  function captureAll({ scratch, resourceKeys, ctp }) {
    const captured = [];
    for (const resourceKey of resourceKeys) {
      const lines = interpreter.heldLinesOf(scratch, resourceKey);
      if (lines !== null) captured.push({ resourceKey, ...valuation.capture({ resourceKey, lines, ctp }) });
    }
    return captured;
  }

  const lazy = typeof symbols?.load === 'function' && typeof symbols.loaded === 'function'
    ? {
      /** Starts the load of the grammar a file at `resourceKey` would be valued through, with no read and no wait; a refusal is the valuation's to meet, not the warm-up's. */
      warm(resourceKey) {
        const ext = extname(resourceKey);
        if (symbols.supports(ext) && !symbols.loaded(ext)) symbols.load(ext).catch(() => {});
      },
      /**
       * `valueFiles` taken in two steps: the files are read and captured now, `wait` is null when no grammar is needed, else a function that starts the loads of the grammars the files with a usable line need and answers the promise that settles once they are loaded,
       * and `settle()` prices the entries from what was captured.
       * @returns {{ wait: ?(() => Promise<void>), settle: () => { resourceKey: string, R: number, S: number, A: number }[] }}
       */
      prepare(request) {
        const captured = captureAll(request);
        const needed = [...new Set(captured.map(({ needs }) => needs).filter(ext => ext !== null))];
        return {
          wait: needed.length === 0 ? null : () => Promise.all(needed.map(ext => symbols.load(ext))).then(() => {}),
          settle: () => captured.map(({ resourceKey, value }) => ({ resourceKey, ...value() })),
        };
      },
    }
    : null;

  return {
    /**
     * An entry `{ resourceKey, R, S, A }` for each of `resourceKeys` the scratch has an entry of, in the order of the keys,
     * the shape of a `file-values` record's `values`; a key with no entry is left out, and one whose held set has no line
     * is worth zero. A fault of the symbol port goes out as it is.
     * @returns {{ resourceKey: string, R: number, S: number, A: number }[]}
     */
    valueFiles: request => captureAll(request).map(({ resourceKey, value }) => ({ resourceKey, ...value() })),
    /** `selectedLinesOf` of the valuation `valueFiles` prices by, the same budgets and port. */
    selectedLinesOf: valuation.selectedLinesOf,
    /** `{ warm, prepare }` over a port that loads its grammars on demand (`load` and `loaded` beside `supports` and `extract`), else null. */
    lazy,
  };
}
