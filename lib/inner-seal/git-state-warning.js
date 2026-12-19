// lib/inner-seal/git-state-warning.js — the wide reading of a shell command as a query of git state, over the command string alone.
//
// It belongs to no harness and is the one identification of a shell command as a read of git state: the strict reading of `lib/inner-seal/git-state.js` adds only rules over the answer, none over the command. It only tells a command that looks at the repository from one that does not. It is a filter, not a safety allowlist: it reads the command's words and no more, so a flag it does not know by name is read as the command's own, and a command it misreads is an edge path with no mechanism of its own.
import { shellList } from '../bash-feature.js';

const SAFE_ENVIRONMENT = /^(?:GIT_OPTIONAL_LOCKS=0|GIT_PAGER=(?:cat|)|PAGER=cat|LC_ALL=[\w.]+|LANG=[\w.]+)$/u;
const SAFE_CONFIG = /^(?:(?:color\.[\w.-]+|core\.quotepath|advice\.[\w.-]+|pager\.[\w.-]+|log\.abbrevcommit)=(?:true|false|auto|always|never|no|yes|0|1)|core\.fsmonitor=(?:false|no|0))$/iu;
const SAFE_GLOBAL_OPTIONS = ['--no-pager', '--no-optional-locks', '--literal-pathspecs', '--no-replace-objects'];

// A path read for its shape: one that names itself, with no tilde, glob or `-` for the previous directory.
const isLiteralPath = path => typeof path === 'string' && path !== '' && path !== '-' && !/[~*?[\]]/u.test(path);

// The words of one command with quotes and escapes resolved, and whether it redirects. Null where a redirect is none of the benign two: a descriptor copied onto another (`2>&1`) or one discarded into `/dev/null`.
function wordsOf(text) {
  const parts = [];
  let word = '';
  let started = false;
  let quote = '';
  const endWord = () => {
    if (started) parts.push({ word });
    word = '';
    started = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (quote !== '') {
      if (c === quote) {
        quote = '';
      } else if (c === '\\' && quote === '"' && next !== undefined && '"\\$`\n'.includes(next)) {
        if (next !== '\n') word += next;
        i++;
      } else {
        word += c;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (c === '\\') {
      if (next !== undefined && next !== '\n') {
        word += next;
        started = true;
      }
      i++;
    } else if (/\s/u.test(c)) {
      endWord();
    } else if (c === '>' || c === '<') {
      const descriptor = started && /^\d+$/u.test(word) ? word : '';
      if (descriptor === '') endWord();
      word = '';
      started = false;
      const doubled = next === c || next === '&';
      parts.push({ operator: `${descriptor}${c}${doubled ? next : ''}` });
      if (doubled) i++;
    } else {
      word += c;
      started = true;
    }
  }
  if (quote !== '') return null;
  endWord();
  const words = [];
  let redirected = false;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].operator === undefined) {
      words.push(parts[i].word);
      continue;
    }
    const target = parts[++i]?.word;
    const copied = /^[0-2]?[<>]&$/u.test(parts[i - 1].operator) && /^[0-2]$/u.test(target ?? '');
    const discarded = /^[0-2]?>>?$/u.test(parts[i - 1].operator) && target === '/dev/null';
    if (!copied && !discarded) return null;
    redirected = true;
  }
  return { words, redirected };
}

// A stage after a pipe that only passes the output on, whole or cut to its first or last lines.
function isFilter([exe, ...args]) {
  if (exe === 'cat') return args.every(arg => arg === '-' || arg === '--');
  if (exe !== 'head' && exe !== 'tail') return false;
  if (args.length === 0 || (args.length === 1 && args[0] === '-')) return true;
  if (args.length === 1) return /^-n?\d+$|^--lines=\d+$/u.test(args[0]);
  return args.length === 2 && ['-n', '--lines'].includes(args[0]) && /^\d+$/u.test(args[1]);
}

