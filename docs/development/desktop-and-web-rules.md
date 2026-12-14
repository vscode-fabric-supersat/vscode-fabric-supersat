[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Desktop and Web Rules

Feature code runs in both a Node.js host and a browser **web worker**, so:

- Use `vscode.workspace.fs` and `vscode.Uri`, not `fs` or `path`.
- Use `fetch`, not `http`/`https`.
- Don't spawn processes or use other Node-only modules in shared code. Put desktop-only code in `src/node/` and wire it in from `src/node/extension.ts` (as the Azure CLI sign-in is). Its tests go in `src/test/node/`.
- Don't assume `file://` URIs. Workspaces may be virtual (`vscode-vfs://`, `vscode-test-web://`).
- To tell whether a file is in a folder, and where, use `pathBelow` (`src/util/uris.ts`), not `uri.path.startsWith(folder.path)`: on Windows VS Code gives one drive letter in either case (`/D:/…`, `/d:/…`).

## File Watching on Linux and macOS

VS Code's file watcher on Linux misses folders created while it runs: their files, and sometimes every later change in them, are never reported ([parcel-bundler/watcher#97](https://github.com/parcel-bundler/watcher/issues/97), [microsoft/vscode#227252](https://github.com/microsoft/vscode/issues/227252)), and missed one on macOS in CI too ([issue #20](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/issues/20)). Every `createFileSystemWatcher` inside the workspace goes through it, so no VS Code API avoids it. The extension adds a backstop on desktop Linux and macOS: `watchFiles` (`src/util/fileWatcher.ts`) merges VS Code's events with `src/node/folderTreeWatcher.ts`, which watches each folder of `src/Notebooks/` and the Fabric Data Engineering work folder with Node's `fs.watch` (on Linux one watch per folder; on macOS one recursive watch, as adding watches there loses events) and reads each new folder as it appears. If it runs out of watches, it logs a warning once and VS Code's watcher carries on alone. See issues [#17](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/issues/17) and [#20](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/issues/20); the detail is in those files' comments.
