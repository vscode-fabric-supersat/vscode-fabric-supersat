// Dataflow Gen2: the definition's parts as files (src/dataflows/), and Download Dataflow / Download
// All Dataflows through the shared parts-as-files download (src/items/parts/transfer.ts), against
// the dataflows Fabric made for the fixtures (src/test/live/fixtures/).
import * as assert from 'assert';
import * as vscode from 'vscode';
import { DATAFLOW_PARTS, NEW_DATAFLOW_PARTS, noDataflowDefinitionReason } from '../../dataflows/definition';
import { dataflowFiles, dataflowFilesFor, listLocalDataflows, NEW_DATAFLOW_PROPERTIES_FILE } from '../../dataflows/files';
import { DATAFLOW_CACHE, DATAFLOW_KIND, downloadDataflow, downloadDataflows, planDataflowUploads, uploadDataflow, uploadDataflows } from '../../dataflows/transfer';
import { DATAFLOW_TOOLS } from '../../features/dataflows';
import { createPartsItem } from '../../features/partsTools';
import { runPartsSync } from '../../features/workspaceSync';
import { compareCachedPartsItems, comparePartsItems, planPartsSync } from '../../items/parts/compare';
import { localPartsItems } from '../../items/parts/files';
import { FabricApiError, FabricClient, isDefinitionRequest, type ItemDefinition } from '../../fabric/client';
import { changedFiles, contentFiles, filesFromDefinition, hashParts, type ItemFile, undocumentedParts } from '../../items/parts/definition';
import { readItemFiles } from '../../items/parts/files';
import { fromBase64, toBase64 } from '../../util/base64';
import { isWarning } from '../../util/errorFix';
import { readSyncState } from '../../workspace/state';
import { DATAFLOW_API_BLANK, DATAFLOW_API_REFERENCES, DATAFLOW_API_UPDATED, DATAFLOW_PORTAL_DESTINATIONS } from './fixtures/fabric';
import { MemFs } from './memFs';

const DATAFLOW_FIXTURES = { DATAFLOW_API_BLANK, DATAFLOW_API_REFERENCES, DATAFLOW_API_UPDATED, DATAFLOW_PORTAL_DESTINATIONS };

