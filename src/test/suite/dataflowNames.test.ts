// A dataflow's lakehouse and warehouse names in its <Name>.yaml, kept in step with the IDs in its
// mashup.pq (src/dataflows/referenceNames.ts, src/features/dataflowNames.ts), and turning its
// destinations by ID into destinations in the current workspace. On Fabric's own exports: the
// API recipes' sources and the portal-made destinations.
import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Item, JsonRecord, Workspace } from '../../fabric/client';
import { applyDataflowRenames, checkDataflowNames, type DataflowNamesServices, useCurrentWorkspace, USE_MASHUP, watchDataflowNames } from '../../features/dataflowNames';
import type { NamesWatcher } from '../../features/namesSync';
import type { FileEvents } from '../../util/fileWatcher';
import { USE_NAMES } from '../../features/namesSync';
import { dataflowFiles, mashupOf, writeDataflowNames } from '../../dataflows/files';
import {
  compareDataflowNames,
  dataflowNameFinder,
  dataflowSlots,
  diffDataflowNames,
  namesFromMashup,
  namesToMashup,
  readDataflowYamlNames,
  slotYamlNames,
  toCurrentWorkspace,
  type DataflowYamlNames,
} from '../../dataflows/referenceNames';
import { DATAFLOW_KIND } from '../../dataflows/transfer';
import { type CachedWorkspace, cachedWorkspace, findItemById } from '../../items/cache';
import { ItemsCache, type ListsWorkspaceItems } from '../../items/itemsCache';
import { nameKey, type NameLookup } from '../../notebooks/referenceNames';
import type { ResolvedWorkspace } from '../../workspace/service';
import { DATAFLOW_API_REFERENCES, DATAFLOW_PORTAL_DESTINATIONS, IDS } from './fixtures/fabric';
import { MemFs } from './memFs';

const PORTAL = DATAFLOW_PORTAL_DESTINATIONS.parts['mashup.pq'];
const SOURCES = DATAFLOW_API_REFERENCES.parts['mashup.pq'];
const DEV = IDS.workspace;
const TEST = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TEST_LAKEHOUSE = 'aaaaaaaa-0000-4000-8000-00000000000b';
const TEST_WAREHOUSE = 'aaaaaaaa-0000-4000-8000-00000000000c';

/** Dev has the fixtures' items (the portal's and the API recipes'); Test has items of the same names. */
const ITEMS: Record<string, Item[]> = {
  [DEV]: [
    { id: IDS.lakehouse, displayName: 'DestLakehouse', type: 'Lakehouse', workspaceId: DEV },
    { id: IDS.warehouse, displayName: 'DestWarehouse', type: 'Warehouse', workspaceId: DEV },
  ],
  [TEST]: [
    { id: TEST_LAKEHOUSE, displayName: 'DestLakehouse', type: 'Lakehouse', workspaceId: TEST },
    { id: TEST_WAREHOUSE, displayName: 'DestWarehouse', type: 'Warehouse', workspaceId: TEST },
  ],
};
const WORKSPACE_NAMES: Record<string, string> = { [DEV]: 'Sales', [TEST]: 'Sales Test' };

const cached = (): CachedWorkspace[] =>
  Object.entries(ITEMS).map(([id, items]) => cachedWorkspace({ id, displayName: WORKSPACE_NAMES[id], type: 'Workspace' }, items, [], '2026-12-17T00:00:00.000Z'));

function lookup(workspaces = cached()): NameLookup {
  return {
    findById: async (id, { type }) => findItemById(workspaces, id, type),
    workspaces: async () => workspaces,
  };
}

const lakehouse = (query: string, workspace = 'Sales') => ({ query, name: 'DestLakehouse', workspace });
const warehouse = (query: string, workspace = 'Sales') => ({ query, name: 'DestWarehouse', workspace });
/** The names the portal-made dataflow's mashup.pq has: its destinations by ID (those by name have none). */
const PORTAL_NAMES: DataflowYamlNames = { lakehouses: [lakehouse('Orders_DataDestination')], warehouses: [warehouse('Regions_DataDestination')] };

