// lib/bash-feature.js — a bash residual's identity is one extraction for every harness whose agent
// runs a shell.

// Matches one or more leading lines that are shell comments (including shebangs).
const LEADING_COMMENT_RE = /^(\s*#[^\n]*(\n|$))+/;
const DISPLAY_CHARS = 40;

// Peels the leading segments that name nothing of their own: a cd, a one-argument echo and a `fn…` call.
// An echo with flags, several arguments, an argument spanning lines or an expandable argument is not a
// preamble and stays part of the command.
const CD_PREAMBLE_RE = /^cd\s+\S+\s*(?:&&|;)\s*/;
const ECHO_PREAMBLE_RE = /^echo\s+("[^"$`\\\n]*"|'[^'\n]*'|[^\s"'$`;&|<>]+)\s*(?:&&|;)\s*/;
const FN_PREAMBLE_RE = /^fn\w+\s*&&\s*/;
function stripShellPreamble(command) {
  let rest = String(command || '').trim().replace(LEADING_COMMENT_RE, '').trim();
  for (;;) {
    let m = rest.match(CD_PREAMBLE_RE);
    if (m) { rest = rest.slice(m[0].length); continue; }
    m = rest.match(ECHO_PREAMBLE_RE);
    if (m) { rest = rest.slice(m[0].length); continue; }
    m = rest.match(FN_PREAMBLE_RE);
    if (m) { rest = rest.slice(m[0].length); continue; }
    return rest;
  }
}

// A `sed -n` range with no path only drops whole lines: every line that survives it is unchanged.
const SED_LINE_DROP_RE = /^sed\s+-n\s+(?:-e\s+)?(['"]?)[\d,$p;\s]+\1$/;

// Splits on real pipe operators, respecting quotes and escaped pipes. `null` reports a `||`, whose
// right-hand side may be what actually produced the output.
function splitByPipe(s) {
  const stages = [];
  let current = '';
  let i = 0;
  while (i < s.length) {
    if (s[i] === '"') {
      current += s[i++];
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\') { current += s[i++]; if (i < s.length) current += s[i++]; continue; }
        current += s[i++];
      }
      if (i < s.length) current += s[i++];
    } else if (s[i] === "'") {
      current += s[i++];
      while (i < s.length && s[i] !== "'") current += s[i++];
      if (i < s.length) current += s[i++];
    } else if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      // Parity of the trailing backslash run decides whether this backslash escapes the pipe or is
      // itself already escaped, in which case the pipe is real.
      let trailingBS = 0;
      for (let k = current.length - 1; k >= 0 && current[k] === '\\'; k--) trailingBS++;
      if (trailingBS % 2 === 1) {
        i++;
        const trimmed = current.trim();
        if (trimmed) stages.push(trimmed);
        current = '';
        i++;
      } else {
        current += s[i++]; current += s[i++];
      }
    } else if (s[i] === '|' && i + 1 < s.length && s[i + 1] === '|') {
      return null;
    } else if (s[i] === '|') {
      const trimmed = current.trim();
      if (trimmed) stages.push(trimmed);
      current = '';
      i++;
    } else {
      current += s[i++];
    }
  }
  const trimmed = current.trim();
  if (trimmed) stages.push(trimmed);
  return stages;
}

// Does the pipeline leave the reader's output as lines of the source file? `head` only truncates, a pathless
// `sed -n` range only drops whole lines, and `grep -n` keeps the `N:content` form; anything that computes
// over the bytes does not, and the answer is `null`.
function classifyPipe(firstCmd, baseType) {
  const allStages = splitByPipe(firstCmd);
  if (allStages === null) return null;
  if (allStages.length < 2) return baseType;

  const pipeStages = allStages.slice(1);
  const pipeTools = pipeStages.map(s => s.trim().split(/\s+/)[0]);

  // `head` truncates and a pathless `sed -n` range drops whole lines out of the middle. A `grep -n` base
  // admits both; a `cat` or `head` base admits truncation alone.
  const keepsLines = stage => {
    const trimmed = stage.trim();
    return trimmed.split(/\s+/)[0] === 'head' || SED_LINE_DROP_RE.test(trimmed);
  };

  if (baseType === 'cat') {
    if (pipeTools[0] === 'head' && pipeTools.slice(1).every(t => t === 'head')) return 'head';
    if ((pipeTools[0] === 'grep' || pipeTools[0] === 'rg')
        && /(?:^|\s)-[A-Za-z]*n/.test(pipeStages[0])
        && !/(?:^|\s)-[A-Za-z]*[clL]/.test(pipeStages[0])
        && pipeStages.slice(1).every(keepsLines)) return 'grep-n';
    return null;
  }
  if (baseType === 'head') return pipeTools.every(t => t === 'head') ? 'head' : null;
  if (baseType === 'grep-n') return pipeStages.every(keepsLines) ? 'grep-n' : null;
  return baseType;
}

// ─── Shell list lexing ───────────────────────────────────────────────────────

