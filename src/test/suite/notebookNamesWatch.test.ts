// The save handler and watcher of `features/notebookNames.ts` (`watchNotebookNames`), on an
// in-memory project folder: real saves in the editor, a real items cache (listing from a fake
// Fabric), and a file watcher the tests fire themselves. src/test/folder/ checks the same
// handlers as the extension runs them, in a folder opened in VS Code.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Item, JsonRecord, Workspace } from '../../fabric/client';
import { type FileEvents, fixNames, type NamesServices, type NamesWatcher, USE_HEADER, USE_NAMES, watchNotebookNames } from '../../features/notebookNames';
import { notebookQueue } from '../../features/notebookQueue';
import { applyCacheRenames } from '../../features/notebookRenames';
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
  /** While set, listing items waits for it (a slow Fabric). */
  hold: Promise<void> | undefined;
  private readonly names = new Map([
    [DEV, 'Sales'],
    [TEST, 'Sales Test'],
  ]);

  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.names].map(([id, displayName]) => ({ id, displayName, type: 'Workspace' }));
  }
  async listItems(workspaceId: string): Promise<Item[]> {
    this.listed.push(workspaceId);
    await this.hold;
    return [...(this.items.get(workspaceId) ?? [])];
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
  /** Whether the next saves are autosaves while the file is being edited. */
  let quiet: boolean;
  /** Fired by the tests as the user leaving a file's editor. */
  let left: vscode.EventEmitter<vscode.Uri>;

  const files = (name = 'Load') => notebookFiles(root, name);
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  /**
   * A notebook with FABRIC_CICD_EXAMPLE_PY as its .py and the names its header has, as a
   * download leaves it; written as another tool would (the watcher ignores only texts the
   * extension wrote or the editor saved).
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
  /** Changes `uri` to `content` in the editor and saves it; resolves once the save is seen, not handled. */
  const startSave = async (uri: vscode.Uri, content: string) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), content);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await document.save(), 'saved');
  };
  /** Holds Fabric's listings until the returned function is called. */
  const slowFabric = () => {
    let release!: () => void;
    fabric.hold = new Promise<void>((resolve) => (release = resolve));
    return () => {
      fabric.hold = undefined;
      release();
    };
  };
  const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Fires the watcher's event for a change on disk (made by the test, as another tool would) and waits for the check. */
  const onDisk = async (...events: [vscode.EventEmitter<vscode.Uri>, vscode.Uri][]) => {
    events.forEach(([emitter, uri]) => emitter.fire(uri));
    await watcher.settled();
  };
  const warnings = () => shown.filter((s) => s.level === 'warning');
  /** The user leaves `uri`'s editor; resolves once that's handled. */
  const leave = async (uri: vscode.Uri) => {
    left.fire(uri);
    await watcher.settled();
  };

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
    quiet = false;
    left = new vscode.EventEmitter();
    watcher = startWatcher();
  });
  /** The handlers under test; a pause counts as done after `settleMs` (by default longer than any test). */
  const startWatcher = (settleMs = 600_000) =>
    watchNotebookNames(services, {
      quietSave: () => quiet,
      onDidLeave: (listener) => left.event(listener),
      settleMs,
      root: () => root,
      notify: (level, message, buttons = [], onChoice) => void shown.push({ level, message, buttons, onChoice }),
      report: async (_title, err) => void reported.push(err instanceof Error ? err.message : String(err)),
      watch: (pattern): FileEvents => {
        patterns.push(pattern);
        return { onDidChange: changed.event, onDidCreate: created.event, onDidDelete: deleted.event, dispose: () => undefined };
      },
      watchDelayMs: 1,
    });
  teardown(async () => {
    await watcher.settled();
    watcher.dispose();
    (services.cache as ItemsCache).dispose();
    [changed, created, deleted, left].forEach((e) => e.dispose());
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
      [['info', 'Notebook "Load" from Load.yaml: set the environment to "shared" (Sales). IDs from the items cache. Upload it to apply it in Fabric.']],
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
    assert.match(shown[0].message, / IDs from the items cache, after listing workspace "Sales Test" from Fabric again\. /);
  });

  test('a name not found even then: reported, and nothing changes', async () => {
    await notebook();
    const [py, yaml] = [text(files().py), `${text(files().properties)}environment:\n  name: "Nope"\n  workspace: "Sales"\n`];
    await saveInEditor(files().properties, yaml);
    assert.strictEqual(text(files().py), py);
    assert.strictEqual(text(files().properties), yaml, 'the file is as saved');
    assert.deepStrictEqual(reported, [
      'The names in Load.yaml weren\'t applied, so notebook "Load" is unchanged: environment "Nope" in workspace "Sales": not in that workspace (as last listed). ' +
        'Looked up in the items cache, after listing workspace "Sales" from Fabric again.',
    ]);
  });

  test('a name still not found a minute later isn’t listed again: the warning says so', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.listed.length = 0;
    await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "Nope"\n  workspace: "Sales"\n`);
    await saveInEditor(files().properties, `${text(files().properties)}# still Nope\n`.replace('"Nope"', '"Nope2"'));
    assert.deepStrictEqual(fabric.listed, [DEV], 'listed once');
    assert.strictEqual(reported.length, 2);
    assert.match(
      reported[1],
      /Looked up in the items cache, workspace "Sales" was listed from Fabric less than a minute ago, so not again\. If it was just created, run "Fabric Supersat: Refresh Items Cache", then save again\.$/,
    );
  });

  // -- Autosaves while the file is being edited ----------------------------------------

  test('autosaves while typing do nothing, even for a name the cache has: no requests, no header change, no messages; leaving applies it', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.listed.length = 0;
    const py = text(files().py);
    quiet = true;
    for (const partial of ['S', 'Sha', 'Shar', 'Shared']) {
      await saveInEditor(files().properties, `${text(files().properties)?.replace(/environment:[\s\S]*$/, '')}environment:\n  name: "${partial}"\n  workspace: "Sales"\n`);
    }
    assert.strictEqual(text(files().py), py, 'header unchanged');
    assert.deepStrictEqual([fabric.listed, shown, reported], [[], [], []], 'no requests, no messages');
    await leave(files().properties);
    assert.deepStrictEqual(readEnvironment(text(files().py) ?? ''), { id: ENVIRONMENT, workspaceId: DEV });
    assert.deepStrictEqual(fabric.listed, []);
    assert.deepStrictEqual(
      shown.map((s) => [s.level, s.message]),
      [['info', 'Notebook "Load" from Load.yaml: set the environment to "Shared" (Sales). IDs from the items cache. Upload it to apply it in Fabric.']],
    );
  });

  test('autosaves while typing, each seen by the watcher too, are never warned about, though the names don’t match the header yet', async () => {
    await notebook();
    await services.cache.workspaces();
    quiet = true;
    for (const partial of ['S', 'Sha', 'Shared']) {
      await saveInEditor(files().properties, `${text(files().properties)?.replace(/environment:[\s\S]*$/, '')}environment:\n  name: "${partial}"\n  workspace: "Sales"\n`);
      await onDisk([changed, files().properties]);
    }
    assert.deepStrictEqual([shown, reported], [[], []]);
  });

  test('a check that reads the file while an autosave is still under way waits for the save, so it isn’t taken for a change from outside', async () => {
    await notebook();
    await services.cache.workspaces();
    quiet = true;
    const document = await vscode.workspace.openTextDocument(files().properties);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(files().properties, new vscode.Position(document.lineCount, 0), 'environment:\n  name: "Sha"\n  workspace: "Sales"\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    const release = memFs.holdAfterWrites();
    const saved = document.save();
    for (let i = 0; i < 100 && !text(files().properties)?.includes('"Sha"'); i++) {
      await pause(5);
    }
    assert.match(text(files().properties) ?? '', /"Sha"/, 'on disk before the save ends');
    changed.fire(files().properties);
    await pause(100); // The check runs meanwhile, and waits for the save.
    release();
    assert.ok(await saved);
    await watcher.settled();
    assert.deepStrictEqual([shown, reported], [[], []]);
  });

  test('a pause in typing counts as done: the autosaved names are applied, and a failure is a warning then', async () => {
    watcher.dispose();
    watcher = startWatcher(50);
    await notebook();
    await services.cache.workspaces();
    quiet = true;
    await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "Nope"\n  workspace: "Sales"\n`);
    assert.deepStrictEqual(reported, []);
    for (let i = 0; i < 100 && !reported.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await watcher.settled();
    }
    assert.strictEqual(reported.length, 1);
    assert.match(reported[0], /environment "Nope" in workspace "Sales": not in that workspace/);
  });

  test('what an autosave couldn’t apply is handled as a save when the user leaves the file: listed again, then warned about', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.listed.length = 0;
    const py = text(files().py);
    quiet = true;
    await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "Nope"\n  workspace: "Sales"\n`);
    await saveInEditor(files().properties, `${text(files().properties)}description: "x"\n`);
    assert.deepStrictEqual([fabric.listed, reported], [[], []]);
    await leave(files().properties);
    assert.deepStrictEqual(fabric.listed, [DEV]);
    assert.strictEqual(text(files().py), py);
    assert.strictEqual(reported.length, 1);
    assert.match(reported[0], /environment "Nope" in workspace "Sales": not in that workspace/);
  });

  test('an autosaved name found when the user leaves: compared with the names last applied, not the last autosave', async () => {
    await notebook();
    await services.cache.workspaces();
    quiet = true;
    // A YAML error mid-edit, then the finished name, which the cache doesn't have yet.
    await saveInEditor(files().properties, `${text(files().properties)}environment:\n  name: "Lat\n`);
    fabric.items.get(DEV)!.push({ id: LATE, displayName: 'Late', type: 'Environment', workspaceId: DEV });
    await saveInEditor(files().properties, `${text(files().properties)?.replace(/environment:[\s\S]*$/, '')}environment:\n  name: "Late"\n  workspace: "Sales"\n`);
    assert.deepStrictEqual([readEnvironment(text(files().py) ?? ''), shown, reported], [undefined, [], []]);
    await leave(files().properties);
    assert.deepStrictEqual(readEnvironment(text(files().py) ?? ''), { id: LATE, workspaceId: DEV });
    assert.deepStrictEqual(reported, []);
    assert.match(shown[0].message, /set the environment to "Late" \(Sales\)\. IDs from the items cache, after listing workspace "Sales" from Fabric again\./);
  });

  test('typing a name back to what it was before the autosaves changes nothing; a save the user makes ends the wait', async () => {
    await notebook();
    const [py, yaml] = [text(files().py), text(files().properties)!];
    quiet = true;
    await saveInEditor(files().properties, yaml.replace('"WithoutSchema"', '"Without"'));
    await saveInEditor(files().properties, yaml);
    quiet = false;
    await saveInEditor(files().properties, `${yaml}description: "x"\n`);
    assert.strictEqual(text(files().py), py);
    assert.deepStrictEqual([shown, reported], [[], []]);
    await leave(files().properties);
    assert.deepStrictEqual([shown, reported], [[], []], 'nothing was left pending');
  });

  test('a file an autosave leaves setting nothing is deleted only once the user leaves it', async () => {
    await notebook();
    await write(files().properties, 'description: "x"\n');
    quiet = true;
    await saveInEditor(files().properties, '');
    assert.strictEqual(text(files().properties), '', 'kept while being edited');
    await leave(files().properties);
    assert.strictEqual(text(files().properties), undefined, 'deleted');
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

    // The .yaml Use Header just wrote is the extension's own write: the .py changes.
    await write(files().py, setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: ENVIRONMENT, workspaceId: DEV }));
    await onDisk([changed, files().py]);
    assert.strictEqual(warnings().length, 2);
  });

  test('the same disagreement fixed elsewhere (e.g. by an upload’s Use Header) and coming back is warned about again', async () => {
    await notebook();
    const mismatched = 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n';
    await write(files().properties, mismatched);
    await onDisk([changed, files().properties]);
    assert.strictEqual(warnings().length, 1);
    // Fixed as an upload fixes it, not through the warning.
    const { failed } = await fixNames([{ files: files(), differences: [] }], USE_HEADER, services);
    assert.deepStrictEqual(failed, []);
    await write(files().properties, mismatched);
    await onDisk([changed, files().properties]);
    assert.strictEqual(warnings().length, 2);
  });

  test('"Use Header" with an attachment the cache can’t name says it isn’t in the .yaml, not that the files are in step', async () => {
    const unknown = 'dddddddd-0000-0000-0000-000000000099';
    await write(files().py, setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: unknown, workspaceId: DEV }));
    // "Shared" is another environment than the header's, so it isn't kept for the unnamed one.
    await write(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\nenvironment:\n  name: "Shared"\n  workspace: "Sales"\n');
    await onDisk([changed, files().properties]);
    const before = shown.length;
    await warnings()[0].onChoice!(USE_HEADER);
    assert.strictEqual(text(files().properties), 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
    assert.strictEqual(readEnvironment(text(files().py) ?? '')?.id, unknown, 'the header keeps it');
    assert.deepStrictEqual(
      shown.slice(before).map((s) => [s.level, s.message]),
      [
        [
          'warning',
          `Use Header: the .py header of notebook "Load" (${unknown}) has an attachment with no name in the .yaml: not in the items cache (no access, deleted, or created since it was listed). ` +
            'Run Refresh Items Cache to name it, or remove it with Remove Notebook Default Lakehouse, Other Lakehouse or Environment.',
        ],
      ],
    );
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
  // -- Changes told apart by text, and one task at a time per notebook ----------------------

  test('a change on disk straight after a save in the editor is checked: saves are told apart by text, not time', async () => {
    await notebook();
    await saveInEditor(files().properties, `description: "Loads sales."\n${text(files().properties)}`);
    await write(files().properties, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales Test"\n');
    await onDisk([changed, files().properties]);
    assert.deepStrictEqual(
      warnings().map((s) => s.message.split(':')[0]),
      ['Notebook "Load" changed on disk'],
    );
  });

  test('the extension’s own write whose event comes late (5 s) is still left out', async () => {
    await notebook();
    await writeReferenceNames(files(), setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: ENVIRONMENT, workspaceId: DEV }), services.cache);
    const now = Date.now;
    Date.now = () => now() + 5000;
    try {
      await onDisk([changed, files().properties]);
    } finally {
      Date.now = now;
    }
    assert.deepStrictEqual(warnings(), []);
  });

  test('a check during the apply of a save waits for it, and sees the change whole', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.items.get(TEST)!.push({ id: LATE, displayName: 'Late', type: 'Lakehouse', workspaceId: TEST });
    const release = slowFabric();
    // The save's name isn't in the cache: applying it waits for Test to be listed.
    await startSave(files().properties, `${text(files().properties)}otherLakehouses:\n  - name: "Late"\n    workspace: "Sales Test"\n`);
    await pause();
    // Meanwhile the .py changes on disk (as another tool would touch it), so the names are checked.
    changed.fire(files().py);
    await pause();
    assert.ok(notebookQueue.busy('Load'), 'the check waits in the queue');
    release();
    await watcher.settled();
    assert.deepStrictEqual(readLakehouses(text(files().py) ?? '').others, [LATE]);
    assert.deepStrictEqual([warnings(), reported], [[], []], 'the check saw the header and names after the save was applied');
  });

  test('saves and a fix in a row give one correct result, with no "changed meanwhile"', async () => {
    await notebook();
    await services.cache.workspaces();
    fabric.items.get(TEST)!.push({ id: LATE, displayName: 'Late', type: 'Lakehouse', workspaceId: TEST });
    const release = slowFabric();
    const late = `${text(files().properties)}otherLakehouses:\n  - name: "Late"\n    workspace: "Sales Test"\n`;
    await startSave(files().properties, late);
    await pause();
    await startSave(files().properties, `${late}environment:\n  name: "Shared"\n  workspace: "Sales"\n`);
    const fix = fixNames([{ files: files(), differences: [] }], USE_NAMES, services);
    await pause();
    release();
    const { failed } = await fix;
    await watcher.settled();
    assert.deepStrictEqual([failed, reported], [[], []]);
    assert.deepStrictEqual(readLakehouses(text(files().py) ?? '').others, [LATE]);
    assert.deepStrictEqual(readEnvironment(text(files().py) ?? ''), { id: ENVIRONMENT, workspaceId: DEV });
    assert.match(text(files().properties) ?? '', /otherLakehouses:\n {2}- name: "Late"\n {4}workspace: "Sales Test"\nenvironment:\n {2}name: "Shared"/);
  });

  test('a rename the check’s own refresh sees is applied during the check, without a deadlock; the check then sees it', async () => {
    await notebook();
    await services.cache.workspaces();
    const renames = services.cache.onDidRename((renamed) => applyCacheRenames(root, renamed, (level, message) => void shown.push({ level, message, buttons: [] })));
    try {
      // Renamed in Fabric; and the .yaml, changed on disk, names an environment not listed yet, so the check lists Sales again.
      fabric.items.set(DEV, [
        { id: LAKEHOUSE, displayName: 'Bronze', type: 'Lakehouse', workspaceId: DEV },
        { id: ENVIRONMENT, displayName: 'Shared', type: 'Environment', workspaceId: DEV },
        { id: LATE, displayName: 'Late', type: 'Environment', workspaceId: DEV },
      ]);
      await write(files().properties, `${text(files().properties)}environment:\n  name: "Late"\n  workspace: "Sales"\n`);
      await onDisk([changed, files().properties]);
      await notebookQueue.settled();
      assert.match(text(files().properties) ?? '', /defaultLakehouse:\n {2}name: "Bronze"/, 'renamed in the .yaml');
      assert.match(text(files().py) ?? '', /"default_lakehouse_name": "Bronze"/, 'and in the header');
      assert.deepStrictEqual(
        warnings().map((s) => s.message),
        [
          'Renamed in Fabric: "WithoutSchema" (Sales) is now "Bronze" (Sales). Updated Load.yaml and Load.py.',
          'Notebook "Load" changed on disk: the names in Load.yaml don\'t match its .py header: Environment: the header has none, the names have "Late" (Sales).',
        ],
      );
    } finally {
      renames.dispose();
    }
  });
});
