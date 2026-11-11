# Development of Fabric Supersat

This document provides development information for human and AI coding agents.

Information is provided on the development method, development architecture, how to build, test and extend the extension. For more on the extension itself, see [README.md](README.md).

## Contents

- [Development Method](#development-method)
- [Getting Started](#getting-started)
- [Scripts](#scripts)
- [Running Tests on Headless Linux](#running-tests-on-headless-linux)
- [Tests That Need a Folder](#tests-that-need-a-folder)
- [Layout](#layout)
- [Adding a Feature](#adding-a-feature)
- [Adding an Item Kind](#adding-an-item-kind)
- [Files for People: YAML](#files-for-people-yaml)
- [The Items Cache](#the-items-cache)
- [Errors and Warnings](#errors-and-warnings)
- [Fabric Requests](#fabric-requests)
- [Desktop and Web Rules](#desktop-and-web-rules)
- [Documentation](#documentation)
- [Before Publishing](#before-publishing)

## Development Method

This extension is developed using the human developer and AI coding agent architecture shown in Figure 1. The architecture provides a workspace container where developers and agents can work on code. The build container is a separate fresh environment for each build. In our experience, this method can produce more complete, higher-quality, and possibly safer problem solving packages in less time than a developer working alone.

![Block diagram of the development architecture](./images/development-architecture.png)

Figure 1: Architecture for Developing Problem Solving Packages with AI Coding Agents

A suitably qualified and experienced developer for the problem domain guides where product development effort goes, and how coding progresses with the AI agent's greater recall, search capability, high-probability code generation, test and self-check loops provided by the coding harness, and its resulting general thoroughness. The developer's skills, the AI agent, coding harness, LLM, and resources provided are clearly critical factors determining the quality of the experience and outcome.

The developer explores and defines the needed features, guides, and reviews before committing and pushing to the Git Source Control Provider (e.g. GitHub). The AI agent can be granted almost full control within the workspace container during development, for example, to install needed testing packages. A key in the workspace is available to push code to the external Git Source Control Provider. A fresh container under the control of the Git Source Control Provider is spun up to build the Problem Solving Package from the source controlled code. Tests currently run only in the workspace container to conserve CI resources on GitHub. The built package can then be run by end-users to solve their real-world problems.

The developer regularly prompts the AI agent for information (options, best practices, standards, suggestions, summaries), reviews, and makes decisions, for example:
- Review the current repo for vulnerabilities and security issues.
- Review the current repo for structural and logic issues.
- Review the current repo, then add feature X.

In cases that warrant it, a third-party reviewer and tester may also be used.

## Getting Started

Building requires Node.js 22 or later (`@vscode/vsce` 4.x needs it; CI uses 22). The extension itself runs on the Node.js built into VS Code, which is why `@types/node` stays at the version matching the oldest supported VS Code (`engines.vscode` in `package.json`).

```sh
npm install
npm run watch        # type-check + rebuild on change
```

Press **F5** in VS Code and pick a launch config (`.vscode/launch.json`):

- **Run Extension (Desktop)** runs the Node.js extension host using `dist/node/extension.js`.
- **Run Extension (Web Worker)** runs the browser extension host inside desktop VS Code using `dist/web/extension.js`.
- **Extension Tests (Web Worker)** runs the shared tests in the browser extension host inside desktop VS Code, for debugging them.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run watch` | Type-check and rebuild both bundles on change. |
| `npm run compile` | Type-check (`npm run check-types`), lint (`npm run lint`), and build both bundles. |
| `npm run package` | Production (minified) build. |
| `npm test` | Run tests in desktop VS Code (Electron), in two runs: the shared and desktop-only tests, then the folder tests with a project folder open. On headless Linux, use `xvfb-run -a npm test`. Run one with `--label shared` or `--label folder` (`npx vscode-test --label folder`, after `npm run pretest`). |
| `npm run test:web` | Run the shared tests in headless Chromium, then the folder tests (`npm run test:web:folder`, also on its own). Needs `npx playwright install chromium` once. |
| `npm run run:web` | Run the extension in Chromium, serving VS Code for the Web at http://localhost:3000. |
| `npm run icon` | Re-render `icon.png` from `images/icon.svg`. Needs `npx playwright install chromium` once. |
| `npm run vsce:package` | Build `vscode-fabric-supersat-<version>.vsix` (version from `package.json`). Install it with `code --install-extension ./vscode-fabric-supersat-<version>.vsix`. |

`npm test` and `npm run test:web` compile first (`pretest`, `pretest:web`). Tests aren't run in CI: run both before pushing, and record the results in README.md's [Test Results](README.md#test-results).

## Running Tests on Headless Linux

`npm test` downloads VS Code into `.vscode-test/` and runs the tests in it, and `npm run test:web` runs them in Playwright's Chromium. On a Linux machine or container with no desktop (SSH, WSL, Dev Containers, Codespaces, Coder), install a virtual display and the libraries VS Code and Chromium need once (Debian/Ubuntu):

```sh
sudo apt-get update && sudo apt-get install -y xvfb libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libcairo2 libgtk-3-0 libpango-1.0-0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libxkbcommon0 libasound2t64 libatspi2.0-0

npx playwright install chromium   # for npm run test:web

sudo npx playwright install-deps chromium   # alternative: install only what Chromium needs (browser tests only)
```

On older releases (before Debian 13 / Ubuntu 24.04) the sound library is `libasound2` instead of `libasound2t64`. `libnss3` also installs `libnspr4`, the first library VS Code reports missing in a fresh container. Last checked on Ubuntu 26.04 with VS Code 1.149.

Then run:

```sh
xvfb-run -a npm test    # desktop tests (shared + desktop-only), then the folder tests
npm run test:web        # the shared tests in headless Chromium, then the folder tests
```

If VS Code fails with `error while loading shared libraries: <name>.so`, list what's still missing with `ldd .vscode-test/vscode-linux-x64-*/code | grep 'not found'` (no output means nothing is missing). Find the package that provides a library with `apt-file search <name>.so` (from the `apt-file` package), and add it to the list above.

## Tests That Need a Folder

The shared tests run with no folder open, so `projectRoot()` is `undefined`, and the extension's handlers that need a project folder (saving `<Name>.yaml`, the notebook files' watcher) do nothing. They are tested in two layers:

- **What they do**, in `src/test/suite/` like other shared tests: the code takes the folder and what it uses from VS Code as options (for `watchNotebookNames`: the folder, `notify`, the error reporter, the file watcher and its delay), and the tests give it a folder on the in-memory file system, a real items cache that lists from a fake Fabric, real saves in the editor, and file watcher events they fire themselves. `NamesWatcher.settled()` resolves once everything seen so far is handled.
- **That the extension runs them**, in `src/test/folder/`: `npm test` and `npm run test:web` run these a second time with an empty folder open (`.vscode-test/folder-project` and `.vscode-test-web/folder-project`, emptied each run; desktop runs with workspace trust off). The extension runs its own copy of the modules, so these tests see it only through files: they write the items cache it reads (listed "just now", so it never asks Fabric or to sign in), save and change files, and wait for what it writes, including the copy of its log in `.fabric-supersat/diagnostics/fabric-supersat.log` (every message shown is logged). Keep them few: they show the wiring works, the shared tests show the behaviour.

Import new test files in `src/test/web/folder.ts`.

## Layout

Files marked `*` don't import `vscode`, so they run and are tested the same on desktop and web.

```
src/
  extension.ts        shared activation, used by both entry points
  node/               desktop entry point (package.json "main") and Azure CLI sign-in (runs `az`)
  web/                web entry point (package.json "browser")
  constants.ts        command IDs and the setting prefix
  auth/               sign-in methods (Azure CLI is in node/), their settings (extension state, never settings files), token claims
  fabric/
    client.ts         Fabric REST API client: paging, throttling, retries, long-running operations, errors
    requestLimiter.ts * request budgets and concurrency (see Fabric Requests)
    tenants.ts        lists the user's Entra tenants
  features/           one file per group of commands, each a Feature listed in index.ts; also the notebook
                      editor and kernel (notebooks.ts, ipynbRunner.ts) and .py/.ipynb sync (notebookSync.ts)
  items/              what every item kind shares: kinds.ts *, bulk commands (bulk.ts *), deleting in Fabric;
                      also the items cache: every workspace's items and folders (itemsCache.ts, its data cache.ts *)
  notebooks/          notebooks as files: .py <-> .ipynb conversion (format.ts *), local files, transfer,
                      supported languages, folders, lakehouse/environment references (IDs in the .py header,
                      and their names in <Name>.yaml: referenceNames.ts *; what the header's IDs
                      are, for the hover: headerHover.ts *), src/fabric-supersat.yaml
  environments/       environments as files: definition parts, local files, transfer, compare, publish;
                      their known uses and checks (uses.ts *), for the workspace report and Delete Environment
  fde/                the only code that knows Microsoft's Fabric Data Engineering extension (no public API;
                      layout as of its 1.28.0 and 1.28.1), so a change in it means a change here only
  workspace/          selected workspace (by name), .fabric-supersat/settings.yaml, workspace information,
                      notebook cache, sync state for Upload Changed, sync planning (sync.ts *)
  util/               shared helpers; in particular:
    commands.ts       registerCommand and runAsCommand: every command goes through them, for its log lines
    notify.ts         notify and ask: the only way to show a message (lint enforced)
    errors.ts         reportError (see Errors and Warnings)
    diagnostics.ts    the .fabric-supersat/diagnostics/ files, recordHistory, noteOutcome
    yamlFile.ts       reading and updating YAML files, keeping comments (see Files for People: YAML)
  test/
    suite/            tests for both desktop and web, their helpers (in-memory file system, Memento, JWTs)
                      and fixtures (real Fabric exports); no folder is open
    folder/           tests for both desktop and web that need a project folder open (see Tests That
                      Need a Folder)
    node/             desktop-only tests
    web/index.ts      browser test runners: index.ts for suite/, folder.ts for folder/; each imports
    web/folder.ts     its test files (a desktop test checks none are missing)
schemas/              JSON schemas for the YAML files (package.json "yamlValidation")
esbuild.mjs           builds dist/node, dist/web and the web test bundle
images/               icon source (icon.svg), command icons (commands/; credit third-party art in
                      THIRD-PARTY-NOTICES.md), Figure 1
scripts/              render-icon.mjs (npm run icon)
.github/workflows/    CI: build.yml type-checks, lints and packages the .vsix (no tests)
```

## Adding a Feature

1. Create `src/features/myFeature.ts` that exports a `Feature` and registers its disposables on `context.subscriptions`. Its `activate(context, services)` receives shared services:
   - `services.auth`: Fabric tokens.
   - `services.fabric`: the Fabric API client.
   - `services.workspace`: the selected workspace. `await services.workspace.resolve()` returns it, asking the user only if none is saved.
   - `services.items`: the items cache, every workspace's items and folders as last listed (see [The Items Cache](#the-items-cache)).
   - `services.notebookSettings`: the project's `src/fabric-supersat.yaml`. `await services.notebookSettings.read()` gives the notebook reference settings in effect, `readPythonVersion()` the Python version for new Python notebooks. Commands that write or upload notebooks call `services.notebookSettings.createFile()` first.

   In it:
   - **Commands:** register with `registerCommand(id, title, handler)` from `src/util/commands.ts`, not `vscode.commands.registerCommand`, so they log their Starting and Finished lines. If a notification's button starts more Fabric work after the command has ended, run it with `runAsCommand` (same file) so it gets its own Starting and Finished lines.
   - **Messages:** show them only with `notify` and `ask` from `src/util/notify.ts` (lint rejects `vscode.window.show…Message`), so the log has everything the user was told or asked; don't also log the same text. Don't await `notify`: a notification with buttons stays open until it's clicked or closed, and the command wouldn't finish until then. Use `ask` with `{ modal: true }` when the command needs the answer to go on.
   - **Errors:** report them with `reportError` (see [Errors and Warnings](#errors-and-warnings)).
   - **History:** record each change to an item (download, upload, delete in Fabric, publish), whether it worked or not, with `recordHistory`.
2. Add it to the array in `src/features/index.ts`.
3. Declare its commands, settings, views and so on under `contributes` in `package.json`, and add the IDs to `src/constants.ts`.
4. Add tests in `src/test/suite/`, and import new test files in `src/test/web/index.ts` (the desktop tests fail if one is missing). Code that only runs with a project folder open (`projectRoot()`), such as handlers for saves or file watchers, takes the folder and its other dependencies as options, so these tests can give it an in-memory one (as `watchNotebookNames` does). See [Tests That Need a Folder](#tests-that-need-a-folder) for checking it as the extension runs it.

## Adding an Item Kind

Notebooks and environments are *item kinds*. Each is kept by name in `src/<Folder>/<Name>/`, with its description and workspace folder in `<Name>.yaml` (read with `readItemProperties`, written with `writePropertiesFile`). `<Name>.yaml` is the source of truth like the item's other files: a missing file or key reads as `''` (no description, the workspace root), and upload, the compare commands and `Fabric Supersat: Sync Workspace` treat it as such; there is no "leave Fabric's as it is". They share code that takes the kind as a parameter:

- `src/items/kinds.ts`: add the kind to `ItemKind` and `ITEM_KINDS` (Fabric type, API path, `src/` folder, sync state key). The client's `updateItem` and `deleteItem` then work for it.
- Sync state (`src/workspace/state.ts`): `recordItemSync`, `forgetItemSync` and `itemChangedSinceSync` take the kind and a content hash the kind defines (a notebook's `.py` as LF; an environment's `hashEnvironment`). `onDidRecordSync` events carry the kind: listeners for one kind (Fabric Data Engineering's copies, for notebooks) ignore the others.
- Comparing (`src/workspace/metadata.ts`): `compareContent` gives the status from what each side has, with the kind's own equality (line endings ignored for text); `compareItemProperties` compares `<Name>.yaml` with Fabric's.
- `Fabric Supersat: Sync Workspace` planning (`src/workspace/sync.ts`) and bulk commands (`src/items/bulk.ts`), and deleting in Fabric (`src/items/delete.ts`), are the same for every kind.
- `Fabric Supersat: Sync Workspace` runs the kinds in order, items that others refer to first (environments before notebooks). If notebooks can refer to the new kind, run it before them, `expect` the ones it creates on the `ReferenceMapper` (so the check before uploading counts the notebooks they change), and `refresh` the mapper once they exist.

What the kind's content is, and how it's converted to and from Fabric's definition, is the kind's own (`src/notebooks/`, `src/environments/`).

## Files for People: YAML

Files the extension writes for people to read and edit (`.fabric-supersat/settings.yaml`, `src/fabric-supersat.yaml` and each item's `<Name>.yaml`) are YAML, with the `.yaml` extension. Read and write them only through `src/util/yamlFile.ts`, so they all behave the same way:

- `updateYamlFile` changes only the values it is given, keeping comments, key order, blank lines and end-of-line comments. A value can be a map (set key by key, so its comments stay; keys not given are removed) or a list (replaced whole, unless it's already the same). Removing a value (`undefined`) that is the file's first key moves the comment above it to the next key, since the parser attaches the file's opening comment to that key. A new file starts from a template whose comments explain it, with placeholders (`id: ""`) that keep each comment next to its value.
- Strings are written double-quoted, so IDs, names and dates are never read back as numbers or booleans. Read values with the typed accessors such as `YamlFile.getString`.
- A file with YAML errors is never overwritten. `YamlFileError` names the file and line.
- An item's `<Name>.yaml` is written only through `writeItemYaml` (`src/notebooks/files.ts`): a file left with no keys is deleted if its comments are only its template's (`isEmptyYaml`, `hasOwnComments`), and otherwise written and noted (`noteEmptiedFile`, `src/items/emptiedFiles.ts`), to ask once no command is running (`afterCommands` in `src/util/commands.ts`). Saves in the editor go through `deleteIfEmptied`. Downloads remove a key rather than write `""`.

Give each file a JSON schema in `schemas/` and register it under `yamlValidation` in `package.json`. With Red Hat's YAML extension, people then get autocomplete, hover descriptions and typo warnings. Put the explanation in each property's `description`, since that is what people see on hover. Keep `additionalProperties: false` so typos are flagged, and add new keys to the schema when a feature adds them.

Local, per-person files go in `.fabric-supersat/` in the project folder, which git ignores through the `.gitignore` the extension creates there.

## The Items Cache

`src/items/itemsCache.ts` keeps every workspace's items (of every type) and folders in memory, saved in one file, `.fabric-supersat/cache/workspace-items.json`; README.md's [Items Cache](README.md#items-cache) has when it's refreshed. Reads and writes of the file go through the cache's own queue (one at a time in a window); it is written whole, through a temporary file renamed over it, and reread when its size or time shows another window wrote it. Reading it to change it and writing it back holds the lock file `cache/workspace-items.lock` (created by renaming a temporary file to it without overwriting, which fails if another window holds it; removed after by the window whose token it has). A lock still held after 5 seconds is removed only if the user says so (`onLocked`). Use it, not new listing requests, wherever a command needs items or folders to pick from or names for IDs:

- `items.workspaces()` gives the cache, after the session's first-use refresh; `items.findById(id, { workspaceId, type })` finds an item in any workspace, refreshing the workspace it should be in on a miss. Neither ever asks to sign in.
- Pickers go through `pickFromCache` (`src/features/itemProperties.ts`): it shows the cache at once, with the refresh button, and refreshes an empty cache first.
- A notebook's lakehouse and environment names in `<Name>.yaml` are written from its `.py` header with `writeReferenceNames` (`src/notebooks/files.ts`; the naming itself is `src/notebooks/referenceNames.ts`, without `vscode`), given the cache as its `NameLookup`. Call it wherever the extension writes a header: download and upload take the cache as their `names` option, and the lakehouse and environment commands call it after `writeNotebookPy`. Names are never sent to Fabric, and `compareItemProperties` doesn't compare them.
- The other way, saving `<Name>.yaml` in the editor applies the names that save changed to the header (`src/features/notebookNames.ts`: the file on disk is read in `onWillSaveTextDocument`, as the "before"; `diffNames`, `findByName` and `namesToHeader` in `referenceNames.ts` do the rest). It asks nothing: a name it can't find is a warning, and the header is left alone. The same file checks whether the names match the header (`checkNotebookNames`, with `compareNames` in `referenceNames.ts`), when a notebook's `.yaml` or `.py` changes on disk outside the extension, and in uploads and `Fabric Supersat: Sync Workspace` (`resolveNameMismatches`: before uploads plan or a sync to the workspace compares; after a sync to `src/`, whose downloads write the names anyway). It never fixes a mismatch without asking: **Use Header** is `writeReferenceNames`, **Use Names** is `diffNames` from the header's names (`headerYamlNames`) to the file's, applied as a save is. Add the check to any new upload path. Writes the watchers should ignore go through `noteOwnWrite` (`src/notebooks/files.ts`), as `writeNotebookPy` and the `<Name>.yaml` writers do.
- Renames: a refresh compares the cache before and after it (under the lock, as the file was) with `findRenames` (`src/items/cache.ts`), and awaits its `onDidRename` listeners before it ends, so a command that waits for the refresh sees what they did. Listeners mustn't wait for a refresh themselves. The notebook names feature's listener (`applyCacheRenames`, `src/features/notebookRenames.ts`) updates only the `<Name>.yaml` entries that named the renamed item (`renameReferenceNames` in `src/notebooks/files.ts`, `renamedName` in `referenceNames.ts`), and a renamed default lakehouse's `default_lakehouse_name` (`setDefaultLakehouseName`).
- Upload's `ReferenceMapper` reads the target workspace's items from the cache (`referenceMapper` in `src/features/notebooks.ts`, after the command's `refreshInBackground` has ended, whose promise it is given), and names IDs from it (`ReferenceMapperOptions.lookup`), then from the `.yaml` (`retarget`/`preview`'s `names`). Pass both when you add an upload path.
- Comparing notebooks with a workspace goes by what an upload would send: `compareWithLocal` (`src/workspace/metadata.ts`) takes a `ReferenceComparer` (`referenceComparer` in `src/features/notebooks.ts`: the upload's `referenceMapper` and the cache), and gives `Same` with `idsMatched` when `preview` of the local `.py` is Fabric's file, or names how the attachments differ (`referenceDifferences` in `referenceNames.ts`). `comparisonNote` is the note shown. Pass one wherever notebooks are compared (the compare commands, `compareForSync`, Refresh Workspace Information's `CollectOptions.references`), so they all agree on what is `Same`, which the sync state records. A sync to `src/` makes `src/` match the workspace, IDs included, so `compareForSync` plans a notebook `Same` by `idsMatched` as `Different` there (`IDS_ONLY_NOTE`), and downloads it. The other way round, a file that is Fabric's but whose IDs an upload would change is `Same` with `idsToChange`: `recordComparison` forgets its sync state (so Upload Changed uploads it), and a sync to the workspace plans it as `Different`.
- The hover over a notebook header's IDs (`src/features/headerHover.ts`; what each ID is, `headerReferences` and `describeHeaderId`, in `src/notebooks/headerHover.ts`, without `vscode`) reads the cache with `items.cached()`: as it is, with no refresh, so hovering never sends requests. Use `cached()` for anything else that runs without the user asking (a hover, a decoration).
- Automatic refreshes use `refreshInBackground` (silent, skipped if everything was listed less than a minute ago, in any window). Only the user's own requests pass `interactive: true`, which may ask to sign in. Don't add a timer: refreshes cost 1 + 2N requests from the per-minute quota.
- The pure parts (file format, lookups, grouping for pickers) are in `src/items/cache.ts`, without `vscode`.
- **Workspaces with the same name**: wherever a workspace is shown or named by its name (pickers, messages, local folders, the `workspace` of names in `<Name>.yaml`), use `workspaceLabels` (`src/items/cache.ts`), which adds the start of the ID only when another workspace has the name. The selected workspace's label is `WorkspaceService.selectedLabel`, and `workspaceFolderName` (`src/workspace/state.ts`) names its local folder with it.

## Errors and Warnings

Errors that reach `reportError` (`src/util/errors.ts`) are logged and shown at one of three levels, decided by the error itself (`src/util/errorFix.ts`):

- **Info**, not shown: the user cancelled (`QuietError`, e.g. `AuthCancelledError`).
- **Warning**, "<command> could not proceed: …": something the user sees to, not a failure (`WarningError`). Throw `ActionNeededError`, or give the error class `readonly warning = true`, for situations such as a declined sign-in, no workspace with the saved name, an unsupported notebook, a bad setting value or unsaved changes. `FabricApiError` is a warning for 401 and 403. `AuthError` is a warning unless constructed with `{ unexpected: true }`. In bulk commands such a notebook counts as skipped.
- **Error**, "<command> failed: …", with its stack trace: anything else. That means a bug, or Fabric or the file system failing unexpectedly. Never throw a plain `Error` for something the user can fix.

Pass `reportError` the command's title as it appears in the Command Palette, e.g. `'Download All Notebooks'`: the command's Finished line then says `(cancelled)`, `(could not proceed)` or `(failed)`. A command that reports a problem another way (e.g. a delete Fabric refused, shown with `notify`) calls `noteOutcome` from `src/util/diagnostics.ts` with its title for the same.

## Fabric Requests

Most of a command's time is spent waiting for Fabric to finish each request, so bulk commands (`Fabric Supersat: Download All Notebooks`, `Fabric Supersat: Upload All Notebooks`, `Fabric Supersat: Refresh Workspace Information`, `Fabric Supersat: Test Notebook Formats`) send many requests at once, within the limits Fabric documents ([Microsoft: Throttling](https://learn.microsoft.com/rest/api/fabric/articles/throttling)). The Fabric client (`src/fabric/client.ts`) and its limiter (`src/fabric/requestLimiter.ts`, whose constants hold the numbers below) do this as follows; there is no setting. README.md's [Diagnostics](README.md#diagnostics) has the user-facing summary, and how throttling shows in the log and `requests.jsonl`.

- **Fabric's quotas are per user, per minute, in separate buckets**: 500 requests for most APIs, and another 500 for checking on long-running operations (such as exporting or updating a notebook). Each is a fixed one-minute window: using it up blocks every request until the minute ends.
- **Each bucket has a budget**: most APIs up to 180 requests at once, then 5 a second; checks on long-running operations up to 300 at once, then 3 a second (a bulk command makes about two or three per notebook). Either way that is at most 480 in any minute, under the quota, with a little left for other VS Code windows and tools using your account. Jobs within the burst run at full speed; bigger ones go at a steady rate instead of stalling for up to a minute.
- **Getting notebook definitions is held to 150 in any minute.** Fabric publishes no limit for it, but throttled it after about 170–200 in a sliding minute, so running two bulk commands back to back waits here for room rather than being throttled.
- **Bulk commands work on up to 128 notebooks at once**, and **up to 32 requests run at once** across all commands and both buckets, as a safety limit. Most of a notebook's time is spent waiting for Fabric, which doesn't take a request slot. The budget, not these limits, keeps requests within the quota.
- **If Fabric throttles a request for its rate** (HTTP 429), every request in that bucket pauses for the wait Fabric asks for (up to a minute, the length of Fabric's quota window), and the bucket's budget is halved. It climbs back a step after each 20 requests in a row without throttling. Throttling in one bucket doesn't pause the other: paused requests don't hold a request slot, so the other bucket's requests keep going.
- **If Fabric says its capacity is overloaded** (HTTP 429 `CapacityLimitExceeded`), that bucket pauses for 5s, then 10s, 20s and so on up to a minute, or for as long as Fabric asks if that's longer (up to 10 minutes), and its budget stays as it is: fewer requests don't help an overloaded capacity.
- Throttled requests are retried up to 6 times. Fabric's wait is read whether it's given in seconds or as a date; one that can't be read is ignored.
- **Passing faults are retried**: a request that can't reach Fabric, or that Fabric answers with 500, 502, 503 or 504, is retried up to 3 times, after 1s, 2s and 4s (or the wait Fabric asks for). Creating a notebook is the exception, since Fabric may have created it anyway: upload it again, and it's found by name and updated. A delete retried this way that finds the notebook already gone counts as deleted.
- **Long-running operations are checked early**: 2s after Fabric accepts the request, then 4s, 8s and so on, never later than Fabric asks (it asks for 20s, but notebook operations usually finish within 2s), and never more than a minute apart. An operation that hasn't finished 10 minutes after Fabric accepted it is reported as timed out.
- **One sign-in for many requests**: requests that need a token while one is being fetched wait for that one, so a bulk command runs `az` once, or asks for a pasted token once. Each request gets its token just before it's sent, after any wait for the budget, so it is never sent with a token that expired while waiting.
- **Uploads of the same notebook run one at a time**, from any command. Uploading a notebook again while it's uploading waits, then uploads the files as they are by then; asking again while one is waiting joins that one.
- Fabric's limits are per user, so other tools using the same account at the same time count against them too.

## Desktop and Web Rules

Feature code runs in both a Node.js host and a browser **web worker**, so:

- Use `vscode.workspace.fs` and `vscode.Uri`, not `fs` or `path`.
- Use `fetch`, not `http`/`https`.
- Don't spawn processes or use other Node-only modules in shared code. Put desktop-only code in `src/node/` and wire it in from `src/node/extension.ts` (as the Azure CLI sign-in is). Its tests go in `src/test/node/`.
- Don't assume `file://` URIs. Workspaces may be virtual (`vscode-vfs://`, `vscode-test-web://`).

## Documentation

- The **Contents** lists in README.md and this file link to every `##` and `###` heading. Keep the list in step with the headings: if a section is added or renamed, its line in Contents needs the same change.

## Before Publishing

- The extension ID is `publisher.name`; keep `EXTENSION_FULL_ID` in `src/constants.ts` in sync if either changes.
