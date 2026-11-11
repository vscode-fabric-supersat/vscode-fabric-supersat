// The save handler and watcher of `features/notebookNames.ts` (`watchNotebookNames`), on an
// in-memory project folder: real saves in the editor, a real items cache (listing from a fake
// Fabric), and a file watcher the tests fire themselves. src/test/folder/ checks the same
// handlers as the extension runs them, in a folder opened in VS Code.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Item, JsonRecord, Workspace } from '../../fabric/client';
import { type FileEvents, type NamesServices, type NamesWatcher, USE_HEADER, USE_NAMES, watchNotebookNames } from '../../features/notebookNames';
import { ItemsCache, type ListsWorkspaceItems } from '../../items/itemsCache';
import { readEnvironment, setEnvironment } from '../../notebooks/environment';
import { notebookFiles, writeReferenceNames } from '../../notebooks/files';
import { readLakehouses } from '../../notebooks/lakehouses';
import type { NotebookSettings } from '../../notebooks/notebookSettings';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
const DEV = '00000000-0000-0000-0000-000000000010';
const TEST = 'aaaaaaaa-0000-0000-0000-000000000001';
const LAKEHOUSE = '00000000-0000-0000-0000-000000000009';
const ENVIRONMENT = '00000000-0000-0000-0000-000000000011';
const TEST_LAKEHOUSE = 'eeeeeeee-0000-0000-0000-000000000005';
const LATE = 'ffffffff-0000-0000-0000-000000000006';

const SCHEME = 'fss-names-watch-test';
const encode = (text: string) => new TextEncoder().encode(text);