// The operators after which a line break continues the command instead of ending it.
const CONTINUING = new Set(['&&', '||', '|']);
// A `#` starts a comment at the start of a command or after one of these.
const COMMENT_AFTER = /[ \t|;]/u;

const refused = (reason, operator) => ({ ok: false, reason, ...(operator === undefined ? {} : { operator }) });

/**
 * A command line split at its unquoted `&&`, `||`, `;`, `|` and line breaks into the commands the shell lists, each with the operator that joins it to the one before: `&&`, `||`, `;`, `|` or `newline`, none for the first. A line break after `&&`, `||` or `|` continues the command, so it stays joined by that operator across blank lines and comment lines; a `|`, `&&` or `;` inside quotes or a comment is no boundary, and a comment is no part of its command. A command's `text` keeps its own quotes, so the caller reads its words.
 * It is no shell parser: it names what it does not read, and a caller refuses the line. `reason` is `expansion` (`$` outside single quotes or a backtick, the `operator` it names), `unsupported-operator` (a lone `&`, a parenthesis, a brace or a `|&`, the `operator` it names), `unclosed-quote`, `empty-segment` (an operator with no command on one side) and `empty-command`.
 * @param {string} command
 * @returns {{ ok: true, segments: { text: string, op: null|'&&'|'||'|';'|'|'|'newline' }[] } | { ok: false, reason: string, operator?: string }}
 */
export function shellList(command) {
  if (typeof command !== 'string') return refused('empty-command');
  const segments = [];
  let quote = '';
  // Where the pending command's text starts, where its comment does, and the operator that joins it to the one before.
  let start = 0;
  let comment = null;
  let op = null;

  const textAt = at => command.slice(start, comment ?? at).trim();
  // The operator `joins` of `length` characters ends the pending command at `at`; refused where it has no command to end, a line break alone being none.
  const boundary = (at, joins, length) => {
    const text = textAt(at);
    if (text !== '') {
      segments.push({ text, op });
      op = joins;
    } else if (joins !== 'newline') {
      return false;
    }
    start = at + length;
    comment = null;
    return true;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const next = command[i + 1];
    if (quote === "'") {
      if (c === "'") quote = '';
      continue;
    }
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '$' || c === '`') return refused('expansion', c);
    if (quote !== '') {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    // The `&` of a redirect such as `2>&1` joins nothing.
    if ((c === '>' || c === '<') && next === '&') {
      i++;
      continue;
    }
    if (c === '#' && (i === start || COMMENT_AFTER.test(command[i - 1]))) {
      comment = i;
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '|' && next === '&') return refused('unsupported-operator', '|&');
    if ((c === '&' && next !== '&') || '(){}'.includes(c)) return refused('unsupported-operator', c);
    const joins = { '&': '&&', ';': ';', '\n': 'newline' }[c] ?? (c === '|' ? (next === '|' ? '||' : '|') : null);
    if (joins === null) continue;
    const length = joins === '&&' || joins === '||' ? 2 : 1;
    if (!boundary(i, joins, length)) return refused('empty-segment');
    i += length - 1;
  }
  if (quote !== '') return refused('unclosed-quote');
  const text = textAt(command.length);
  if (text !== '') segments.push({ text, op });
  else if (CONTINUING.has(op)) return refused('empty-segment');
  return segments.length === 0 ? refused('empty-command') : { ok: true, segments };
}

// ─── Display naming and redaction ────────────────────────────────────────────

