// An item's <Name>.yaml that sets nothing any more (C6): deleted, or, with comments of the
// user's own, kept and asked about once no command is running.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { NEW_ENVIRONMENT_PROPERTIES_FILE, environmentFiles } from '../../environments/files';
import { removeEnvironment } from '../../notebooks/environment';
import { watchEnvironmentFileSaves } from '../../features/environments';
import { type NamesWatcher, watchNotebookNames } from '../../features/notebookNames';
import { DELETE, DELETE_ALL, KEEP, setEmptiedFilesNotify } from '../../items/emptiedFiles';
import type { ItemsCache } from '../../items/itemsCache';
import { NEW_PROPERTIES_FILE, notebookFiles, setItemProperty, writeItemYaml, writeReferenceNames } from '../../notebooks/files';
import type { NotebookSettings } from '../../notebooks/notebookSettings';
import { runAsCommand } from '../../util/commands';
import { hasOwnComments, isEmptyYaml } from '../../util/yamlFile';
import { FABRIC_CICD_HELLO_WORLD_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';

const SCHEME = 'fss-emptied-test';
/** The notebook template's comments, without its placeholder description. */
const TEMPLATE_COMMENTS = NEW_PROPERTIES_FILE.replace(/^description: ""\n/m, '');
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

suite('Emptied <Name>.yaml: what counts', () => {
  const uri = vscode.Uri.parse(`${SCHEME}:/x.yaml`);

  test('a file with no keys sets nothing, whatever its comments; any key sets something', () => {
    assert.ok(isEmptyYaml(uri, ''));
    assert.ok(isEmptyYaml(uri, '# just a comment\n'));
    assert.ok(isEmptyYaml(uri, '{}\n'));
    assert.ok(!isEmptyYaml(uri, 'description: ""\n'), 'an empty value is still a key');
    assert.throws(() => isEmptyYaml(uri, 'a: [unclosed\n'), /line \d/);
  });

  test('comments of your own are those not in the template', () => {
    assert.ok(!hasOwnComments(TEMPLATE_COMMENTS, NEW_PROPERTIES_FILE));
    assert.ok(!hasOwnComments(`  ${TEMPLATE_COMMENTS.split('\n')[0]}  \n`, NEW_PROPERTIES_FILE), 'some of them, spaced differently');
    assert.ok(!hasOwnComments('', NEW_PROPERTIES_FILE));
    assert.ok(hasOwnComments(`${TEMPLATE_COMMENTS}# mine\n`, NEW_PROPERTIES_FILE));
  });
});

interface Shown {
  message: string;
  buttons: readonly string[];
  onChoice?: (choice: string) => unknown;
}

suite('Emptied <Name>.yaml: deleted, or asked about', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let shown: Shown[];

  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
  };
  const load = () => notebookFiles(root, 'Load');
  /** Changes `uri` to `content` in the editor and saves it. */
  const saveInEditor = async (uri: vscode.Uri, content: string) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), content);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save());
  };
  const until = async (what: string, check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) {
      await tick();
    }
    assert.ok(check(), `timed out waiting for ${what}`);
  };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider(SCHEME, memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`${SCHEME}:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    shown = [];
    setEmptiedFilesNotify((_level, message, buttons = [], onChoice) => void shown.push({ message, buttons, onChoice }));
  });
  teardown(() => setEmptiedFilesNotify());

  test('with only the template’s comments, or none, it is deleted at once', async () => {
    await write(load().properties, `${TEMPLATE_COMMENTS}description: "D"\n`);
    assert.strictEqual(await writeItemYaml(root, load().properties, TEMPLATE_COMMENTS, NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(load().properties), undefined);
    assert.strictEqual(await writeItemYaml(root, load().properties, '', NEW_PROPERTIES_FILE), true, 'no file: nothing to delete');
    await tick();
    assert.deepStrictEqual(shown, []);
  });

  test('clearing the last property deletes the file; for an environment too', async () => {
    const files = load();
    assert.ok(await setItemProperty(files, 'description', 'D', NEW_PROPERTIES_FILE));
    assert.ok(text(files.properties));
    assert.ok(await setItemProperty(files, 'description', undefined, NEW_PROPERTIES_FILE));
    assert.strictEqual(text(files.properties), undefined);

    const environment = environmentFiles(root, 'Shared');
    await setItemProperty(environment, 'folder', 'Shared', NEW_ENVIRONMENT_PROPERTIES_FILE);
    await setItemProperty(environment, 'folder', '', NEW_ENVIRONMENT_PROPERTIES_FILE);
    assert.strictEqual(text(environment.properties), undefined);
  });

  test('removing the last attachment deletes a file that held only its name', async () => {
    const files = load();
    await write(files.properties, `${TEMPLATE_COMMENTS}environment:\n  name: "Shared"\n  workspace: "Sales"\n`);
    const lookup = { findById: async () => undefined, workspaces: async () => [] };
    // The sample's only attachment is its environment.
    await writeReferenceNames(files, removeEnvironment(FABRIC_CICD_HELLO_WORLD_PY), lookup);
    assert.strictEqual(text(files.properties), undefined);
  });

  test('with comments of your own it is kept, and asked about once the commands running end: once for all of them', async () => {
    const other = notebookFiles(root, 'Clean').properties;
    await runAsCommand('Test Command', async () => {
      await writeItemYaml(root, load().properties, '# mine\n', NEW_PROPERTIES_FILE);
      await runAsCommand('Inner Command', async () => writeItemYaml(root, other, '# also mine\n', NEW_PROPERTIES_FILE));
      await tick();
      assert.deepStrictEqual(shown, [], 'not while a command is running');
    });
    await tick();
    assert.strictEqual(text(load().properties), '# mine\n');
    assert.strictEqual(shown.length, 1);
    assert.match(shown[0].message, /^2 files set nothing now .*: .*Load\.yaml, .*Clean\.yaml\. Delete them\?$/);
    assert.deepStrictEqual(shown[0].buttons, [DELETE_ALL, KEEP]);

    // Filled in again meanwhile: not deleted.
    await write(other, '# also mine\ndescription: "Now"\n');
    await shown[0].onChoice!(DELETE_ALL);
    assert.strictEqual(text(load().properties), undefined);
    assert.strictEqual(text(other), '# also mine\ndescription: "Now"\n');
    assert.match(shown[1]?.message ?? '', /^Not deleted: .*Clean\.yaml \(it sets something again\)\.$/);
  });

  test('"Keep" keeps it', async () => {
    await writeItemYaml(root, load().properties, '# mine\n', NEW_PROPERTIES_FILE);
    await tick();
    assert.deepStrictEqual(shown[0].buttons, [DELETE, KEEP]);
    await shown[0].onChoice!(KEEP);
    assert.strictEqual(text(load().properties), '# mine\n');
  });

  test('emptied by hand and saved in the editor: a notebook’s or environment’s file is deleted, or asked about', async () => {
    const watcher: NamesWatcher = watchNotebookNames(
      {
        cache: { workspaces: async () => [], findById: async () => undefined } as unknown as ItemsCache,
        notebookSettings: {} as NotebookSettings,
        ownWorkspaceId: () => undefined,
      },
      { root: () => root, notify: () => undefined, watch: () => ({ onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} }) },
    );
    const environments = watchEnvironmentFileSaves(() => root);
    try {
      await write(load().properties, `${TEMPLATE_COMMENTS}description: "D"\n`);
      await saveInEditor(load().properties, TEMPLATE_COMMENTS);
      await until('Load.yaml to be deleted', () => text(load().properties) === undefined);

      const environment = environmentFiles(root, 'Shared').properties;
      await write(environment, '# mine\ndescription: "D"\n');
      await saveInEditor(environment, '# mine\n');
      await until('the question', () => shown.length === 1);
      assert.match(shown[0].message, /Shared\.yaml sets nothing now/);
      assert.strictEqual(text(environment), '# mine\n');
    } finally {
      await watcher.settled();
      watcher.dispose();
      environments.dispose();
    }
  });

  test('an environment’s file emptied by an autosave while it’s being edited is deleted only once the user leaves it', async () => {
    const left = new vscode.EventEmitter<vscode.Uri>();
    let quiet = true;
    const environments = watchEnvironmentFileSaves(() => root, { quietSave: () => quiet, onDidLeave: (listener) => left.event(listener), settleMs: 600_000 });
    try {
      const environment = environmentFiles(root, 'Shared').properties;
      await write(environment, 'description: "D"\n');
      await saveInEditor(environment, '');
      await tick();
      assert.strictEqual(text(environment), '', 'kept while being edited');
      assert.deepStrictEqual(shown, []);
      left.fire(environment);
      await until('Shared.yaml to be deleted', () => text(environment) === undefined);

      // A save the user meant (or an autosave once they've left) checks it at once.
      quiet = false;
      const other = environmentFiles(root, 'Other').properties;
      await write(other, 'description: "D"\n');
      await saveInEditor(other, '');
      await until('Other.yaml to be deleted', () => text(other) === undefined);
    } finally {
      environments.dispose();
      left.dispose();
    }
  });

  test('a file open with unsaved changes is never deleted', async () => {
    await write(load().properties, 'description: "D"\n');
    const document = await vscode.workspace.openTextDocument(load().properties);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), '# editing\n');
    await vscode.workspace.applyEdit(edit);
    try {
      await writeItemYaml(root, load().properties, '', NEW_PROPERTIES_FILE);
      assert.strictEqual(text(load().properties), '');
      await tick();
      assert.deepStrictEqual(shown, [], 'nor asked about');
    } finally {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });
});