const encode = (text: string) => new TextEncoder().encode(text);
const file = (path: string, text: string): ItemFile => ({ path, bytes: encode(text) });
const part = (path: string, text: string) => ({ path, payload: toBase64(encode(text)), payloadType: 'InlineBase64' as const });
/** A fixture's definition as Fabric returns it: its parts, and `.platform`. */
const definitionOf = (parts: Readonly<Record<string, string>>) => ({
  parts: [...Object.entries(parts).map(([path, text]) => part(path, text)), part('.platform', '{"metadata":{"type":"Dataflow"}}')],
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A FabricClient whose fetch replays `responses`, recording "METHOD url" and each request's body. */
function fakeClient(responses: Response[]) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  const client = new FabricClient({
    getToken: async () => 'tok',
    delay: async () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input).replace('https://api.fabric.microsoft.com/v1', '')}`);
      bodies.push(init?.body ? JSON.parse(String(init.body)) : undefined);
      const next = responses.shift();
      if (!next) {
        throw new Error(`Unexpected request: ${String(input)}`);
      }
      return next;
    }) as typeof fetch,
  });
  return { client, calls, bodies };
}

/** Fabric's answer for a dataflow without CI/CD support, as Microsoft documents it. */
const NOT_SUPPORTED = () => json({ errorCode: 'OperationNotSupportedForItem', message: 'Operation not supported for requested item.' }, 400);

suite('Dataflow definitions', () => {
  test('content is queryMetadata.json, mashup.pq and .mdf transforms; other files in the folder are your own', () => {
    const files = [file('mashup.pq', ''), file('queryMetadata.json', '{}'), file('Clean.mdf', '{}'), file('NOTES.md', ''), file('sub/mashup.pq', '')];
    assert.deepStrictEqual(contentFiles(DATAFLOW_PARTS, files).map((f) => f.path), ['Clean.mdf', 'mashup.pq', 'queryMetadata.json']);
    assert.deepStrictEqual(undocumentedParts(DATAFLOW_PARTS, definitionOf({ 'mashup.pq': '', 'queryMetadata.json': '', 'x.mdf': '', 'new.json': '' })), ['new.json']);
  });

  test('every fixture\'s parts are documented', () => {
    for (const [name, fixture] of Object.entries(DATAFLOW_FIXTURES)) {
      assert.deepStrictEqual(undocumentedParts(DATAFLOW_PARTS, definitionOf(fixture.parts)), [], name);
    }
  });

  test('queryMetadata.json compares by its JSON content: layout, key order and line endings don\'t count; values and array order do', async () => {
    const fabric = DATAFLOW_API_REFERENCES.parts['queryMetadata.json'];
    const value = JSON.parse(fabric) as Record<string, unknown>;
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(value).reverse()), null, 4).replace(/\n/g, '\r\n') + '\r\n';
    const fabricFiles = [file('queryMetadata.json', fabric)];
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, fabricFiles, [file('queryMetadata.json', reordered)]), []);
    assert.strictEqual(await hashParts(DATAFLOW_PARTS, fabricFiles), await hashParts(DATAFLOW_PARTS, [file('queryMetadata.json', reordered)]));
    const renamed = JSON.stringify({ ...value, name: 'Other' });
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, fabricFiles, [file('queryMetadata.json', renamed)]), ['queryMetadata.json']);
    const groups = value.queryGroups as unknown[];
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, fabricFiles, [file('queryMetadata.json', JSON.stringify({ ...value, queryGroups: [...groups, {}] }))]), ['queryMetadata.json']);
    // Not valid JSON: compared as text.
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, [file('queryMetadata.json', '{')], [file('queryMetadata.json', '{\r\n')]), ['queryMetadata.json']);
  });

  test('queryMetadata.json: keys holding their documented default compare the same as missing, as Fabric leaves them out; other values count', async () => {
    const fabric = DATAFLOW_API_REFERENCES.parts['queryMetadata.json'];
    const value = JSON.parse(fabric) as { queryGroups: Record<string, unknown>[]; queriesMetadata: Record<string, Record<string, unknown>> };
    const q = value.queriesMetadata;
    // What the fixture's recipe sent: every key, defaults included (src/test/live/fixtures/recipes.ts).
    const sent = {
      ...value,
      computeEngineSettings: { allowFastCopy: true },
      queryGroups: [{ ...value.queryGroups[0], parentId: null, order: 0 }],
      gatewayObjectId: null,
      queriesMetadata: {
        Rows: { ...q.Rows, isHidden: false },
        Sales: { ...q.Sales, isHidden: false, loadEnabled: true },
        Warehouse: { ...q.Warehouse, queryGroupId: null, isHidden: false },
      },
      fastCombine: false,
      allowNativeQueries: true,
      skipAutomaticTypeAndHeaderDetection: false,
      parametric: false,
    };
    const fabricFiles = [file('queryMetadata.json', fabric)];
    const local = (v: unknown) => [file('queryMetadata.json', JSON.stringify(v, null, 2))];
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, fabricFiles, local(sent)), []);
    assert.strictEqual(await hashParts(DATAFLOW_PARTS, fabricFiles), await hashParts(DATAFLOW_PARTS, local(sent)));
    // Without a default: off is not the same as left out.
    for (const changed of [
      { ...sent, computeEngineSettings: { allowFastCopy: false } },
      { ...sent, allowNativeQueries: false },
      { ...sent, fastCombine: true },
      { ...sent, queriesMetadata: { ...sent.queriesMetadata, Sales: { ...sent.queriesMetadata.Sales, loadEnabled: false } } },
      { ...sent, queriesMetadata: { ...sent.queriesMetadata, Rows: { ...sent.queriesMetadata.Rows, isHidden: true } } },
      { ...sent, computeEngineSettings: { maxConcurrency: 1 } },
    ]) {
      assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, fabricFiles, local(changed)), ['queryMetadata.json'], JSON.stringify(changed).slice(0, 200));
    }
    // A new dataflow, as Fabric makes it: its explicit false values are kept and count.
    const blank = DATAFLOW_API_BLANK.parts['queryMetadata.json'];
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, [file('queryMetadata.json', blank)], local({ formatVersion: '202502', name: null })), ['queryMetadata.json']);
    // Only queryMetadata.json: an .mdf's keys are compared as they are.
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, [file('x.mdf', '{"isHidden":false}')], [file('x.mdf', '{}')]), ['x.mdf']);
  });

  test('mashup.pq compares as text: line endings don\'t count, anything else does', () => {
    const pq = DATAFLOW_API_REFERENCES.parts['mashup.pq'];
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, [file('mashup.pq', pq)], [file('mashup.pq', pq.replace(/\n/g, '\r\n'))]), []);
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, [file('mashup.pq', pq)], [file('mashup.pq', pq.replace('Rows = 5', 'Rows = 6'))]), ['mashup.pq']);
  });

  test('only OperationNotSupportedForItem means a dataflow has no definition (no CI/CD support)', () => {
    assert.match(noDataflowDefinitionReason(new FabricApiError(400, 'OperationNotSupportedForItem', 'Operation not supported for requested item.')) ?? '', /CI\/CD/);
    assert.strictEqual(noDataflowDefinitionReason(new FabricApiError(404, 'ItemNotFound', 'Gone')), undefined);
    assert.strictEqual(noDataflowDefinitionReason(new Error('x')), undefined);
  });

  test('a dataflow\'s definition request counts toward the definition limit', () => {
    assert.ok(isDefinitionRequest('https://api.fabric.microsoft.com/v1/workspaces/w1/dataflows/d1/getDefinition'));
  });
});

suite('Dataflow download', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const dataflow = { id: 'd1', displayName: 'Sales', description: 'Daily sales', folderId: undefined };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-dataflow-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-dataflow-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    await write(vscode.Uri.joinPath(root, '.fabric-supersat', '.gitignore'), '*\n');
  });

  test('every fixture is written under src/Dataflows/<Name>/ exactly as Fabric sends it, without .platform; description in <Name>.yaml', async () => {
    for (const [name, fixture] of Object.entries(DATAFLOW_FIXTURES)) {
      const { client, calls } = fakeClient([json({ definition: definitionOf(fixture.parts) })]);
      const files = await downloadDataflow(client, root, 'w1', { id: name, displayName: name, description: 'Desc' }, async () => true);
      assert.ok(files, name);
      assert.deepStrictEqual(calls, [`POST /workspaces/w1/dataflows/${name}/getDefinition`], name);
      const written = await readItemFiles(files);
      assert.deepStrictEqual(written.map((f) => f.path).sort(), Object.keys(fixture.parts).sort(), name);
      for (const f of written) {
        assert.strictEqual(new TextDecoder().decode(f.bytes), fixture.parts[f.path], `${name}: ${f.path}`);
      }
      assert.strictEqual(text(files.properties), NEW_DATAFLOW_PROPERTIES_FILE.replace('\ndescription: ""', '\ndescription: "Desc"'), name);
    }
    assert.deepStrictEqual((await listLocalDataflows(root)).map((d) => d.name), Object.keys(DATAFLOW_FIXTURES).sort());
    const pq = vscode.Uri.joinPath(dataflowFiles(root, 'DATAFLOW_API_BLANK').folder, 'mashup.pq');
    assert.strictEqual(dataflowFilesFor(root, pq)?.name, 'DATAFLOW_API_BLANK');
  });

  test('a download with the workspace\'s name is recorded in its sync state under "dataflows", by its content hash', async () => {
    const { client } = fakeClient([json({ definition: definitionOf(DATAFLOW_API_REFERENCES.parts) })]);
    const files = await downloadDataflow(client, root, 'w1', dataflow, async () => true, { workspaceName: 'Dev' });
    assert.ok(files);
    const state = await readSyncState(root, 'Dev');
    assert.deepStrictEqual(Object.keys(state.dataflows), ['Sales']);
    assert.strictEqual(state.dataflows.Sales.hash, await hashParts(DATAFLOW_PARTS, await readItemFiles(files)));
    assert.strictEqual(state.dataflows.Sales.direction, 'download');
    assert.deepStrictEqual([state.notebooks, state.environments], [{}, {}]);
  });

  test('downloading again asks first, removes .mdf files Fabric no longer has, and keeps your own files and comments', async () => {
    const files = dataflowFiles(root, 'Sales');
    await write(vscode.Uri.joinPath(files.folder, 'Old.mdf'), '{}');
    await write(vscode.Uri.joinPath(files.folder, 'NOTES.md'), 'mine');
    await write(files.properties, '# my comment\ndescription: "old"\nfolder: "Shared"\n');

    const kept = fakeClient([]);
    assert.strictEqual(await downloadDataflow(kept.client, root, 'w1', dataflow, async () => false), undefined);
    assert.deepStrictEqual(kept.calls, [], 'nothing fetched when the local copy is kept');

    const { client } = fakeClient([json({ definition: definitionOf(DATAFLOW_API_BLANK.parts) })]);
    await downloadDataflow(client, root, 'w1', dataflow, async () => true);
    assert.strictEqual(text(vscode.Uri.joinPath(files.folder, 'Old.mdf')), undefined);
    assert.strictEqual(text(vscode.Uri.joinPath(files.folder, 'NOTES.md')), 'mine');
    assert.strictEqual(text(files.properties), '# my comment\ndescription: "Daily sales"\n', 'comments kept; now in the root');
  });

  test('a dataflow without CI/CD support: Download Dataflow says why, and writes nothing', async () => {
    const { client } = fakeClient([NOT_SUPPORTED()]);
    await assert.rejects(downloadDataflow(client, root, 'w1', dataflow, async () => true), (err: Error) => {
      assert.ok(isWarning(err), 'something for the user to see to, not a failure');
      assert.match(err.message, /^Dataflow "Sales" can't be downloaded: .*CI\/CD/);
      return true;
    });
    assert.deepStrictEqual(await listLocalDataflows(root), []);
  });

  test('Download All: those without CI/CD support, or whose name can\'t be a folder, are skipped saying why; a failure doesn\'t stop the rest', async () => {
    const { client } = fakeClient([
      json({ definition: definitionOf(DATAFLOW_API_REFERENCES.parts) }),
      NOT_SUPPORTED(),
      json({ errorCode: 'ItemNotFound', message: 'Gone' }, 404),
    ]);
    const result = await downloadDataflows(client, root, 'w1', [
      dataflow,
      { id: 'd2', displayName: 'Legacy' },
      { id: 'd3', displayName: 'Gone' },
      { id: 'd4', displayName: 'Bad:Name' },
    ], true);
    assert.deepStrictEqual(result.done, ['Sales']);
    assert.deepStrictEqual(result.skipped.map((s) => s.name), ['Legacy', 'Bad:Name']);
    assert.match(result.skipped[0].reason, /CI\/CD/);
    assert.deepStrictEqual(result.failed.map((f) => f.name), ['Gone']);
  });

  test('a definition the files can\'t give back exactly fails the download', async () => {
    // Two parts that are the same file on a file system that ignores case can't both be kept.
    const { client } = fakeClient([json({ definition: { parts: [part('mashup.pq', 'a'), part('Mashup.pq', 'b')] } })]);
    await assert.rejects(downloadDataflow(client, root, 'w1', dataflow, async () => true), /differ only in case/);
  });
});

suite('Dataflow upload', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const decodeParts = (definition: ItemDefinition) => Object.fromEntries(definition.parts.map((p) => [p.path, new TextDecoder().decode(fromBase64(p.payload))]));
  const list = (value: unknown[]) => json({ value });
  const REFERENCES = DATAFLOW_API_REFERENCES.parts;

  /** A local dataflow as download writes it (the fixture's parts), with optional `<Name>.yaml` text and other files. */
  async function localDataflow(name: string, parts: Readonly<Record<string, string>> = REFERENCES, properties?: string) {
    const files = dataflowFiles(root, name);
    for (const [path, text] of Object.entries(parts)) {
      await write(vscode.Uri.joinPath(files.folder, path), text);
    }
    if (properties !== undefined) {
      await write(files.properties, properties);
    }
    return files;
  }

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-dataflowup-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-dataflowup-test:/project${++run}`);
    await write(vscode.Uri.joinPath(root, '.fabric-supersat', '.gitignore'), '*\n');
  });

  test('planning: finds the dataflow it replaces (by name, any case) and notes a move; skips one without its required parts, saying which', async () => {
    await localDataflow('Sales', REFERENCES, 'folder: "Flows"\ndescription: "New"\n');
    await localDataflow('Fresh');
    await localDataflow('NoMetadata', { 'mashup.pq': REFERENCES['mashup.pq'] });
    await localDataflow('Empty', { 'NOTES.md': 'mine' });
    const { client, calls } = fakeClient([
      list([{ id: 'd1', displayName: 'sales', description: 'Old', type: 'Dataflow', workspaceId: 'w1' }]),
      list([]),
    ]);
    const plan = await planDataflowUploads(client, 'w1', await listLocalDataflows(root));
    assert.deepStrictEqual(calls[0], 'GET /workspaces/w1/items?type=Dataflow');
    assert.deepStrictEqual(plan.uploads.map((u) => [u.files.name, u.existing?.id]), [['Fresh', undefined], ['Sales', 'd1']]);
    assert.deepStrictEqual(plan.uploads[1].moves, { from: '', to: 'Flows' });
    assert.deepStrictEqual(plan.skipped.map((s) => s.name), ['Empty', 'NoMetadata']);
    assert.match(plan.skipped[0].reason, /^Dataflow "Empty" has nothing to upload/);
    assert.match(plan.skipped[1].reason, /^Dataflow "NoMetadata" can't be uploaded without NoMetadata\/queryMetadata\.json/);
  });

  test('upload replaces an existing dataflow\'s definition (content files only, text with LF), then its description and folder; recorded as synced', async () => {
    const crlf = Object.fromEntries(Object.entries(REFERENCES).map(([path, text]) => [path, text.replace(/\n/g, '\r\n')]));
    const files = await localDataflow('Sales', { ...crlf, 'NOTES.md': 'mine' }, 'description: "New"\n');
    const planned = fakeClient([list([{ id: 'd1', displayName: 'Sales', description: 'Old', folderId: 'f1', type: 'Dataflow', workspaceId: 'w1' }]), list([{ id: 'f1', displayName: 'Flows' }])]);
    const [upload] = (await planDataflowUploads(planned.client, 'w1', [files])).uploads;
    const { client, calls, bodies } = fakeClient([new Response(null, { status: 200 }), json({ id: 'd1', displayName: 'Sales' }), new Response(null, { status: 200 })]);
    assert.deepStrictEqual(await uploadDataflow(client, 'w1', upload, { workspaceName: 'Dev' }), { result: 'updated', id: 'd1' });
    assert.deepStrictEqual(calls, [
      'POST /workspaces/w1/dataflows/d1/updateDefinition',
      'PATCH /workspaces/w1/dataflows/d1',
      'POST /workspaces/w1/items/d1/move',
    ]);
    const sent = (bodies[0] as { definition: ItemDefinition }).definition;
    assert.deepStrictEqual(decodeParts(sent), REFERENCES, 'the parts as Fabric gave them: LF, no NOTES.md, no .platform');
    assert.deepStrictEqual(bodies[1], { description: 'New' });
    assert.deepStrictEqual(bodies[2], {}, 'to the workspace root');
    const state = await readSyncState(root, 'Dev');
    assert.strictEqual(state.dataflows.Sales.direction, 'upload');
    assert.strictEqual(state.dataflows.Sales.hash, await hashParts(DATAFLOW_PARTS, filesFromDefinition(DATAFLOW_PARTS, 'Sales', sent)));
    assert.strictEqual(state.dataflows.Sales.hash, await hashParts(DATAFLOW_PARTS, await readItemFiles(files)), 'unchanged since the upload: Upload Changed leaves it out');
  });

  test('upload creates a new dataflow with its definition, description and folder', async () => {
    const files = await localDataflow('Fresh', DATAFLOW_API_BLANK.parts, 'description: "Hi"\nfolder: "Flows"\n');
    const planned = fakeClient([list([])]);
    const [upload] = (await planDataflowUploads(planned.client, 'w1', [files])).uploads;
    const { client, calls, bodies } = fakeClient([list([{ id: 'f1', displayName: 'Flows' }]), json({ id: 'd9', displayName: 'Fresh' }, 201)]);
    assert.deepStrictEqual(await uploadDataflow(client, 'w1', upload), { result: 'created', id: 'd9' });
    assert.deepStrictEqual(calls, ['GET /workspaces/w1/folders', 'POST /workspaces/w1/dataflows']);
    const body = bodies[1] as { displayName: string; description: string; folderId: string; definition: ItemDefinition };
    assert.deepStrictEqual([body.displayName, body.description, body.folderId], ['Fresh', 'Hi', 'f1']);
    assert.deepStrictEqual(decodeParts(body.definition), DATAFLOW_API_BLANK.parts);
  });

  test('Upload All: one failure doesn\'t stop the rest; IDs of those uploaded', async () => {
    const one = await localDataflow('A', DATAFLOW_API_BLANK.parts);
    const two = await localDataflow('B', DATAFLOW_API_BLANK.parts);
    const planned = fakeClient([list([{ id: 'da', displayName: 'A', type: 'Dataflow', workspaceId: 'w1' }])]);
    const plan = await planDataflowUploads(planned.client, 'w1', [one, two]);
    const { client } = fakeClient([new Response(null, { status: 200 }), json({ errorCode: 'Boom', message: 'Failed' }, 500)]);
    const result = await uploadDataflows(client, 'w1', plan.uploads);
    assert.deepStrictEqual(result.done, ['A']);
    assert.deepStrictEqual(result.failed.map((f) => f.name), ['B']);
    assert.deepStrictEqual([...result.ids], [['A', 'da']]);
  });
});

