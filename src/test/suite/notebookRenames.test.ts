// Renames the items cache saw (C5): finding them, the names they change, and applying them to
// the notebooks in an in-memory project, through a real items cache listing from a fake Fabric.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Item, JsonRecord, Workspace } from '../../fabric/client';
import { applyCacheRenames } from '../../features/notebookRenames';
import { type CachedWorkspace, cachedWorkspace, findRenames } from '../../items/cache';
import { type CacheRenamed, ItemsCache, type ListsWorkspaceItems } from '../../items/itemsCache';
import { setEnvironment } from '../../notebooks/environment';
import { notebookFiles } from '../../notebooks/files';
import { addOtherLakehouses, readLakehouses, setDefaultLakehouseName } from '../../notebooks/lakehouses';
import { renamedName } from '../../notebooks/referenceNames';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
const DEV = '00000000-0000-0000-0000-000000000010';
const TEST = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER = 'bbbbbbbb-0000-0000-0000-000000000002';
const LAKEHOUSE = '00000000-0000-0000-0000-000000000009';
const ENVIRONMENT = '00000000-0000-0000-0000-000000000011';
const SILVER = 'cccccccc-0000-0000-0000-000000000003';

const AT = '2026-12-05T00:00:00.000Z';
const lakehouse = (id: string, displayName: string, workspaceId: string): Item => ({ id, displayName, type: 'Lakehouse', workspaceId });
const environment = (id: string, displayName: string, workspaceId: string): Item => ({ id, displayName, type: 'Environment', workspaceId });
const ws = (id: string, displayName: string, items: Item[]): CachedWorkspace => cachedWorkspace({ id, displayName, type: 'Workspace' }, items, [], AT);

const BEFORE = [
  ws(DEV, 'Sales', [lakehouse(LAKEHOUSE, 'WithoutSchema', DEV), environment(ENVIRONMENT, 'Shared', DEV)]),
  ws(TEST, 'Sales Test', [lakehouse(SILVER, 'Silver', TEST)]),
];

suite('Renames the items cache saw', () => {
  test('finds renamed items and workspaces, and workspace labels changed by another with the same name; not what came or went', () => {
    const after = [
      ws(DEV, 'Sales', [lakehouse(LAKEHOUSE, 'Bronze', DEV), environment(ENVIRONMENT, 'Shared', DEV), lakehouse('new', 'New', DEV)]),
      ws(TEST, 'Sales QA', []),
      ws(OTHER, 'sales', []),
    ];
    assert.deepStrictEqual(findRenames(BEFORE, after), {
      items: [{ id: LAKEHOUSE, type: 'Lakehouse', workspaceId: DEV, from: 'WithoutSchema', to: 'Bronze' }],
      workspaces: [
        { id: DEV, from: 'Sales', to: 'Sales (00000000)' },
        { id: TEST, from: 'Sales Test', to: 'Sales QA' },
      ],
    });
    assert.deepStrictEqual(findRenames([], after), { items: [], workspaces: [] }, 'nothing listed before: nothing renamed');
    assert.deepStrictEqual(findRenames(after, after), { items: [], workspaces: [] });
  });

  test('an entry naming an item the header has gets its new name and workspace label, otherwise kept as written', () => {
    const after = [ws(DEV, 'Sales', [lakehouse(LAKEHOUSE, 'Bronze', DEV)]), ws(TEST, 'Sales QA', [lakehouse(SILVER, 'Silver', TEST)]), ws(OTHER, 'sales', [])];
    const ref = (name: string, workspace: string) => ({ name, workspace });
    assert.deepStrictEqual(renamedName(ref('withoutschema', 'sales'), 'Lakehouse', [LAKEHOUSE], BEFORE, after), ref('Bronze', 'Sales (00000000)'));
    assert.deepStrictEqual(renamedName(ref('Silver', 'Sales Test'), 'Lakehouse', [SILVER], BEFORE, after), ref('Silver', 'Sales QA'), 'only the workspace changed');
    assert.strictEqual(renamedName(ref('WithoutSchema', 'Sales'), 'Lakehouse', [SILVER], BEFORE, after), undefined, 'not an item the header has');
    assert.strictEqual(renamedName(ref('Gone', 'Sales'), 'Lakehouse', [LAKEHOUSE], BEFORE, after), undefined, 'not an item the cache had');
    assert.strictEqual(renamedName(ref('Shared', 'Sales'), 'Lakehouse', [ENVIRONMENT], BEFORE, after), undefined, 'only items of the type');
    assert.strictEqual(renamedName(ref('Shared', 'Sales'), 'Environment', [ENVIRONMENT], BEFORE, BEFORE), undefined, 'nothing changed');
  });

  test('the header’s default lakehouse name', () => {
    const renamed = setDefaultLakehouseName(FABRIC_CICD_EXAMPLE_PY, 'Bronze');
    assert.deepStrictEqual(readLakehouses(renamed).default, { id: LAKEHOUSE, name: 'Bronze', workspaceId: DEV });
    assert.strictEqual(setDefaultLakehouseName(renamed, 'Bronze'), renamed);
  });
});