/** Fabric as the items cache lists it: workspaces and their items, changed by the tests. */
class FakeFabric implements ListsWorkspaceItems {
  readonly items = new Map<string, Item[]>([
    [
      DEV,
      [
        { id: LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse', workspaceId: DEV },
        { id: ENVIRONMENT, displayName: 'Shared', type: 'Environment', workspaceId: DEV },
      ],
    ],
    [TEST, [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse', workspaceId: TEST }]],
  ]);
  /** Each workspace whose items were listed, in order. */
  readonly listed: string[] = [];
  private readonly names = new Map([
    [DEV, 'Sales'],
    [TEST, 'Sales Test'],
  ]);

  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.names].map(([id, displayName]) => ({ id, displayName, type: 'Workspace' }));
  }
  async listItems(workspaceId: string): Promise<Item[]> {
    this.listed.push(workspaceId);
    return this.items.get(workspaceId) ?? [];
  }
  async listFolders(): Promise<[]> {
    return [];
  }
  async getWorkspace(workspaceId: string): Promise<JsonRecord> {
    return { id: workspaceId, displayName: this.names.get(workspaceId), type: 'Workspace' };
  }
}

interface Shown {
  level: string;
  message: string;
  buttons: readonly string[];
  onChoice?: (choice: string) => unknown;
}

suite('Notebook names: saving <Name>.yaml and changes on disk', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let fabric: FakeFabric;
  let services: NamesServices;
  let watcher: NamesWatcher;
  let shown: Shown[];
  let reported: string[];
  let patterns: vscode.RelativePattern[];
  /** The fake file watcher's events, fired by the tests as a change on disk would be. */
  let changed: vscode.EventEmitter<vscode.Uri>;
  let created: vscode.EventEmitter<vscode.Uri>;
  let deleted: vscode.EventEmitter<vscode.Uri>;

  const files = (name = 'Load') => notebookFiles(root, name);
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  /**
   * A notebook with FABRIC_CICD_EXAMPLE_PY as its .py and the names its header has, as a
   * download leaves it; written as another tool would (writes by the extension are ignored by
   * the watcher for a few seconds).
   */
  const notebook = async (name = 'Load') => {
    await write(files(name).py, FABRIC_CICD_EXAMPLE_PY);
    await write(files(name).properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
  };
  /** Changes `uri` to `content` in the editor and saves it; resolves once the save is handled. */
  const saveInEditor = async (uri: vscode.Uri, content: string) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), content);
    assert.ok(await vscode.workspace.applyEdit(edit));
    // Registered after the handler's own listener, so it runs after it: the save is then tracked.
    const seen = new Promise<void>((resolve) => {
      const listener = vscode.workspace.onDidSaveTextDocument((d) => {
        if (d.uri.toString() === uri.toString()) {
          listener.dispose();
          resolve();
        }
      });
    });
    assert.ok(await document.save(), 'saved');
    await seen;
    await watcher.settled();
  };
  /** Fires the watcher's event for a change on disk (made by the test, as another tool would) and waits for the check. */
  const onDisk = async (...events: [vscode.EventEmitter<vscode.Uri>, vscode.Uri][]) => {
    events.forEach(([emitter, uri]) => emitter.fire(uri));
    await watcher.settled();
  };
  const warnings = () => shown.filter((s) => s.level === 'warning');

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider(SCHEME, memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`${SCHEME}:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    fabric = new FakeFabric();
    services = {
      cache: new ItemsCache({ fabric, silent: fabric, root: () => root, isTrusted: () => true }),
      notebookSettings: { createFile: async () => undefined } as unknown as NotebookSettings,
      ownWorkspaceId: () => DEV,
    };
    shown = [];
    reported = [];
    patterns = [];
    changed = new vscode.EventEmitter();
    created = new vscode.EventEmitter();
    deleted = new vscode.EventEmitter();
    watcher = watchNotebookNames(services, {
      root: () => root,
      notify: (level, message, buttons = [], onChoice) => void shown.push({ level, message, buttons, onChoice }),
      report: async (_title, err) => void reported.push(err instanceof Error ? err.message : String(err)),
      watch: (pattern): FileEvents => {
        patterns.push(pattern);
        return { onDidChange: changed.event, onDidCreate: created.event, onDidDelete: deleted.event, dispose: () => undefined };
      },
      watchDelayMs: 1,
    });
  });
  teardown(async () => {
    await watcher.settled();
    watcher.dispose();
    (services.cache as ItemsCache).dispose();
    [changed, created, deleted].forEach((e) => e.dispose());
  });

  // -- Saving <Name>.yaml in the editor (C3) --------------------------------------------

  test('a saved name sets the header (and its ID) from the cache, writes the names back, and says what changed', async () => {
    await notebook();
    await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "shared"\n  workspace: "Sales"\n`);
    assert.deepStrictEqual(readEnvironment(text(files().py) ?? ''), { id: ENVIRONMENT, workspaceId: DEV });
    assert.match(text(files().properties) ?? '', /environment:\n {2}name: "Shared"\n {2}workspace: "Sales"\n/, 'written back from the header, as the cache names it');
    assert.deepStrictEqual(reported, []);
    assert.deepStrictEqual(
      shown.map((s) => [s.level, s.message]),
      [['info', 'Notebook "Load" from Load.yaml: set the environment to "shared" (Sales). Upload it to apply it in Fabric.']],
    );
  });

  test('a save that changes no names (a description, the order) changes nothing and says nothing', async () => {
    await notebook();
    const py = text(files().py);
    await saveInEditor(files().properties, `description: "Loads sales."\n${text(files().properties)}`);
    assert.strictEqual(text(files().py), py);
    assert.deepStrictEqual([shown, reported], [[], []]);
  });

  test('a new default lakehouse in another workspace replaces the old one', async () => {
    await notebook();
    await saveInEditor(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n');
    assert.deepStrictEqual(readLakehouses(text(files().py) ?? ''), { default: { id: TEST_LAKEHOUSE, name: 'WithoutSchema', workspaceId: TEST }, others: [] });
    assert.deepStrictEqual(reported, []);
  });

  test('a name not in the cache: its workspace is listed again, and found there it is applied', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.items.get(TEST)!.push({ id: LATE, displayName: 'Late', type: 'Lakehouse', workspaceId: TEST });
    fabric.listed.length = 0;
    await saveInEditor(files().properties, `${text(files().properties)}otherLakehouses:\n  - name: "Late"\n    workspace: "Sales Test"\n`);
    assert.deepStrictEqual(fabric.listed, [TEST]);
    assert.deepStrictEqual(readLakehouses(text(files().py) ?? '').others, [LATE]);
  });

  test('a name not found even then: reported, and nothing changes', async () => {
    await notebook();
    const [py, yaml] = [text(files().py), `${text(files().properties)}environment:\n  name: "Nope"\n  workspace: "Sales"\n`];
    await saveInEditor(files().properties, yaml);
    assert.strictEqual(text(files().py), py);
    assert.strictEqual(text(files().properties), yaml, 'the file is as saved');
    assert.deepStrictEqual(reported, [
      'The names in Load.yaml weren\'t applied, so notebook "Load" is unchanged: environment "Nope" in workspace "Sales": not in that workspace (as last listed).',
    ]);
  });

  test('a save with a YAML error, or a name that isn’t { name, workspace }, is a warning, and nothing changes', async () => {
    await notebook();
    const py = text(files().py);
    await saveInEditor(files().properties, 'defaultLakehouse: [unclosed\n');
    await saveInEditor(files().properties, 'environment: "Shared"\n');
    assert.strictEqual(text(files().py), py);
    assert.deepStrictEqual(
      shown.map((s) => s.level),
      ['warning', 'warning'],
    );
    assert.match(shown[0].message, /^The names in Load\.yaml weren't applied, so notebook "Load" is unchanged: .*line \d/);
    assert.match(shown[1].message, /"environment" should have a name and a workspace/);
  });

  test('unsaved changes to the .py stop it: reported, and the header is left as it is', async () => {
    await notebook();
    const py = text(files().py)!;
    const document = await vscode.workspace.openTextDocument(files().py);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(files().py, new vscode.Position(document.lineCount, 0), '# not saved\n');
    await vscode.workspace.applyEdit(edit);
    try {
      await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "Shared"\n  workspace: "Sales"\n`);
      assert.strictEqual(text(files().py), py);
      assert.strictEqual(reported.length, 1);
      assert.match(reported[0], /^The names in Load\.yaml weren't applied: .*Load\.py has unsaved changes\. Save or revert it, then save Load\.yaml again\.$/);
    } finally {
      await vscode.workspace.fs.writeFile(files().py, encode(py));
      // Reverted by reading the file again: the document is no longer dirty for later tests.
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  test('only a notebook’s own <Name>.yaml counts: other YAML files saved in the folder are left alone', async () => {
    await notebook();
    const py = text(files().py);
    const other = vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Load', 'other.yaml');
    await write(other, 'environment:\n  name: "Old"\n  workspace: "Sales"\n');
    await saveInEditor(other, 'environment:\n  name: "Shared"\n  workspace: "Sales"\n');
    const outside = vscode.Uri.joinPath(root, 'Load.yaml');
    await write(outside, 'description: ""\n');
    await saveInEditor(outside, 'environment:\n  name: "Shared"\n  workspace: "Sales"\n');
    assert.strictEqual(text(files().py), py);
    assert.deepStrictEqual([shown, reported], [[], []]);
  });

  // -- Changes on disk (C4) ---------------------------------------------------------------

  test('watches each notebook’s .py and <Name>.yaml in the project folder', () => {
    assert.strictEqual(patterns.length, 1);
    assert.strictEqual(patterns[0].baseUri.toString(), root.toString());
    assert.strictEqual(patterns[0].pattern, 'src/Notebooks/*/*.{py,yaml}');
  });

  test('a <Name>.yaml changed on disk that disagrees with the header: one warning, once, offering both fixes', async () => {
    await notebook();
    await write(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n');
    await onDisk([changed, files().properties], [changed, files().py]);
    assert.deepStrictEqual(
      warnings().map((s) => [s.message, s.buttons]),
      [
        [
          'Notebook "Load" changed on disk: the names in Load.yaml don\'t match its .py header: Default lakehouse: the header has "WithoutSchema" (Sales), the names have "WithoutSchema" (Sales Test).',
          [USE_HEADER, USE_NAMES],
        ],
      ],
    );
    await onDisk([changed, files().properties]);
    assert.strictEqual(warnings().length, 1, 'the same disagreement isn’t warned about again');
  });

  test('"Use Header" writes the names from the header; a later disagreement is warned about again', async () => {
    await notebook();
    await write(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n');
    await onDisk([changed, files().properties]);
    await warnings()[0].onChoice!(USE_HEADER);
    assert.strictEqual(text(files().properties), 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
    assert.deepStrictEqual(shown.at(-1)?.message, 'Use Header: "Load" is in step. Upload to apply any header change in Fabric.');

    // The .yaml Use Header just wrote is the extension's own write for a few seconds: the .py changes.
    await write(files().py, setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: ENVIRONMENT, workspaceId: DEV }));
    await onDisk([changed, files().py]);
    assert.strictEqual(warnings().length, 2);
  });

  test('"Use Names" sets the header from the names', async () => {
    await notebook();
    await write(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\nenvironment:\n  name: "Shared"\n  workspace: "Sales"\n');
    await onDisk([created, files().properties]);
    await warnings()[0].onChoice!(USE_NAMES);
    assert.deepStrictEqual(readEnvironment(text(files().py) ?? ''), { id: ENVIRONMENT, workspaceId: DEV });
    assert.strictEqual(shown.at(-1)?.level, 'info');
  });

  test('a .py changed on disk is checked too; several notebooks get one warning, with the log', async () => {
    await notebook('Load');
    await notebook('Clean');
    const attached = setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: ENVIRONMENT, workspaceId: DEV });
    await write(files('Load').py, attached);
    await write(files('Clean').py, attached);
    await onDisk([changed, files('Load').py], [changed, files('Clean').py]);
    assert.deepStrictEqual(
      warnings().map((s) => [s.message, s.buttons]),
      [['2 notebooks changed on disk: the names in their <Name>.yaml don\'t match their .py header: Load, Clean (see the log).', [USE_HEADER, USE_NAMES, 'Show Log']]],
    );
  });

  test('saves in the editor and the extension’s own writes are left out; so are other files', async () => {
    const mismatched = 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n';
    for (const name of ['Load', 'Clean', 'Extra']) {
      await notebook(name);
    }
    // Load: names that disagree, then a description added in the editor (a save that changes no names).
    await write(files('Load').properties, mismatched);
    await saveInEditor(files('Load').properties, `description: "Loads sales."\n${mismatched}`);
    // Clean: names the extension wrote (from a header that isn't the .py's, so they disagree).
    await writeReferenceNames(files('Clean'), setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: ENVIRONMENT, workspaceId: DEV }), services.cache);
    // Extra: changed by someone else.
    await write(files('Extra').properties, mismatched);
    const elsewhere = vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Extra', 'notes.yaml');
    await onDisk([changed, files('Load').properties], [changed, files('Clean').properties], [changed, files('Extra').properties], [changed, elsewhere]);
    assert.deepStrictEqual(
      warnings().map((s) => s.message.split(':')[0]),
      ['Notebook "Extra" changed on disk'],
    );
  });

  test('a <Name>.yaml with a YAML error is a warning that opens it; a deleted .yaml is checked, a deleted .py isn’t', async () => {
    await notebook();
    await write(files().properties, 'defaultLakehouse: [unclosed\n');
    await onDisk([changed, files().properties]);
    assert.strictEqual(warnings().length, 1);
    assert.match(warnings()[0].message, /^The lakehouse and environment names of notebook "Load" weren't checked against its \.py header: .*line \d/);
    assert.deepStrictEqual(warnings()[0].buttons, ['Open Load.yaml']);

    await vscode.workspace.fs.delete(files().properties);
    await onDisk([deleted, files().properties]);
    assert.match(warnings()[1]?.message ?? '', /Default lakehouse "WithoutSchema" \(Sales\) is in the header but not in the names/);

    shown.length = 0;
    await onDisk([deleted, files().py]);
    assert.deepStrictEqual(shown, []);
  });
});
