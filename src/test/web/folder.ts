// Browser test runner for the tests that need a project folder open (src/test/folder/), run by
// `npm run test:web` with a folder. Bundled by esbuild into dist/web/test/folder.js.
// esbuild has no glob imports, so import each test file explicitly below.
import 'mocha/mocha';

export async function run(): Promise<void> {
  // 'spec' logs to the console; mocha's browser default (HTML) needs a DOM, which web workers lack.
  mocha.setup({ ui: 'tdd', reporter: 'spec', timeout: 20000 });

  // Test files must be loaded after mocha.setup() so the `suite`/`test` globals exist.
  await import('../folder/notebookNames.test.js');

  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} tests failed.`));
      } else {
        resolve();
      }
    });
  });
}
