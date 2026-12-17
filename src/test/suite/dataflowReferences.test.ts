// Lakehouse and warehouse references in a dataflow's M code (src/dataflows/references.ts): found
// in sources and data destinations, and pointed at another workspace's items on upload.
import * as assert from 'assert';
import { DATAFLOW_PARTS } from '../../dataflows/definition';
import { DataflowReferenceMapper, findDataflowReferences } from '../../dataflows/references';
import { compareSent, SENT_DIFFERENT_NOTE, SENT_SAME_NOTE } from '../../items/parts/compare';
import type { ItemFile } from '../../items/parts/definition';
import type { ListItems, NamedItem } from '../../notebooks/references';
import { DATAFLOW_API_REFERENCES, DATAFLOW_PORTAL_DESTINATIONS, IDS } from './fixtures/fabric';

const PQ = DATAFLOW_API_REFERENCES.parts['mashup.pq'];
const DEV = IDS.workspace;
const TEST = 'aaaaaaaa-0000-4000-8000-00000000000a';
const TEST_LAKEHOUSE = 'aaaaaaaa-0000-4000-8000-00000000000b';
const TEST_WAREHOUSE = 'aaaaaaaa-0000-4000-8000-00000000000c';

/** A destination as Microsoft's Data destinations page shows it: a hidden query, and the attribute pointing at it. */
const DESTINATION = `section Section1;
[DataDestinations = {[Definition = [Kind = "Reference", QueryName = "Orders_DataDestination", IsNewTarget = true], Settings = [Kind = "Automatic", TypeSettings = [Kind = "Table"]]]}]
shared Orders = #table({"Id"}, {{1}});
shared Orders_DataDestination = let
  Pattern = Lakehouse.Contents([CreateNavigationProperties = false, EnableFolding = false]),
  Navigation_1 = Pattern{[workspaceId = "${DEV}"]}[Data],
  Navigation_2 = Navigation_1{[lakehouseId = "${IDS.lakehouse}"]}[Data],
  TableNavigation = Navigation_2{[Id = "orders", ItemKind = "Table"]}?[Data]?
in
  TableNavigation;
`;

/** Workspaces' items: Dev has the fixture's lakehouse and warehouse; Test has items of the same names. */
const WORKSPACES: Record<string, { Lakehouse: NamedItem[]; Warehouse: NamedItem[] }> = {
  [DEV]: { Lakehouse: [{ id: IDS.lakehouse, displayName: 'lh_main' }], Warehouse: [{ id: IDS.warehouse, displayName: 'wh_main' }] },
  [TEST]: { Lakehouse: [{ id: TEST_LAKEHOUSE, displayName: 'LH_MAIN' }], Warehouse: [{ id: TEST_WAREHOUSE, displayName: 'wh_main' }] },
};
const list: ListItems = async (workspaceId, type) => (type === 'Lakehouse' || type === 'Warehouse' ? (WORKSPACES[workspaceId]?.[type] ?? []) : []);

