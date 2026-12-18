// Browser test runner for `npm run test:web`. Bundled by esbuild into dist/web/test/index.js.
// esbuild has no glob imports, so import each shared test file explicitly below.
import 'mocha/mocha';

export async function run(): Promise<void> {
  // 'spec' logs to the console; mocha's browser default (HTML) needs a DOM, which web workers lack.
  mocha.setup({ ui: 'tdd', reporter: 'spec', timeout: 20000 });

  // Test files must be loaded after mocha.setup() so the `suite`/`test` globals exist.
  await import('../suite/extension.test.js');
  await import('../suite/fabricAuth.test.js');
  await import('../suite/fabricClient.test.js');
  await import('../suite/fileWatcher.test.js');
  await import('../suite/tenants.test.js');
  await import('../suite/authService.test.js');
  await import('../suite/pastedToken.test.js');
  await import('../suite/workspaceService.test.js');
  await import('../suite/yamlFile.test.js');
  await import('../suite/notebookFormat.test.js');
  await import('../suite/fabricFixtures.test.js');
  await import('../suite/fabricNotebookApi.test.js');
  await import('../suite/notebookFiles.test.js');
  await import('../suite/notebookFolders.test.js');
  await import('../suite/notebookReferences.test.js');
  await import('../suite/workspaceTools.test.js');
  await import('../suite/workspaceSync.test.js');
  await import('../suite/errorFix.test.js');
  await import('../suite/notebookSync.test.js');
  await import('../suite/localSafety.test.js');
  await import('../suite/authSettings.test.js');
  await import('../suite/itemSettings.test.js');
  await import('../suite/requestLimiter.test.js');
  await import('../suite/keyedLock.test.js');
  await import('../suite/uris.test.js');
  await import('../suite/notebookQueue.test.js');
  await import('../suite/liveRunners.test.js');
  await import('../suite/fdeLayout.test.js');
  await import('../suite/fdeCopies.test.js');
  await import('../suite/environments.test.js');
  await import('../suite/items.test.js');
  await import('../suite/parts.test.js');
  await import('../suite/dataflows.test.js');
  await import('../suite/dataflowReferences.test.js');
  await import('../suite/dataflowNames.test.js');
  await import('../suite/dataflowStaging.test.js');
  await import('../suite/environmentSync.test.js');
  await import('../suite/fdeStructureLog.test.js');
  await import('../suite/itemProperties.test.js');
  await import('../suite/itemsCache.test.js');
  await import('../suite/referenceNames.test.js');
  await import('../suite/notebookNamesWatch.test.js');
  await import('../suite/notebookRenames.test.js');
  await import('../suite/emptiedFiles.test.js');
  await import('../suite/headerHover.test.js');
  await import('../suite/environmentUses.test.js');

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
