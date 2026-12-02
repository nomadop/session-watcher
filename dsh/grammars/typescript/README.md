# @nomadop/session-watcher-dsh-grammar-typescript

The TypeScript and TSX grammars of [`@nomadop/session-watcher-dsh`](https://www.npmjs.com/package/@nomadop/session-watcher-dsh) for a DeepSeek Harness profile, as an optional bundle. Session Watcher's Settings page, under Syntax outlines, installs it at the exact version the host names after the owner confirms, and switches it on and off.

Without it, Session Watcher values the `.ts`, `.mts` and `.tsx` files of a session at R, S and B in line order, and everything else goes on as before. With it on and validated, the files a point takes in afterwards are valued by their syntax structure. The two grammar files stand together: if either fails its check, none of the three extensions is valued by its structure, and the page names the file that failed.

The bundle adds one row, which provides the two grammar files as bytes and nothing else; it imports no package of Session Watcher or DSH, depends on no other package and runs no script. The files are the `tree-sitter-typescript` and `tree-sitter-tsx` grammars that Session Watcher's Claude Code plugin ships, copied unchanged into `dist/` with their upstream MIT license and source in `dist/NOTICE`, and each read only when Session Watcher asks for it. The package is versioned on its own and the icon is an original drawing under the package's MIT license.
