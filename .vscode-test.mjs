import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';
import * as path from 'node:path';

// The project folder the folder/ tests open, emptied for each run.
const folder = '.vscode-test/folder-project';
fs.rmSync(folder, { recursive: true, force: true });
fs.mkdirSync(folder, { recursive: true });

const mocha = { ui: 'tdd', timeout: 20000 };

export default defineConfig([
  // suite/: shared tests (also run in the browser by `npm run test:web`); node/: desktop-only.
  // No folder is open.
  { label: 'shared', files: ['out/test/suite/**/*.test.js', 'out/test/node/**/*.test.js'], mocha },
  // folder/: tests that need a project folder open (also run in the browser by `npm run test:web`).
  // The extension's debug lines too (e.g. what its file watchers saw), in the log it copies to the
  // folder: CI shows it when a folder test fails.
  {
    label: 'folder',
    files: 'out/test/folder/**/*.test.js',
    workspaceFolder: folder,
    // Its own user data folder, not the shared run's (.vscode-test/user-data): on Windows that run's
    // VS Code can still be closing when this one starts, and VS Code won't run extension tests
    // alongside another instance on the same user data folder (it exits at once, with no output).
    launchArgs: [
      '--log', 'vscode-fabric-supersat.vscode-fabric-supersat:debug',
      `--user-data-dir=${path.resolve('.vscode-test/user-data-folder')}`,
    ],
    mocha,
  },
]);
