// Dataflow staging sets for "Delete Old Dataflow Staging Items" (src/dataflows/staging.ts):
// telling staging items by name, grouping them into sets, protecting the newest, the table check,
// the texts the picker and the confirmation show, and the command itself with a fake Fabric. Names and table names as Fabric made them
// in issue #21's spikes (2026-12-17).
import * as assert from 'assert';
import * as vscode from 'vscode';
import { FabricClient } from '../../fabric/client';
import { deleteOldStagingItems } from '../../features/dataflowStaging';
import type { WorkspaceService } from '../../workspace/service';
import { collectWorkspaceMetadata, renderMetadataMarkdown } from '../../workspace/metadata';
import {
  deletableItems,
  deleteConfirmationDetail,
  describeRelations,
  describeTables,
  isStagingName,
  isStagingTableName,
  NEWEST_WINDOW_MS,
  SET_SPREAD_MS,
  splitStagingSets,
  stagingSetParts,
  stagingSets,
  stagingSetTime,
  hasDataflows,
  stagingReport,
  stagingTime,
  type StagingItem,
  type StagingSetInfo,
} from '../../dataflows/staging';

const set = (stamp: string, which: ('Lakehouse' | 'SQLEndpoint' | 'Warehouse')[] = ['Lakehouse', 'SQLEndpoint', 'Warehouse']): StagingItem[] =>
  which.map((type) => ({
    id: `${type}-${stamp}`,
    type,
    displayName: `Staging${type === 'Warehouse' ? 'Warehouse' : 'Lakehouse'}ForDataflows_${stamp}`,
  }));

/** A table name a staging refresh wrote (spike, 2026-12-17). */
const STAGING_TABLE = '30438696919648889e04f9ea1224f5b0_f40b424b_002D104e_002D45ae_002Db784_002De86578d27b77';

suite('Dataflow staging sets', () => {
  test('staging names: both kinds, with a 14-digit timestamp only', () => {
    assert.ok(isStagingName('StagingLakehouseForDataflows_20261217204133'));
    assert.ok(isStagingName('StagingWarehouseForDataflows_20261217204133'));
    assert.ok(!isStagingName('StagingLakehouseForDataflows_2026121720413'));
    assert.ok(!isStagingName('StagingLakehouseForDataflows_20261217204133x'));
    assert.ok(!isStagingName('MyStagingLakehouseForDataflows_20261217204133'));
    assert.ok(!isStagingName('LiveTest_Sales'));
  });

  test('the timestamp is read as UTC, and one that is no real time is refused', () => {
    assert.strictEqual(stagingTime('20261217204133'), Date.UTC(2026, 11, 17, 20, 41, 33));
    assert.strictEqual(stagingTime('20260230120000'), undefined);
    assert.strictEqual(stagingTime('20261217246000'), undefined);
    assert.strictEqual(stagingSetTime({ time: Date.UTC(2026, 11, 17, 21, 55, 43) }), '2026-12-17 21:55:43 UTC');
  });

  test('items are grouped into sets by timestamp, newest first, each lakehouse, endpoint, warehouse', () => {
    const items = [
      ...set('20261217213423').reverse(),
      ...set('20261217213846'),
      { id: 'n1', type: 'Notebook', displayName: 'StagingLakehouseForDataflows_20261217220000' },
      { id: 'l1', type: 'Lakehouse', displayName: 'Sales' },
      { id: 'bad', type: 'Lakehouse', displayName: 'StagingLakehouseForDataflows_20261317000000' },
    ];
    const sets = stagingSets(items);
    assert.deepStrictEqual(sets.map((s) => s.stamp), ['20261217213846', '20261217213423']);
    assert.deepStrictEqual(sets[1].items.map((i) => i.type), ['Lakehouse', 'SQLEndpoint', 'Warehouse']);
    assert.strictEqual(stagingSetParts(sets[1]), 'lakehouse, SQL analytics endpoint, warehouse');
    assert.deepStrictEqual(deletableItems(sets[1]).map((i) => i.type), ['Lakehouse', 'Warehouse']);
  });

  test('with dataflows, the newest set, and sets made within the window of it, are kept; older ones may be deleted', () => {
    // Sets made 2 minutes apart (within the window), and an older set an hour before.
    const sets = stagingSets([...set('20261217120000'), ...set('20261217125800'), ...set('20261217130000')]);
    const { kept, deletable } = splitStagingSets(sets, { dataflows: true });
    assert.deepStrictEqual(kept.map((s) => s.stamp), ['20261217130000', '20261217125800']);
    assert.deepStrictEqual(deletable.map((s) => s.stamp), ['20261217120000']);
    assert.ok(NEWEST_WINDOW_MS > SET_SPREAD_MS);
  });

  test('items named up to a minute apart are one set: a lakehouse and warehouse a second apart (seen live), a burst’s extra warehouse 2 s later', () => {
    const sets = stagingSets([...set('20261218022156', ['Lakehouse', 'SQLEndpoint']), ...set('20261218022157', ['Warehouse']), ...set('20261218022159', ['Warehouse'])]);
    assert.strictEqual(sets.length, 1);
    assert.strictEqual(sets[0].stamp, '20261218022159', 'named by its newest item');
    assert.deepStrictEqual(sets[0].items.map((i) => i.type), ['Lakehouse', 'SQLEndpoint', 'Warehouse', 'Warehouse']);
    assert.strictEqual(stagingSets([...set('20261218022156'), ...set('20261218022257')]).length, 2, 'over a minute apart: two sets');
  });

  test('with dataflows, a single set is the newest: nothing to delete; none at all gives nothing', () => {
    assert.deepStrictEqual(splitStagingSets(stagingSets(set('20261217120000')), { dataflows: true }).deletable, []);
    assert.deepStrictEqual(splitStagingSets([], { dataflows: true }), { kept: [], deletable: [] });
  });

  test('with no dataflows in the workspace, no set is in use: none is kept, the newest included', () => {
    const sets = stagingSets([...set('20261217120000'), ...set('20261217130000')]);
    const { kept, deletable } = splitStagingSets(sets, { dataflows: false });
    assert.deepStrictEqual(kept, []);
    assert.deepStrictEqual(deletable.map((s) => s.stamp), ['20261217130000', '20261217120000']);
    assert.ok(hasDataflows([{ type: 'Lakehouse' }, { type: 'Dataflow' }]));
    assert.ok(!hasDataflows([{ type: 'Lakehouse' }, { type: 'Warehouse' }]));
  });

  test('staging table names are told from others', () => {
    assert.ok(isStagingTableName(STAGING_TABLE));
    assert.ok(isStagingTableName('422403ffa7cf46adbd5659e40d02a925_557dd6e4_002Dcdf6_002D48a3_002D90d2_002D338e7baa8cef'));
    assert.ok(!isStagingTableName('sales'));
    assert.ok(!isStagingTableName('30438696919648889e04f9ea1224f5b0_f40b424b-104e-45ae-b784-e86578d27b77'));
  });
});

