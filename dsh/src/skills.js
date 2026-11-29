// dsh/src/skills.js — the session watcher's skills, registered from the `SKILL.md` files under the directory the host is handed.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The `key: value` lines of the `---` fenced block that opens `text`, each value trimmed and stripped of one pair of enclosing quotes, and the text after the block's closing fence.
 * @returns {{ fields: Record<string, string>, body: string }} no fields and the whole text when `text` opens no fenced block
 */
function parseFrontmatter(text) {
  const [, block = '', body = text] = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)/.exec(text) ?? [];
  const fields = {};
  for (const [, key, value] of block.matchAll(/^([\w-]+):[ \t]*(.*?)[ \t]*$/gm)) {
    fields[key] = /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return { fields, body };
}

/** Register the `SKILL.md` of each directory under `skillsDir` on `ctx.skills` as a bundled skill whose content is the trimmed body after the frontmatter and whose resource base is its directory. */
export function registerSkills(ctx, { skillsDir }) {
  for (const entry of readdirSync(skillsDir)) {
    const directory = join(skillsDir, entry);
    const path = join(directory, 'SKILL.md');
    if (!existsSync(path)) continue;
    const { fields: { name, description }, body } = parseFrontmatter(readFileSync(path, 'utf8'));
    ctx.skills.register({
      name, description, content: body.trim(), source: 'bundled', resourceBase: { kind: 'directory', path: directory },
      path,
    });
  }
}

/** The skill whose directory holds the auto handoff's instructions beside the manual skill's. */
const HANDOFF_SKILL = 'sw-handoff';

/**
 * The text of the auto handoff's entry: the body of `AUTO.md` in the manual skill's own directory under `skillsDir`, behind the absolute path of that directory, which the instructions' relative resources (`NOTES.md`, `SUMMARY.md`) resolve against. The file is read at each call, and a read that fails throws.
 * It is no skill: `registerSkills` registers a directory's `SKILL.md` alone, so the file adds no skill and no command.
 */
export function autoEntryText({ skillsDir }) {
  const directory = join(skillsDir, HANDOFF_SKILL);
  const body = readFileSync(join(directory, 'AUTO.md'), 'utf8').trim();
  return [`Base directory for this handoff: ${directory}`, 'Resolve the relative paths below against the base directory before using them.', '', body].join('\n');
}
