// Sync Workspace: planning from comparisons, and syncing both ways against a fake Fabric.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { EXTENSION_FULL_ID } from '../../constants';
import { compareForSync, IDS_ONLY_NOTE, runSync } from '../../features/workspaceSync';
import { FabricClient } from '../../fabric/client';
import { notebookFiles, notebookPropertiesText } from '../../notebooks/files';
import { changesDescription } from '../../notebooks/transfer';
import { toBase64 } from '../../util/base64';
import { compareProperties, ONLY_LOCAL, SAME_IDS_NOTE, UPLOAD_CHANGES_IDS_NOTE } from '../../workspace/metadata';
import { readNotebookCache } from '../../workspace/notebookCache';
import { readSyncState, recordSync } from '../../workspace/state';
import { type ItemComparison, orderSyncSteps, type PlannedSyncChange, planSync, type SyncAction } from '../../workspace/sync';
import { MemFs } from './memFs';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { parseFabricPy } from '../../notebooks/format';
import { ReferenceMapper } from '../../notebooks/references';

const py = (code: string) => `# Fabric notebook source

# METADATA ********************

# META {
# META   "kernel_info": {
# META     "name": "synapse_pyspark"
# META   },
# META   "dependencies": {}
# META }

# CELL ********************

${code}

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "synapse_pyspark"
# META }
`;
const SAME = py('print("same")');
const OLD = py('print("old")');
const NEW = py('print("new")');

const encode = (text: string) => new TextEncoder().encode(text);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface FakeNotebook {
  id: string;
  displayName: string;
  description?: string;
  folderId?: string;
  path?: string;
  text: string;
}

/** A FabricClient answering by URL (requests run at once, so not in a fixed order), recording "METHOD path". */
function fakeFabric(notebooks: FakeNotebook[], folders: { id: string; displayName: string }[] = []) {
  const calls: string[] = [];
  const client = new FabricClient({
    getToken: async () => 'tok',
    delay: async () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(input).replace('https://api.fabric.microsoft.com/v1', '');
      calls.push(`${method} ${path}`);
      const definition = path.match(/^\/workspaces\/w1\/notebooks\/([^/]+)\/getDefinition$/);
      if (method === 'GET' && path === '/workspaces/w1/notebooks') {
        return json({
          value: notebooks.map(({ id, displayName, description, folderId }) => ({ id, displayName, description, folderId, type: 'Notebook', workspaceId: 'w1' })),
        });
      }
      if (method === 'GET' && path === '/workspaces/w1/folders') {
        return json({ value: folders });
      }
      if (method === 'POST' && definition) {
        const n = notebooks.find((x) => x.id === definition[1])!;
        return json({ definition: { parts: [{ path: n.path ?? 'notebook-content.py', payload: toBase64(encode(n.text)), payloadType: 'InlineBase64' }] } });
      }
      if (method === 'POST' && path === '/workspaces/w1/notebooks') {
        return json({ id: 'created', displayName: JSON.parse(String(init?.body)).displayName }, 201);
      }
      if (method === 'PATCH') {
        return json({});
      }
      if ((method === 'POST' && /\/(updateDefinition|move)$/.test(path)) || method === 'DELETE') {
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    }) as typeof fetch,
  });
  return { client, calls };
}

