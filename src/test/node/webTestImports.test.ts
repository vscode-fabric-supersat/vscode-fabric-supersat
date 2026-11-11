// Desktop-only tests: the browser runners import every test file they run (esbuild has no glob
// imports, so a new file left out of a runner would silently never run on the web).
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

/** The repository's src/test folder (tests run from out/test/node/, compiled with rootDir src). */
const TEST_SRC = path.resolve(__dirname, '../../../src/test');

/** Checks that the browser runner `runner` (in src/test/web/) imports exactly the test files in src/test/`folder`/. */
function checkRunner(runner: string, folder: string): void {
  const files = fs
    .readdirSync(path.join(TEST_SRC, folder))
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => name.replace(/\.ts$/, ''))
    .sort();
  const text = fs.readFileSync(path.join(TEST_SRC, 'web', runner), 'utf8');
  const imported = [...text.matchAll(new RegExp(`import\\('\\.\\./${folder}/([^']+)\\.js'\\)`, 'g'))].map((m) => m[1]).sort();
  assert.deepStrictEqual(
    files.filter((name) => !imported.includes(name)),
    [],
    `Test files in src/test/${folder}/ missing from src/test/web/${runner}`,
  );
  assert.deepStrictEqual(
    imported.filter((name) => !files.includes(name)),
    [],
    `src/test/web/${runner} imports test files that don’t exist`,
  );
}

suite('Browser test runner', () => {
  test('src/test/web/index.ts imports every shared test file in src/test/suite/', () => {
    checkRunner('index.ts', 'suite');
  });

  test('src/test/web/folder.ts imports every test file in src/test/folder/', () => {
    checkRunner('folder.ts', 'folder');
  });
});
