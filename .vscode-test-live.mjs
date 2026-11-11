// `npm run test:live`: the live tests (src/test/live/) against three dedicated Fabric workspaces,
// in desktop VS Code. Never part of `npm test`. See docs/development/tests.md, "Live Tests".
// Before VS Code starts, this checks the variables and the workspaces (refusing any that isn't
// clearly one for these tests), and deletes what an earlier run that stopped early left.
import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readLiveConfig } = require('./out/test/live/config.js');
const { LiveFabric } = require('./out/test/live/fabricRest.js');
const { azureCliSignIn } = require('./out/test/live/azureCli.js');
const { prepareLiveRun } = require('./out/test/live/safety.js');

let config;
try {
  config = readLiveConfig();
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
  files: 'out/test/live/**/*.test.js',
  workspaceFolder: folder,
  launchArgs: [`--user-data-dir=${userData}`, '--disable-workspace-trust'],
  mocha: { ui: 'tdd', timeout: 10 * 60_000 },
});
