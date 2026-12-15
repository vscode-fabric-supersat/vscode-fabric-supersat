// `npm run test:live`: the live tests (src/test/live/) against three dedicated Fabric workspaces,
// in desktop VS Code. Never part of `npm test`. See docs/development/tests.md, "Live Tests".
// Before VS Code starts, this checks the variables and the workspaces (refusing any that isn't
// clearly one for these tests), and deletes what an earlier run that stopped early left. With
// FABRIC_LIVE_RELEASE, the extension under test is that release's .vsix, not the local build
// (src/test/live/releaseDownload.ts). The compiled tests are copied into its folder and run
// from there: VS Code gives each extension its own `vscode` API object, by the folder a module is
// in, and the tests answer the extension's prompts by replacing functions on that object.
// `pretest:live` empties out/test/live before compiling, so no test file the checkout no longer has
// (tsc never deletes what it compiled before) is copied and run against the release.
import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.dirname(fileURLToPath(import.meta.url));
const { readLiveConfig } = require('./out/test/live/config.js');
const { LiveFabric } = require('./out/test/live/fabricRest.js');
const { azureCliSignIn } = require('./out/test/live/azureCli.js');
const { prepareLiveRun } = require('./out/test/live/safety.js');
const { prepareRelease } = require('./out/test/live/releaseDownload.js');

let config;
/** The extension under test: this folder's build, or the release's unpacked .vsix. */
let extensionDevelopmentPath = root;
try {
  config = readLiveConfig();
  if (config.release) {
    ({ extensionPath: extensionDevelopmentPath } = await prepareRelease(config.release, root));
    fs.cpSync(path.join(root, 'out'), path.join(extensionDevelopmentPath, 'out'), { recursive: true });
  }
  const fabric = new LiveFabric(azureCliSignIn());
  await prepareLiveRun(fabric, config);
} catch (err) {
  console.error(`\n${err.message}\n`);
  process.exit(1);
}

// Its own project folder and VS Code user data, emptied each run, so what the run leaves there
// (the selected workspace in the user settings, sign-in state) never reaches `npm test`.
const folder = '.vscode-test/live-project';
const userData = '.vscode-test/live-user-data';
for (const dir of [folder, userData]) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

export default defineConfig({
  label: 'live',
  files: path.join(path.relative(root, extensionDevelopmentPath), 'out/test/live/**/*.test.js').replaceAll(path.sep, '/'),
  extensionDevelopmentPath,
  workspaceFolder: folder,
  launchArgs: [`--user-data-dir=${userData}`, '--disable-workspace-trust'],
  mocha: { ui: 'tdd', timeout: 10 * 60_000 },
});