interface FakeDataflow {
  id: string;
  displayName: string;
  parts?: Readonly<Record<string, string>>;
}

/** A fake Fabric API for a workspace "w1" with `dataflows`, answering by URL; records "METHOD path". */
function fakeFabric(dataflows: FakeDataflow[]) {
  const calls: string[] = [];
  const client = new FabricClient({
    getToken: async () => 'tok',
    delay: async () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(input).replace('https://api.fabric.microsoft.com/v1', '');
      calls.push(`${method} ${path}`);
      const flow = dataflows.find((d) => d.id === /\/dataflows\/([^/?]+)/.exec(path)?.[1]);
      if (method === 'GET' && path === '/workspaces/w1/items?type=Dataflow') {
        return json({ value: dataflows.map((d) => ({ id: d.id, displayName: d.displayName, type: 'Dataflow', workspaceId: 'w1' })) });
      }
      if (method === 'GET' && path === '/workspaces/w1/folders') {
        return json({ value: [] });
      }
      if (method === 'POST' && path.endsWith('/getDefinition') && flow) {
        return json({ definition: definitionOf(flow.parts ?? {}) });
      }
      if (method === 'POST' && path.endsWith('/updateDefinition')) {
        return new Response(null, { status: 200 });
      }
      if (method === 'POST' && path === '/workspaces/w1/dataflows') {
        return json({ id: 'new-id', displayName: JSON.parse(String(init?.body)).displayName }, 201);
      }
      if (method === 'DELETE' && flow) {
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    }) as typeof fetch,
  });
  return { client, calls };
}

