import { defineConfig } from '@vscode/test-cli';
import * as fs from 'node:fs';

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
    // One argument, --log=<id>:<level>: on Windows, VS Code (1.150) takes the two-argument form's
    // level as a path to open, and with the folder as well it quits at once (-1, no output).
    launchArgs: ['--log=vscode-fabric-supersat.vscode-fabric-supersat:debug'],
    mocha,
  },
]);
