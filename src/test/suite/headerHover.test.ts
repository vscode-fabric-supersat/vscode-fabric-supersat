// The hover over the IDs in a notebook's header (C8): what each ID stands for, from the items
// cache as it is, in the .py and the .ipynb opened as text, and that it never refreshes the cache.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Item, JsonRecord, Workspace } from '../../fabric/client';
import { escapeMarkdown, registerHeaderHover } from '../../features/headerHover';
import { ALL_ZEROS_ID, type CachedWorkspace, cachedWorkspace } from '../../items/cache';
import { ItemsCache, type ListsWorkspaceItems } from '../../items/itemsCache';
import { setEnvironment } from '../../notebooks/environment';
import { notebookFiles } from '../../notebooks/files';
import { describeHeaderId, headerDependencies, headerReferences } from '../../notebooks/headerHover';
import { addOtherLakehouses } from '../../notebooks/lakehouses';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { DATAFLOW_API_REFERENCES, DATAFLOW_PORTAL_DESTINATIONS, IDS } from './fixtures/fabric';
import { describeMashupId } from '../../dataflows/mashupHover';
import { dataflowFiles, mashupOf } from '../../dataflows/files';
import { MemFs } from './memFs';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
const DEV = '00000000-0000-0000-0000-000000000010';
const LAKEHOUSE = '00000000-0000-0000-0000-000000000009';
const SHARED = 'aaaaaaaa-0000-0000-0000-000000000001';
const REFERENCE = 'aaaaaaaa-0000-0000-0000-000000000002';
const ENVIRONMENT = 'aaaaaaaa-0000-0000-0000-000000000003';
const UNKNOWN = 'ffffffff-0000-0000-0000-000000000009';

const AT = '2026-12-05T10:00:00.000Z';
const item = (id: string, displayName: string, type: string, workspaceId: string): Item => ({ id, displayName, type, workspaceId });
const ws = (id: string, displayName: string, items: Item[]): CachedWorkspace => cachedWorkspace({ id, displayName, type: 'Workspace' }, items, [], AT);

const WORKSPACES = [
  ws(DEV, 'Sales', [item(LAKEHOUSE, 'WithoutSchema', 'Lakehouse', DEV)]),
  ws(SHARED, 'Shared Data', [item(REFERENCE, 'Reference', 'Lakehouse', SHARED), item(ENVIRONMENT, 'Spark Libraries', 'Environment', SHARED)]),
];

/** The fixture with another lakehouse (in Shared Data) and an environment in its own workspace (all zeros). */
const PY = setEnvironment(addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [REFERENCE]), { id: ENVIRONMENT, workspaceId: ALL_ZEROS_ID });