suite('Dataflow staging set texts', () => {
  const [oldSet] = stagingSets(set('20261217120000'));
  const [newSet] = stagingSets(set('20261217130000'));
  const info = (more: Partial<StagingSetInfo>): StagingSetInfo => ({ set: oldSet, ...more });

  test('tables: none, staging only, others flagged, or why they could not be listed', () => {
    assert.strictEqual(describeTables(info({ tables: { names: [] } })), 'Tables: none.');
    assert.strictEqual(describeTables(info({ tables: { names: [STAGING_TABLE] } })), 'Tables: 1 table, all named as staging names its tables.');
    assert.strictEqual(
      describeTables(info({ tables: { names: [STAGING_TABLE, 'sales'] } })),
      '⚠ Tables: 2 tables, 1 not named as staging names its tables: "sales".',
    );
    assert.strictEqual(describeTables(info({ tables: { error: 'Forbidden' } })), "Tables: couldn't be listed (Forbidden).");
    assert.strictEqual(describeTables(info({})), 'No lakehouse.');
  });

  test('beta relations: linked dataflows flagged, none, or not available', () => {
    assert.strictEqual(describeRelations(info({ relations: { dataflows: [] } })), 'Item Relations (beta): linked to no dataflow.');
    assert.strictEqual(describeRelations(info({ relations: { dataflows: ['Sales'] } })), '⚠ Item Relations (beta): linked to dataflow "Sales".');
    assert.strictEqual(describeRelations(info({ relations: { error: 'Forbidden' } })), 'Item Relations (beta): not available (Forbidden).');
  });

  test('the confirmation lists each item, warns about data and what was not checked, and names the set kept', () => {
    const detail = deleteConfirmationDetail([info({ tables: { names: ['sales'] }, relations: { dataflows: ['Sales'] } })], [newSet]);
    assert.ok(detail.startsWith('"StagingLakehouseForDataflows_20261217120000" (lakehouse, with its SQL analytics endpoint), "StagingWarehouseForDataflows_20261217120000" (warehouse).'), detail);
    assert.ok(detail.includes('including any data someone put there'), detail);
    assert.ok(detail.includes("their files and the warehouses' contents weren't"), detail);
    assert.ok(detail.includes('⚠ 1 of them has tables not named as staging names its tables'), detail);
    assert.ok(detail.includes('⚠ The beta Item Relations API links 1 of them to a dataflow.'), detail);
    assert.ok(detail.endsWith('Kept: the newest staging set (2026-12-17 13:00:00 UTC).'), detail);
    assert.ok(!/orphan/i.test(detail));
    assert.ok(deleteConfirmationDetail([info({})], []).endsWith('No set is kept: the workspace has no dataflows. Fabric makes a new set for the next one.'));
  });
});