const isExternal = arg => /^--(?:output(?:-indicator-\w+)?|ext-diff|textconv|exec|paginate)(?:=|$)/u.test(arg);
const isPatch = arg => /^(?:-[pPuUwL](?:\d|$)|--(?:patch(?:-with-stat)?|word-diff(?:-regex)?|raw|full-diff|color-words|binary|ext-diff|textconv)(?:=|$))/u.test(arg) || /^-[A-Za-z]*[pU][A-Za-z]*$/u.test(arg);
const isSummary = arg => /^--(?:stat|shortstat|numstat|name-only|name-status|summary|dirstat(?:-by-file)?|compact-summary)(?:=|$)/u.test(arg);

const BRANCH_LISTING_FLAGS = ['--list', '-a', '-r', '-v', '-vv', '-av', '-avv', '--all', '--remotes', '--verbose', '--show-current', '--no-color', '--color=never', '--no-column', '--column', '--ignore-case', '--no-abbrev'];
const BRANCH_SELECTORS = ['--contains', '--no-contains', '--merged', '--no-merged', '--points-at'];
const TAG_WRITE_OPTION = /^-(?:d|f|a|s|u|m|F)$|^--(?:delete|force|annotate|sign|local-user|message|file)/u;
const CONFIG_READ_FLAGS = ['--get', '--get-all', '--get-regexp', '--list', '-l'];
const CONFIG_WRITE_FLAG = /^(?:--(?:unset|add|replace|remove|rename|edit)|-e)/u;
// The subcommands of `git config` that write, the first word after `config` where they stand.
const CONFIG_WRITE_SUBCOMMANDS = ['set', 'unset', 'rename-section', 'remove-section', 'edit'];

// A branch listing: the listing flags and selectors, a pattern after `--list`, and no name to create, delete or move.
function isBranchListing(args) {
  let listing = args.length === 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (BRANCH_LISTING_FLAGS.includes(arg)) {
      listing ||= ['--list', '--all', '-a', '-av', '-avv', '-r', '--remotes', '--show-current'].includes(arg);
    } else if (/^(?:--sort|--format|--abbrev|--contains|--no-contains|--merged|--no-merged|--points-at)=/u.test(arg)) {
      listing ||= /^--(?:contains|no-contains|merged|no-merged|points-at)=/u.test(arg);
    } else if (BRANCH_SELECTORS.includes(arg)) {
      listing = true;
      if (args[i + 1] !== undefined && !args[i + 1].startsWith('-')) i++;
    } else if (!(listing && !arg.startsWith('-') && args.includes('--list'))) {
      return false;
    }
  }
  return true;
}

// `git config` as a read: a read flag, and no write flag or write subcommand. A write subcommand leads the arguments, so a read flag after it (`set -- user.name --list`) is no read.
function isConfigRead(args) {
  return !CONFIG_WRITE_SUBCOMMANDS.includes(args[0]) && args.some(arg => CONFIG_READ_FLAGS.includes(arg)) && !args.some(arg => CONFIG_WRITE_FLAG.test(arg));
}

// Whether the subcommand `sub` with `args` only looks at the repository.
function isRead(sub, args) {
  if (args.some(isExternal)) return false;
  switch (sub) {
    case 'status': return !args.some(arg => arg === '--verbose' || /^-[A-Za-z]*v/u.test(arg));
    case 'log': return !args.some(isPatch);
    case 'diff':
    case 'show':
      return args.some(arg => isSummary(arg) || (sub === 'show' && ['-s', '--no-patch'].includes(arg)))
        && !args.some(isPatch)
        && !(sub === 'show' && args.some(arg => !arg.startsWith('-') && arg.includes(':')))
        && !(sub === 'diff' && args.includes('--no-index'));
    case 'branch': return isBranchListing(args);
    case 'rev-parse': return args.length > 0 && !args.some(arg => ['--parseopt', '--sq-quote', '--revs-only', '--flags'].includes(arg));
    case 'remote': return args.length === 0 || args.every(arg => arg === '-v' || arg === '--verbose') || (args[0] === 'get-url' && args.slice(1).every(arg => !arg.startsWith('-') || ['--push', '--all'].includes(arg)));
    case 'worktree': return args[0] === 'list' && args.slice(1).every(arg => ['-v', '--verbose', '--porcelain', '-z'].includes(arg));
    case 'tag': return args.length === 0 || (args.some(arg => ['--list', '-l'].includes(arg)) && !args.some(arg => TAG_WRITE_OPTION.test(arg)));
    case 'reflog': return args[0] === 'show';
    case 'config': return isConfigRead(args);
    case 'show-ref':
    case 'describe':
    case 'merge-base':
    case 'ls-files':
    case 'ls-tree':
    case 'for-each-ref':
      return true;
    default: return false;
  }
}