suite('Hover over header IDs', () => {
  const references = headerReferences(headerDependencies(PY, 'py'));

  test('the header’s IDs, as what they are', () => {
    assert.deepStrictEqual(references, [
      { id: LAKEHOUSE, role: 'defaultLakehouse', workspaceId: DEV },
      { id: REFERENCE, role: 'otherLakehouse' },
      { id: ENVIRONMENT, role: 'environment', workspaceId: ALL_ZEROS_ID },
      { id: DEV, role: 'defaultLakehouseWorkspace' },
      { id: ALL_ZEROS_ID, role: 'environmentWorkspace' },
    ]);
    assert.deepStrictEqual(headerReferences(headerDependencies('# Fabric notebook source\n', 'py')), [], 'no header');
    assert.strictEqual(headerDependencies('{ "metadata": ', 'ipynb'), undefined, 'half-typed JSON');
  });

  test('an item: its name, type and workspace, and when that workspace was listed', () => {
    assert.deepStrictEqual(describeHeaderId(LAKEHOUSE.toUpperCase(), references, WORKSPACES), {
      title: 'WithoutSchema',
      kind: 'Lakehouse',
      lines: ['The default lakehouse, in workspace "Sales".'],
      notCached: false,
      listedAt: AT,
    });
    assert.deepStrictEqual(describeHeaderId(REFERENCE, references, WORKSPACES)?.lines, ['Another lakehouse, in workspace "Shared Data".']);
    assert.deepStrictEqual(describeHeaderId(ENVIRONMENT, references, WORKSPACES)?.lines, ['The environment, in workspace "Shared Data".'], 'all zeros names no workspace to disagree with');
  });

  test('a workspace: its name, labelled when another has it; all zeros as the notebook’s own', () => {
    assert.deepStrictEqual(describeHeaderId(DEV, references, WORKSPACES), {
      title: 'Sales',
      kind: 'workspace',
      lines: ['Workspace of the default lakehouse.'],
      notCached: false,
      listedAt: AT,
    });
    const twoSales = [...WORKSPACES, ws('bbbbbbbb-0000-0000-0000-000000000000', 'sales', [])];
    assert.strictEqual(describeHeaderId(DEV, references, twoSales)?.title, 'Sales (00000000)');
    assert.deepStrictEqual(describeHeaderId(ALL_ZEROS_ID, references, WORKSPACES), {
      title: "The notebook's own workspace",
      kind: 'all zeros',
      lines: ['Workspace of the environment.', 'Upload writes the ID of the workspace it uploads to instead.'],
      notCached: false,
    });
    const both = headerReferences(headerDependencies(setEnvironment(PY, { id: ENVIRONMENT, workspaceId: DEV }), 'py'));
    assert.deepStrictEqual(describeHeaderId(DEV, both, WORKSPACES)?.lines, ['Workspace of the default lakehouse and the environment.']);
  });

  test('not in the cache, the wrong type, or another workspace than the header’s', () => {
    assert.deepStrictEqual(describeHeaderId(LAKEHOUSE, references, []), {
      title: 'Not in the items cache',
      lines: ['The default lakehouse.', `The header gives its workspace as ${DEV}.`, "It may be one you can't access, deleted, or not listed since it was made."],
      notCached: true,
    });
    assert.deepStrictEqual(describeHeaderId(LAKEHOUSE, references, [ws(DEV, 'Sales', [])])?.lines[1], 'The header gives its workspace as "Sales".');
    assert.deepStrictEqual(describeHeaderId(DEV, references, [])?.notCached, true);
    const moved = [ws(DEV, 'Sales', []), ws(SHARED, 'Shared Data', [item(LAKEHOUSE, 'WithoutSchema', 'Warehouse', SHARED)])];
    assert.deepStrictEqual(describeHeaderId(LAKEHOUSE, references, moved)?.lines, [
      'The default lakehouse, in workspace "Shared Data".',
      'Not a Lakehouse: the items cache has a Warehouse with this ID.',
      'The header gives another workspace: "Sales".',
    ]);
  });

  test('names are shown as they are, not as Markdown', () => {
    assert.strictEqual(escapeMarkdown('Sales [dev] *raw* $(x) a_b'), 'Sales \\[dev\\] \\*raw\\* \\$\\(x\\) a\\_b');
  });

  test('IDs the header doesn’t have get no hover', () => {
    assert.strictEqual(describeHeaderId(UNKNOWN, references, WORKSPACES), undefined);
  });
});

// The fixtures' items: Dev (IDS.workspace) has the lakehouse and the warehouse.
const FIXTURE_WORKSPACES = [
  ws(IDS.workspace, 'Sales', [item(IDS.lakehouse, 'DestLakehouse', 'Lakehouse', IDS.workspace), item(IDS.warehouse, 'DestWarehouse', 'Warehouse', IDS.workspace)]),
];
const PORTAL_PQ = DATAFLOW_PORTAL_DESTINATIONS.parts['mashup.pq'];
/** What the hover says at the `occurrence`th `text` in `pq`. */
const mashupAt = (pq: string, text: string, workspaces: CachedWorkspace[] = FIXTURE_WORKSPACES, occurrence = 0) => {
  let offset = -1;
  for (let i = 0; i <= occurrence; i++) {
    offset = pq.indexOf(text, offset + 1);
  }
  return describeMashupId(pq, offset + 3, workspaces);
};

