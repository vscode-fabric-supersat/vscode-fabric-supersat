// Tests run in VS Code with a project folder open (.vscode-test.mjs and `npm run test:web`
// open an empty one), against the extension as it runs: what the shared tests can't reach
// because their host has no folder. They check that the extension's handlers are registered
// and see real saves and real changes on disk; src/test/suite/notebookNamesWatch.test.ts
// checks what the handlers do.
//
// The extension runs its own copy of the modules, so it is seen only through files: the items
// cache it reads (written here, listed "just now", so it never asks Fabric), the notebook files
// it writes, and its log's copy in .fabric-supersat/diagnostics/.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { EXTENSION_FULL_ID } from '../../constants';
import { cachedWorkspace, serializeCache } from '../../items/cache';
import { readEnvironment } from '../../notebooks/environment';
import { FABRIC_CICD_EXAMPLE_PY } from '../suite/fixtures/fabricSamples';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
const DEV = '00000000-0000-0000-0000-000000000010';
const TEST = 'aaaaaaaa-0000-0000-0000-000000000001';
const LAKEHOUSE = '00000000-0000-0000-0000-000000000009';
const ENVIRONMENT = '00000000-0000-0000-0000-000000000011';
const TEST_LAKEHOUSE = 'eeeeeeee-0000-0000-0000-000000000005';

const NAMES = 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Waits until `check` returns something, trying every 100ms for up to `ms`. */
async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check().catch(() => undefined);
    if (result !== undefined) {
      return result;
    }
    if (Date.now() > end) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

suite('Notebook names, in an open project folder', () => {
  let root: vscode.Uri;
  const file = (...path: string[]) => vscode.Uri.joinPath(root, ...path);
  const notebook = (name: string, extension: string) => file('src', 'Notebooks', name, `${name}${extension}`);
  const read = async (uri: vscode.Uri) => decode(await vscode.workspace.fs.readFile(uri));
  const write = async (uri: vscode.Uri, text: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(text));
  };
  /** Whether the extension's log, as copied to the project folder, says `text`. */
  const says = async (text: string) => ((await read(file('.fabric-supersat', 'diagnostics', 'fabric-supersat.log'))).includes(text) ? true : undefined);
  /** Waits for the extension's log to say `text`. */
  const logged = (text: string) => until(`the log to say "${text}"`, () => says(text));
  /**
   * Writes `uri` as a change on disk, again every 3s until the extension's log says `text`, for up
   * to `ms`. VS Code 1.150 can report no file changes at all for a while after the extension
   * starts, before its file watchers are ready: seen in CI for 3s to more than 15s. Each write
   * after the first adds a comment, so it's a change: the extension ignores a file written again
   * as it last read it. The test output says when each write was made, and which one was seen,
   * to show how long the watchers took.
   */
  const writeUntilLogged = async (uri: vscode.Uri, content: string, text: string, ms = 60_000) => {
    const start = Date.now();
    const times: string[] = [];
    const report = () => `${uri.path.split('/').pop()} written at ${times.join(', ')}`;
    try {
      await until(`the log to say "${text}"`, async () => {
        times.push(`+${((Date.now() - start) / 1000).toFixed(1)}s`);
        await write(uri, times.length > 1 ? `${content}# written again (${times.length})\n` : content);
        return until(`the log to say "${text}"`, () => says(text), 3_000).catch(() => undefined);
      }, ms);
    } catch (err) {
      throw new Error(`${err instanceof Error ? err.message : String(err)}; ${report()}, none seen`);
    }
    console.log(`      ${report()}; seen after write ${times.length}, at +${((Date.now() - start) / 1000).toFixed(1)}s`);
  };

  suiteSetup(async () => {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'these tests need a folder open: run them with `npm test` or `npm run test:web`');
    root = folder.uri;
    assert.ok(vscode.workspace.isTrusted, 'the folder is trusted (the items cache and log files are kept only in a trusted folder)');
    const listedAt = new Date().toISOString();
    const workspaces = [
      cachedWorkspace({ id: DEV, displayName: 'Sales', type: 'Workspace' }, [
        { id: LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse', workspaceId: DEV },
        { id: ENVIRONMENT, displayName: 'Shared', type: 'Environment', workspaceId: DEV },
      ], [], listedAt),
      cachedWorkspace({ id: TEST, displayName: 'Sales Test', type: 'Workspace' }, [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse', workspaceId: TEST }], [], listedAt),
    ];
    await write(
      file('.fabric-supersat', 'cache', 'workspace-items.json'),
      serializeCache({ lastFullRefreshAt: listedAt, workspaces: new Map(workspaces.map((w) => [w.workspace.id, w])) }),
    );
    await vscode.extensions.getExtension(EXTENSION_FULL_ID)?.activate();
  });

  test('saving <Name>.yaml in the editor sets the .py header from the names', async () => {
    await write(notebook('Load', '.py'), FABRIC_CICD_EXAMPLE_PY);
    await write(notebook('Load', '.yaml'), NAMES);
    const document = await vscode.workspace.openTextDocument(notebook('Load', '.yaml'));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(document.lineCount, 0), 'environment:\n  name: "Shared"\n  workspace: "Sales"\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
    await until('the .py header to name the environment', async () => readEnvironment(await read(notebook('Load', '.py'))));
    assert.deepStrictEqual(readEnvironment(await read(notebook('Load', '.py'))), { id: ENVIRONMENT, workspaceId: DEV });
    await logged('Notebook "Load" from Load.yaml: set the environment to "Shared" (Sales).');
  });

  test('an environment’s <Name>.yaml emptied in the editor and saved is deleted', async () => {
    const uri = file('src', 'Environments', 'Shared', 'Shared.yaml');
    await write(uri, 'description: "Libraries"\n');
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.delete(uri, new vscode.Range(0, 0, document.lineCount, 0));
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
    await until('Shared.yaml to be deleted', async () => (await vscode.workspace.fs.stat(uri).then(() => false, () => true)) || undefined);
  });

  test('a <Name>.yaml changed on disk that disagrees with the header is warned about', async function () {
    this.timeout(75_000); // writeUntilLogged's 60s, and the writes before it
    await write(notebook('Clean', '.py'), FABRIC_CICD_EXAMPLE_PY);
    await writeUntilLogged(
      notebook('Clean', '.yaml'),
      'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n',
      'Notebook "Clean" changed on disk: the names in Clean.yaml don\'t match its .py header',
    );
  });
});