suite('Dataflow staging sets in the workspace report', () => {
  test('stagingReport: newest first, the newest kept (with dataflows), tables counted with others named, from the tables already listed', () => {
    const items = [...set('20261217120000'), ...set('20261217130000', ['Lakehouse', 'SQLEndpoint']), ...set('20261217110000', ['Warehouse']), { id: 'd1', type: 'Dataflow', displayName: 'Sales' }];
    const tables: Record<string, { names: string[] } | { unavailable: string }> = {
      'Lakehouse-20261217130000': { names: [STAGING_TABLE] },
      'Lakehouse-20261217120000': { names: [STAGING_TABLE, 'sales'] },
    };
    assert.deepStrictEqual(
      stagingReport(items, (id) => tables[id]).map((s) => [s.made, s.kept, s.items.map((i) => i.type).join(','), s.tables]),
      [
        ['2026-12-17 13:00:00 UTC', true, 'Lakehouse,SQLEndpoint', { count: 1, other: [] }],
        ['2026-12-17 12:00:00 UTC', false, 'Lakehouse,SQLEndpoint,Warehouse', { count: 2, other: ['sales'] }],
        ['2026-12-17 11:00:00 UTC', false, 'Warehouse', undefined],
      ],
    );
    assert.deepStrictEqual(stagingReport(items.filter((i) => i.type !== 'Dataflow'), (id) => tables[id]).map((s) => s.kept), [false, false, false], 'no dataflows: none kept');
  });

  test('Refresh Workspace Information: the sets in the .json and a Staging items table under Dataflows, sending no requests of its own', async () => {
    const items = [...set('20261217120000'), ...set('20261217130000'), { id: 'd1', type: 'Dataflow', displayName: 'Sales' }].map((i) => ({ ...i, workspaceId: 'ws' }));
    const requests: string[] = [];
    const routes: Record<string, unknown> = {
      'GET /v1/workspaces/ws': { id: 'ws', displayName: 'Sales' },
      'GET /v1/workspaces/ws/items': { value: items },
      'GET /v1/workspaces/ws/folders': { value: [] },
      'GET /v1/workspaces/ws/lakehouses/Lakehouse-20261217120000': { properties: {} },
      'GET /v1/workspaces/ws/lakehouses/Lakehouse-20261217120000/tables': { data: [{ name: STAGING_TABLE }, { name: 'sales' }] },
      'GET /v1/workspaces/ws/lakehouses/Lakehouse-20261217130000': { properties: {} },
      'GET /v1/workspaces/ws/lakehouses/Lakehouse-20261217130000/tables': { data: [] },
      'GET /v1/workspaces/ws/warehouses': { value: [] },
    };
    const client = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
        requests.push(key);
        const body = routes[key];
        return body === undefined ? new Response(JSON.stringify({ message: `No route ${key}` }), { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
    const { metadata: m } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, { notebookDetails: false, memberRoles: false, concurrency: 2 });
    assert.deepStrictEqual(m.dataflowStaging?.map((s) => [s.made, s.kept]), [['2026-12-17 13:00:00 UTC', true], ['2026-12-17 12:00:00 UTC', false]]);
    assert.ok(!requests.some((r) => r.includes('relations')), 'the beta API is not asked');
    const md = renderMetadataMarkdown(m);
    assert.match(md, /### Staging items\n\nThe staging lakehouses and warehouses Fabric made/);
    assert.match(md, /\| 2026-12-17 13:00:00 UTC \| StagingLakehouseForDataflows\\_20261217130000 \\\(Lakehouse\\\), .* \| 0 \| Newest: kept \|/);
    assert.match(md, /\| 2026-12-17 12:00:00 UTC \| .* \| 2 \\\(⚠ not named as staging names its tables: sales\\\) \| Old \|/);
    assert.match(md, /1 old set\. "Delete Old Dataflow Staging Items" lists the old sets, with what is known about each, and deletes those you pick\./);
    assert.ok(md.indexOf('### Staging items') > md.indexOf('## Dataflows') && md.indexOf('### Staging items') < md.indexOf('## All items'));
  });
});

suite('Delete Old Dataflow Staging Items (the command, with a fake Fabric)', () => {
  type Win = { -readonly [K in keyof typeof vscode.window]: (typeof vscode.window)[K] };
  const window = vscode.window as Win;
  const workspace = { resolve: async () => ({ id: 'ws', name: 'Sales' }) } as unknown as WorkspaceService;
  const OLD = '20261217120000';
  const NEWEST = '20261217130000';
  const listed = (stamps: string[], dataflow = true) => ({
    value: [...stamps.flatMap((s) => set(s)), ...(dataflow ? [{ id: 'd1', type: 'Dataflow', displayName: 'Sales Load' }] : [])].map((i) => ({ ...i, workspaceId: 'ws' })),
  });

  /** Runs the command against `listings` (the item list's answers, in turn), picking every pickable set and confirming. */
  async function runCommand(listings: unknown[], failDelete: string[] = []) {
    const requests: string[] = [];
    const shown: string[] = [];
    const picker: { items: vscode.QuickPickItem[]; selectedAtShow: number; placeholder?: string } = { items: [], selectedAtShow: -1 };
    let listing = 0;
    const client = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const key = `${init?.method ?? 'GET'} ${url.pathname}`;
        requests.push(key);
        const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
        if (key === 'GET /v1/workspaces/ws/items') {
          return ok(listings[Math.min(listing++, listings.length - 1)]);
        }
        if (key.endsWith('/tables')) {
          return ok({ data: [{ name: STAGING_TABLE }] });
        }
        if (key.endsWith('/relations/upstream')) {
          assert.strictEqual(url.searchParams.get('beta'), 'true');
          const itemId = url.pathname.split('/')[5];
          return ok({
            items: [{ id: 'd1', type: 'Dataflow', displayName: 'Sales Load', workspaceId: 'ws' }],
            relations: [{ itemId, dependentOnItemId: 'd1', relationType: 'HiddenInWorkspace' }],
          });
        }
        if (init?.method === 'DELETE') {
          const id = url.pathname.split('/').pop()!;
          return failDelete.includes(id) ? new Response(JSON.stringify({ errorCode: 'Forbidden', message: 'Not allowed' }), { status: 403 }) : new Response(null, { status: 200 });
        }
        return new Response(JSON.stringify({ message: `No route ${key}` }), { status: 404 });
      }) as typeof fetch,
    });
    const original = { createQuickPick: window.createQuickPick, showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showInputBox: window.showInputBox };
    window.createQuickPick = (() => {
      const accept: (() => void)[] = [];
      const hide: (() => void)[] = [];
      const qp = {
        items: [] as vscode.QuickPickItem[],
        selectedItems: [] as vscode.QuickPickItem[],
        onDidAccept: (f: () => void) => accept.push(f),
        onDidHide: (f: () => void) => hide.push(f),
        show: () =>
          setTimeout(() => {
            picker.items = qp.items;
            picker.selectedAtShow = qp.selectedItems.length;
            picker.placeholder = (qp as { placeholder?: string }).placeholder;
            qp.selectedItems = qp.items.filter((i) => i.kind !== vscode.QuickPickItemKind.Separator);
            accept.forEach((f) => f());
          }, 0),
        hide: () => hide.forEach((f) => f()),
        dispose: () => undefined,
      };
      return qp;
    }) as unknown as typeof window.createQuickPick;
    window.showWarningMessage = (async (message: string, ...rest: unknown[]) => {
      const options = typeof rest[0] === 'object' ? (rest[0] as vscode.MessageOptions) : undefined;
      shown.push(`${message}${options?.detail ? ` | ${options.detail}` : ''}`);
      return options?.modal ? rest.find((r) => typeof r === 'string' && r.startsWith('Delete ')) : undefined;
    }) as typeof window.showWarningMessage;
    window.showInformationMessage = (async (message: string) => (shown.push(message), undefined)) as typeof window.showInformationMessage;
    window.showInputBox = (async (options: vscode.InputBoxOptions) => (shown.push(`input: ${options.prompt}`), options.placeHolder)) as typeof window.showInputBox;
    try {
      const result = await deleteOldStagingItems(client, workspace);
      return { result, requests, shown, picker };
    } finally {
      Object.assign(window, original);
    }
  }

  test('only the old set can be picked, none ticked; the beta links are shown; its lakehouse and warehouse are deleted, not the endpoint; the newest stays', async () => {
    const { result, requests, shown, picker } = await runCommand([listed([OLD, NEWEST])]);
    const pickable = picker.items.filter((i) => i.kind !== vscode.QuickPickItemKind.Separator);
    assert.deepStrictEqual(pickable.map((i) => i.label), ['Staging set of 2026-12-17 12:00:00 UTC']);
    assert.strictEqual(picker.items[0].label, 'Newest, kept: 2026-12-17 13:00:00 UTC (lakehouse, SQL analytics endpoint, warehouse)');
    assert.strictEqual(picker.selectedAtShow, 0, 'nothing ticked');
    assert.match(picker.placeholder ?? '', /The newest set is kept\.$/);
    assert.match(pickable[0].detail ?? '', /Tables: 1 table, all named as staging names its tables\. ⚠ Item Relations \(beta\): linked to dataflow "Sales Load"\./);
    assert.match(shown[0], /^Delete 1 old staging set in Sales\? \| "StagingLakehouseForDataflows_20261217120000" \(lakehouse, with its SQL analytics endpoint\), "StagingWarehouseForDataflows_20261217120000" \(warehouse\)\./);
    assert.match(shown[0], /⚠ The beta Item Relations API links 1 of them to a dataflow\./);
    assert.strictEqual(shown[1], 'input: Type the workspace name, Sales, to delete its 1 old staging set.');
    assert.deepStrictEqual(requests.filter((r) => r.startsWith('DELETE')), [`DELETE /v1/workspaces/ws/items/Lakehouse-${OLD}`, `DELETE /v1/workspaces/ws/items/Warehouse-${OLD}`]);
    assert.strictEqual(requests.filter((r) => r === 'GET /v1/workspaces/ws/items').length, 2, 'listed again before deleting');
    assert.deepStrictEqual(result, { deleted: [`StagingLakehouseForDataflows_${OLD}`, `StagingWarehouseForDataflows_${OLD}`], failed: [], kept: [] });
  });

  test('listed again before deleting: a picked set that has become the newest (the newer one gone) is kept, and said so', async () => {
    const { result, requests, shown } = await runCommand([listed([OLD, NEWEST]), listed([OLD])]);
    assert.deepStrictEqual(requests.filter((r) => r.startsWith('DELETE')), []);
    assert.deepStrictEqual(result?.kept, ['2026-12-17 12:00:00 UTC']);
    assert.ok(shown.some((m) => m === 'Not deleted: the staging set of 2026-12-17 12:00:00 UTC. Sales changed while you chose, and it is now the newest, kept while it has dataflows.'), shown.join('\n'));
  });

  test('no dataflows: every set can be picked; one delete failing doesn’t stop the rest, and is said', async () => {
    const { result, shown, picker } = await runCommand([listed([OLD, NEWEST], false)], [`Warehouse-${NEWEST}`]);
    assert.deepStrictEqual(picker.items.filter((i) => i.kind !== vscode.QuickPickItemKind.Separator).length, 2);
    assert.match(picker.placeholder ?? '', /None is kept: the workspace has no dataflows\.$/);
    assert.deepStrictEqual(result?.failed.map((f) => f.name), [`StagingWarehouseForDataflows_${NEWEST}`]);
    assert.strictEqual(result?.deleted.length, 3);
    assert.ok(shown.some((m) => /^Deleted .*Couldn't delete "StagingWarehouseForDataflows_20261217130000" \(.*\) in Sales\.$/.test(m)), shown.join('\n'));
  });

  test('only the newest set, with dataflows: nothing to delete, nothing asked', async () => {
    const { result, shown, requests } = await runCommand([listed([NEWEST])]);
    assert.strictEqual(result, undefined);
    assert.deepStrictEqual(shown, ['Sales has only its newest dataflow staging set (2026-12-17 13:00:00 UTC), which is kept while it has dataflows: nothing to delete.']);
    assert.ok(!requests.some((r) => r.startsWith('DELETE')));
  });
});
