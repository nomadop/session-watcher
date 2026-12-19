// Single source of the plugin's id, the namespace Claude Code gives its skills (`<id>:<skill>`). Imported as a JSON module
// for the reason `lib/version.js` is: esbuild inlines the literal, and the manifest is no file of `dist/`.
import manifest from '../.claude-plugin/plugin.json' with { type: 'json' };

export const PLUGIN_ID = manifest.name;