suite('Sync Workspace: planning', () => {
  const comparisons: ItemComparison[] = [
    { name: 'Changed', status: 'Different' },
    { name: 'Same', status: 'Same' },
    { name: 'Moved', status: 'Same', properties: [{ property: 'folder', local: 'Bronze', fabric: '' }] },
    { name: 'Described in Fabric', status: 'Same', properties: [{ property: 'description', local: '', fabric: 'Loads sales' }] },
    { name: 'Fabric Only', status: 'Only in Fabric' },
    { name: 'Local Only', status: ONLY_LOCAL },
    { name: 'Spark SQL', status: 'Not Supported', reason: 'Spark SQL notebooks aren’t supported yet.' },
    { name: 'Broken', status: 'Not Fetched', reason: 'HTTP 500' },
  ];

  test('to the workspace: uploads what differs or is only local, deletes what is only in Fabric', () => {
    const plan = planSync('toWorkspace', comparisons);
    assert.deepStrictEqual(
      plan.changes.map((c) => [c.name, c.action]),
      [
        ['Changed', 'overwrite'],
        ['Local Only', 'create'],
        ['Described in Fabric', 'properties'],
        ['Moved', 'properties'],
        ['Fabric Only', 'delete'],
      ],
    );
    assert.deepStrictEqual(plan.same, ['Same'], 'a description <Name>.yaml doesn\'t set is none, so uploading clears Fabric\'s');
    assert.deepStrictEqual(
      plan.skipped.map((s) => s.name),
      ['Broken', 'Spark SQL'],
      'not supported or not fetched: left alone on both sides',
    );
    assert.match(plan.skipped[1].reason, /^not supported: Spark SQL/);
  });

  test('to src/: downloads what differs or is only in Fabric, deletes what is only local', () => {
    const plan = planSync('toLocal', comparisons);
    assert.deepStrictEqual(
      plan.changes.map((c) => [c.name, c.action]),
      [
        ['Changed', 'overwrite'],
        ['Fabric Only', 'create'],
        ['Described in Fabric', 'properties'],
        ['Moved', 'properties'],
        ['Local Only', 'delete'],
      ],
    );
    assert.deepStrictEqual(plan.same, ['Same']);
  });

  test('runs uploads in dependency order and deletes in reverse: an environment is deleted after the notebooks that use it', () => {
    const change = (name: string, action: SyncAction): PlannedSyncChange => ({ name, status: 'Different', action });
    const steps = (environment: PlannedSyncChange[], notebook: PlannedSyncChange[]) =>
      orderSyncSteps([
        ['environment', environment],
        ['notebook', notebook],
      ]).map((s) => [s.kind, s.changes.map((c) => c.name)]);
    assert.deepStrictEqual(
      steps([change('New Env', 'create'), change('Old Env', 'delete')], [change('Uses New', 'overwrite'), change('Used Old', 'delete')]),
      [
        ['environment', ['New Env']],
        ['notebook', ['Uses New', 'Used Old']],
        ['environment', ['Old Env']],
      ],
    );
    assert.deepStrictEqual(steps([change('Old Env', 'delete')], []), [['environment', ['Old Env']]], 'no notebook changes: one step');
    assert.deepStrictEqual(
      steps([change('Env', 'properties')], [change('Gone', 'delete')]),
      [
        ['environment', ['Env']],
        ['notebook', ['Gone']],
      ],
    );
    assert.deepStrictEqual(steps([], []), []);
  });
});