/** The `shared <query> = …;` block of `pq`. */
function queryBlock(pq: string, query: string): string {
  const start = pq.indexOf(`shared ${query} =`);
  return pq.slice(start, pq.indexOf('TableNavigation;', start));
}

suite('Dataflow names', () => {
  test('each reference by ID is named, by query; destinations by name (current workspace) have no entry', async () => {
    const slots = dataflowSlots(PORTAL);
    assert.deepStrictEqual(
      [...slots.lakehouses, ...slots.warehouses].map((s) => [s.query, s.reference.type, s.id, s.workspaceId, s.reference.destination]),
      [
        ['Orders_DataDestination', 'Lakehouse', IDS.lakehouse, DEV, true],
        ['Regions_DataDestination', 'Warehouse', IDS.warehouse, DEV, true],
      ],
    );
    assert.deepStrictEqual(slotYamlNames(await namesFromMashup(PORTAL, lookup())), { names: PORTAL_NAMES, unnamed: [] });
    // Sources are named too: the API recipe's lakehouse query and warehouse query.
    const sources = slotYamlNames(await namesFromMashup(SOURCES, lookup()));
    assert.deepStrictEqual(sources.names, { lakehouses: [lakehouse('Sales')], warehouses: [warehouse('Warehouse')] });
  });

  test('compared with the .yaml: the same names agree; another item, a missing entry or an entry with no reference differ', async () => {
    const slots = await namesFromMashup(PORTAL, lookup());
    const find = dataflowNameFinder(cached());
    assert.deepStrictEqual(compareDataflowNames(slots, PORTAL_NAMES, find).differences, []);
    // Case doesn't count, as Fabric compares names.
    assert.deepStrictEqual(compareDataflowNames(slots, { lakehouses: [{ ...lakehouse('orders_datadestination'), name: 'destlakehouse' }], warehouses: PORTAL_NAMES.warehouses }, find).differences, []);
    assert.deepStrictEqual(compareDataflowNames(slots, { lakehouses: [lakehouse('Orders_DataDestination', 'Sales Test')], warehouses: [] }, find).differences, [
      'Query "Orders_DataDestination": mashup.pq has lakehouse "DestLakehouse" (Sales), the names have "DestLakehouse" (Sales Test)',
      'Query "Regions_DataDestination": mashup.pq has warehouse "DestWarehouse" (Sales), the names have none',
    ]);
    assert.deepStrictEqual(compareDataflowNames(slots, { ...PORTAL_NAMES, warehouses: [...PORTAL_NAMES.warehouses, warehouse('Regions')] }, find).differences, [
      'Query "Regions": the names have warehouse "DestWarehouse" (Sales), but mashup.pq has no warehouse by ID there',
    ]);
    // A reference the cache can't name agrees with the name kept for it.
    const unknown = await namesFromMashup(PORTAL, lookup([]));
    assert.deepStrictEqual(compareDataflowNames(unknown, { lakehouses: [lakehouse('Orders_DataDestination', 'Gone')], warehouses: [] }, dataflowNameFinder([])).differences, []);
  });

  test('a changed name points that reference (and its workspace step) at the item of that name; nothing else changes', () => {
    const changes = diffDataflowNames(PORTAL_NAMES, { ...PORTAL_NAMES, warehouses: [warehouse('Regions_DataDestination', 'Sales Test')] })!;
    assert.deepStrictEqual(changes.map((c) => [c.section, c.to.workspace]), [['warehouses', 'Sales Test']]);
    const resolved = new Map([[nameKey(changes[0].to, 'Warehouse'), { id: TEST_WAREHOUSE, name: 'DestWarehouse', workspaceId: TEST }]]);
    const result = namesToMashup(PORTAL, changes, resolved);
    const regions = queryBlock(PORTAL, 'Regions_DataDestination');
    assert.strictEqual(result.pq, PORTAL.replace(regions, regions.replace(IDS.warehouse, TEST_WAREHOUSE).replace(DEV, TEST)));
    assert.deepStrictEqual(result.changes, ['pointed query "Regions_DataDestination" at warehouse "DestWarehouse" (Sales Test)']);
    // An entry for a query with no reference by ID applies nothing.
    const none = namesToMashup(PORTAL, diffDataflowNames(PORTAL_NAMES, { ...PORTAL_NAMES, lakehouses: [...PORTAL_NAMES.lakehouses, lakehouse('Regions')] })!, new Map());
    assert.deepStrictEqual([none.pq === PORTAL, none.problems], [true, ['query "Regions" has no lakehouse by ID in mashup.pq to point at "DestLakehouse" (Sales)']]);
    assert.strictEqual(diffDataflowNames(PORTAL_NAMES, PORTAL_NAMES), undefined);
  });

  test('entries that aren\'t { query, name, workspace }, or a section that isn\'t a list, are problems', () => {
    assert.deepStrictEqual(readDataflowYamlNames({ lakehouses: [{ name: 'A', workspace: 'B' }], warehouses: 'x' }).problems, [
      '"lakehouses" entry 1 should have a query, a name and a workspace, e.g. { query: "Sales", name: "Bronze", workspace: "Sales" }',
      '"warehouses" should be a list',
    ]);
  });

  test('to the current workspace: each destination by ID is written as the portal writes "current workspace"; sources stay', () => {
    const names = new Map([
      [IDS.lakehouse, 'DestLakehouse'],
      [IDS.warehouse, 'DestWarehouse'],
    ]);
    const result = toCurrentWorkspace(PORTAL, DEV, names);
    assert.deepStrictEqual(result.converted, ['query "Orders_DataDestination": lakehouse "DestLakehouse"', 'query "Regions_DataDestination": warehouse "DestWarehouse"']);
    assert.deepStrictEqual(result.skipped, []);
    // Each now reads as the portal's own current-workspace destination of the same item, but for its table.
    for (const [query, table] of [
      ['Orders', 'Orders'],
      ['Regions', 'Regions'],
    ]) {
      const portal = queryBlock(PORTAL, `${query}_CurrentWorkspace_DataDestination`).replace(`${query}_CurrentWorkspace_DataDestination`, `${query}_DataDestination`).replace(`"${table}_CurrentWorkspace"`, `"${table}"`);
      assert.strictEqual(queryBlock(result.pq, `${query}_DataDestination`), portal, query);
    }
    assert.deepStrictEqual(dataflowSlots(result.pq), { lakehouses: [], warehouses: [] });
    // Sources aren't destinations: unchanged.
    assert.strictEqual(toCurrentWorkspace(SOURCES, DEV, names).pq, SOURCES);
  });

  test('to the current workspace: a destination in another workspace, or whose name isn\'t known, stays by ID, saying why', () => {
    const result = toCurrentWorkspace(PORTAL, TEST, new Map([[IDS.lakehouse, 'DestLakehouse']]), (id) => WORKSPACE_NAMES[id]);
    assert.strictEqual(result.pq, PORTAL);
    assert.deepStrictEqual(result.skipped, [
      `query "Orders_DataDestination": lakehouse ID ${IDS.lakehouse}: it's in workspace "Sales", not the dataflow's own`,
      `query "Regions_DataDestination": warehouse ID ${IDS.warehouse}: it's in workspace "Sales", not the dataflow's own`,
    ]);
    const unknown = toCurrentWorkspace(PORTAL, DEV, new Map([[IDS.lakehouse, 'Dest "Lake"']]));
    assert.match(queryBlock(unknown.pq, 'Orders_DataDestination'), /workspaceId = "\."\]\}\[Data\],\r\n {2}Navigation_2 = Navigation_1\{\[lakehouseName = "Dest ""Lake"""\]\}/);
    assert.deepStrictEqual(unknown.skipped, [`query "Regions_DataDestination": warehouse ID ${IDS.warehouse}: ID ${IDS.warehouse} isn't in the items cache, so its name isn't known`]);
    // Written by hand with no workspace step: nothing to write as "." before the name.
    const noStep = `section Section1;\r\n[DataDestinations = {[Definition = [Kind = "Reference", QueryName = "T_DataDestination"]]}]\r\nshared T_DataDestination = let\r\n  Source = Lakehouse.Contents([]),\r\n  Nav = Source{[lakehouseId = "${IDS.lakehouse}"]}[Data]\r\nin\r\n  Nav;\r\n`;
    const none = toCurrentWorkspace(noStep, DEV, new Map([[IDS.lakehouse, 'DestLakehouse']]));
    assert.strictEqual(none.pq, noStep);
    assert.deepStrictEqual(none.skipped, [`query "T_DataDestination": lakehouse ID ${IDS.lakehouse}: its query has no workspace step to write as the current workspace`]);
  });
});

