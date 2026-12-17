[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Adding a Feature

1. Create `src/features/myFeature.ts` that exports a `Feature` and registers its disposables on `context.subscriptions`. Its `activate(context, services)` receives shared services:
   - `services.auth`: Fabric tokens.
   - `services.fabric`: the Fabric API client.
   - `services.workspace`: the selected workspace. `await services.workspace.resolve()` returns it, asking the user only if none is saved.
   - `services.items`: the items cache, every workspace's items and folders as last listed (see [The Items Cache](items-cache.md)).
   - `services.itemSettings`: the project's `src/fabric-supersat.yaml`. `await services.itemSettings.readNotebooks()` gives the notebook reference settings in effect, `readDataflows()` the dataflow ones, `readPythonVersion()` the Python version for new Python notebooks. Commands that write or upload notebooks or dataflows call `services.itemSettings.createFile()` first.

   In it:
   - **Commands:** register with `registerCommand(id, title, handler)` from `src/util/commands.ts`, not `vscode.commands.registerCommand`, so they log their Starting and Finished lines. If a notification's button starts more Fabric work after the command has ended, run it with `runAsCommand` (same file) so it gets its own Starting and Finished lines.
   - **Messages:** show them only with `notify` and `ask` from `src/util/notify.ts` (lint rejects `vscode.window.show…Message`), so the log has everything the user was told or asked; don't also log the same text. Don't await `notify`: a notification with buttons stays open until it's clicked or closed, and the command wouldn't finish until then. Use `ask` with `{ modal: true }` when the command needs the answer to go on.
   - **Errors:** report them with `reportError` (see [Errors and Warnings](errors-and-warnings.md)).
   - **File watchers:** watch folder trees with `watchFiles` from `src/util/fileWatcher.ts`, not `vscode.workspace.createFileSystemWatcher`: on Linux and macOS, VS Code's watcher misses folders created while it runs, and `watchFiles` adds a backstop for them (issue #17).
   - **History:** record each change to an item (download, upload, delete in Fabric, publish), whether it worked or not, with `recordHistory`.
2. Add it to the array in `src/features/index.ts`.
3. Declare its commands, settings, views and so on under `contributes` in `package.json`, and add the IDs to `src/constants.ts`.
4. Add tests in `src/test/suite/`, and import new test files in `src/test/web/index.ts` (the desktop tests fail if one is missing). Code that only runs with a project folder open (`projectRoot()`), such as handlers for saves or file watchers, takes the folder and its other dependencies as options, so these tests can give it an in-memory one (as `watchNotebookNames` does). See [Tests That Need a Folder](tests.md#tests-that-need-a-folder) for checking it as the extension runs it.
