// lib/harness/dsh/tool-evidence-profile.js — DSH's part of tool evidence: how a call that attributes to no
// file is named, which tool loads a handoff, how a skill's name maps to its canonical one, which tool's resource is not a file, and the path clue of a native read. Matching, pricing and
// the record are the shared interpreter's (`lib/tool-evidence.js`).

import { bashFeature } from '../../bash-feature.js';
import { splitLines } from '../../line-align.js';
import { skillKeyOf } from '../../resource-key.js';

// DSH names a connected MCP server's tool `mcp__<server>__<tool>`, so the prefix is the MCP identity and the
// rest keeps the server beside the tool.
const MCP_PREFIX = 'mcp__';
const AGENT_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow', 'send_message']);

function residualIdentity(name, input) {
  if (name === 'bash') {
    const feature = bashFeature(input.command);
    return { groupKey: feature.name, kind: 'bash', detail: feature.detail };
  }
  if (name.startsWith(MCP_PREFIX)) {
    return { groupKey: name.slice(MCP_PREFIX.length), kind: 'mcp', detail: '' };
  }
  return { groupKey: name, kind: AGENT_TOOLS.has(name) ? 'agent' : 'tool', detail: '' };
}

function isLoadHandoffTool(name) {
  return name.endsWith('load_handoff');
}

// DSH names a skill by its bare name, which is the canonical one.
const canonicalSkillName = name => name;

// A skill is a resource without a file: its key is its own namespace, so no base path applies.
function nonFileResource({ name, input }) {
  return name === 'skill' && input.name ? { resourceKey: skillKeyOf(input.name) } : null;
}

// The result DSH's native `read` gives a text file, line by line: the path it read, its type, the opening tag, the window's
// rows numbered `N: text`, a blank line, a footer that says whether the window reached the end of the file or was cut, and
// the closing tag. A window with no row has the footer alone.
const FOOTER = /^\((?:End of file - total \d+ lines|Showing lines \d+-\d+ of \d+\. Use offset=\d+ to continue\.|Output capped\. Showing lines \d+-\d+\. Use offset=\d+ to continue\.)\)$/;
const ROW = /^\d+: /;
const FIRST_ROW = 3;
const PATH_OPEN = '<path>';
const PATH_CLOSE = '</path>';

// The path a result reports and the lines of its numbered rows, counted as the matcher counts the lines of a side (`splitLines`),
// or null for text that is not the result of a text file whose window holds a row.
function resultOf(content) {
  const lines = splitLines(content);
  const last = lines.length - 4;
  if (last < FIRST_ROW) return null;
  const [path, type, open] = lines;
  if (!path.startsWith(PATH_OPEN) || !path.endsWith(PATH_CLOSE) || type !== '<type>file</type>' || open !== '<content>') return null;
  if (lines[last + 1] !== '' || !FOOTER.test(lines[last + 2]) || lines[last + 3] !== '</content>') return null;
  for (let at = FIRST_ROW; at <= last; at++) if (!ROW.test(lines[at])) return null;
  return { reported: path.slice(PATH_OPEN.length, -PATH_CLOSE.length), rows: { first: FIRST_ROW, last } };
}

/**
 * The path clue of a native `read` that succeeded and showed the model its own result: the `file_path` the model wrote, the path the host reports it read and the lines of the result that are numbered rows, which the shared matcher takes for the one candidate and its evidence where the call's text names no file. None for any other call, a failed one, one the host wrote back from what was stored, a result that is not a text file's with numbered rows, or one whose private `meta.path` is not the path the result reports.
 */
function pathClue({ name, input, replayed, content, isError, resultMeta }) {
  if (name !== 'read' || replayed === true || isError === true) return null;
  const argument = input?.file_path;
  if (typeof argument !== 'string' || typeof content !== 'string') return null;
  const result = resultOf(content);
  if (result === null) return null;
  const stated = resultMeta?.meta?.path;
  if (stated !== undefined && stated !== result.reported) return null;
  return { argument, reported: result.reported, rows: result.rows };
}

export const dshToolEvidenceProfile = { residualIdentity, isLoadHandoffTool, canonicalSkillName, nonFileResource, pathClue };