// -- On files: downloads, saves, checks, fixes, renames ------------------------------------

const SCHEME = 'fss-dataflow-names-test';
const encode = (text: string) => new TextEncoder().encode(text);

/** Fabric as the items cache lists it. */
class FakeFabric implements ListsWorkspaceItems {
  readonly items = new Map(Object.entries(ITEMS).map(([id, items]) => [id, [...items]]));
  readonly names = new Map(Object.entries(WORKSPACE_NAMES));
  async listWorkspaces(): Promise<Workspace[]> {
    return [...this.names].map(([id, displayName]) => ({ id, displayName, type: 'Workspace' }));
  }
  async listItems(workspaceId: string): Promise<Item[]> {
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

suite('Dataflow names: files', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let fabric: FakeFabric;
  let services: DataflowNamesServices;
  let watcher: NamesWatcher;
  let shown: Shown[];
  let reported: string[];
  let changed: vscode.EventEmitter<vscode.Uri>;

  const files = (name = 'Orders') => dataflowFiles(root, name);
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const YAML = [
    'lakehouses:',
    '  - query: "Orders_DataDestination"',
    '    name: "DestLakehouse"',
    '    workspace: "Sales"',
    'warehouses:',
    '  - query: "Regions_DataDestination"',
    '    name: "DestWarehouse"',
    '    workspace: "Sales"',
    '',
  ].join('\n');
  /** The portal-made dataflow, with the names its mashup.pq has, written as another tool would. */
  const dataflow = async (yaml = YAML) => {
    await write(mashupOf(files()), PORTAL);
    await write(files().properties, yaml);
  };
  const saveInEditor = async (uri: vscode.Uri, content: string) => {
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), content);
    assert.ok(await vscode.workspace.applyEdit(edit));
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

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider(SCHEME, memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`${SCHEME}:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    fabric = new FakeFabric();
    services = { cache: new ItemsCache({ fabric, silent: fabric, root: () => root, isTrusted: () => true }), ownWorkspaceId: () => DEV };
    shown = [];
    reported = [];
    changed = new vscode.EventEmitter();
    watcher = watchDataflowNames(services, {
      quietSave: () => false,
      onDidLeave: () => ({ dispose: () => undefined }),
      root: () => root,
      notify: (level, message, buttons = [], onChoice) => void shown.push({ level, message, buttons, onChoice }),
      report: async (_title, err) => void reported.push(err instanceof Error ? err.message : String(err)),
      watch: (): FileEvents => ({ onDidChange: changed.event, onDidCreate: changed.event, onDidDelete: new vscode.EventEmitter<vscode.Uri>().event, dispose: () => undefined }),
      watchDelayMs: 1,
    });
  });
  teardown(async () => {
    await watcher.settled();
    watcher.dispose();
    (services.cache as ItemsCache).dispose();
    changed.dispose();
  });

  test('a download writes the names from mashup.pq, as a list per kind, keeping the rest of <Name>.yaml', async () => {
    await write(mashupOf(files()), PORTAL);
    await write(files().properties, 'description: "Loads orders."\n');
    await DATAFLOW_KIND.writeNames!(files(), services.cache, DEV);
    assert.strictEqual(text(files().properties), `description: "Loads orders."\n${YAML}`);
    // Again: nothing to change.
    assert.deepStrictEqual(await writeDataflowNames(files(), PORTAL, services.cache, DEV), { unnamed: [], changed: false });
  });

  test('saving a changed name points mashup.pq at that item, writes the names back, and says what changed', async () => {
    await dataflow();
    await saveInEditor(files().properties, YAML.replace('    workspace: "Sales"\nwarehouses', '    workspace: "Sales Test"\nwarehouses'));
    const regions = queryBlock(PORTAL, 'Orders_DataDestination');
    assert.strictEqual(text(mashupOf(files())), PORTAL.replace(regions, regions.replace(IDS.lakehouse, TEST_LAKEHOUSE).replace(DEV, TEST)));
    assert.deepStrictEqual(reported, []);
    assert.deepStrictEqual(
      shown.map((s) => [s.level, s.message]),
      [['info', 'Dataflow "Orders" from Orders.yaml: pointed query "Orders_DataDestination" at lakehouse "DestLakehouse" (Sales Test). IDs from the items cache. Upload it to apply it in Fabric.']],
    );
  });

  test('a name that can\'t be found changes nothing, saying why', async () => {
    await dataflow();
    await saveInEditor(files().properties, YAML.replace('name: "DestWarehouse"', 'name: "Nowhere"'));
    assert.strictEqual(text(mashupOf(files())), PORTAL);
    assert.strictEqual(reported.length, 1);
    assert.match(reported[0], /^The names in Orders\.yaml weren't applied, so dataflow "Orders" is unchanged: warehouse "Nowhere" in workspace "Sales": not in that workspace/);
  });

  test('a change on disk that leaves the names wrong is warned about; Use mashup.pq writes them from it, Use Names sets it from them', async () => {
    await dataflow(YAML.replace('    workspace: "Sales"\nwarehouses', '    workspace: "Sales Test"\nwarehouses'));
    changed.fire(files().properties);
    await watcher.settled();
    const [warning] = shown.filter((s) => s.level === 'warning');
    assert.deepStrictEqual(warning.buttons, [USE_MASHUP, USE_NAMES]);
    assert.match(warning.message, /^Dataflow "Orders" changed on disk: the names in Orders\.yaml don't match its mashup\.pq: Query "Orders_DataDestination": mashup\.pq has lakehouse "DestLakehouse" \(Sales\), the names have "DestLakehouse" \(Sales Test\)\.$/);
    await warning.onChoice!(USE_NAMES);
    assert.ok(text(mashupOf(files()))?.includes(`lakehouseId = "${TEST_LAKEHOUSE}"`));
    assert.strictEqual(await checkDataflowNames(files(), services), undefined);

    await write(mashupOf(files()), PORTAL);
    changed.fire(mashupOf(files()));
    await watcher.settled();
    await shown.filter((s) => s.level === 'warning').at(-1)!.onChoice!(USE_MASHUP);
    assert.strictEqual(text(files().properties), YAML);
  });

  test('a rename in Fabric updates the entries that named the item', async () => {
    await dataflow();
    const before = await services.cache.workspaces();
    const after = before.map((w) => ({ ...w, items: w.items.map((i) => (i.id === IDS.warehouse ? { ...i, displayName: 'Reporting' } : i)) }));
    const messages: string[] = [];
    await applyDataflowRenames(root, { items: [{ id: IDS.warehouse, type: 'Warehouse', workspaceId: DEV, from: 'DestWarehouse', to: 'Reporting' }], workspaces: [], before, after }, (_level, message) => void messages.push(message));
    assert.strictEqual(text(files().properties), YAML.replace('name: "DestWarehouse"', 'name: "Reporting"'));
    assert.strictEqual(text(mashupOf(files())), PORTAL);
    assert.deepStrictEqual(messages, ['Renamed in Fabric: "DestWarehouse" (Sales) is now "Reporting" (Sales). Updated Orders.yaml.']);
  });

  test('Use Current Workspace writes its destinations by name, and their names leave <Name>.yaml', async () => {
    await dataflow(`description: "Loads orders."\n${YAML}`);
    const workspace = { id: DEV, name: 'Sales' } as ResolvedWorkspace;
    const result = await useCurrentWorkspace(files(), workspace, services);
    assert.deepStrictEqual(result.converted.length, 2);
    assert.deepStrictEqual(dataflowSlots(text(mashupOf(files())) ?? ''), { lakehouses: [], warehouses: [] });
    assert.strictEqual(text(files().properties), 'description: "Loads orders."\n');
    // Again: nothing left by ID.
    assert.deepStrictEqual(await useCurrentWorkspace(files(), workspace, services), { name: 'Orders', converted: [], skipped: [] });
  });
});
