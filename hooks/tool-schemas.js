// hooks/tool-schemas.js — the JSON schema of each model tool's input as the Mod registers it: the declaration (`lib/model-tool-inputs.js`),
// converted as the MCP server converts it for the tools of `index.js`. `scripts/build.js` runs this module and puts the value it exports in the
// module's place in the Mod's bundle, which so holds neither zod nor the Node built-ins the declaration's imports reach.
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js';
import { z } from 'zod';
import { modelToolInputs } from '../lib/model-tool-inputs.js';

export const TOOL_INPUT_SCHEMAS = Object.fromEntries(Object.entries(modelToolInputs(z))
  .map(([name, input]) => [name, toJsonSchemaCompat(input, { strictUnions: true, pipeStrategy: 'input' })]));
