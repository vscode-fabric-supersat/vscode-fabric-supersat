[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Tests

## Test Scripts

| Script | What it does |
| --- | --- |
| `npm test` | Run tests in desktop VS Code (Electron), in two runs: the shared and desktop-only tests, then the folder tests with a project folder open. On headless Linux, use `xvfb-run -a npm test`. Run one with `--label shared` or `--label folder` (`npx vscode-test --label folder`, after `npm run pretest`). |
| `npm run test:web` | Run the shared tests in the current release of VS Code for the Web (`--quality=stable`; `@vscode/test-web` defaults to Insiders), in headless Chromium, then the folder tests (`npm run test:web:folder`, also on its own). Needs `npx playwright install chromium` once. |
| `npm run test:vsix -- <file.vsix>` | Smoke test a packaged `.vsix`: install it into the current release of desktop VS Code (its own extensions folder and user data, `.vscode-test/vsix-*`), and check that it activates and registers every command it contributes (`src/test/vsix/`). `xvfb-run -a` on headless Linux. |
| `npm run test:live` | Run the live tests against real Fabric workspaces, in desktop VS Code (`xvfb-run -a npm run test:live` on headless Linux). Opt-in: see [Live Tests](#live-tests). |
| `npm run test:live-web` | Run the same live tests in VS Code for the Web, in headless Chromium. Opt-in: see [Live Tests](#live-tests). |
| `npm run test:live-update-fixtures` | Make the test fixtures' samples in the live Dev workspace and rewrite `src/test/suite/fixtures/fabric/` from Fabric's exports. Opt-in: see [Live Tests](#live-tests). |
| `npm run test:live-export-manual` | Export the samples made by hand in the live Dev workspace (`MANUAL_RECIPES`) as test fixtures. Opt-in: see [Live Tests](#live-tests). |
| `npm run test:live-portal` | The same for the samples only the Fabric portal makes, by driving it in Chromium, and report how each differs from the same sample made through the API. Opt-in: see [Live Tests](#live-tests). |
| `npm run test:live-upload -- <tag>` | Upload the live tests' and fixture updates' results recorded for a release to it. See [Live Tests](#live-tests). |
| `npm run test:scripts` | The release scripts' own tests (`scripts/*.test.mjs`), with Node's test runner. |

Every test script compiles first: `npm test`, `npm run test:live` and `npm run test:live-web` the tests and the extension (`pretest`, `pretest:live`, `pretest:live-web`), `npm run test:web` the extension and its test bundles (`pretest:web`), and `npm run test:vsix`, `npm run test:live-update-fixtures`, `npm run test:live-export-manual` and `npm run test:live-portal` the tests only (`pretest:vsix`, `pretest:live-update-fixtures`, `pretest:live-export-manual`, `pretest:live-portal`). The web run has fewer tests because the desktop-only ones (Azure CLI sign-in, diagnostic files appended with Node's file system, and the check that the browser runners include every test file) can't run in a browser.

## Tests in CI

The Build VSIX workflow runs these on every push and pull request, on Ubuntu unless it says otherwise (`.github/workflows/test.yml`, see [CI Build](ci-build.md)):

- `npm test` and `npm run test:web` in the current VS Code release;
- `npm test` in VS Code 1.100.0, the oldest release `engines.vscode` in `package.json` allows (raise both together). If it passes while the current release fails, VS Code changed;
- `npm run test:vsix` on the `.vsix` it just built, which the other tests can't check: they run the development build from source.
- `npm test` on Windows, in the current VS Code release and in 1.100.0, for pushes to `main` only (the builds that become betas); the watcher backstop's tests are left out, as the extension uses it on Linux and macOS only. To try it on another branch, run **Actions → Build VSIX → Run workflow** with **Also run the desktop tests on Windows** ticked.
- `npm test` on macOS, on the same terms, with **Also run the desktop tests on macOS** to try it on another branch.

They're blocking: no `.vsix` is uploaded, and so no beta released, unless they all pass. Each release's counts are in its release notes and the badges in the README's [Test Results](../../README.md#test-results) table (see [Releases](releases.md)). The [live tests](#live-tests) and the fixture updates aren't run in CI: run them manually against a release, and upload their results to it. Run the desktop and web tests locally before pushing too; for an older VS Code, `xvfb-run -a npm test -- --code-version 1.100.0`. To run the tests alone in CI, on any branch, runner or VS Code version, use **Actions → Tests → Run workflow**: it builds no `.vsix`.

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
- **That the extension runs them**, in `src/test/folder/`: `npm test` and `npm run test:web` run these a second time with an empty folder open (`.vscode-test/folder-project` and `.vscode-test-web/folder-project`, emptied each run). The extension runs its own copy of the modules, so these tests see it only through files, including its log. Keep them few: they show the wiring works, the shared tests show the behaviour.

Import new test files in `src/test/web/folder.ts`.

## Live Tests

`npm run test:live` runs the extension's commands in desktop VS Code against three real Fabric workspaces (Dev, Test, Prod), answering their prompts by rule, and checks the results in the project folder and in Fabric. It finds what the fake Fabric and the fixtures can't, such as a format Fabric changed. It isn't part of `npm test`, `npm run test:web` or CI: it needs a Fabric capacity and a signed-in account, and uses the account's request quota. Run it before a release and after changing how notebooks, environments or dataflows are converted, uploaded or downloaded.

- **Workspaces:** three used for nothing else, each on an active Fabric capacity (a trial capacity will do), with `fabric-supersat-live-tests` in its description: add it yourself, in the workspace's settings in the Fabric portal (or with the API's Update Workspace), since the suite never writes it. The suite refuses to run, before VS Code starts, unless each is like that and holds only items and folders named `LiveTest_…`. It names everything it makes that way, and deletes it all when it ends, or at the start of the next run if one stopped early. The staging lakehouse and warehouse Fabric makes for dataflows (`StagingLakehouseForDataflows_…`, `StagingWarehouseForDataflows_…`) are accepted and deleted too; Fabric can make them after a run ends, so the next run deletes them. For Delete Old Dataflow Staging Items, Prod gets an old and a new set in the background from the start (about 4 minutes, while the other tests run): the runner makes a dataflow there before VS Code starts.
- **Sign-in:** the Azure CLI on `PATH`, signed in with `az login --allow-no-subscriptions` as an account with the Contributor role or higher in the three workspaces.
- **Run it** with the workspaces' names in `FABRIC_LIVE_DEV`, `FABRIC_LIVE_TEST` and `FABRIC_LIVE_PROD`:

  ```sh
  FABRIC_LIVE_DEV="Sales [Dev]" FABRIC_LIVE_TEST="Sales [Test]" FABRIC_LIVE_PROD="Sales [Prod]" xvfb-run -a npm run test:live
  ```

- **A release** is tested in place of the local build with `FABRIC_LIVE_RELEASE`: a release's tag (`v0.1.0-beta.1`, `v0.1.0`), `beta` for the newest beta, or `latest` for the newest final release. The runner downloads its `.vsix` from GitHub Releases into `.vscode-test/live-release/` and runs the checkout's tests against it, so check out the release's tag first: it refuses to start otherwise, or with changes in the checkout. The live tests and fixture updates then record their results for the release's tag (`scripts/live-results.mjs`, in `.vscode-test/live-results/`), for `npm run test:live-upload -- <tag>` to add to its `test-results-<version>.json` (see [Releases](releases.md)). Without it, nothing is recorded. A fixture update changes the checkout (its fixtures), so the next run against a release is refused until they're put back: keep the diff if you need it, then `git checkout -- src/test/suite/fixtures`.
- **Every test runs by default.** To leave one out, set its variable to `0` (any value but `0`, `1` or blank is refused):
  - `FABRIC_LIVE_PUBLISH=0`: Publish Environment, which can add many minutes.
  - `FABRIC_LIVE_SAME_NAME=0`: the tests of workspaces with the same name, below.
- **Workspaces with the same name** are tested with the account's personal "My workspace" (which must be on an active capacity) and a shared workspace of that name, the only pair Fabric allows. The runner creates the shared one, marked, on the Dev workspace's capacity if there isn't one, and never deletes either. The shared one must hold only `LiveTest_…` items; the personal one may hold others, and the tests make and delete only `LiveTest_…` items there and run no command on the whole workspace. If the pair can't be used (for example, someone else has a shared "My workspace"), its tests fail saying why (`sameNamePair` in `src/test/live/safety.ts`): set `FABRIC_LIVE_SAME_NAME=0` if it can't be.
- It takes about 4 minutes, and prints every prompt each command showed and how it was answered. Prompts are matched by their text (`src/test/live/prompts.ts`), so a prompt whose wording changes needs its rule changed too. It has its own project folder and VS Code user data (`.vscode-test/live-project`, `.vscode-test/live-user-data`), emptied each run.

**In VS Code for the Web.** `npm run test:live-web` (same variables, workspaces and checks; about 4 minutes; needs `npx playwright install chromium` once) runs the same suite (`src/test/live/suite.ts`) in the browser build, in the current release of VS Code for the Web (as `npm run test:web` does). The browser can't run the Azure CLI, so the runner (`src/test/live/web.ts`) hands the tests the CLI's token, in memory only, to paste when the extension asks to sign in.

**Fixtures from Fabric.** `npm run test:live-update-fixtures` (same variables, workspaces and checks; no VS Code, about 2 minutes) makes a sample in Fabric from each recipe in `src/test/live/fixtures/recipes.ts`, exports it in each format Fabric offers, sanitises it (`src/test/live/fixtures/sanitise.ts`), and rewrites the generated modules in `src/test/suite/fixtures/fabric/`. A module changes only when Fabric's export does, so after a run review `git diff src/test/suite/fixtures/fabric` and run the unit tests. Run it with the live tests, and to add a sample: add a recipe, then run it. Never edit a generated module.

**Fixtures made by hand.** For what the portal runner doesn't drive (a dataflow's editor), a person makes the sample in Dev's portal by the steps in its entry in `MANUAL_RECIPES` (`src/test/live/fixtures/recipes.ts`), then `npm run test:live-export-manual` (same variables) exports, sanitises and writes it. It only reads: the next live run deletes the items, since their names have the prefix. A sample not in Dev is skipped and its fixture kept.

**Fixtures from the portal.** `npm run test:live-portal` (same variables, workspaces and checks; about 20 minutes) makes the recipes in `PORTAL_RECIPES` in the Fabric portal, with Playwright's Chromium: notebooks of each language, cells and cell magics, runs (outputs), the portal's own lakehouse and environment pickers, a new environment. It writes their fixtures the same way, and also makes each through the API, writing in `.vscode-test/live-portal/report.md` how the two exports differ. Everything that knows the portal's pages is in `src/test/live/portal/portal.ts`; a step that fails saves a screenshot in `.vscode-test/live-portal/`.

- **Sign-in:** the portal can't use the Azure CLI's sign-in. The browser's signed-in state is kept outside the repo, in `~/.cache/fabric-supersat/portal-state.json` (or `FABRIC_LIVE_PORTAL_STATE`). When it has expired, the runner signs in as `FABRIC_LIVE_PORTAL_USER` with `FABRIC_LIVE_PORTAL_PASSWORD` (an account without MFA), or, with `FABRIC_LIVE_PORTAL_HEADED=1`, shows the browser for you to sign in. The portal account must be the one `az` is signed in as: a fixture with another account's IDs or name fails sanitising. If the portal asks to verify the account's identity (an MFA sign-in), a headless run stops at once, saying so: run it headed and answer it in the window. Once answered, the saved state gets past it.
- `FABRIC_LIVE_PORTAL_ONLY=NAME,NAME` makes only those recipes.

Only Microsoft's fabric-cicd samples are still copied by hand, in `fixtures/fabricSamples.ts`.