suite('Hover over IDs in a dataflow\'s mashup.pq', () => {
  test('a destination\'s item: its name, type and workspace, and what uses it; the hover covers the ID', () => {
    const found = mashupAt(PORTAL_PQ, IDS.lakehouse);
    assert.deepStrictEqual(found?.info, {
      title: 'DestLakehouse',
      kind: 'Lakehouse',
      lines: ['The lakehouse of data destination "Orders_DataDestination", in workspace "Sales".'],
      notCached: false,
      listedAt: AT,
    });
    assert.strictEqual(PORTAL_PQ.slice(found!.start, found!.end), IDS.lakehouse);
    assert.deepStrictEqual(mashupAt(PORTAL_PQ, IDS.warehouse)?.info.lines, ['The warehouse of data destination "Regions_DataDestination", in workspace "Sales".']);
  });

  test('a source\'s item, and a workspace: the items navigated to through it', () => {
    const pq = DATAFLOW_API_REFERENCES.parts['mashup.pq'];
    assert.deepStrictEqual(mashupAt(pq, IDS.lakehouse)?.info.lines, ['The lakehouse read by query "Sales", in workspace "Sales".']);
    assert.deepStrictEqual(mashupAt(PORTAL_PQ, IDS.workspace)?.info, {
      title: 'Sales',
      kind: 'workspace',
      lines: ['Workspace of the lakehouse of data destination "Orders_DataDestination".'],
      notCached: false,
      listedAt: AT,
    });
  });

  test('not in the cache, or the wrong type: says so; other text and the current workspace\'s "." get no hover', () => {
    assert.deepStrictEqual(mashupAt(PORTAL_PQ, IDS.lakehouse, [])?.info, {
      title: 'Not in the items cache',
      lines: ['The lakehouse of data destination "Orders_DataDestination".', `mashup.pq gives its workspace as ${IDS.workspace}.`, "It may be one you can't access, deleted, or not listed since it was made."],
      notCached: true,
    });
    const wrong = [ws(IDS.workspace, 'Sales', [item(IDS.lakehouse, 'DestLakehouse', 'Warehouse', IDS.workspace)])];
    assert.deepStrictEqual(mashupAt(PORTAL_PQ, IDS.lakehouse, wrong)?.info.lines.slice(1), ['Not a Lakehouse: the items cache has a Warehouse with this ID.']);
    assert.strictEqual(describeMashupId(PORTAL_PQ, PORTAL_PQ.indexOf('lakehouseName'), FIXTURE_WORKSPACES), undefined);
    assert.strictEqual(describeMashupId(PORTAL_PQ, PORTAL_PQ.indexOf('"."') + 1, FIXTURE_WORKSPACES), undefined);
  });
});

/** Fabric for the items cache: counts listings, so the test can see the hover sends none. */
class CountingFabric implements ListsWorkspaceItems {
  calls = 0;
  async listWorkspaces(): Promise<Workspace[]> {
    this.calls++;
    return [{ id: DEV, displayName: 'Sales', type: 'Workspace' }];
  }
  async listItems(): Promise<Item[]> {
    this.calls++;
    return [item(LAKEHOUSE, 'WithoutSchema', 'Lakehouse', DEV)];
  }
  async listFolders(): Promise<[]> {
    this.calls++;
    return [];
  }
  async getWorkspace(workspaceId: string): Promise<JsonRecord> {
    this.calls++;
    return { id: workspaceId, displayName: 'Sales', type: 'Workspace' };
  }
}

