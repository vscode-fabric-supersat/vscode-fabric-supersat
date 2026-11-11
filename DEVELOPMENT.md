# Development of Fabric Supersat

This document provides development information for human and AI coding agents.

Information is provided on the development method, development architecture, how to build, test and extend the extension. For more on the extension itself, see [README.md](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/).

## Contents

- [Development Method](#development-method)
- [Getting Started](#getting-started)
- [CI Build](#ci-build)
- [Releases](#releases)
- [Layout](#layout)
- [Adding a Feature](#adding-a-feature)
- [Adding an Item Kind](#adding-an-item-kind)
- [Desktop and Web Rules](#desktop-and-web-rules)
- [Documentation](#documentation)
- [Before Publishing](#before-publishing)
- [Topics](#topics)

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

| Script | What it does |
| --- | --- |
| `npm run watch` | Type-check and rebuild both bundles on change. |
| `npm run compile` | Type-check (`npm run check-types`), lint (`npm run lint`), and build both bundles. |
| `npm run package` | Production (minified) build. |
| `npm run run:web` | Run the extension in Chromium, serving VS Code for the Web at http://localhost:3000. |
| `npm run icon` | Re-render `icon.png` from `images/icon.svg`. Needs `npx playwright install chromium` once. |
| `npm run docs:dev` | Serve the documentation site with live reload, at http://localhost:5173/vscode-fabric-supersat/dev/. |
| `npm run docs:build` | Build the documentation site into `.vitepress/dist/`. Fails on a dead link. |
| `npm run docs:preview` | Serve the built site, as GitHub Pages would. |
| `npm run docs:site -- build <folder> <dev \| vX.Y.Z>` | Build one version of the site into `<folder>`, laid out as the `gh-pages` branch is (one folder per version, `latest/`, `versions.json`). `npm run docs:site -- serve <folder>` serves it at http://localhost:8080/vscode-fabric-supersat/. |
| `npm run vsce:package` | Build `vscode-fabric-supersat-<version>.vsix` (version from `package.json`). Install it with `code --install-extension ./vscode-fabric-supersat-<version>.vsix`. |

The test scripts, and how to run them on headless Linux, are in [Tests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests).

## CI Build

GitHub Actions (`.github/workflows/build.yml`) type-check, lint and build a `.vsix` on every branch push and pull request; tests run locally, not in CI. Each file is named `<name>-<version>+<commit>.vsix`, so you can tell which commit it was built from.

The documentation site is built and published by `.github/workflows/docs.yml`: pull requests that change the docs only build it (a dead link fails the check); pushes to `dev` publish `dev/`, and each release publishes its version (see [Releases](#releases)). It is served by GitHub Pages from the `gh-pages` branch, which only the workflow writes to.

Download the latest builds from https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/actions. GitHub delivers each inside a zip: unzip it to get the `.vsix`, then install it with `code --install-extension <file>.vsix` (or **Extensions → … → Install from VSIX…**).

## Releases

Releases are made on `main` by `.github/workflows/release.yml`: a GitHub Release with its `.vsix`, then its docs on the site. Nothing is built for a release: it ships the `.vsix` that the CI build made for `main`'s push of the commit.

1. **Betas are automatic.** Every successful CI build on `main`, re-runs included, is released as the next beta of `package.json`'s version, `vX.Y.Z-beta.N`, tagged on that commit: a pre-release (never on a marketplace), its `.vsix` stamped with version `X.Y.Z-beta.N`, its docs at `vX.Y-beta.N/`. So before pushing a new version to `main`, set `version` in `package.json` to `X.Y.Z` and move the CHANGELOG's Unreleased entries under `## [X.Y.Z]`.
2. **The final release is a tag.** When a beta is good, tag its commit `vX.Y.Z` and push the tag: `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`. It is refused unless a beta of `X.Y.Z` was released from that commit, and ships that beta's build, as built. Its docs go to `vX.Y/`, and to `latest/` if it is the newest release (until the first release, `latest/` is a copy of `dev/`).
3. After a final release, raise `version` before the next push to `main`: a released version gets no more betas, and the build's release fails.

A failed final release can be tried again by deleting its tag (`git push origin :vX.Y.Z`) and pushing it again; a failed beta, by re-running its release. Tag a final release while its CI build is kept: the repository's artifact retention, 90 days by default. A build can be re-run (making a new beta) only within 30 days, so after that an expired build means a new commit on `main`. To rebuild one version's docs, run the **Docs** workflow by hand with its tag.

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
                      are, for the hover: headerHover.ts *), src/fabric-supersat.yaml; the queue
                      per notebook (notebookQueue.ts *) and the file texts watchers ignore
                      (knownText.ts *)
  environments/       environments as files: definition parts, local files, transfer, compare, publish;
                      their known uses and checks (uses.ts *), for the workspace report and Delete Environment
  fde/                the only code that knows Microsoft's Fabric Data Engineering extension (no public API;
                      layout as of its 1.28.0 and 1.28.1), so a change in it means a change here only
  workspace/          selected workspace (by name), .fabric-supersat/settings.yaml, workspace information,
                      notebook and environment caches, sync state for Upload Changed, sync planning (sync.ts *)
  util/               shared helpers; in particular:
    commands.ts       registerCommand and runAsCommand: every command goes through them, for its log lines
    notify.ts         notify and ask: the only way to show a message (lint enforced)
    errors.ts         reportError (see Errors and Warnings)
    diagnostics.ts    the .fabric-supersat/diagnostics/ files, recordHistory, noteOutcome
    yamlFile.ts       reading and updating YAML files, keeping comments (see Files for People: YAML)
  test/
    suite/            tests for both desktop and web, their helpers (in-memory file system, Memento, JWTs)
                      and fixtures (real Fabric exports: fixtures/fabric/ generated, see Live Tests);
                      no folder is open
    folder/           tests for both desktop and web that need a project folder open (see Tests That
                      Need a Folder)
    node/             desktop-only tests
    live/             live tests against real Fabric workspaces (see Live Tests): suite.ts, run by
                      live.test.ts (desktop) and web/live.ts (web, started by web.ts); their REST
                      client, configuration and safety check don't import vscode (the REST client
                      also runs in the browser; azureCli.ts signs it in on desktop); fixtures/ makes the
                      generated fixtures (npm run test:live-update-fixtures), portal/ the
                      portal-made ones (npm run test:live-portal)
    web/index.ts      browser test runners: index.ts for suite/, folder.ts for folder/; each imports
    web/folder.ts     its test files (a desktop test checks none are missing); live.ts for the live
    web/live.ts       suite (npm run test:live-web)
schemas/              JSON schemas for the YAML files (package.json "yamlValidation")
esbuild.mjs           builds dist/node, dist/web and the web test bundle
images/               icon source (icon.svg), command icons (commands/; credit third-party art in
                      THIRD-PARTY-NOTICES.md), Figure 1
scripts/              render-icon.mjs (npm run icon), docs-site.mjs (npm run docs:site), vsix-version.py
                      (stamps a beta's version on a built .vsix, for release.yml)
.vitepress/           the documentation site (VitePress): config.mts, theme/
.github/workflows/    CI: build.yml type-checks, lints and packages the .vsix (no tests); release.yml
                      publishes a version from its tag; docs.yml builds and publishes the documentation site
```

## Adding a Feature

1. Create `src/features/myFeature.ts` that exports a `Feature` and registers its disposables on `context.subscriptions`. Its `activate(context, services)` receives shared services:
   - `services.auth`: Fabric tokens.
   - `services.fabric`: the Fabric API client.
   - `services.workspace`: the selected workspace. `await services.workspace.resolve()` returns it, asking the user only if none is saved.
   - `services.items`: the items cache, every workspace's items and folders as last listed (see [The Items Cache](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/items-cache)).
   - `services.notebookSettings`: the project's `src/fabric-supersat.yaml`. `await services.notebookSettings.read()` gives the notebook reference settings in effect, `readPythonVersion()` the Python version for new Python notebooks. Commands that write or upload notebooks call `services.notebookSettings.createFile()` first.

   In it:
   - **Commands:** register with `registerCommand(id, title, handler)` from `src/util/commands.ts`, not `vscode.commands.registerCommand`, so they log their Starting and Finished lines. If a notification's button starts more Fabric work after the command has ended, run it with `runAsCommand` (same file) so it gets its own Starting and Finished lines.
   - **Messages:** show them only with `notify` and `ask` from `src/util/notify.ts` (lint rejects `vscode.window.show…Message`), so the log has everything the user was told or asked; don't also log the same text. Don't await `notify`: a notification with buttons stays open until it's clicked or closed, and the command wouldn't finish until then. Use `ask` with `{ modal: true }` when the command needs the answer to go on.
   - **Errors:** report them with `reportError` (see [Errors and Warnings](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/errors-and-warnings)).
   - **History:** record each change to an item (download, upload, delete in Fabric, publish), whether it worked or not, with `recordHistory`.
2. Add it to the array in `src/features/index.ts`.
3. Declare its commands, settings, views and so on under `contributes` in `package.json`, and add the IDs to `src/constants.ts`.
4. Add tests in `src/test/suite/`, and import new test files in `src/test/web/index.ts` (the desktop tests fail if one is missing). Code that only runs with a project folder open (`projectRoot()`), such as handlers for saves or file watchers, takes the folder and its other dependencies as options, so these tests can give it an in-memory one (as `watchNotebookNames` does). See [Tests That Need a Folder](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests#tests-that-need-a-folder) for checking it as the extension runs it.

## Adding an Item Kind

Notebooks and environments are *item kinds*. Each is kept by name in `src/<Folder>/<Name>/`, with its description and workspace folder in `<Name>.yaml` (read with `readItemProperties`, written with `writePropertiesFile`). `<Name>.yaml` is the source of truth like the item's other files: a missing file or key reads as `''` (no description, the workspace root), and upload, the compare commands and `Fabric Supersat: Sync Workspace` treat it as such; there is no "leave Fabric's as it is". They share code that takes the kind as a parameter:

- `src/items/kinds.ts`: add the kind to `ItemKind` and `ITEM_KINDS` (Fabric type, API path, `src/` folder, sync state key). The client's `updateItem` and `deleteItem` then work for it.
- Sync state (`src/workspace/state.ts`): `recordItemSync`, `forgetItemSync` and `itemChangedSinceSync` take the kind and a content hash the kind defines (a notebook's `.py` as LF; an environment's `hashEnvironment`). `onDidRecordSync` events carry the kind: listeners for one kind (Fabric Data Engineering's copies, for notebooks) ignore the others.
- Comparing (`src/workspace/metadata.ts`): `compareContent` gives the status from what each side has, with the kind's own equality (line endings ignored for text); `compareItemProperties` compares `<Name>.yaml` with Fabric's.
- `Fabric Supersat: Sync Workspace` planning (`src/workspace/sync.ts`) and bulk commands (`src/items/bulk.ts`), and deleting in Fabric (`src/items/delete.ts`), are the same for every kind.
- `Fabric Supersat: Sync Workspace` runs the kinds in the order `orderSyncSteps` (`src/workspace/sync.ts`) gives: uploads and downloads with items that others refer to first (environments before notebooks), then deletes in reverse, so Fabric never refuses to delete an item still in use. If notebooks can refer to the new kind, list it before them, `expect` the ones it creates on the `ReferenceMapper` (so the check before uploading counts the notebooks they change), and `refresh` the mapper once they exist.

What the kind's content is, and how it's converted to and from Fabric's definition, is the kind's own (`src/notebooks/`, `src/environments/`).

## Desktop and Web Rules

Feature code runs in both a Node.js host and a browser **web worker**, so:

- Use `vscode.workspace.fs` and `vscode.Uri`, not `fs` or `path`.
- Use `fetch`, not `http`/`https`.
- Don't spawn processes or use other Node-only modules in shared code. Put desktop-only code in `src/node/` and wire it in from `src/node/extension.ts` (as the Azure CLI sign-in is). Its tests go in `src/test/node/`.
- Don't assume `file://` URIs. Workspaces may be virtual (`vscode-vfs://`, `vscode-test-web://`).

## Documentation

- **README.md and DEVELOPMENT.md are short entry points.** The user guide is in `docs/user-guide/`, one page per topic; the development topics are in `docs/development/`, listed under [Topics](#topics) below. README.md's **Documentation** lists both.
- **Where links point.** README.md and DEVELOPMENT.md (and `package.json`'s setting descriptions) link to pages on the site's latest release, `https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/<page>`, so readers on GitHub and the Marketplace land on the site; README.md is also the Marketplace page, and `docs/` stays out of the `.vsix`. The pages in `docs/` link to each other, and to repo files, with relative links. Links to repo files (LICENSE, images) stay relative everywhere.
- **The documentation site is built from the same files.** `.vitepress/config.mts` makes them into the site at build time (home page, sidebar from README.md's **Documentation**; links to `latest/` pages become links within the version being built), so write the Markdown for GitHub only. Run `npm run docs:build` after changing the docs: it fails on a dead link.
- **Keep the pages brief.** The user guide says what a feature does for the user; the development pages say where to look and what rules to follow. Deeper detail (edge cases, timings, decision rules, function-level behaviour) belongs in the code and its comments: add a short line or pointer to the page, and put the depth in the module's header and function comments.
- **Keep the lists in step with the headings.** README.md's **Documentation** lists each user-guide page and its `##` sections under **User Guide**, and each development page under **Development**; this file's **Contents** links to its own `##` headings, and **Topics** to each development page. If a page or section is added, moved or renamed, change its line, and every link to its anchor (in the docs, `package.json`'s setting descriptions and code comments).

## Before Publishing

- The extension ID is `publisher.name`; keep `EXTENSION_FULL_ID` in `src/constants.ts` in sync if either changes.
- Run the live tests (see [Tests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests)), then release a beta and then the final release (see [Releases](#releases)).

## Topics

- [Tests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests): the test scripts, running tests on headless Linux, tests that need a folder, live tests.
- [Files for People: YAML](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/yaml-files): reading and writing the YAML files people edit, and their schemas.
- [The Items Cache](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/items-cache): every workspace's items and folders, and the notebook names and header built on it.
- [Errors and Warnings](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/errors-and-warnings): how errors are reported, and at which level.
- [Fabric Requests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/fabric-requests): request budgets, throttling, retries and long-running operations.