// The git command a word list runs, its global options read and the subcommand with its arguments, or null where the words are no git command whose options are known. Its `-C` directory is read for its shape alone.
function gitOf(words) {
  const [, ...args] = words;
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (args[i] === '-C') {
      i++;
      if (args[i] !== '' && !isLiteralPath(args[i])) return null;
    } else if (args[i] === '-c') {
      if (!SAFE_CONFIG.test(args[++i] ?? '')) return null;
    } else if (!SAFE_GLOBAL_OPTIONS.includes(args[i])) {
      return null;
    }
  }
  const sub = args[i++];
  return /^[a-z][a-z0-9-]*$/u.test(sub ?? '') ? { sub, args: args.slice(i) } : null;
}

// The words of a command without the environment it sets and the `env` and `command` before `git`.
function withoutPrefix(words) {
  let rest = words;
  while (SAFE_ENVIRONMENT.test(rest[0] ?? '')) rest = rest.slice(1);
  if (rest[0] === 'env') {
    rest = rest.slice(1);
    while (SAFE_ENVIRONMENT.test(rest[0] ?? '')) rest = rest.slice(1);
  }
  return rest[0] === 'command' && rest[1] === 'git' ? rest.slice(1) : rest;
}

/**
 * Whether a shell command queries the state of a git repository: at least one `git` command, every one a read of its metadata (the status, the log, the refs, the paths, the config), and nothing else of substance in the line but the static helpers around it, a `cd` before the first `git`, `pwd`, `echo`, benign redirects and filters of the output. A write, a patch or a blob, a program git would run, a dynamic path, a `||` and a command of another program make it no hit. A relative `cd` or `-C` path is read for its shape: the command is judged where it is written, before any result.
 * @param {string} command
 * @returns {boolean}
 */
export function isWideGitRead(command) {
  const list = shellList(command);
  if (!list.ok) return false;
  const pipelines = [];
  for (const { text, op } of list.segments) {
    if (op === '||') return false;
    if (op === '|') pipelines.at(-1).push(text);
    else pipelines.push([text]);
  }
  const reads = [];
  for (const [stage, ...filters] of pipelines) {
    const command = wordsOf(stage);
    const filtered = filters.map(wordsOf);
    if (command === null || filtered.some(filter => filter === null || filter.redirected || !isFilter(filter.words))) return false;
    const words = withoutPrefix(command.words);
    const [exe, ...args] = words;
    if (exe === 'cd') {
      const target = args.at(-1);
      if (reads.length > 0 || filters.length > 0 || command.redirected || !(args.length === 1 || (args.length === 2 && args[0] === '--')) || !isLiteralPath(target)) return false;
    } else if (exe === 'pwd') {
      if (filters.length > 0 || !args.every(arg => ['-L', '-P', '--'].includes(arg))) return false;
    } else if (exe === 'echo') {
      if (filters.length > 0 || !args.every(arg => !arg.startsWith('-') && !/[\\*?[\]]/u.test(arg))) return false;
    } else if (exe === 'git') {
      const git = gitOf(words);
      if (git === null) return false;
      reads.push(git);
    } else {
      return false;
    }
  }
  return reads.length > 0 && reads.every(({ sub, args }) => isRead(sub, args));
}