suite('Sync Workspace: against Fabric', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const workspace = { id: 'w1', name: 'Sales' };
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const SQL_FABRIC = '-- Fabric notebook source\n\n-- CELL ********************\n\nSELECT 1\n';
  const SQL_LOCAL = SQL_FABRIC.replace('SELECT 1', 'SELECT 2');
  const remote = (): FakeNotebook[] => [
    { id: 'n-same', displayName: 'Same', text: SAME },
    { id: 'n-changed', displayName: 'Changed', text: NEW },
    { id: 'n-fabric', displayName: 'Fabric Only', text: SAME },
    // Kept for source control only: synced as its file.
    { id: 'n-sql', displayName: 'Spark SQL', path: 'notebook-content.sql', text: SQL_FABRIC },
    // Not supported: a T-SQL notebook in a .py.
    { id: 'n-tsql', displayName: 'TSQL Py', text: '# Fabric notebook source\n\n# METADATA ********************\n\n# META {\n# META   "kernel_info": { "name": "sqldatawarehouse" }\n# META }\n' },
  ];

  suiteSetup(async () => {
    registration = vscode.workspace.registerFileSystemProvider('fss-sync-test', memFs);
    await vscode.extensions.getExtension(EXTENSION_FULL_ID)?.activate();
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-sync-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    await write(notebookFiles(root, 'Same').py, SAME);
    await write(notebookFiles(root, 'Changed').py, OLD);
    await write(notebookFiles(root, 'Local Only').py, SAME);
    await write(notebookFiles(root, 'Spark SQL').sources.sql, SQL_LOCAL);
  });

  test('compares as Compare All does, caches what it fetched, and records notebooks found the same', async () => {
    const { client } = fakeFabric(remote());
    const { plan, cancelled } = await compareForSync(client, root, workspace, 'toWorkspace');
    assert.strictEqual(cancelled, false);
    assert.deepStrictEqual(
      plan.changes.map((c) => [c.name, c.status, c.action]),
      [
        ['Changed', 'Different', 'overwrite'],
        ['Spark SQL', 'Different', 'overwrite'],
        ['Local Only', ONLY_LOCAL, 'create'],
        ['Fabric Only', 'Only in Fabric', 'delete'],
      ],
    );
    assert.deepStrictEqual(plan.same, ['Same']);
    assert.deepStrictEqual(plan.skipped.map((s) => s.name), ['TSQL Py']);
    const cache = await readNotebookCache(root, 'Sales');
    assert.deepStrictEqual(cache?.notebooks.map((n) => n.name), ['Changed', 'Fabric Only', 'Same', 'Spark SQL', 'TSQL Py']);
    assert.deepStrictEqual(Object.keys((await readSyncState(root, 'Sales')).notebooks), ['Same']);
  });

  test('cancelled while fetching: nothing is planned', async () => {
    const { client } = fakeFabric(remote());
    const result = await compareForSync(client, root, workspace, 'toWorkspace', { isCancelled: () => true });
    assert.strictEqual(result.cancelled, true);
    assert.deepStrictEqual(result.plan.changes, []);
  });

  test('to the workspace: overwrites, creates and deletes in Fabric; local files unchanged', async () => {
    const { client, calls } = fakeFabric(remote());
    const { plan, sources } = await compareForSync(client, root, workspace, 'toWorkspace');
    calls.length = 0;
    const result = await runSync(client, root, workspace, 'toWorkspace', plan.changes, sources);
    assert.deepStrictEqual(result.failed, []);
    assert.deepStrictEqual(result.actions, { Changed: 'overwrite', 'Spark SQL': 'overwrite', 'Local Only': 'create', 'Fabric Only': 'delete' });
    assert.ok(calls.includes('POST /workspaces/w1/notebooks/n-changed/updateDefinition'), calls.join('\n'));
    assert.ok(calls.includes('POST /workspaces/w1/notebooks/n-sql/updateDefinition'), 'uploads the source-only notebook');
    assert.ok(calls.includes('POST /workspaces/w1/notebooks'), 'creates the local-only notebook');
    assert.ok(calls.includes('DELETE /workspaces/w1/notebooks/n-fabric'));
    assert.ok(!calls.some((c) => c.includes('n-same') || c.includes('n-tsql')), 'the same and unsupported notebooks are left alone');
    assert.strictEqual(text(notebookFiles(root, 'Spark SQL').sources.sql), SQL_LOCAL);
    assert.strictEqual(text(notebookFiles(root, 'Changed').py), OLD);
    assert.ok(text(notebookFiles(root, 'Local Only').py));
  });

  test('to the workspace: changed lakehouse IDs are uploaded, and written locally only with writeReferences', async () => {
    const changed = notebookFiles(root, 'Changed');
    await write(changed.py, FABRIC_CICD_EXAMPLE_PY);
    const defaultLakehouse = (text: string) =>
      (parseFabricPy(text).meta!.dependencies as { lakehouse: { default_lakehouse: string } }).lakehouse.default_lakehouse;
    const mapper = () => new ReferenceMapper(async () => [{ id: 'lh-w1', displayName: 'WithoutSchema' }], 'w1');
    for (const writeReferences of [undefined, true]) {
      const { client } = fakeFabric(remote());
      const { plan, sources } = await compareForSync(client, root, workspace, 'toWorkspace');
      const change = plan.changes.find((c) => c.name === 'Changed');
      const result = await runSync(client, root, workspace, 'toWorkspace', [change!], sources, { references: mapper(), writeReferences });
      assert.deepStrictEqual(result.failed, []);
      if (writeReferences) {
        assert.strictEqual(defaultLakehouse(text(changed.py)!), 'lh-w1', 'written when asked');
      } else {
        assert.strictEqual(text(changed.py), FABRIC_CICD_EXAMPLE_PY, 'left alone by default');
      }
    }
  });

  test('to src/: replaces, downloads and deletes local files; Fabric unchanged', async () => {
    const { client, calls } = fakeFabric(remote());
    const { plan, sources } = await compareForSync(client, root, workspace, 'toLocal');
    assert.deepStrictEqual(
      plan.changes.map((c) => [c.name, c.action]),
      [
        ['Changed', 'overwrite'],
        ['Spark SQL', 'overwrite'],
        ['Fabric Only', 'create'],
        ['Local Only', 'delete'],
      ],
    );
    calls.length = 0;
    const result = await runSync(client, root, workspace, 'toLocal', plan.changes, sources);
    assert.deepStrictEqual(result.failed, []);
    assert.deepStrictEqual(result.skipped, []);
    assert.deepStrictEqual(result.actions, { Changed: 'overwrite', 'Spark SQL': 'overwrite', 'Fabric Only': 'create', 'Local Only': 'delete' });
    assert.strictEqual(text(notebookFiles(root, 'Changed').py), NEW);
    assert.strictEqual(text(notebookFiles(root, 'Spark SQL').sources.sql), SQL_FABRIC, 'the source-only file is replaced, as Fabric has it');
    assert.strictEqual(text(notebookFiles(root, 'Spark SQL').ipynb), undefined);
    assert.strictEqual(text(notebookFiles(root, 'Fabric Only').py), SAME);
    assert.ok(text(notebookFiles(root, 'Fabric Only').ipynb), 'its .ipynb is generated');
    assert.strictEqual(text(notebookFiles(root, 'Local Only').py), undefined);
    assert.strictEqual(text(notebookFiles(root, 'Same').py), SAME);
    assert.ok(!calls.some((c) => c.startsWith('DELETE') || c.endsWith('updateDefinition')), 'nothing changes in Fabric');
  });

  test('a notebook the same in content, but in another folder than its <Name>.yaml names, is moved', async () => {
    await write(vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Same', 'Same.yaml'), 'folder: "Bronze"\n');
    const { client, calls } = fakeFabric(remote(), [{ id: 'f-bronze', displayName: 'Bronze' }]);
    const { plan, sources } = await compareForSync(client, root, workspace, 'toWorkspace');
    const same = plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual(same && [same.status, same.action], ['Same', 'properties']);
    calls.length = 0;
    await runSync(client, root, workspace, 'toWorkspace', [same!], sources);
    assert.ok(calls.includes('POST /workspaces/w1/items/n-same/move'), calls.join('\n'));
  });
  test('descriptions: <Name>.yaml\'s is uploaded; Fabric\'s is downloaded into <Name>.yaml', async () => {
    const yaml = vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Same', 'Same.yaml');
    await write(yaml, '# Mine\ndescription: "Local words"\n');
    const notebooks = remote().map((n) => (n.id === 'n-same' ? { ...n, description: 'Fabric words' } : n));

    const up = fakeFabric(notebooks);
    const toWorkspace = await compareForSync(up.client, root, workspace, 'toWorkspace');
    const same = toWorkspace.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual(same?.action, 'properties');
    assert.deepStrictEqual(same?.properties, [{ property: 'description', local: 'Local words', fabric: 'Fabric words' }]);
    up.calls.length = 0;
    await runSync(up.client, root, workspace, 'toWorkspace', [same!], toWorkspace.sources);
    assert.ok(up.calls.includes('PATCH /workspaces/w1/notebooks/n-same'), up.calls.join('\n'));
    const cached = await readNotebookCache(root, 'Sales');
    assert.deepStrictEqual(cached?.notebooks.find((n) => n.name === 'Same')?.properties, { description: 'Local words', folder: '' }, 'the cache has the uploaded description');

    const down = fakeFabric(notebooks);
    const toLocal = await compareForSync(down.client, root, workspace, 'toLocal');
    const local = toLocal.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual(local?.action, 'properties');
    await runSync(down.client, root, workspace, 'toLocal', [local!], toLocal.sources);
    assert.strictEqual(text(yaml), '# Mine\ndescription: "Fabric words"\n', 'comments kept');
  });

  test('a description or folder only in Fabric: syncing to the workspace clears and moves it (no <Name>.yaml means none and the root); to src/ writes it', async () => {
    const notebooks = remote().map((n) => (n.id === 'n-same' ? { ...n, description: 'Fabric words', folderId: 'f-gold' } : n));
    const folders = [{ id: 'f-gold', displayName: 'Gold' }];
    const fabricUp = fakeFabric(notebooks, folders);
    const up = await compareForSync(fabricUp.client, root, workspace, 'toWorkspace');
    const toClear = up.plan.changes.find((c) => c.name === 'Same');
    assert.strictEqual(toClear?.action, 'properties');
    fabricUp.calls.length = 0;
    await runSync(fabricUp.client, root, workspace, 'toWorkspace', [toClear], up.sources);
    assert.ok(fabricUp.calls.includes('PATCH /workspaces/w1/notebooks/n-same'), fabricUp.calls.join('\n'));
    assert.ok(fabricUp.calls.includes('POST /workspaces/w1/items/n-same/move'), fabricUp.calls.join('\n'));
    const { client } = fakeFabric(notebooks, folders);
    const down = await compareForSync(client, root, workspace, 'toLocal');
    const same = down.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual(
      same?.properties?.map((p) => [p.property, p.local, p.fabric]),
      [
        ['description', '', 'Fabric words'],
        ['folder', '', 'Gold'],
      ],
    );
    await runSync(client, root, workspace, 'toLocal', [same!], down.sources);
    const yaml = text(vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Same', 'Same.yaml')) ?? '';
    assert.match(yaml, /description: "Fabric words"/);
    assert.match(yaml, /folder: "Gold"/);
    const again = await compareForSync(fakeFabric(notebooks, folders).client, root, workspace, 'toLocal');
    assert.ok(again.plan.same.includes('Same'), 'in sync afterwards');
  });

  test('IDs that differ only as upload changes them: nothing to upload; to src/, downloaded, IDs included', async () => {
    // Local: the default lakehouse in another workspace. Fabric's copy: as uploading it pointed it at w1's.
    await write(notebookFiles(root, 'Same').py, FABRIC_CICD_EXAMPLE_PY);
    const mapper = () => new ReferenceMapper(async () => [{ id: 'lh-w1', displayName: 'WithoutSchema' }], 'w1');
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    const notebooks = remote().map((n) => (n.id === 'n-same' ? { ...n, text: uploaded } : n));
    const references = () => ({ mapper: mapper(), lookup: { findById: async () => undefined, workspaces: async () => [] }, workspaceId: 'w1' });

    const up = await compareForSync(fakeFabric(notebooks).client, root, workspace, 'toWorkspace', { references: references() });
    assert.ok(up.plan.same.includes('Same'), 'uploading would send Fabric’s file');
    assert.ok(Object.keys((await readSyncState(root, 'Sales')).notebooks).includes('Same'), 'recorded as the same, for Upload Changed');
    // With a description in Fabric, it's the same with a note, and only its properties change.
    const described = notebooks.map((n) => (n.id === 'n-same' ? { ...n, description: 'Fabric words' } : n));
    const upDescribed = await compareForSync(fakeFabric(described).client, root, workspace, 'toWorkspace', { references: references() });
    const properties = upDescribed.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual([properties?.status, properties?.action, properties?.note], ['Same', 'properties', SAME_IDS_NOTE]);

    const { client } = fakeFabric(notebooks);
    const down = await compareForSync(client, root, workspace, 'toLocal', { references: references() });
    const toLocal = down.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual([toLocal?.status, toLocal?.action, toLocal?.note], ['Different', 'overwrite', IDS_ONLY_NOTE]);
    const result = await runSync(client, root, workspace, 'toLocal', [toLocal!], down.sources);
    assert.deepStrictEqual(result.actions, { Same: 'overwrite' });
    assert.strictEqual(text(notebookFiles(root, 'Same').py), uploaded, 'src/ matches the workspace, IDs included');
  });

  test('the same as Fabric’s file, but upload would change its IDs: uploaded to the workspace, left alone in src/', async () => {
    // Both have the default lakehouse in another workspace (e.g. uploaded with "keep"); uploading now points it at w1's.
    await write(notebookFiles(root, 'Same').py, FABRIC_CICD_EXAMPLE_PY);
    await recordSync(root, 'Sales', 'Same', FABRIC_CICD_EXAMPLE_PY, 'upload');
    const mapper = () => new ReferenceMapper(async () => [{ id: 'lh-w1', displayName: 'WithoutSchema' }], 'w1');
    const notebooks = remote().map((n) => (n.id === 'n-same' ? { ...n, text: FABRIC_CICD_EXAMPLE_PY } : n));
    const references = () => ({ mapper: mapper(), lookup: { findById: async () => undefined, workspaces: async () => [] }, workspaceId: 'w1' });

    const up = await compareForSync(fakeFabric(notebooks).client, root, workspace, 'toWorkspace', { references: references() });
    const change = up.plan.changes.find((c) => c.name === 'Same');
    assert.deepStrictEqual([change?.status, change?.action, change?.note], ['Different', 'overwrite', UPLOAD_CHANGES_IDS_NOTE]);
    assert.ok(!Object.keys((await readSyncState(root, 'Sales')).notebooks).includes('Same'), 'forgotten in the sync state, so Upload Changed uploads it');

    const down = await compareForSync(fakeFabric(notebooks).client, root, workspace, 'toLocal', { references: references() });
    assert.ok(down.plan.same.includes('Same'), 'src/ already matches the workspace');
  });

  test('a <Name>.yaml with a YAML error: properties aren\'t compared, and that is noted', async () => {
    await write(vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Same', 'Same.yaml'), 'description: [unclosed\n');
    const { plan } = await compareForSync(fakeFabric(remote()).client, root, workspace, 'toWorkspace');
    assert.ok(plan.same.includes('Same'));
    assert.deepStrictEqual(plan.propertyErrors?.map((e) => e.name), ['Same']);
  });
});

suite('Comparing descriptions and folders', () => {
  test('<Name>.yaml is the source of truth: a value differs if Fabric\'s isn\'t the same, one it doesn\'t set being none (the root)', () => {
    assert.deepStrictEqual(compareProperties({ description: 'A', folder: 'Bronze/Ingest' }, { description: 'A', folder: 'bronze/ingest' }), [], 'folders ignore case');
    assert.deepStrictEqual(compareProperties({ description: '', folder: '' }, { description: '', folder: '' }), [], 'nothing set, nothing in Fabric');
    assert.deepStrictEqual(compareProperties({ description: 'A', folder: 'Gold' }, { description: '', folder: '' }), [
      { property: 'description', local: '', fabric: 'A' },
      { property: 'folder', local: '', fabric: 'Gold' },
    ]);
    assert.deepStrictEqual(compareProperties({ description: '', folder: '' }, { description: 'B', folder: 'Gold' }), [
      { property: 'description', local: 'B', fabric: '' },
      { property: 'folder', local: 'Gold', fabric: '' },
    ]);
    assert.deepStrictEqual(compareProperties({ description: '' }, { description: '', folder: 'Gold' }), [], 'a folder not known isn\'t compared');
    assert.deepStrictEqual(compareProperties(undefined, { description: 'A', folder: '' }), [], 'properties not known (an older cache) aren\'t compared');
  });

  test('<Name>.yaml as download would write it, keeping comments', () => {
    const uri = vscode.Uri.parse('untitled:/Same.yaml');
    assert.strictEqual(notebookPropertiesText(uri, undefined, { description: '', folder: '' }), undefined, 'no file for no properties');
    assert.strictEqual(
      notebookPropertiesText(uri, '# Mine\r\ndescription: "old" # note\r\n', { description: 'new', folder: 'Gold' }),
      '# Mine\r\ndescription: "new" # note\r\nfolder: "Gold"\r\n',
    );
    assert.match(notebookPropertiesText(uri, undefined, { description: 'A' }) ?? '', /^# Fabric notebook properties[\s\S]*description: "A"/);
  });

  test('Upload Changed counts a description that differs from Fabric\'s', () => {
    const existing = { id: 'n1', displayName: 'A', type: 'Notebook' as const, workspaceId: 'w1', description: 'old' };
    assert.strictEqual(changesDescription({ description: 'new', existing }), true);
    assert.strictEqual(changesDescription({ description: 'old', existing }), false);
    assert.strictEqual(changesDescription({ description: '', existing }), true, 'none in <Name>.yaml: cleared in Fabric');
    assert.strictEqual(changesDescription({ description: '', existing: { ...existing, description: undefined } }), false);
    assert.strictEqual(changesDescription({ description: 'new', existing: undefined }), false, 'a new notebook is uploaded anyway');
  });
});