suite('Dataflow compare, create and sync', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const workspace = { id: 'w1', name: 'Dev' };
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const REFERENCES = DATAFLOW_API_REFERENCES.parts;
  /** REFERENCES' queryMetadata.json with documented defaults spelled out, as a hand-written file may have them. */
  const spelledOut = () => {
    const value = JSON.parse(REFERENCES['queryMetadata.json']) as Record<string, unknown>;
    return JSON.stringify({ ...value, computeEngineSettings: { allowFastCopy: true }, fastCombine: false, allowNativeQueries: true, parametric: false }, null, 4);
  };

  /** Fabric: "Same" (local has the defaults spelled out), "Changed", "Remote". Local: also "Mine". */
  async function setUpBothSides(): Promise<FakeDataflow[]> {
    const local = async (name: string, parts: Readonly<Record<string, string>>) => {
      for (const [path, body] of Object.entries(parts)) {
        await write(vscode.Uri.joinPath(dataflowFiles(root, name).folder, path), body);
      }
    };
    await local('Same', { ...REFERENCES, 'queryMetadata.json': spelledOut() });
    await local('Changed', { ...REFERENCES, 'mashup.pq': REFERENCES['mashup.pq'].replace('Rows = 5', 'Rows = 6') });
    await local('Mine', DATAFLOW_API_BLANK.parts);
    return [
      { id: 'd1', displayName: 'Same', parts: REFERENCES },
      { id: 'd2', displayName: 'Changed', parts: REFERENCES },
      { id: 'd3', displayName: 'Remote', parts: DATAFLOW_API_BLANK.parts },
    ];
  }

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-dataflowsync-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-dataflowsync-test:/project${++run}`);
    await write(vscode.Uri.joinPath(root, '.fabric-supersat', '.gitignore'), '*\n');
  });

  test('comparing fetches each dataflow, caches it, and records the same ones as synced; defaults spelled out locally still compare Same', async () => {
    const { comparisons, cancelled } = await comparePartsItems(DATAFLOW_KIND, fakeFabric(await setUpBothSides()).client, root, workspace);
    assert.strictEqual(cancelled, false);
    assert.deepStrictEqual(comparisons.map((c) => [c.name, c.status]), [['Changed', 'Different'], ['Remote', 'Only in Fabric'], ['Same', 'Same'], ['Mine', 'Only Local']]);
    const state = await readSyncState(root, 'Dev');
    assert.deepStrictEqual(Object.keys(state.dataflows), ['Same']);
    // The cache gives the same comparisons without a request.
    const cache = await DATAFLOW_CACHE.read(root, 'Dev');
    assert.ok(cache);
    assert.deepStrictEqual(cache.items.map((i) => i.name).sort(), ['Changed', 'Remote', 'Same']);
    const cached = await compareCachedPartsItems(DATAFLOW_KIND, root, 'Dev', DATAFLOW_CACHE.sources(cache), await localPartsItems(DATAFLOW_PARTS, root));
    assert.deepStrictEqual(cached.map((c) => [c.name, c.status]), comparisons.map((c) => [c.name, c.status]));
  });

  test('syncing to the workspace uploads, creates and deletes there; to src/Dataflows downloads and deletes local folders', async () => {
    const dataflows = await setUpBothSides();
    const { comparisons } = await comparePartsItems(DATAFLOW_KIND, fakeFabric(dataflows).client, root, workspace);
    const up = planPartsSync('toWorkspace', comparisons);
    const { client, calls } = fakeFabric(dataflows);
    const sent = await runPartsSync(DATAFLOW_KIND, client, root, workspace, 'toWorkspace', up.changes, comparisons);
    assert.deepStrictEqual(sent.actions, { Changed: 'overwrite', Mine: 'create', Remote: 'delete' });
    assert.ok(calls.includes('POST /workspaces/w1/dataflows/d2/updateDefinition'));
    assert.ok(calls.includes('POST /workspaces/w1/dataflows'));
    assert.ok(calls.includes('DELETE /workspaces/w1/dataflows/d3'));

    const down = planPartsSync('toLocal', comparisons);
    const got = await runPartsSync(DATAFLOW_KIND, fakeFabric(dataflows).client, root, workspace, 'toLocal', down.changes, comparisons);
    assert.deepStrictEqual(got.actions, { Changed: 'overwrite', Remote: 'create', Mine: 'delete' });
    assert.strictEqual(text(vscode.Uri.joinPath(dataflowFiles(root, 'Changed').folder, 'mashup.pq')), REFERENCES['mashup.pq']);
    assert.strictEqual(text(vscode.Uri.joinPath(dataflowFiles(root, 'Remote').folder, 'mashup.pq')), DATAFLOW_API_BLANK.parts['mashup.pq']);
    assert.strictEqual(text(vscode.Uri.joinPath(dataflowFiles(root, 'Mine').folder, 'mashup.pq')), undefined);
  });

  test('Create New Dataflow writes a dataflow as Fabric makes a new one, which can be uploaded and compares Same with Fabric\'s blank', async () => {
    const files = await createPartsItem(DATAFLOW_KIND, root, 'Fresh', DATAFLOW_TOOLS);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const written = await readItemFiles(files);
    assert.deepStrictEqual(written.map((f) => f.path).sort(), NEW_DATAFLOW_PARTS.map((p) => p.path).sort());
    assert.deepStrictEqual(changedFiles(DATAFLOW_PARTS, filesFromDefinition(DATAFLOW_PARTS, 'Fresh', definitionOf(DATAFLOW_API_BLANK.parts)), written), ['mashup.pq'], 'only the final newline of mashup.pq differs');
    const plan = await planDataflowUploads(fakeFabric([]).client, 'w1', [files]);
    assert.deepStrictEqual([plan.uploads.length, plan.skipped], [1, []]);
    await assert.rejects(createPartsItem(DATAFLOW_KIND, root, 'Fresh', DATAFLOW_TOOLS), /already exists: src\/Dataflows\/Fresh/);
  });
});