/** Fabric as the items cache lists it; the tests rename things in it. */
class FakeFabric implements ListsWorkspaceItems {
  readonly names = new Map([
    [DEV, 'Sales'],
    [TEST, 'Sales Test'],
  ]);
  readonly items = new Map<string, Item[]>([
    [DEV, [lakehouse(LAKEHOUSE, 'WithoutSchema', DEV), environment(ENVIRONMENT, 'Shared', DEV)]],
    [TEST, [lakehouse(SILVER, 'Silver', TEST)]],
  ]);

  rename(workspaceId: string, id: string, to: string): void {
    this.items.set(
      workspaceId,
      this.items.get(workspaceId)!.map((i) => (i.id === id ? { ...i, displayName: to } : i)),
    );
  }
  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.names].map(([id, displayName]) => ({ id, displayName, type: 'Workspace' }));
  }
  async listItems(workspaceId: string): Promise<Item[]> {
    return this.items.get(workspaceId) ?? [];
  }
  async listFolders(): Promise<[]> {
    return [];
  }
  async getWorkspace(workspaceId: string): Promise<JsonRecord> {
    return { id: workspaceId, displayName: this.names.get(workspaceId), type: 'Workspace' };
  }
}

suite('Renames applied to the notebooks', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let fabric: FakeFabric;
  let cache: ItemsCache;
  let listener: vscode.Disposable;
  let shown: { level: string; message: string }[];

  const files = (name: string) => notebookFiles(root, name);
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
  };
  const notebook = async (name: string, py: string, yaml: string) => {
    await write(files(name).py, py);
    await write(files(name).properties, yaml);
  };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-renames-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-renames-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    fabric = new FakeFabric();
    cache = new ItemsCache({ fabric, silent: fabric, root: () => root, isTrusted: () => true });
    shown = [];
    listener = cache.onDidRename((renamed) => applyCacheRenames(root, renamed, (level, message) => void shown.push({ level, message })));
    await cache.refresh({ force: true });
  });
  teardown(() => {
    listener.dispose();
    cache.dispose();
  });

  test('a refresh waits for its renames; only the entries naming the renamed item change, and the default lakehouse’s name in the header', async () => {
    await notebook(
      'Load',
      addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [SILVER]),
      '# mine\ndescription: "Loads sales."\ndefaultLakehouse:\n  name: "WithoutSchema" # the raw data\n  workspace: "Sales"\notherLakehouses:\n  - name: "Silver"\n    workspace: "Sales Test"\n',
    );
    // Its names don't match its header: the environment isn't attached. Left for the check before uploading.
    await notebook('Other', FABRIC_CICD_EXAMPLE_PY, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\nenvironment:\n  name: "Shared"\n  workspace: "Sales"\n');
    await notebook('Unrelated', setEnvironment(FABRIC_CICD_EXAMPLE_PY.replace(LAKEHOUSE, SILVER), { id: ENVIRONMENT, workspaceId: DEV }), 'environment:\n  name: "Shared"\n  workspace: "Sales"\n');
    const unrelated = [text(files('Unrelated').py), text(files('Unrelated').properties)];

    fabric.rename(DEV, LAKEHOUSE, 'Bronze');
    await cache.refresh({ force: true });

    assert.strictEqual(
      text(files('Load').properties),
      '# mine\ndescription: "Loads sales."\ndefaultLakehouse:\n  name: "Bronze" # the raw data\n  workspace: "Sales"\notherLakehouses:\n  - name: "Silver"\n    workspace: "Sales Test"\n',
    );
    assert.strictEqual(readLakehouses(text(files('Load').py) ?? '').default?.name, 'Bronze');
    assert.match(text(files('Other').properties) ?? '', /^defaultLakehouse:\n {2}name: "Bronze"\n {2}workspace: "Sales"\nenvironment:\n {2}name: "Shared"/);
    assert.deepStrictEqual([text(files('Unrelated').py), text(files('Unrelated').properties)], unrelated);
    assert.deepStrictEqual(shown, [
      {
        level: 'warning',
        message: 'Renamed in Fabric: "WithoutSchema" (Sales) is now "Bronze" (Sales). Updated Load.yaml and Load.py, Other.yaml and Other.py.',
      },
    ]);
  });

  test('a workspace renamed, or given a label by another with its name, is updated in the names', async () => {
    await notebook('Load', addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [SILVER]), 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\notherLakehouses:\n  - name: "Silver"\n    workspace: "Sales Test"\n');
    const py = text(files('Load').py);
    fabric.names.set(TEST, 'Sales QA');
    fabric.names.set(OTHER, 'sales');
    await cache.refresh({ force: true });
    assert.strictEqual(
      text(files('Load').properties),
      'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales (00000000)"\notherLakehouses:\n  - name: "Silver"\n    workspace: "Sales QA"\n',
    );
    assert.strictEqual(text(files('Load').py), py, 'no lakehouse was renamed');
    assert.match(shown[0]?.message ?? '', /^Renamed in Fabric: "WithoutSchema" \(Sales\) is now "WithoutSchema" \(Sales \(00000000\)\); "Silver" \(Sales Test\) is now "Silver" \(Sales QA\)\. Updated Load\.yaml\.$/);
  });

  test('a one-workspace refresh sees renames too', async () => {
    await notebook('Load', FABRIC_CICD_EXAMPLE_PY, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
    fabric.rename(DEV, LAKEHOUSE, 'Bronze');
    await cache.refreshWorkspace(DEV);
    assert.match(text(files('Load').properties) ?? '', /name: "Bronze"/);
  });

  test('a .yaml with a YAML error, or unsaved changes, is left as it is and listed', async () => {
    await notebook('Broken', FABRIC_CICD_EXAMPLE_PY, 'defaultLakehouse: [unclosed\n');
    await notebook('Open', FABRIC_CICD_EXAMPLE_PY, 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
    const py = text(files('Broken').py);
    const document = await vscode.workspace.openTextDocument(files('Open').properties);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), '# editing\n');
    await vscode.workspace.applyEdit(edit);
    try {
      fabric.rename(DEV, LAKEHOUSE, 'Bronze');
      await cache.refresh({ force: true });
      assert.strictEqual(text(files('Broken').properties), 'defaultLakehouse: [unclosed\n');
      assert.strictEqual(text(files('Broken').py), py, 'nothing changed in the notebook');
      assert.match(text(files('Open').properties) ?? '', /name: "WithoutSchema"/);
      assert.strictEqual(shown.length, 1);
      assert.match(shown[0].message, /^Not updated after a rename in Fabric: "Broken" \(.*line \d.*\); "Open" \(.*Open\.yaml has unsaved changes\)\. Their names no longer match their \.py header: Upload and Sync Workspace offer to fix them\.$/);
    } finally {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  });

  test('renames no local notebook uses are passed on, and say nothing', async () => {
    const seen: CacheRenamed[] = [];
    const spy = cache.onDidRename(async (renamed) => void seen.push(renamed));
    try {
      fabric.rename(TEST, SILVER, 'Gold');
      await cache.refresh({ force: true });
      assert.deepStrictEqual(seen.map((r) => r.items.map((i) => i.to)), [['Gold']]);
      assert.deepStrictEqual(shown, []);
    } finally {
      spy.dispose();
    }
  });
});
