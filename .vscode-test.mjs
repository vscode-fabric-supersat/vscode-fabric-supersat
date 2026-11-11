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
  { label: 'folder', files: 'out/test/folder/**/*.test.js', workspaceFolder: folder, mocha },
]);