suite('Dataflow references', () => {
  test('found in sources and destinations, each with the workspace navigated to before it, in their query', () => {
    assert.deepStrictEqual(
      findDataflowReferences(PQ).map((r) => [r.query, r.type, r.id, r.workspaceId]),
      [
        ['Sales', 'Lakehouse', IDS.lakehouse, DEV],
        ['Warehouse', 'Warehouse', IDS.warehouse, DEV],
      ],
    );
    assert.deepStrictEqual(findDataflowReferences(DESTINATION).map((r) => [r.query, r.type, r.id, r.workspaceId]), [['Orders_DataDestination', 'Lakehouse', IDS.lakehouse, DEV]]);
    const [first] = findDataflowReferences(PQ);
    assert.strictEqual(PQ.slice(first.idSpan.start, first.idSpan.end), IDS.lakehouse);
    assert.strictEqual(PQ.slice(first.workspaceSpan!.start, first.workspaceSpan!.end), DEV);
    // A quoted query name, and a GUID that isn't a navigation key, aren't references.
    assert.deepStrictEqual(findDataflowReferences(`section Section1;\nshared #"My ""Query""" = let Source = "${IDS.lakehouse}" in Source;\n`), []);
  });

  test('two items through one workspace step (written by hand), one with no match in the target: both are pointed or kept as found, with a warning to check the query', async () => {
    const shared = `section Section1;\nshared Both = let\n  Source = Lakehouse.Contents([]),\n  Ws = Source{[workspaceId = "${DEV}"]}[Data],\n  A = Ws{[lakehouseId = "${IDS.lakehouse}"]}[Data],\n  B = Ws{[lakehouseId = "${IDS.warehouse}"]}[Data]\nin\n  A;\n`;
    const result = await new DataflowReferenceMapper(list, TEST).retarget(shared);
    assert.ok(result.pq.includes(`lakehouseId = "${TEST_LAKEHOUSE}"`));
    assert.deepStrictEqual(
      result.kept.filter((line) => line.startsWith('Check')),
      [`Check query "Both": its lakehouse ${IDS.lakehouse} was pointed at the target workspace, but another item through the same workspace step was kept.`],
    );
  });

  test('the portal\'s destinations: those picked by ID are found and pointed at the target\'s items; those picked in the current workspace (by name) are left as they are', async () => {
    const pq = DATAFLOW_PORTAL_DESTINATIONS.parts['mashup.pq'];
    assert.deepStrictEqual(
      findDataflowReferences(pq).map((r) => [r.query, r.type, r.id, r.workspaceId]),
      [
        ['Orders_DataDestination', 'Lakehouse', IDS.lakehouse, DEV],
        ['Regions_DataDestination', 'Warehouse', IDS.warehouse, DEV],
      ],
    );
    const portal: ListItems = async (workspaceId, type) =>
      workspaceId === DEV
        ? [{ id: type === 'Lakehouse' ? IDS.lakehouse : IDS.warehouse, displayName: type === 'Lakehouse' ? 'DestLakehouse' : 'DestWarehouse' }]
        : [{ id: type === 'Lakehouse' ? TEST_LAKEHOUSE : TEST_WAREHOUSE, displayName: type === 'Lakehouse' ? 'DestLakehouse' : 'DestWarehouse' }];
    const result = await new DataflowReferenceMapper(portal, TEST).retarget(pq);
    assert.strictEqual(result.pq, pq.split(IDS.lakehouse).join(TEST_LAKEHOUSE).split(IDS.warehouse).join(TEST_WAREHOUSE).split(DEV).join(TEST));
    assert.ok(result.pq.includes('{[workspaceId = "."]}[Data],\r\n  Navigation_2 = Navigation_1{[lakehouseName = "DestLakehouse"]}'));
    assert.ok(result.pq.includes('{[displayName = "DestWarehouse"]}'));
    assert.deepStrictEqual(result.kept, []);
  });

  test('an upload points each at the target workspace\'s item of the same name (any case), and its workspace at the target; nothing else changes', async () => {
    const mapper = new DataflowReferenceMapper(list, TEST);
    const result = await mapper.retarget(PQ);
    const expected = PQ.split(IDS.lakehouse).join(TEST_LAKEHOUSE).split(IDS.warehouse).join(TEST_WAREHOUSE).split(DEV).join(TEST);
    assert.strictEqual(result.pq, expected);
    assert.deepStrictEqual(result.replaced, [`Lakehouse "LH_MAIN": ${IDS.lakehouse} → ${TEST_LAKEHOUSE}`, `Warehouse "wh_main": ${IDS.warehouse} → ${TEST_WAREHOUSE}`]);
    assert.deepStrictEqual(result.kept, []);
    const destination = await mapper.retarget(DESTINATION);
    assert.strictEqual(destination.pq, DESTINATION.replace(IDS.lakehouse, TEST_LAKEHOUSE).replace(DEV, TEST));
    // Back to Dev: its own items, already there.
    assert.strictEqual((await new DataflowReferenceMapper(list, DEV).retarget(PQ)).pq, PQ);
  });

  test('"keep" leaves that kind as it is; an item the target lacks, or whose name is unknown, is kept and warned about', async () => {
    const kept = await new DataflowReferenceMapper(list, TEST, { upload: { lakehouses: 'keep', warehouses: 'replace' } }).retarget(PQ);
    const [lakehouse] = findDataflowReferences(kept.pq);
    assert.deepStrictEqual([lakehouse.id, lakehouse.workspaceId], [IDS.lakehouse, DEV], 'the lakehouse and its workspace kept');
    assert.ok(kept.pq.includes(TEST_WAREHOUSE));

    const noWarehouse: ListItems = async (workspaceId, type) => (workspaceId === TEST && type === 'Warehouse' ? [] : list(workspaceId, type));
    const mapper = new DataflowReferenceMapper(noWarehouse, TEST);
    const missing = await mapper.retarget(PQ);
    assert.ok(missing.pq.includes(IDS.warehouse), 'kept');
    assert.match(missing.kept[0], /Kept warehouse "wh_main" \(in workspace .*\): the target workspace has no warehouse with that name\./);
    assert.deepStrictEqual(mapper.kept, missing.kept, 'collected for the warning after the upload');
    assert.strictEqual((await mapper.preview(PQ)).kept.length, 1);
    assert.strictEqual(mapper.kept.length, 1, 'preview adds nothing');

    // A workspace that can't be listed: the name comes from the items cache.
    const unlisted: ListItems = async (workspaceId, type) => (workspaceId === DEV ? Promise.reject(new Error('no access')) : list(workspaceId, type));
    const named = new DataflowReferenceMapper(unlisted, TEST, undefined, { names: async () => new Map([[IDS.lakehouse, 'lh_main']]) });
    const result = await named.retarget(PQ);
    assert.ok(result.pq.includes(TEST_LAKEHOUSE));
    assert.match(result.kept[0] ?? '', /Kept warehouse .*its name is unknown/);
  });

  test('compared by what an upload sends: Same when only the IDs it changes differ; Different when the files are Fabric\'s but it would change them', async () => {
    const mapper = new DataflowReferenceMapper(list, TEST);
    const sent = async (_name: string, files: readonly ItemFile[]) =>
      Promise.all(files.map(async (f) => ({ path: f.path, bytes: new TextEncoder().encode((await mapper.preview(new TextDecoder().decode(f.bytes))).pq) })));
    const file = (pq: string): ItemFile[] => [{ path: 'mashup.pq', bytes: new TextEncoder().encode(pq) }];
    const inTest = (await mapper.preview(PQ)).pq;
    // Fabric (Test) has Test's IDs; the local file has Dev's.
    assert.deepStrictEqual(await compareSent(DATAFLOW_PARTS, 'Sales', 'Different', file(inTest), file(PQ), sent), { status: 'Same', note: SENT_SAME_NOTE });
    // Fabric (Test) still has Dev's IDs, as the local file does: an upload would change them.
    assert.deepStrictEqual(await compareSent(DATAFLOW_PARTS, 'Sales', 'Same', file(PQ), file(PQ), sent), { status: 'Different', note: SENT_DIFFERENT_NOTE });
    // A real difference stays one; without a transform, nothing changes.
    assert.deepStrictEqual(await compareSent(DATAFLOW_PARTS, 'Sales', 'Different', file(inTest.replace('Rows = 5', 'Rows = 6')), file(PQ), sent), { status: 'Different' });
    assert.deepStrictEqual(await compareSent(DATAFLOW_PARTS, 'Sales', 'Different', file(inTest), file(PQ), undefined), { status: 'Different' });
  });
});
