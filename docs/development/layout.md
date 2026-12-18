[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Layout

Files marked `*` don't import `vscode`, so they run and are tested the same on desktop and web.

```
src/
  extension.ts        shared activation, used by both entry points
  node/               desktop entry point (package.json "main"), Azure CLI sign-in (runs `az`), and the
                      Linux and macOS backstop for VS Code's file watcher (folderTreeWatcher.ts, #17)
  web/                web entry point (package.json "browser")
  constants.ts        command IDs and the setting prefix
  auth/               sign-in methods (Azure CLI is in node/), their settings (extension state, never settings files), token claims
  fabric/
    client.ts         Fabric REST API client: paging, throttling, retries, long-running operations, errors
    requestLimiter.ts * request budgets and concurrency (see Fabric Requests)
    tenants.ts        lists the user's Entra tenants
  features/           one file per group of commands, each a Feature listed in index.ts; also the notebook
                      editor and kernel (notebooks.ts, ipynbRunner.ts) and .py/.ipynb sync (notebookSync.ts);
                      the commands parts-as-files kinds share (partsItems.ts, partsTools.ts); the names in
                      <Name>.yaml kept in step with the content, for notebooks and dataflows (namesSync.ts)
  items/              what every item kind shares: kinds.ts *, bulk commands (bulk.ts *), deleting in Fabric,
                      the compare caches (compareCache.ts), and parts-as-files items (parts/: definition.ts *,
                      files, download and upload in transfer.ts, fetch, compare and cache), src/fabric-supersat.yaml
                      (itemSettings.ts);
                      also the items cache: every workspace's items and folders (itemsCache.ts, its data cache.ts *)
  notebooks/          notebooks as files: .py <-> .ipynb conversion (format.ts *), local files, transfer,
                      supported languages, folders, lakehouse/environment references (IDs in the .py header,
                      and their names in <Name>.yaml: referenceNames.ts *; what the header's IDs
                      are, for the hover: headerHover.ts *); the queue
                      per notebook (notebookQueue.ts *) and the file texts watchers ignore
                      (knownText.ts *)
  environments/       environments as files: their parts spec, local files, transfer, compare, publish;
                      their known uses and checks (uses.ts *), for the workspace report and Delete Environment
  dataflows/          Dataflows Gen2 as files: their parts spec (definition.ts *), local files, transfer;
                      lakehouse/warehouse references in mashup.pq (references.ts *), their names in
                      <Name>.yaml and Use Current Workspace (referenceNames.ts *), the hover (mashupHover.ts *);
                      staging sets for Delete Old Dataflow Staging Items (staging.ts *)
  fde/                the only code that knows Microsoft's Fabric Data Engineering extension (no public API;
                      layout as of its 1.28.0 and 1.28.1), so a change in it means a change here only
  workspace/          selected workspace (by name), .fabric-supersat/settings.yaml, workspace information,
                      notebook and environment cache codecs, sync state for Upload Changed, sync planning (sync.ts *)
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
                      also runs in the browser; azureCli.ts signs it in on desktop); release.ts and
                      releaseDownload.ts get a release's .vsix to test; fixtures/ makes the
                      generated fixtures (npm run test:live-update-fixtures), portal/ the
                      portal-made ones (npm run test:live-portal)
    web/index.ts      browser test runners: index.ts for suite/, folder.ts for folder/; each imports
    web/folder.ts     its test files (a desktop test checks none are missing); live.ts for the live
    web/live.ts       suite (npm run test:live-web)
schemas/              JSON schemas for the YAML files (package.json "yamlValidation")
esbuild.mjs           builds dist/node, dist/web and the web test bundle
images/               icon source (icon.svg), command icons (commands/; credit third-party art in
                      THIRD-PARTY-NOTICES.md), text diagrams (<name>.txt, rendered to <name>.png
                      by npm run figures; README.md's Figure 1 is usage-example)
scripts/              render-icon.mjs (npm run icon), render-figures.mjs (npm run figures),
                      docs-site.mjs (npm run docs:site), vsix-version.py (stamps a beta's version on
                      a built .vsix, for release.yml)
.vitepress/           the documentation site (VitePress): config.mts, theme/
.github/workflows/    CI: build-vsix.yml type-checks, lints and packages the .vsix (no tests); release.yml
                      publishes a version from its tag; build-docs.yml builds and publishes the documentation site
```