// Privacy scrubbing for anything derived from a raw command that reaches display or the clipboard.
// `public/lib/redaction.js` is the dashboard's independent implementation of the same masks; the two are
// held in parity by test/bash-feature.test.js `the dashboard copy produces identical output`.
export function redactCmd(cmd) {
  return String(cmd)
    .replace(/\b[A-Za-z_]*(?:TOKEN|KEY|SECRET|PASSWORD|CREDENTIALS)\s*=\s*\S+/gi, (m) => m.split('=')[0] + '=***')
    .replace(/(--?(?:token|api[-_]?key|password|pass|secret)[=\s]+)\S+/gi, '$1***')
    .replace(/\b(Bearer)\s+\S+/gi, '$1 ***')
    .replace(/(\bhttps?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1***:***@')
    .replace(/\/(home|Users|root)\/[^/\s]+/g, '~')
    .replace(/\b\w+@\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '***@<ip>');
}

// When a file read is piped into a stage that transforms its bytes, the informative name is the
// consuming tool rather than the `cat` that produced them: "cat file | python3" is a python3 call. A
// pipe that only truncates or filters lines keeps the reader's own name.
function pipeActorDisplay(cmd) {
  const stripped = stripShellPreamble(cmd);
  const firstLine = stripped.split('\n')[0].split(';')[0];

  const catMatch = firstLine.match(/^cat\s+(?:-[A-Za-z]*\s*)*['"]?([^\s|;><'"]+)/);
  const headMatch = !catMatch && firstLine.match(/^head\s+(?:-[A-Za-z]*\s*\d*\s+)*['"]?([^\s|;><'"]+)/);
  const sourceMatch = catMatch || headMatch;
  if (!sourceMatch) return null;

  const allStages = splitByPipe(firstLine);
  if (allStages === null || allStages.length < 2) return null;
  // No pipe stage turned the bytes into something else, so the source reader is the informative name.
  if (classifyPipe(firstLine, catMatch ? 'cat' : 'head') !== null) return null;

  const filePath = sourceMatch[1];
  const actorTool = allStages[1].trim().split(/\s+/)[0];
  return {
    name: actorTool.length > DISPLAY_CHARS ? actorTool.slice(0, DISPLAY_CHARS) : actorTool,
    detail: filePath.length > DISPLAY_CHARS ? filePath.slice(-DISPLAY_CHARS) : filePath,
  };
}

// A safe display name for a raw Bash command. The raw command and its arguments never leave this
// function: only the name and the redacted detail do, each bounded.
export function bashFeature(command) {
  if (!command || !String(command).trim()) return { name: '(bash)', detail: '' };
  let cmd = String(command).trim();

  cmd = cmd.replace(LEADING_COMMENT_RE, '').trim();
  if (!cmd) return { name: '(bash)', detail: '' };

  const pipeActorResult = pipeActorDisplay(cmd);
  if (pipeActorResult) return pipeActorResult;

  cmd = cmd.split('|')[0].trim();
  cmd = cmd.replace(/^source\s+\S+\s*;\s*/i, '');
  cmd = stripShellPreamble(cmd);
  // Nested wrappers: `sudo env time cmd` names cmd.
  while (/^(sudo|env|time|nohup)\s+/.test(cmd)) cmd = cmd.replace(/^(sudo|env|time|nohup)\s+/, '');
  // Environment prefixes come off after the wrappers so `env VAR=val cmd` also reduces to cmd. An
  // assignment joined to what follows by a separator is a command of its own, not a prefix: peeling it
  // exposes the separator and the next command's own preamble, and the loop reaches past a chain of them.
  // The value class spans a quoted value whole — a fragment of one would become the name, where no mask
  // reaches it — and lets a quoted one meet its separator with no space between.
  for (;;) {
    const before = cmd;
    cmd = cmd.replace(/^([A-Za-z_][A-Za-z0-9_]*=(?:"[^"\n]*"|'[^'\n]*'|[^\s"']*)(?:\s+|\s*(?:&&|;)\s*))+/, '');
    cmd = stripShellPreamble(cmd.replace(/^(?:&&|;)\s*/, ''));
    if (cmd === before) break;
  }

  const firstLine = cmd.split('\n')[0];   // a heredoc body is not part of the name
  const tokens = firstLine.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  if (tokens.length === 0) return { name: '(bash)', detail: '' };

  const tool = tokens[0];
  if (tool.includes('/') || tool.includes('=')) return { name: '(script)', detail: '' };

  let name;
  let argsStart;
  if (tool === 'git') {
    let i = 1;
    while (i < tokens.length && tokens[i].startsWith('-')) {
      if (tokens[i] === '-C' || tokens[i] === '-c') i += 2;   // these flags take an argument
      else break;
    }
    const sub = i < tokens.length ? tokens[i] : '';
    name = sub ? `git ${sub}` : 'git';
    argsStart = i + 1;
  } else if (tool === 'bash' || tool === 'sh') {
    const script = tokens[1] || '';
    const basename = script.includes('/') ? script.split('/').pop() : script;
    name = basename ? `${tool} ${basename}` : tool;
    argsStart = 2;
  } else if ((tool === 'npm' || tool === 'pnpm' || tool === 'yarn') && tokens.length > 1) {
    const sub = tokens[1] || '';
    if (sub.startsWith('-')) { name = tool; argsStart = 1; }
    else { name = `${tool} ${sub}`; argsStart = 2; }
  } else if (tool === 'docker' && tokens.length > 1 && !tokens[1].startsWith('-')) {
    name = `${tool} ${tokens[1]}`;
    argsStart = 2;
  } else {
    name = tool;
    argsStart = 1;
  }

  if (name.length > DISPLAY_CHARS) name = name.slice(0, DISPLAY_CHARS);

  let detail = '';
  for (const arg of tokens.slice(argsStart)) {
    // Past a separator or a redirect the tokens are not this command's arguments.
    if (/^(?:&&|;|>>?|<<?|&)$/.test(arg)) break;
    if (arg.startsWith('-')) continue;
    const urlMatch = arg.match(/^https?:\/\/([^/\s:@]+)/);
    if (urlMatch) { detail = urlMatch[1]; break; }
    if (!arg.startsWith('$') && !arg.startsWith('"') && !arg.startsWith("'")) { detail = arg; break; }
  }
  detail = redactCmd(detail);
  if (detail.length > DISPLAY_CHARS) detail = detail.slice(0, DISPLAY_CHARS);

  return { name, detail };
}
