# @nomadop/session-watcher-dsh-grammar-javascript

The JavaScript and JSX grammar of [`@nomadop/session-watcher-dsh`](https://www.npmjs.com/package/@nomadop/session-watcher-dsh) for a DeepSeek Harness profile, as an optional bundle. Session Watcher's Settings page, under Syntax outlines, installs it at the exact version the host names after the owner confirms, and switches it on and off.

Without it, Session Watcher values the `.js`, `.mjs`, `.cjs` and `.jsx` files of a session at R, S and B in line order, and everything else goes on as before. With it on and validated, the files a point takes in afterwards are valued by their syntax structure.

The bundle adds one row, which provides the grammar file as bytes and nothing else; it imports no package of Session Watcher or DSH, depends on no other package and runs no script. The file is the `tree-sitter-javascript` grammar that Session Watcher's Claude Code plugin ships, copied unchanged into `dist/` with its upstream MIT license and source in `dist/NOTICE`, and read only when Session Watcher asks for it. The package is versioned on its own and the icon is an original drawing under the package's MIT license.