suite('Hover over header IDs in the editor', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let hover: vscode.Disposable;
  let workspaces: CachedWorkspace[];

  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
  };
  /** The hover text at the first `id` in the file, from this provider only (others may answer too). */
  const hoverAt = async (uri: vscode.Uri, id: string, occurrence = 0): Promise<string | undefined> => {
    const document = await vscode.workspace.openTextDocument(uri);
    let offset = -1;
    for (let i = 0; i <= occurrence; i++) {
      offset = document.getText().indexOf(id, offset + 1);
    }
    assert.ok(offset >= 0, `${id} is in the file`);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', uri, document.positionAt(offset + 3));
    const texts = hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value))).filter((t) => t.includes('Refresh Items Cache'));
    // As shown: escaped characters unescaped.
    return texts.length ? texts.join('\n').replace(/\\(.)/g, '$1') : undefined;
  };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-hover-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-hover-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    workspaces = WORKSPACES;
    hover = registerHeaderHover({ cached: async () => workspaces }, { root: () => root, formatTime: (iso) => `at ${iso}` });
  });
  teardown(() => hover.dispose());

  test('in the .py: the item, its workspace and a refresh link; nothing for IDs the header doesn’t have or files that aren’t notebooks', async () => {
    const py = notebookFiles(root, `Hover${run}`).py;
    await write(py, PY.replace("print(\"This", `print("${UNKNOWN}")\nprint("This`));
    const text = await hoverAt(py, LAKEHOUSE);
    assert.ok(text?.includes('**WithoutSchema**'), text);
    assert.ok(text?.includes('The default lakehouse, in workspace "Sales"'), text);
    assert.ok(text?.includes(`From the items cache, as listed at ${AT}`), text);
    assert.ok(text?.includes('command:fabric-supersat.refreshItemsCache'), text);
    assert.ok((await hoverAt(py, DEV))?.includes('**Sales**'));
    assert.strictEqual(await hoverAt(py, UNKNOWN), undefined, 'an ID the header doesn’t have');

    const other = vscode.Uri.joinPath(root, 'src', 'Notebooks', `Hover${run}`, 'helper.py');
    await write(other, PY);
    assert.strictEqual(await hoverAt(other, LAKEHOUSE), undefined, 'not a notebook file');

    workspaces = [];
    assert.ok((await hoverAt(py, LAKEHOUSE))?.includes('Not in the items cache'));
  });

  test('in a dataflow\'s mashup.pq: its lakehouses, warehouses and workspaces; nothing in other .pq files', async () => {
    workspaces = FIXTURE_WORKSPACES;
    const mashup = mashupOf(dataflowFiles(root, `Hover${run}`));
    await write(mashup, PORTAL_PQ);
    assert.ok((await hoverAt(mashup, IDS.warehouse))?.includes('The warehouse of data destination "Regions_DataDestination", in workspace "Sales"'));
    assert.ok((await hoverAt(mashup, IDS.workspace))?.includes('**Sales**'));
    const other = vscode.Uri.joinPath(root, 'src', 'Dataflows', `Hover${run}`, 'notes', 'mashup.pq');
    await write(other, PORTAL_PQ);
    assert.strictEqual(await hoverAt(other, IDS.warehouse), undefined, 'not the dataflow\'s mashup.pq');
  });

  test('in the .ipynb opened as text: read from its notebook metadata', async () => {
    const name = `Hover${run}`;
    const ipynb = notebookFiles(root, name).localIpynb;
    const metadata = { dependencies: { lakehouse: { default_lakehouse: LAKEHOUSE, default_lakehouse_name: 'WithoutSchema', default_lakehouse_workspace_id: DEV, known_lakehouses: [{ id: LAKEHOUSE }, { id: REFERENCE }] } } };
    await write(ipynb, JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata, cells: [] }, undefined, 2));
    assert.ok((await hoverAt(ipynb, REFERENCE))?.includes('Another lakehouse, in workspace "Shared Data"'));
    assert.ok((await hoverAt(ipynb, LAKEHOUSE, 1))?.includes('**WithoutSchema**'), 'any place the ID is in the file');
  });

  test('the items cache is read as it is, never refreshed', async () => {
    const fabric = new CountingFabric();
    const cache = new ItemsCache({ fabric, silent: fabric, root: () => undefined, isTrusted: () => true });
    try {
      assert.deepStrictEqual(await cache.cached(), []);
      assert.strictEqual(fabric.calls, 0);
      await cache.refresh({ force: true });
      const calls = fabric.calls;
      assert.deepStrictEqual((await cache.cached()).map((w) => w.workspace.displayName), ['Sales']);
      assert.strictEqual(fabric.calls, calls);
    } finally {
      cache.dispose();
    }
  });
});
