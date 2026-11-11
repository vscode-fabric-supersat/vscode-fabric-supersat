// Local notebook files, sync between them, and download/upload against a fake Fabric.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { FabricClient } from '../../fabric/client';
import {
  checkNotebookName,
  createNotebookFiles,
  type DroppedCells,
  droppedCellsMessage,
  EmptyNotebookError,
  listLocalNotebooks,
  notebookFiles,
  notebookFilesFor,
  NEW_PROPERTIES_FILE,
  onNonFabricCellsDropped,
  NotFabricNotebookError,
  readNotebookDescription,
  refreshIpynbIfStale,
  syncNotebookFiles,
} from '../../notebooks/files';
import { KnownText } from '../../notebooks/knownText';
import { FABRIC_NOTEBOOK_TYPE, FabricNotebookSerializer } from '../../notebooks/serializer';
import { clearAndRunAll, deleteNotebook, deleteScopes, openNotebookToDownload, switchNotebookFile } from '../../features/notebooks';
import { registerIpynbRunner, runInIpynb, toRanges } from '../../features/ipynbRunner';
import { EXTENSION_FULL_ID, ID_PREFIX } from '../../constants';
import { finishDownload } from '../../util/downloads';
import { deleteNotebooks, downloadNotebook, downloadNotebooks, hasItemReferences, planUploads, runUploads, uploadNotebook } from '../../notebooks/transfer';
import { changedSinceSync, readSyncState, recordSync } from '../../workspace/state';
import { cachedSources, readNotebookCache, writeNotebookCache } from '../../workspace/notebookCache';
import { CANCELLED_ERROR, summarizeNotebook } from '../../notebooks/remote';
import { ipynbLanguage, isFabricNotebookSource, isTsqlNotebook, sourceOnlyLanguage, unsupportedNotebook } from '../../notebooks/support';
import { findByName } from '../../util/names';
import {
  FABRIC_PY_HEADER,
  formatFabricPy,
  ipynbToFabric,
  isFabricIpynb,
  isFabricPy,
  NonFabricCellsError,
  NotebookFormatError,
  parseFabricPy,
} from '../../notebooks/format';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { IDS, PYTHON_PORTAL_RUN, PYTHON_PORTAL_TSQL_LAKEHOUSE, SCALA_API_ONE_CELL, SCALA_PORTAL_LAKEHOUSE_ENDPOINT, SPARKR_API_ONE_CELL, SPARKSQL_API_ONE_CELL, TSQL_API_EMPTY_CELL, TSQL_PORTAL_ENDPOINT } from './fixtures/fabric';
import { ReferenceMapper } from '../../notebooks/references';
import { fromBase64 } from '../../util/base64';
import { toBase64 } from '../../util/base64';
import { LOCAL_GITIGNORE, UnsafePathError } from '../../util/localState';
import { setEmptiedFilesNotify } from '../../items/emptiedFiles';
import { MemFs } from './memFs';

const PY = `# Fabric notebook source

# CELL ********************

print("héllo")

# METADATA ********************

# META {
# META   "language": "python",
# META   "language_group": "synapse_pyspark"
# META }
`;

/** PY with a second cell, `x = 2`. */
const TWO_CELLS = PY.replace('# CELL ********************\n\nprint("héllo")\n', '# CELL ********************\n\nprint("héllo")\n\n# CELL ********************\n\nx = 2\n');

const IPYNB = `${JSON.stringify(
  {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { language_info: { name: 'python' } },
    cells: [
      {
        cell_type: 'code',
        id: 'c1',
        metadata: { microsoft: { language: 'python', language_group: 'synapse_pyspark' } },
        source: ['print("héllo")'],
        outputs: [{ output_type: 'stream', name: 'stdout', text: ['héllo\n'] }],
        execution_count: 1,
      },
    ],
  },
  undefined,
  1,
)}\n`;

const encode = (text: string) => new TextEncoder().encode(text);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const part = (path: string, text: string) => ({ path, payload: toBase64(encode(text)), payloadType: 'InlineBase64' });
/** Fabric's answer to getDefinition (its Git format). */
const gitDefinition = (py: string) => json({ definition: { parts: [part('notebook-content.py', py), part('.platform', '{}')] } });

/** A FabricClient whose fetch replays `responses`, recording "METHOD url" and request bodies. */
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

suite('Notebook files', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };


  suiteSetup(async () => {
    registration = vscode.workspace.registerFileSystemProvider('fss-nb-test', memFs);
    await vscode.extensions.getExtension(EXTENSION_FULL_ID)?.activate();
  });
  suiteTeardown(() => registration.dispose());
  const openTabs = () =>
    vscode.window.tabGroups.all.flatMap((g) => g.tabs).map((t) => (t.input as { uri?: vscode.Uri }).uri?.toString());
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(condition(), 'timed out');
  };
  /** Replaces a cell's text in an open notebook (leaving it with unsaved changes). */
  const editCell = async (notebook: vscode.NotebookDocument, index: number, value: string) => {
    const cell = notebook.cellAt(index).document;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(cell.uri, new vscode.Range(0, 0, cell.lineCount, 0), value);
    assert.ok(await vscode.workspace.applyEdit(edit));
  };
  /** Closes every editor, discarding unsaved changes. */
  const closeAllReverting = async () => {
    for (let i = 0; i < 10 && vscode.window.tabGroups.all.some((g) => g.tabs.length); i++) {
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  };

  setup(async () => {
    root = vscode.Uri.parse(`fss-nb-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
  });

  test('a notebook’s two files, found from either path', () => {
    const files = notebookFiles(root, 'Sales Load');
    assert.strictEqual(files.py.path, `${root.path}/src/Notebooks/Sales Load/Sales Load.py`);
    assert.strictEqual(files.ipynb.path, `${root.path}/.fabric-supersat/Notebooks/Sales Load/Sales Load.ipynb`);
    assert.deepStrictEqual(notebookFilesFor(root, files.py), { files, kind: 'py' });
    assert.deepStrictEqual(notebookFilesFor(root, files.ipynb), { files, kind: 'ipynb' });
    for (const other of [
      'src/Notebooks/Sales Load/helpers.py',
      'src/Notebooks/Sales Load/notebook-content.py',
      'src/Notebooks/Sales Load.py',
      'lib/Notebooks/Sales Load/Sales Load.py',
      '.fabric-supersat/Notebooks/Sales Load/Sales Load.py',
      '.fabric-supersat/Notebooks/Sales Load/Other.ipynb',
      'src/Notebooks/Sales Load/sub/Sales Load.py',
      'src/Notebooks/Sales Load/docs/notes.py',
    ]) {
      assert.strictEqual(notebookFilesFor(root, vscode.Uri.joinPath(root, other)), undefined, other);
    }
    assert.strictEqual(notebookFilesFor(root, vscode.Uri.parse('fss-nb-test:/elsewhere/src/Notebooks/A/A.py')), undefined);
  });

  test('never writes through a symlinked .fabric-supersat folder (e.g. one committed to a cloned repo)', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    await vscode.workspace.fs.createDirectory(files.localDir);
    memFs.markSymlink(files.localDir.path);
    await assert.rejects(syncNotebookFiles(files, 'py'), UnsafePathError);
    await assert.rejects(refreshIpynbIfStale(files), UnsafePathError);
    assert.strictEqual(text(vscode.Uri.joinPath(files.localDir, '.gitignore')), undefined);
    assert.strictEqual(text(files.ipynb), undefined);
  });

  test('never writes through a symlinked notebook folder or file', async () => {
    // The source differs from the other file, so sync really has something to write.
    const changed = PY.replace('héllo', 'changed');
    const files = notebookFiles(root, 'Load');
    await write(files.py, changed);
    await write(files.ipynb, IPYNB);
    memFs.markSymlink(vscode.Uri.joinPath(files.ipynb, '..').path);
    await assert.rejects(syncNotebookFiles(files, 'py'), UnsafePathError);
    assert.strictEqual(text(files.ipynb), IPYNB);

    const other = notebookFiles(root, 'Other');
    await write(other.py, changed);
    await write(other.ipynb, IPYNB);
    memFs.markSymlink(other.py.path);
    await assert.rejects(syncNotebookFiles(other, 'ipynb'), UnsafePathError);
    assert.strictEqual(text(other.py), changed);
  });

  test('notebook names must work as folder names; they are never changed to fit', () => {
    for (const ok of ['Sales Load', 'load_2024-v2', 'Café (dev)', '100%', 'Console', 'CON2', 'COM10', 'NULL', 'my con']) {
      checkNotebookName(ok);
    }
    for (const bad of ['a/b', 'a\\b', 'a:b', 'what?', ' padded', 'dot.', '..', '']) {
      assert.throws(() => checkNotebookName(bad), /can't be saved as a folder/, JSON.stringify(bad));
    }
    // Names Windows reserves for devices, in any case, and with an extension.
    for (const reserved of ['CON', 'con', 'Prn', 'AUX', 'NUL', 'nul.txt', 'COM1', 'com9', 'LPT1', 'lpt5.log', 'COM¹']) {
      assert.throws(() => checkNotebookName(reserved), /reserves for devices.*can't be saved as a folder/, JSON.stringify(reserved));
    }
  });

  test('saving the .ipynb regenerates the .py; saving the .py updates the .ipynb, keeping outputs', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.ipynb, IPYNB);
    await syncNotebookFiles(files, 'ipynb');
    assert.strictEqual(text(files.py), PY);

    await write(files.py, PY.replace('print("héllo")', 'print("héllo")\nprint("again")'));
    await syncNotebookFiles(files, 'py');
    const updated = JSON.parse(text(files.ipynb)!);
    assert.deepStrictEqual(updated.cells[0].source, ['print("héllo")\n', 'print("again")']);
    assert.deepStrictEqual(updated.cells[0].outputs, []);

    await write(files.py, PY);
    await write(files.ipynb, IPYNB);
    await syncNotebookFiles(files, 'py');
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].outputs, JSON.parse(IPYNB).cells[0].outputs);
  });

  test('sync skips a saved file that isn’t a notebook, and never overwrites one that isn’t', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, 'print("just python")\n');
    await assert.rejects(syncNotebookFiles(files, 'py'), /isn't a Fabric notebook.*%run in Python notebooks or an Environment in PySpark notebooks/);
    assert.strictEqual(text(files.ipynb), undefined);

    // A standard .py where the notebook's .py would go is left alone.
    await write(files.ipynb, IPYNB);
    await assert.rejects(syncNotebookFiles(files, 'ipynb'), NotFabricNotebookError);
    assert.strictEqual(text(files.py), 'print("just python")\n');

    await write(files.py, PY);
    await write(files.ipynb, '{"not": "a notebook"}');
    await assert.rejects(syncNotebookFiles(files, 'py'), /isn't a Fabric notebook/);
    assert.strictEqual(text(files.ipynb), '{"not": "a notebook"}');
  });

  test('a new notebook: an empty <Name>.py opens as an empty notebook and saves as a valid Fabric file', async () => {
    const files = notebookFiles(root, 'Brand New');
    await write(files.py, '');
    const serializer = new FabricNotebookSerializer();
    const data = serializer.deserializeNotebook(encode(''));
    assert.strictEqual(data.cells.length, 0);
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'print("hi")', 'python'));
    await vscode.workspace.fs.writeFile(files.py, serializer.serializeNotebook(data));

    await syncNotebookFiles(files, 'py');
    assert.strictEqual(JSON.parse(text(files.ipynb)!).cells[0].source[0], 'print("hi")');
    const { client, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Brand New' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w1', async () => true), 'created');
    assert.strictEqual((bodies[1] as { displayName: string }).displayName, 'Brand New');
  });

  test('a cell added in the .py notebook editor gets Fabric’s cell metadata, its language from the cell magic', () => {
    const serializer = new FabricNotebookSerializer();
    const data = serializer.deserializeNotebook(encode(PYTHON_PORTAL_TSQL_LAKEHOUSE.py!));
    // Added as Python cells (the editor's default), one starting with %%tsql.
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'print(1)', 'python'));
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '%%tsql\nSELECT 1', 'python'));
    const cells = parseFabricPy(new TextDecoder().decode(serializer.serializeNotebook(data))).cells.slice(-2);
    assert.deepStrictEqual(
      cells.map((c) => c.meta),
      [
        { language: 'python', language_group: 'jupyter_python' },
        { language: 'sql', language_group: 'jupyter_python' },
      ],
    );
  });

  test('Create New Fabric Notebook writes both files: one empty Python cell, valid and ready to upload', async () => {
    const files = notebookFiles(root, 'Load Sales');
    await createNotebookFiles(files);
    const py = text(files.py)!;
    assert.ok(py.startsWith(`${FABRIC_PY_HEADER}\n`));
    assert.ok(isFabricPy(py));
    assert.deepStrictEqual(parseFabricPy(py).cells, [
      { kind: 'code', source: '', meta: { language: 'python', language_group: 'synapse_pyspark' } },
    ]);
    assert.ok(isFabricIpynb(text(files.ipynb)!));
    assert.strictEqual(text(vscode.Uri.joinPath(files.localDir, '.gitignore')), LOCAL_GITIGNORE);
    assert.strictEqual(new FabricNotebookSerializer().deserializeNotebook(encode(py)).cells.length, 1);

    const { client } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Load Sales' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w1', async () => true), 'created');
  });

  test('Create New Fabric Notebook makes a Python (non-Spark) notebook as Fabric writes one', async () => {
    const files = notebookFiles(root, 'Common');
    await createNotebookFiles(files, 'python');
    const notebook = parseFabricPy(text(files.py)!);
    // As in a Python notebook downloaded from Fabric (PYTHON_PORTAL_RUN.ipynb).
    const scratch2 = ipynbToFabric(PYTHON_PORTAL_RUN.ipynb);
    assert.deepStrictEqual(notebook.meta?.kernel_info, scratch2.meta?.kernel_info);
    assert.deepStrictEqual(notebook.cells[0].meta, scratch2.cells[1].meta);
    const ipynb = text(files.ipynb)!;
    assert.ok(isFabricIpynb(ipynb));
    assert.strictEqual(JSON.parse(ipynb).metadata.microsoft.language_group, 'jupyter_python');

    // A cell added in the editor joins the Python language group.
    const serializer = new FabricNotebookSerializer();
    const data = serializer.deserializeNotebook(encode(text(files.py)!));
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'x = 1', 'python'));
    const saved = parseFabricPy(new TextDecoder().decode(serializer.serializeNotebook(data)));
    assert.strictEqual(saved.cells[1].meta?.language_group, 'jupyter_python');
  });

  test('Create New Fabric Notebook sets a Python notebook’s Python version, and ignores it for PySpark', async () => {
    const python = notebookFiles(root, 'Py311');
    await createNotebookFiles(python, 'python', '3.11');
    assert.deepStrictEqual(parseFabricPy(text(python.py)!).meta?.kernel_info, { name: 'jupyter', jupyter_kernel_name: 'python3.11' });
    assert.strictEqual(JSON.parse(text(python.ipynb)!).metadata.kernel_info.jupyter_kernel_name, 'python3.11');

    const spark = notebookFiles(root, 'Spark311');
    await createNotebookFiles(spark, 'pyspark', '3.11');
    assert.deepStrictEqual(parseFabricPy(text(spark.py)!).meta?.kernel_info, { name: 'synapse_pyspark' });
  });

  test('Create New Fabric Notebook makes a PySpark notebook by default, matching Fabric’s documented example header', async () => {
    const files = notebookFiles(root, 'Spark Job');
    await createNotebookFiles(files);
    assert.ok(text(files.py)!.startsWith(
      '# Fabric notebook source\n\n# METADATA ********************\n\n# META {\n# META   "kernel_info": {\n# META     "name": "synapse_pyspark"\n# META   },\n# META   "dependencies": {}\n# META }\n',
    ));
  });

  test('Create New Fabric Notebook refuses an existing notebook or a name that can’t be a folder', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    await assert.rejects(createNotebookFiles(files), /already exists/);
    assert.strictEqual(text(files.py), PY);
    await assert.rejects(createNotebookFiles(notebookFiles(root, 'a:b')), /can't be saved as a folder/);
  });

  test('upload refuses a .py that isn’t a Fabric notebook, or has no cells', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, 'print("just python")\n');
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), NotFabricNotebookError);
    await write(files.py, '');
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), /no cells/);
  });

  test('saving a .py with no .ipynb yet creates it, and git-ignores .fabric-supersat', async () => {
    const files = notebookFiles(root, 'Fresh');
    await write(files.py, PY);
    await syncNotebookFiles(files, 'py');
    assert.strictEqual(JSON.parse(text(files.ipynb)!).cells[0].source[0], 'print("héllo")');
    assert.strictEqual(text(vscode.Uri.joinPath(files.localDir, '.gitignore')), LOCAL_GITIGNORE);
  });

  test('download makes one request: Fabric’s .py as it is, and an .ipynb generated from it, without Fabric’s outputs', async () => {
    const { client, calls } = fakeClient([gitDefinition(PY)]);
    const files = await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => {
      throw new Error('should not ask: nothing to replace');
    });
    assert.ok(files);
    assert.strictEqual(text(files.py), PY);
    const ipynb = JSON.parse(text(files.ipynb)!);
    assert.deepStrictEqual(ipynb.cells.map((c: { source: string[]; outputs: unknown[] }) => [c.source, c.outputs]), [[['print("héllo")'], []]]);
    assert.ok(isFabricIpynb(text(files.ipynb)!));
    assert.strictEqual(text(vscode.Uri.joinPath(files.localDir, '.gitignore')), LOCAL_GITIGNORE);
    assert.deepStrictEqual(calls, ['POST /workspaces/w1/notebooks/n1/getDefinition']);
  });

  test('downloading again keeps the local .ipynb’s outputs for cells whose code is unchanged', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.ipynb, IPYNB);
    const { client } = fakeClient([gitDefinition(PY)]);
    await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].outputs, JSON.parse(IPYNB).cells[0].outputs);

    const changed = fakeClient([gitDefinition(PY.replace('print("héllo")', 'print("bye")'))]);
    await downloadNotebook(changed.client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].outputs, []);
  });

  const definitions = () => [gitDefinition(PY)];

  const lakehouseOf = (py: string) => (parseFabricPy(py).meta!.dependencies as { lakehouse: Record<string, unknown> }).lakehouse;

  test('upload sends the changed lakehouse IDs but leaves the local files alone by default', async () => {
    const files = notebookFiles(root, 'Example');
    await write(files.py, FABRIC_CICD_EXAMPLE_PY);
    await syncNotebookFiles(files, 'py');
    const ipynbBefore = text(files.ipynb);
    const references = new ReferenceMapper(async () => [{ id: 'lh-test', displayName: 'WithoutSchema' }], 'w-test');
    const { client, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Example' }, 201)]);
    let asked: readonly string[] = [];
    const confirm = async (_e: unknown, _p: unknown, idChanges: readonly string[]) => {
      asked = idChanges;
      return true;
    };
    assert.strictEqual(await uploadNotebook(client, files, 'w-test', confirm, { references, workspaceName: 'Test' }), 'created');

    assert.strictEqual(asked.length, 1, 'confirm is told which IDs change');
    assert.match(asked[0], /Lakehouse "WithoutSchema": .* → lh-test/);
    assert.strictEqual(text(files.py), FABRIC_CICD_EXAMPLE_PY);
    assert.strictEqual(text(files.ipynb), ipynbBefore);
    const sent = new TextDecoder().decode(fromBase64((bodies[1] as { definition: { parts: { payload: string }[] } }).definition.parts[0].payload));
    assert.strictEqual(lakehouseOf(sent).default_lakehouse, 'lh-test');
    assert.strictEqual(lakehouseOf(sent).default_lakehouse_workspace_id, 'w-test');
    assert.strictEqual(
      await changedSinceSync(await readSyncState(root, 'Test'), 'Example', FABRIC_CICD_EXAMPLE_PY),
      false,
      'the unchanged local file counts as synced, so Upload Changed skips it',
    );
  });

  test('upload writes the changed lakehouse IDs to both local files first when asked, and uploads them', async () => {
    const files = notebookFiles(root, 'Example');
    await write(files.py, FABRIC_CICD_EXAMPLE_PY);
    await syncNotebookFiles(files, 'py');
    const references = new ReferenceMapper(async () => [{ id: 'lh-test', displayName: 'WithoutSchema' }], 'w-test');
    const { client, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Example' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w-test', async () => 'writeReferences', { references }), 'created');

    const py = text(files.py)!;
    assert.notStrictEqual(py, FABRIC_CICD_EXAMPLE_PY);
    assert.strictEqual(lakehouseOf(py).default_lakehouse, 'lh-test');
    const ipynb = JSON.parse(text(files.ipynb)!) as { metadata: { dependencies: { lakehouse: Record<string, unknown> } } };
    assert.strictEqual(ipynb.metadata.dependencies.lakehouse.default_lakehouse, 'lh-test');
    assert.strictEqual(ipynb.metadata.dependencies.lakehouse.default_lakehouse_workspace_id, 'w-test');
    const sent = (bodies[1] as { definition: { parts: { payload: string }[] } }).definition.parts[0].payload;
    assert.strictEqual(new TextDecoder().decode(fromBase64(sent)), py);
  });

  test('Upload All: the plan lists each notebook’s ID changes; IDs are written locally only with writeReferences', async () => {
    const files = notebookFiles(root, 'Example');
    await write(files.py, FABRIC_CICD_EXAMPLE_PY);
    const plain = notebookFiles(root, 'Load');
    await write(plain.py, PY);
    const references = new ReferenceMapper(async () => [{ id: 'lh-test', displayName: 'WithoutSchema' }], 'w-test');
    const plan = await planUploads(fakeClient([json({ value: [] })]).client, 'w-test', [files, plain], references);
    const byName = Object.fromEntries(plan.uploads.map((u) => [u.files.name, u.idChanges?.length]));
    assert.deepStrictEqual(byName, { Example: 1, Load: 0 });
    assert.deepStrictEqual(references.kept, [], 'planning warns about nothing');

    const created = () => [json({ id: 'n1', displayName: 'x' }, 201), json({ id: 'n2', displayName: 'x' }, 201)];
    await runUploads(fakeClient(created()).client, 'w-test', plan.uploads, { references });
    assert.strictEqual(text(files.py), FABRIC_CICD_EXAMPLE_PY);
    await runUploads(fakeClient(created()).client, 'w-test', plan.uploads, { references, writeReferences: true });
    assert.strictEqual(lakehouseOf(text(files.py)!).default_lakehouse, 'lh-test');
  });

  test('download saves Fabric’s description in <Name>.yaml', async () => {
    const { client } = fakeClient(definitions());
    const files = await downloadNotebook(
      client,
      root,
      'w1',
      { id: 'n1', displayName: 'Load', description: 'Loads "sales"' },
      async () => true,
    );
    assert.ok(files);
    assert.strictEqual(text(files.properties), NEW_PROPERTIES_FILE.replace('\ndescription: ""', '\ndescription: "Loads \\"sales\\""'));
    assert.strictEqual(await readNotebookDescription(files), 'Loads "sales"');
  });

  test('download without a description creates no <Name>.yaml, and removes it from an existing one', async () => {
    const files = notebookFiles(root, 'Load');
    const none = await downloadNotebook(fakeClient(definitions()).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
    assert.ok(none);
    assert.strictEqual(text(files.properties), undefined);

    // Left setting nothing, with a comment of its own: kept, and the user is asked (once no command is running).
    const asked: string[] = [];
    setEmptiedFilesNotify((_level, message) => void asked.push(message));
    try {
      await write(files.properties, '# my notes\ndescription: "old" # from before\n');
      await downloadNotebook(fakeClient(definitions()).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
      assert.strictEqual(text(files.properties), '# my notes\n');
      assert.strictEqual(await readNotebookDescription(files), '');
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.strictEqual(asked.length, 1);
      assert.match(asked[0], /Load\.yaml sets nothing now .* but has comments of your own\. Delete it\?$/);
    } finally {
      setEmptiedFilesNotify();
    }
  });

  test('<Name>.yaml: no file, no description or "" is no description; too long is refused', async () => {
    const files = notebookFiles(root, 'Load');
    assert.strictEqual(await readNotebookDescription(files), '');
    await write(files.properties, '# nothing yet\n');
    assert.strictEqual(await readNotebookDescription(files), '');
    await write(files.properties, 'description: ""\n');
    assert.strictEqual(await readNotebookDescription(files), '');
    await write(files.properties, 'description: 2024\n');
    assert.strictEqual(await readNotebookDescription(files), '2024');
    await write(files.properties, `description: "${'x'.repeat(257)}"\n`);
    await assert.rejects(readNotebookDescription(files), /257 characters; Fabric allows at most 256/);
    await write(files.properties, 'description: [a]\n');
    await assert.rejects(readNotebookDescription(files), /should be text/);
  });

  test('upload sets the description only when <Name>.yaml’s differs from Fabric’s; no <Name>.yaml clears it', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    const upload = async (fabricDescription: string | undefined) => {
      const fake = fakeClient([
        json({ value: [{ id: 'n1', displayName: 'Load', description: fabricDescription }] }),
        new Response(null, { status: 200 }),
        json({ id: 'n1', displayName: 'Load' }),
      ]);
      assert.strictEqual(await uploadNotebook(fake.client, files, 'w1', async () => true), 'updated');
      return fake;
    };

    // No <Name>.yaml: no description (the source of truth), so Fabric's is cleared.
    const noFile = await upload('Fabric only');
    assert.deepStrictEqual(noFile.calls.slice(1), ['POST /workspaces/w1/notebooks/n1/updateDefinition', 'PATCH /workspaces/w1/notebooks/n1']);
    assert.deepStrictEqual(noFile.bodies[2], { description: '' });
    assert.strictEqual((await upload(undefined)).calls.length, 2, 'none in Fabric either: no PATCH');

    await write(files.properties, 'description: "New text"\n');
    const changed = await upload('Old text');
    assert.deepStrictEqual(changed.calls.slice(1), [
      'POST /workspaces/w1/notebooks/n1/updateDefinition',
      'PATCH /workspaces/w1/notebooks/n1',
    ]);
    assert.deepStrictEqual(changed.bodies[2], { description: 'New text' });
    assert.strictEqual((await upload('New text')).calls.length, 2, 'unchanged: no PATCH');

    await write(files.properties, 'description: ""\n');
    const cleared = await upload('Old text');
    assert.deepStrictEqual(cleared.bodies[2], { description: '' });
    assert.strictEqual((await upload(undefined)).calls.length, 2, 'already empty: no PATCH');
  });

  test('upload creates the notebook with the description from <Name>.yaml', async () => {
    const files = notebookFiles(root, 'New One');
    await write(files.py, PY);
    await write(files.properties, 'description: "Fresh"\n');
    const { client, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'New One' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w1', async () => true), 'created');
    assert.strictEqual((bodies[1] as { description?: string }).description, 'Fresh');

    await write(files.properties, 'description: ""\n');
    const empty = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'New One' }, 201)]);
    await uploadNotebook(empty.client, files, 'w1', async () => true);
    assert.ok(!('description' in (empty.bodies[1] as object)));
  });

  test('uploads of the same notebook run one at a time: a second sees the notebook the first created, a third shares the second', async () => {
    const files = notebookFiles(root, 'Clicked Twice');
    await write(files.py, PY);
    const { client, calls } = fakeClient([
      json({ value: [] }),
      json({ id: 'n9', displayName: 'Clicked Twice' }, 201),
      json({ value: [{ id: 'n9', displayName: 'Clicked Twice' }] }),
      new Response(null, { status: 200 }),
    ]);
    const results = await Promise.all([
      uploadNotebook(client, files, 'w1', async () => true),
      uploadNotebook(client, files, 'w1', async () => true),
      uploadNotebook(client, files, 'w1', async () => true),
    ]);
    assert.deepStrictEqual(results, ['created', 'updated', 'updated']);
    assert.deepStrictEqual(calls, [
      'GET /workspaces/w1/notebooks',
      'POST /workspaces/w1/notebooks',
      'GET /workspaces/w1/notebooks',
      'POST /workspaces/w1/notebooks/n9/updateDefinition',
    ]);
  });

  test('Upload All waits for an upload of the same notebook under way, then checks again whether it exists', async () => {
    const files = notebookFiles(root, 'Raced');
    await write(files.py, PY);
    const plan = await planUploads(fakeClient([json({ value: [] })]).client, 'w1', [files]);
    assert.strictEqual(plan.uploads[0].existing, undefined);
    const { client, calls } = fakeClient([
      json({ value: [] }),
      json({ id: 'n7', displayName: 'Raced' }, 201),
      json({ value: [{ id: 'n7', displayName: 'Raced' }] }),
      new Response(null, { status: 200 }),
    ]);
    const single = uploadNotebook(client, files, 'w1', async () => true);
    const bulk = runUploads(client, 'w1', plan.uploads);
    assert.strictEqual(await single, 'created');
    await bulk;
    // Planned as new, but created meanwhile: updated, not created twice.
    assert.deepStrictEqual(calls.slice(2), ['GET /workspaces/w1/notebooks', 'POST /workspaces/w1/notebooks/n7/updateDefinition']);
  });

  test('upload refuses a <Name>.yaml it can’t use, before sending anything; Upload All skips it', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    await write(files.properties, `description: "${'x'.repeat(300)}"\n`);
    const { client, calls } = fakeClient([]);
    await assert.rejects(uploadNotebook(client, files, 'w1', async () => true), /Load\.yaml.*300 characters/);
    assert.deepStrictEqual(calls, []);

    const plan = await planUploads(fakeClient([json({ value: [] })]).client, 'w1', [files]);
    assert.deepStrictEqual(plan.uploads, []);
    assert.match(plan.skipped[0].reason, /300 characters/);
  });

  test('download asks before replacing a local copy, and leaves it alone if declined', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, 'local edits');
    const { client, calls } = fakeClient([]);
    let asked = 0;
    const result = await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => {
      asked++;
      return false;
    });
    assert.strictEqual(result, undefined);
    assert.strictEqual(asked, 1);
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(text(files.py), 'local edits');
  });

  test('upload overwrites the notebook with the same name (ignoring case), sending the .py', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    const { client, calls, bodies } = fakeClient([
      json({ value: [{ id: 'n0', displayName: 'Other' }, { id: 'n1', displayName: 'load' }] }),
      new Response(null, { status: 200 }),
    ]);
    let confirmedFor: unknown;
    const result = await uploadNotebook(client, files, 'w1', async (existing) => {
      confirmedFor = existing?.id;
      return true;
    });
    assert.strictEqual(result, 'updated');
    assert.strictEqual(confirmedFor, 'n1');
    assert.deepStrictEqual(calls, ['GET /workspaces/w1/notebooks', 'POST /workspaces/w1/notebooks/n1/updateDefinition']);
    assert.deepStrictEqual(bodies[1], { definition: { parts: [part('notebook-content.py', PY)] } });
  });

  test('upload creates the notebook when none has the name, and does nothing if cancelled', async () => {
    const files = notebookFiles(root, 'New One');
    await write(files.py, PY);
    const cancelled = fakeClient([json({ value: [] })]);
    assert.strictEqual(await uploadNotebook(cancelled.client, files, 'w1', async () => false), undefined);
    assert.deepStrictEqual(cancelled.calls, ['GET /workspaces/w1/notebooks']);

    const { client, calls, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'New One' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w1', async (existing) => existing === undefined), 'created');
    assert.deepStrictEqual(calls[1], 'POST /workspaces/w1/notebooks');
    assert.strictEqual((bodies[1] as { displayName: string }).displayName, 'New One');
  });

  test('upload builds the .py from the .ipynb if only that exists, and refuses a broken .py', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.ipynb, IPYNB);
    const { client } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Load' }, 201)]);
    assert.strictEqual(await uploadNotebook(client, files, 'w1', async () => true), 'created');
    assert.strictEqual(text(files.py), PY);

    await write(files.py, 'not a fabric notebook');
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), /Fabric notebook source/);
  });

  test('findByName prefers an exact match', () => {
    const items = [{ displayName: 'LOAD' }, { displayName: 'Load' }];
    assert.strictEqual(findByName(items, 'Load'), items[1]);
    assert.strictEqual(findByName(items, 'load'), items[0]);
    assert.strictEqual(findByName(items, 'nope'), undefined);
  });

  test('the .py opens in the notebook editor and saves back unchanged', () => {
    const serializer = new FabricNotebookSerializer();
    const data = serializer.deserializeNotebook(encode(PY));
    assert.strictEqual(data.cells.length, 1);
    assert.strictEqual(data.cells[0].languageId, 'python');
    assert.strictEqual(new TextDecoder().decode(serializer.serializeNotebook(data)), PY);

    // A cell added in the editor (no Fabric metadata) and a cell switched to SQL.
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'SELECT 1', 'sql'));
    const saved = new TextDecoder().decode(serializer.serializeNotebook(data));
    assert.ok(saved.includes('# MAGIC SELECT 1\n\n# METADATA ********************\n\n# META {\n# META   "language": "sparksql",\n# META   "language_group": "synapse_pyspark"\n# META }'), saved);
  });

  test('opening src/Notebooks/<Name>/<Name>.py shows the notebook editor; files in subfolders and other .py files open as text', async () => {
    const files = notebookFiles(root, 'Opened');
    await write(files.py, PY);
    const helper = vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Opened', 'docs', 'notes.py');
    await write(helper, 'x = 1\n');
    const plain = vscode.Uri.joinPath(root, 'src', 'helpers.py');
    await write(plain, 'x = 1\n');
    try {
      await vscode.commands.executeCommand('vscode.open', files.py);
      const notebook = vscode.window.activeNotebookEditor?.notebook;
      assert.strictEqual(notebook?.uri.toString(), files.py.toString());
      assert.strictEqual(notebook?.notebookType, FABRIC_NOTEBOOK_TYPE);
      assert.strictEqual(notebook?.cellAt(0).document.getText(), 'print("héllo")');

      for (const uri of [helper, plain]) {
        await vscode.commands.executeCommand('vscode.open', uri);
        assert.strictEqual(vscode.window.activeTextEditor?.document.uri.toString(), uri.toString());
        assert.strictEqual(vscode.window.activeNotebookEditor, undefined);
      }
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('Switch Between .py and .ipynb opens the other file in place, creating it if missing', async () => {
    const files = notebookFiles(root, 'Switched');
    await write(files.py, PY);
    try {
      await vscode.commands.executeCommand('vscode.open', files.py);
      assert.strictEqual(await switchNotebookFile(root, files.py).then(String), files.ipynb.toString());
      assert.ok(text(files.ipynb), 'the missing .ipynb is generated from the .py');
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.ipynb.toString());
      assert.ok(!openTabs().includes(files.py.toString()), 'the .py is closed: switched, not added');

      await switchNotebookFile(root, files.ipynb);
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.py.toString());
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.notebookType, FABRIC_NOTEBOOK_TYPE);
      assert.ok(!openTabs().includes(files.ipynb.toString()));

      await assert.rejects(switchNotebookFile(root, vscode.Uri.joinPath(root, 'src', 'helpers.py')), /Open a notebook/);
    } finally {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
  });

  test('Clear and Run All clears every output, then runs every cell; from the .py, in its .ipynb', async () => {
    const files = notebookFiles(root, 'Rerun');
    await write(files.py, TWO_CELLS);
    let runs = 0;
    const seenOutputs: number[] = [];
    // A kernel for Jupyter notebooks (the .ipynb), standing in for a local Python one.
    const controller = vscode.notebooks.createNotebookController('fabric-supersat-test-kernel', 'jupyter-notebook', 'Test Kernel');
    controller.supportedLanguages = ['python'];
    controller.executeHandler = async (cells) => {
      for (const cell of cells) {
        seenOutputs.push(cell.outputs.length);
        const execution = controller.createNotebookCellExecution(cell);
        execution.start();
        runs++;
        await execution.replaceOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(`run ${runs}`)]));
        execution.end(true);
      }
    };
    const outputs = (notebook: vscode.NotebookDocument) => notebook.getCells().map((c) => c.outputs.map((o) => new TextDecoder().decode(o.items[0].data)).join());
    const runner = registerIpynbRunner(() => root, 'fabric-supersat-test-runner');
    try {
      await vscode.commands.executeCommand('vscode.open', files.py);
      await switchNotebookFile(root, files.py); // Creates the .ipynb and opens it.
      const ipynb = vscode.window.activeNotebookEditor!.notebook;
      assert.strictEqual(ipynb.uri.toString(), files.ipynb.toString());
      await vscode.commands.executeCommand('notebook.selectKernel', { id: controller.id, extension: EXTENSION_FULL_ID });
      await vscode.commands.executeCommand('notebook.execute');
      await until(() => runs === 2);
      assert.deepStrictEqual(outputs(ipynb), ['run 1', 'run 2']);

      await vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup');
      await clearAndRunAll(ipynb.uri, root);
      await until(() => runs === 4);
      assert.deepStrictEqual(outputs(ipynb), ['run 3', 'run 4']);

      // From the .py: the .ipynb (with unsaved outputs, so it stays open) runs, in place of the .py.
      await vscode.commands.executeCommand('vscode.open', files.py);
      const py = vscode.window.activeNotebookEditor!.notebook;
      await clearAndRunAll(py.uri, root);
      await until(() => runs === 6);
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.ipynb.toString());
      assert.deepStrictEqual(outputs(ipynb), ['run 5', 'run 6']);
      assert.deepStrictEqual(seenOutputs, [0, 0, 0, 0, 0, 0], 'each cell had no outputs when it ran again');
      assert.ok(!openTabs().includes(files.py.toString()), 'the .ipynb replaced the .py');

      // The .py's own kernel does the same (registered here for this project folder).
      await vscode.commands.executeCommand('vscode.open', files.py);
      await vscode.commands.executeCommand('notebook.selectKernel', { id: 'fabric-supersat-test-runner', extension: EXTENSION_FULL_ID });
      await vscode.commands.executeCommand('notebook.cell.execute', { ranges: [{ start: 1, end: 2 }], document: files.py });
      await until(() => runs === 7);
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.ipynb.toString());
      assert.deepStrictEqual(outputs(ipynb), ['run 5', 'run 7'], 'only the cell run from the .py');

      await assert.rejects(clearAndRunAll(undefined), /Open a notebook/);
    } finally {
      controller.dispose();
      runner.dispose();
      await closeAllReverting();
    }
  });

  test('running a .py asks to save it first, then runs the same cells in its .ipynb', async () => {
    const files = notebookFiles(root, 'Runner');
    await write(files.py, TWO_CELLS);
    const ran: string[] = [];
    const execute = async (ipynb: vscode.Uri, ranges: readonly vscode.NotebookRange[]) => {
      ran.push(`${vscode.workspace.asRelativePath(ipynb)} ${ranges.map((r) => `${r.start}-${r.end}`).join(' ')}`);
    };
    try {
      await vscode.commands.executeCommand('vscode.open', files.py);
      let py = vscode.window.activeNotebookEditor!.notebook;
      assert.strictEqual(await runInIpynb(root, py, [1], { execute }).then(String), files.ipynb.toString());
      assert.deepStrictEqual(ran, [`${vscode.workspace.asRelativePath(files.ipynb)} 1-2`]);
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.ipynb.toString());
      assert.ok(!openTabs().includes(files.py.toString()), 'opened in place of the .py');

      // Unsaved changes in the .py: declining to save runs nothing; saving updates the .ipynb, then runs.
      await vscode.commands.executeCommand('vscode.open', files.py);
      py = vscode.window.activeNotebookEditor!.notebook;
      await editCell(py, 0, 'print("changed")');
      assert.strictEqual(await runInIpynb(root, py, 'all', { execute, confirmSave: async () => false }), undefined);
      assert.strictEqual(ran.length, 1);
      assert.ok(py.isDirty);
      let asked = 0;
      await runInIpynb(root, py, 'all', { execute, confirmSave: async () => ++asked > 0 });
      assert.strictEqual(asked, 1);
      assert.ok(text(files.py)!.includes('print("changed")'));
      assert.ok(text(files.ipynb)!.includes('print(\\"changed\\")'), 'the .ipynb was updated from the saved .py');
      assert.deepStrictEqual(ran.slice(1), [`${vscode.workspace.asRelativePath(files.ipynb)} 0-2`]);
      assert.deepStrictEqual(
        vscode.window.activeNotebookEditor?.notebook.getCells().map((c) => c.document.getText()),
        ['print("changed")', 'x = 2'],
        'the open .ipynb shows the .py\'s cells',
      );

      // Unsaved changes to the .ipynb's cells: it isn't updated, and nothing runs.
      const ipynb = vscode.window.activeNotebookEditor!.notebook;
      await editCell(ipynb, 1, 'x = 3');
      await vscode.commands.executeCommand('vscode.open', files.py, { viewColumn: vscode.ViewColumn.Beside });
      py = vscode.window.activeNotebookEditor!.notebook;
      await assert.rejects(runInIpynb(root, py, [0], { execute }), /unsaved changes to its cells/);
      assert.strictEqual(ran.length, 2);
      assert.strictEqual(vscode.window.activeNotebookEditor?.notebook.uri.toString(), files.ipynb.toString(), 'opened to see to');

      await assert.rejects(runInIpynb(root, ipynb, [0], { execute }), /Open a notebook's \.py/);
    } finally {
      await closeAllReverting();
    }
  });

  test('cell indexes run as ranges of consecutive cells', () => {
    assert.deepStrictEqual(
      toRanges([5, 1, 2, 3, 2, 8]).map((r) => [r.start, r.end]),
      [[1, 4], [5, 6], [8, 9]],
    );
    assert.deepStrictEqual(toRanges([]), []);
  });

  test('in a Python notebook, a cell added in the editor gets jupyter_python, not Spark', () => {
    const serializer = new FabricNotebookSerializer();
    const py = new TextDecoder().decode(
      serializer.serializeNotebook(serializer.deserializeNotebook(encode(PY.replace(/synapse_pyspark/g, 'jupyter_python')))),
    );
    const data = serializer.deserializeNotebook(encode(py));
    data.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'x = 1', 'python'));
    const saved = parseFabricPy(new TextDecoder().decode(serializer.serializeNotebook(data)));
    assert.deepStrictEqual(saved.cells[1].meta, { language: 'python', language_group: 'jupyter_python' });

    // Same when the notebook's only hint is its kernel (Fabric's Python kernel is "jupyter").
    const scratch = new TextDecoder().decode(serializer.serializeNotebook(serializer.deserializeNotebook(encode(
      formatFabricPy({ meta: ipynbToFabric(PYTHON_PORTAL_RUN.ipynb).meta, cells: [] }),
    ))));
    const empty = serializer.deserializeNotebook(encode(scratch));
    empty.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'x = 1', 'python'));
    assert.strictEqual(parseFabricPy(new TextDecoder().decode(serializer.serializeNotebook(empty))).cells[0].meta?.language_group, 'jupyter_python');
  });

  test('SQL cells: T-SQL opens as SQL and saves unchanged; new SQL cells get the notebook’s SQL dialect', () => {
    const serializer = new FabricNotebookSerializer();
    const save = (data: vscode.NotebookData) => parseFabricPy(new TextDecoder().decode(serializer.serializeNotebook(data)));
    const python = serializer.deserializeNotebook(encode(formatFabricPy(ipynbToFabric(PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb))));
    assert.strictEqual(python.cells[2].languageId, 'sql');
    assert.deepStrictEqual(save(python), ipynbToFabric(PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb));

    // A new SQL cell is T-SQL in a Python notebook...
    python.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '%%tsql\nSELECT 1', 'sql'));
    assert.deepStrictEqual(save(python).cells[3].meta, { language: 'sql', language_group: 'jupyter_python' });

    // ...and Spark SQL in a Spark notebook.
    const spark = serializer.deserializeNotebook(encode(PY));
    spark.cells.push(new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '%%sql\nSELECT 1', 'sql'));
    assert.deepStrictEqual(save(spark).cells[1].meta, { language: 'sparksql', language_group: 'synapse_pyspark' });
  });

  test('Spark SQL and T-SQL notebooks are told apart; only T-SQL in a .py and unknown files are refused', () => {
    const header = (prefix: string, kernel: string) =>
      `${prefix} Fabric notebook source\n\n${prefix} METADATA ********************\n\n` +
      `${prefix} META {\n${prefix} META   "kernel_info": {\n${prefix} META     "name": "${kernel}"\n${prefix} META   }\n${prefix} META }\n`;
    assert.strictEqual(unsupportedNotebook('Sales', 'notebook-content.sql', header('--', 'synapse_pyspark')), undefined);
    assert.strictEqual(sourceOnlyLanguage('notebook-content.sql', header('--', 'synapse_pyspark')), 'Spark SQL');
    assert.strictEqual(unsupportedNotebook('Report', 'notebook-content.sql', header('--', 'sqldatawarehouse')), undefined);
    assert.strictEqual(sourceOnlyLanguage('notebook-content.sql', header('--', 'sqldatawarehouse')), 'T-SQL');
    assert.strictEqual(sourceOnlyLanguage('notebook-content.scala', header('//', 'synapse_pyspark')), 'Scala');
    assert.strictEqual(sourceOnlyLanguage('notebook-content.r', header('#', 'synapse_pyspark')), 'SparkR');
    assert.strictEqual(sourceOnlyLanguage('notebook-content.py', PY), undefined);
    assert.match(
      unsupportedNotebook('Report', 'notebook-content.py', header('#', 'sqldatawarehouse'))!,
      /^"Report" is a T-SQL notebook stored by Fabric as notebook-content\.py .*normally stores T-SQL notebooks as notebook-content\.sql, which is supported for source control only\. T-SQL cells \(%%tsql\) in a Python notebook are supported\.$/,
    );
    assert.match(unsupportedNotebook('Old', 'notebook-content.cs', '// x')!, /isn't a notebook format the extension knows/);
    // A Python notebook with a T-SQL cell is fine.
    assert.strictEqual(unsupportedNotebook('Mixed', 'notebook-content.py', PYTHON_PORTAL_TSQL_LAKEHOUSE.py!), undefined);
    assert.strictEqual(unsupportedNotebook('Load', 'notebook-content.py', PY), undefined);
    assert.ok(isTsqlNotebook(TSQL_PORTAL_ENDPOINT.ipynb));
    assert.ok(!isTsqlNotebook(PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb), 'a Python notebook with a T-SQL cell');
    assert.strictEqual(ipynbLanguage(IPYNB), 'PySpark');
    assert.strictEqual(ipynbLanguage(PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb), 'Python');
    assert.strictEqual(ipynbLanguage(TSQL_PORTAL_ENDPOINT.ipynb), 'T-SQL');
    assert.ok(isFabricNotebookSource('-- Fabric notebook source\n'));
    assert.ok(isFabricNotebookSource('﻿\n// Fabric notebook source\r\n'));
    assert.ok(!isFabricNotebookSource(''));
    assert.ok(!isFabricNotebookSource('SELECT 1\n'));
  });

  const SQL_NOTEBOOK = '-- Fabric notebook source\n\n-- METADATA ********************\n\n-- META {\n-- META   "kernel_info": {\n-- META     "name": "synapse_pyspark"\n-- META   }\n-- META }\n\n-- CELL ********************\n\nSELECT 1\n';

  test('download keeps Spark SQL, T-SQL, Scala and SparkR notebooks for source control only: Fabric’s file as it is, no .ipynb', async () => {
    const tsql = SQL_NOTEBOOK.replace('synapse_pyspark', 'sqldatawarehouse');
    for (const [path, content] of [
      ['notebook-content.sql', SQL_NOTEBOOK],
      ['notebook-content.sql', tsql],
      ['notebook-content.scala', SQL_NOTEBOOK.replace(/^-- /gm, '// ')],
      ['notebook-content.r', SQL_NOTEBOOK.replace(/^-- /gm, '# ')],
    ] as const) {
      const name = `Job ${path.split('.').pop()}${content === tsql ? ' tsql' : ''}`;
      const { client } = fakeClient([json({ definition: { parts: [part(path, content.replace(/\n/g, '\r\n')), part('.platform', '{}')] } })]);
      const files = await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: name }, async () => true, { workspaceName: 'Dev' });
      const extension = path.split('.').pop() as 'sql' | 'scala' | 'r';
      assert.strictEqual(text(files!.sources[extension]), content, `${path}: written as Fabric exports it (LF line endings)`);
      assert.strictEqual(text(files!.py), undefined);
      assert.strictEqual(text(files!.ipynb), undefined);
      assert.ok(!(await changedSinceSync(await readSyncState(root, 'Dev'), name, content)), 'recorded as synced');
    }
    assert.deepStrictEqual((await listLocalNotebooks(root)).map((f) => f.name), ['Job r', 'Job scala', 'Job sql', 'Job sql tsql']);
  });

  test('real T-SQL, Spark SQL, SparkR and Scala notebooks download and upload byte for byte', async () => {
    for (const [name, extension, sample, language] of [
      ['T_SQL', 'sql', TSQL_API_EMPTY_CELL.sql!, 'T-SQL'],
      ['Spark_SQL', 'sql', SPARKSQL_API_ONE_CELL.sql!, 'Spark SQL'],
      ['SparkR', 'r', SPARKR_API_ONE_CELL.r!, 'SparkR'],
      ['scala', 'scala', SCALA_API_ONE_CELL.scala!, 'Scala'],
    ] as const) {
      const path = `notebook-content.${extension}`;
      assert.strictEqual(sourceOnlyLanguage(path, sample), language);
      assert.strictEqual(unsupportedNotebook(name, path, sample), undefined);
      assert.strictEqual(summarizeNotebook(path, sample).language, language);
      assert.strictEqual(summarizeNotebook(path, sample).cells, 1);
      const download = fakeClient([json({ definition: { parts: [part(path, sample), part('.platform', '{}')] } })]);
      const files = (await downloadNotebook(download.client, root, 'w1', { id: 'n1', displayName: name }, async () => true, { workspaceName: 'Dev' }))!;
      assert.strictEqual(text(files.sources[extension]), sample, name);
      assert.strictEqual(text(files.py), undefined, `${name}: a SparkR file starts like a .py, but isn't one`);
      assert.strictEqual(text(files.ipynb), undefined);

      const upload = fakeClient([json({ value: [{ id: 'n1', displayName: name, type: 'Notebook', workspaceId: 'w1' }] }), json({}, 200)]);
      assert.strictEqual(await uploadNotebook(upload.client, files, 'w1', async () => true), 'updated');
      const sent = (upload.bodies[1] as { definition: { parts: { path: string; payload: string }[] } }).definition.parts;
      assert.deepStrictEqual(sent.map((p) => [p.path, new TextDecoder().decode(fromBase64(p.payload))]), [[path, sample]], name);
    }
  });

  test('a real Scala notebook with a lakehouse and SQL endpoint: summarised from its // header, flagged for upload, kept byte for byte', async () => {
    const path = 'notebook-content.scala';
    const sample = SCALA_PORTAL_LAKEHOUSE_ENDPOINT.scala!;
    assert.strictEqual(unsupportedNotebook('Scala_LH', path, sample), undefined);
    assert.deepStrictEqual(summarizeNotebook(path, sample), {
      language: 'Scala',
      kernel: 'synapse_pyspark',
      cells: 2,
      defaultLakehouse: { id: IDS.lakehouse, name: 'lh_main', workspaceId: IDS.workspace },
      otherLakehouses: [],
      environment: undefined,
      warehouses: [{ id: IDS.endpoint, type: 'Lakewarehouse' }],
    });
    assert.ok(hasItemReferences({ part: path, text: sample }), 'the upload confirmation says its IDs are sent as they are');
    const download = fakeClient([json({ definition: { parts: [part(path, sample), part('.platform', '{}')] } })]);
    const files = (await downloadNotebook(download.client, root, 'w1', { id: 'n1', displayName: 'Scala_LH' }, async () => true, { workspaceName: 'Dev' }))!;
    assert.strictEqual(text(files.sources.scala), sample);
    assert.strictEqual(text(files.py), undefined);
  });

  test('a notebook whose language changed in Fabric loses its other files on download', async () => {
    const files = notebookFiles(root, 'Switch');
    await write(files.py, PY);
    await syncNotebookFiles(files, 'py');
    const { client } = fakeClient([json({ definition: { parts: [part('notebook-content.sql', SQL_NOTEBOOK)] } }), gitDefinition(PY)]);
    let asked = 0;
    await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Switch' }, async () => ++asked > 0);
    assert.strictEqual(asked, 1, 'the local copy is replaced only if confirmed');
    assert.strictEqual(text(files.sources.sql), SQL_NOTEBOOK);
    assert.strictEqual(text(files.py), undefined);
    assert.strictEqual(text(files.localIpynb), undefined);
    // And back to PySpark.
    await downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Switch' }, async () => true);
    assert.strictEqual(text(files.py), PY);
    assert.strictEqual(text(files.sources.sql), undefined);
  });

  test('download refuses a T-SQL notebook stored as notebook-content.py', async () => {
    const header = '# Fabric notebook source\n\n# METADATA ********************\n\n# META {\n# META   "kernel_info": {\n# META     "name": "sqldatawarehouse"\n# META   }\n# META }\n';
    const { client } = fakeClient([gitDefinition(header)]);
    await assert.rejects(
      downloadNotebook(client, root, 'w1', { id: 'n1', displayName: 'Endpoint Query' }, async () => true),
      /"Endpoint Query" is a T-SQL notebook stored by Fabric as notebook-content\.py/,
    );
    assert.strictEqual(text(notebookFiles(root, 'Endpoint Query').py), undefined);
  });

  test('upload sends a source-only notebook’s file as it is, without changing its IDs', async () => {
    const files = notebookFiles(root, 'Sales Query');
    const withLakehouse = SQL_NOTEBOOK.replace(
      '-- META   }\n-- META }',
      '-- META   },\n-- META   "dependencies": {\n-- META     "lakehouse": { "default_lakehouse": "lh-dev", "default_lakehouse_name": "Sales", "default_lakehouse_workspace_id": "w-dev" }\n-- META   }\n-- META }',
    );
    await write(files.sources.sql, withLakehouse.replace(/\n/g, '\r\n'));
    const references = new ReferenceMapper(async () => [{ id: 'lh-test', displayName: 'Sales' }], 'w-test');
    const { client, bodies } = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'Sales Query' }, 201)]);
    let told: { idChanges: readonly string[]; sourceOnly?: string } | undefined;
    const confirm = async (_e: unknown, _p: unknown, idChanges: readonly string[], content: { sourceOnly?: string }) => {
      told = { idChanges, sourceOnly: content.sourceOnly };
      return true;
    };
    assert.strictEqual(await uploadNotebook(client, files, 'w-test', confirm, { references, workspaceName: 'Test' }), 'created');
    assert.deepStrictEqual(told, { idChanges: [], sourceOnly: 'Spark SQL' });
    const sentPart = (bodies[1] as { definition: { parts: { path: string; payload: string }[] } }).definition.parts[0];
    assert.strictEqual(sentPart.path, 'notebook-content.sql');
    assert.strictEqual(new TextDecoder().decode(fromBase64(sentPart.payload)), withLakehouse, 'sent with LF line endings, IDs unchanged');
    assert.ok(!(await changedSinceSync(await readSyncState(root, 'Test'), 'Sales Query', withLakehouse)), 'recorded as synced');
  });

  test('upload refuses a source-only file that isn’t a notebook, has no cells, or sits next to another notebook file', async () => {
    const files = notebookFiles(root, 'Odd');
    await write(files.sources.scala, 'object Main\n');
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), /Odd\.scala isn't a Fabric notebook/);
    await write(files.sources.scala, '// Fabric notebook source\n');
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), /"Odd" has no cells to upload/);
    await write(files.py, PY);
    await assert.rejects(
      uploadNotebook(fakeClient([]).client, files, 'w1', async () => true),
      /"Odd" has more than one notebook file: Odd\.py, Odd\.scala\. Keep only the one/,
    );
  });

  test('a local T-SQL notebook in a .py is refused on upload', async () => {
    const tsql = PY.replace('# Fabric notebook source\n', '# Fabric notebook source\n\n# METADATA ********************\n\n# META {\n# META   "kernel_info": {\n# META     "name": "sqldatawarehouse"\n# META   }\n# META }\n');
    const files = notebookFiles(root, 'Report');
    await write(files.py, tsql);
    await assert.rejects(uploadNotebook(fakeClient([]).client, files, 'w1', async () => true), /"Report" is a T-SQL notebook/);
  });

  test('finds the project’s notebooks from either file, ignoring other files and folders', async () => {
    await write(notebookFiles(root, 'B Load').py, PY);
    await write(notebookFiles(root, 'A Only Ipynb').ipynb, IPYNB);
    await write(vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Misnamed', 'other.py'), PY);
    await write(vscode.Uri.joinPath(root, 'src', 'Notebooks', 'stray.py'), PY);
    assert.deepStrictEqual((await listLocalNotebooks(root)).map((f) => f.name), ['A Only Ipynb', 'B Load']);
    assert.deepStrictEqual(await listLocalNotebooks(vscode.Uri.parse('fss-nb-test:/no-such-project')), []);
  });

  test('Download All: replaces or skips local copies as chosen, and carries on past a notebook it can\'t download', async () => {
    await write(notebookFiles(root, 'Kept').py, 'local edits');
    const definitionResponses = () => [gitDefinition(PY)];
    const notebooks = [
      { id: 'n1', displayName: 'Kept' },
      { id: 'n2', displayName: 'a:b' }, // Can't be a folder name: fails before any request.
      { id: 'n3', displayName: 'New' },
    ];
    const progress: string[] = [];
    const { client } = fakeClient(definitionResponses());
    const skip = await downloadNotebooks(client, root, 'w1', notebooks, false, {
      onProgress: (name, done, total) => progress.push(`${done}/${total} ${name}`),
    });
    assert.deepStrictEqual(skip.done, ['New']);
    // A name that can't be a folder is the user's to fix in Fabric: skipped (a warning), not a failure.
    assert.deepStrictEqual(skip.skipped.map((f) => f.name), ['Kept', 'a:b']);
    assert.strictEqual(skip.skipped[0].reason, 'local copy kept');
    assert.match(skip.skipped[1].reason, /can't be saved as a folder/);
    assert.deepStrictEqual(skip.failed, []);
    assert.deepStrictEqual(progress, ['1/3 Kept', '2/3 a:b', '3/3 New']);
    assert.strictEqual(text(notebookFiles(root, 'Kept').py), 'local edits');

    const replace = await downloadNotebooks(fakeClient(definitionResponses()).client, root, 'w1', [notebooks[0]], true);
    assert.deepStrictEqual(replace.done, ['Kept']);
    assert.strictEqual(text(notebookFiles(root, 'Kept').py), PY);
  });

  test('Download All stops when cancelled', async () => {
    const result = await downloadNotebooks(fakeClient([]).client, root, 'w1', [{ id: 'n1', displayName: 'X' }], false, {
      isCancelled: () => true,
    });
    assert.deepStrictEqual(result, { done: [], skipped: [], failed: [], cancelled: true });
  });

  test('Delete All: deletes each notebook in Fabric, carries on past a failure, and forgets the deleted in the sync state', async () => {
    await recordSync(root, 'Sales', 'Load', PY, 'upload'); // recorded under the local name; Fabric's differs in case
    await recordSync(root, 'Sales', 'Gone', PY, 'download');
    await recordSync(root, 'Sales', 'Kept', PY, 'download');
    await write(notebookFiles(root, 'Load').py, PY);
    const { client, calls } = fakeClient([
      new Response(null, { status: 200 }),
      json({ errorCode: 'ItemNotFound', message: 'The requested item was not found' }, 404),
    ]);
    const result = await deleteNotebooks(
      client,
      'w1',
      [
        { id: 'n1', displayName: 'LOAD' },
        { id: 'n2', displayName: 'Gone' },
      ],
      { root, workspaceName: 'Sales' },
    );
    assert.deepStrictEqual(calls, ['DELETE /workspaces/w1/notebooks/n1', 'DELETE /workspaces/w1/notebooks/n2']);
    assert.deepStrictEqual(result.done, ['LOAD']);
    assert.deepStrictEqual(result.failed, [{ name: 'Gone', reason: 'The requested item was not found' }]);
    // Only the deleted notebook is forgotten, so "Upload Changed" uploads it again; local files stay.
    assert.deepStrictEqual(Object.keys((await readSyncState(root, 'Sales')).notebooks), ['Gone', 'Kept']);
    assert.strictEqual(text(notebookFiles(root, 'Load').py), PY);
  });

  test('the notebook cache: a folder per notebook, written whole by a refresh, then kept current by download, upload and delete; none started without one', async () => {
    const nb = (id: string, displayName: string) => ({ id, displayName, type: 'Notebook' as const, workspaceId: 'w1' });
    const cacheDir = vscode.Uri.joinPath(root, '.fabric-supersat', 'workspaces', 'Sales', 'notebooks-cache');
    const byName = async () => Object.fromEntries((await readNotebookCache(root, 'Sales'))!.notebooks.map((n) => [n.name, n]));
    await downloadNotebook(fakeClient([gitDefinition(PY)]).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true, { workspaceName: 'Sales' });
    assert.strictEqual(await readNotebookCache(root, 'Sales'), undefined, 'no refresh yet: a partial cache would look like the whole workspace');

    const first = await writeNotebookCache(root, 'Sales', [
      { notebook: nb('n1', 'Load'), gitPath: 'notebook-content.py', gitText: '# old\r\n' },
      { notebook: nb('n2', 'Gone'), gitPath: 'notebook-content.py', gitText: PY },
      { notebook: nb('n3', 'Later'), error: CANCELLED_ERROR, cancelled: true },
      { notebook: nb('n5', 'a/b'), gitPath: 'notebook-content.sql', gitText: '-- sql', unsupported: 'Spark SQL' },
    ]);
    assert.deepStrictEqual(first, { kept: [], missing: ['Later'] }, 'cancelled with no previous version');
    assert.strictEqual(text(vscode.Uri.joinPath(cacheDir, 'Load', 'notebook-content.py')), '# old\n', 'Fabric’s file, with LF line endings');
    assert.strictEqual(JSON.parse(text(vscode.Uri.joinPath(cacheDir, 'Load', 'cache-info.json'))!).id, 'n1');
    assert.strictEqual(text(vscode.Uri.joinPath(cacheDir, 'a%2Fb', 'notebook-content.sql')), '-- sql', 'unsafe names are encoded; Fabric’s file name is kept');
    let cache = await byName();
    assert.strictEqual(cachedSources((await readNotebookCache(root, 'Sales'))!, 'w1').find((r) => r.notebook.displayName === 'Later')?.cancelled, true);
    assert.strictEqual(cache['a/b'].gitText, '-- sql');

    await downloadNotebook(fakeClient([gitDefinition(PY)]).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true, { workspaceName: 'Sales' });
    const files = notebookFiles(root, 'New One');
    await write(files.py, PY);
    const created = fakeClient([json({ value: [] }), json({ id: 'n9', displayName: 'New One' }, 201)]);
    await uploadNotebook(created.client, files, 'w1', async () => true, { workspaceName: 'Sales' });
    await deleteNotebooks(fakeClient([new Response(null, { status: 200 })]).client, 'w1', [{ id: 'n2', displayName: 'GONE' }], { root, workspaceName: 'Sales' });
    cache = await byName();
    assert.deepStrictEqual(Object.keys(cache), ['a/b', 'Later', 'Load', 'New One']);
    assert.strictEqual(cache.Load.gitText, PY);
    assert.deepStrictEqual([cache['New One'].id, cache['New One'].gitText], ['n9', PY], 'what was uploaded, with the new ID');

    // A cancelled refresh keeps what it didn't reach, says so, and drops notebooks no longer in the workspace.
    const second = await writeNotebookCache(root, 'Sales', [
      { notebook: nb('n1', 'LOAD'), error: CANCELLED_ERROR, cancelled: true },
      { notebook: nb('n6', 'Unreached'), error: CANCELLED_ERROR, cancelled: true },
      { notebook: nb('n4', 'Fresh'), gitPath: 'notebook-content.py', gitText: PY },
    ]);
    assert.deepStrictEqual(second, { kept: ['LOAD'], missing: ['Unreached'] });
    cache = await byName();
    assert.deepStrictEqual(Object.keys(cache), ['Fresh', 'Load', 'Unreached']);
    assert.strictEqual(cache.Load.gitText, PY);
    assert.strictEqual(cache.Unreached.error, CANCELLED_ERROR);
  });

  test('Delete Notebook: offers only the choices that apply', () => {
    assert.deepStrictEqual(deleteScopes(true, true), ['Both', 'Local Only', 'Workspace Only']);
    assert.deepStrictEqual(deleteScopes(true, false), ['Local Only']);
    assert.deepStrictEqual(deleteScopes(false, true), ['Workspace Only']);
    assert.deepStrictEqual(deleteScopes(false, false), []);
  });

  test('Delete Notebook: Local Only, Workspace Only and Both; a refusal from Fabric leaves the local files', async () => {
    const workspace = { id: 'w1', name: 'Sales' };
    const remote = { id: 'n1', displayName: 'Load' };
    const files = notebookFiles(root, 'Load');
    const extra = vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Load', 'Load.yaml');
    const writeAll = async () => {
      await write(files.py, PY);
      await write(extra, 'description: ""\n');
      await syncNotebookFiles(files, 'py');
    };
    await writeAll();
    await recordSync(root, 'Sales', 'Load', PY, 'download');

    const refused = fakeClient([json({ errorCode: 'InsufficientPrivileges', message: 'Not allowed' }, 403)]);
    const failed = await deleteNotebook(refused.client, files, workspace, remote, 'Both');
    assert.match(failed.failed ?? '', /Not allowed/);
    assert.ok(text(files.py) && text(files.ipynb), 'local files kept when Fabric refuses');

    const both = fakeClient([new Response(null, { status: 200 })]);
    const result = await deleteNotebook(both.client, files, workspace, remote, 'Both');
    assert.deepStrictEqual(both.calls, ['DELETE /workspaces/w1/notebooks/n1']);
    assert.strictEqual(result.deletedFolders.length, 2);
    assert.strictEqual(text(files.py), undefined);
    assert.strictEqual(text(extra), undefined, 'the whole src/Notebooks/<Name>/ folder');
    assert.strictEqual(text(files.ipynb), undefined);
    assert.deepStrictEqual((await readSyncState(root, 'Sales')).notebooks, {}, 'forgotten in the sync state');

    await writeAll();
    const none = fakeClient([]);
    await deleteNotebook(none.client, files, workspace, undefined, 'Local Only');
    assert.deepStrictEqual(none.calls, [], 'Local Only sends nothing to Fabric');
    assert.strictEqual(text(files.py), undefined);

    await writeAll();
    const workspaceOnly = fakeClient([new Response(null, { status: 200 })]);
    await deleteNotebook(workspaceOnly.client, files, workspace, remote, 'Workspace Only');
    assert.deepStrictEqual(workspaceOnly.calls, ['DELETE /workspaces/w1/notebooks/n1']);
    assert.strictEqual(text(files.py), PY, 'Workspace Only keeps the local files');
  });

  test('Upload All: plans overwrite vs create by name, skips what can’t be uploaded, then uploads the rest', async () => {
    await write(notebookFiles(root, 'Existing').py, PY);
    await write(notebookFiles(root, 'Brand New').py, PY);
    await write(notebookFiles(root, 'Plain Python').py, 'print("not a notebook")\n');
    const local = await listLocalNotebooks(root);
    const { client, calls } = fakeClient([
      json({ value: [{ id: 'n1', displayName: 'existing' }] }),
      json({ id: 'n9', displayName: 'Brand New' }, 201),
      new Response(null, { status: 200 }),
    ]);
    const plan = await planUploads(client, 'w1', local);
    assert.deepStrictEqual(
      plan.uploads.map((u) => [u.files.name, u.existing?.id]),
      [
        ['Brand New', undefined],
        ['Existing', 'n1'],
      ],
    );
    assert.deepStrictEqual(plan.skipped.map((s) => s.name), ['Plain Python']);
    assert.match(plan.skipped[0].reason, /isn't a Fabric notebook/);

    const result = await runUploads(client, 'w1', plan.uploads);
    assert.deepStrictEqual(result, { done: ['Brand New', 'Existing'], skipped: [], failed: [], cancelled: false });
    assert.deepStrictEqual(calls, [
      'GET /workspaces/w1/notebooks',
      'POST /workspaces/w1/notebooks',
      'POST /workspaces/w1/notebooks/n1/updateDefinition',
    ]);
  });

  test('Upload All carries on past a notebook Fabric rejects', async () => {
    await write(notebookFiles(root, 'One').py, PY);
    await write(notebookFiles(root, 'Two').py, PY);
    const uploads = (await listLocalNotebooks(root)).map((files) => ({ files, content: { part: 'notebook-content.py', text: PY }, description: '', folder: '', existing: undefined }));
    const { client } = fakeClient([
      json({ errorCode: 'ItemDisplayNameAlreadyInUse', message: 'Name in use' }, 400),
      json({ id: 'n2', displayName: 'Two' }, 201),
    ]);
    const result = await runUploads(client, 'w1', uploads);
    assert.deepStrictEqual(result.done, ['Two']);
    assert.deepStrictEqual(result.failed, [{ name: 'One', reason: 'Name in use' }]);
  });

  test('the .py is the source of truth: a newer .py (e.g. after git discard or pull) regenerates the .ipynb', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.ipynb, IPYNB);
    await write(files.py, PY.replace('print("héllo")', 'print("from git")'));
    assert.strictEqual(await refreshIpynbIfStale(files), true);
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].source, ['print("from git")']);

    // Now the .ipynb is newer: nothing to do.
    assert.strictEqual(await refreshIpynbIfStale(files), false);

    // Git restores the original .py: the cell's earlier outputs are gone with the old .ipynb,
    // but the .ipynb follows the .py again.
    await write(files.py, PY);
    assert.strictEqual(await refreshIpynbIfStale(files), true);
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].source, ['print("héllo")']);
  });

  test('a fresh clone (a .py with no .ipynb) gets its .ipynb; a lone .ipynb or a plain .py is left alone', async () => {
    const files = notebookFiles(root, 'Cloned');
    await write(files.py, PY);
    assert.strictEqual(await refreshIpynbIfStale(files), true);
    assert.ok(isFabricIpynb(text(files.ipynb)!));

    const lone = notebookFiles(root, 'Lone');
    await write(lone.ipynb, IPYNB);
    assert.strictEqual(await refreshIpynbIfStale(lone), false);

    const plain = notebookFiles(root, 'Plain');
    await write(plain.py, 'print("not a notebook")\n');
    await assert.rejects(refreshIpynbIfStale(plain), NotFabricNotebookError);
    assert.strictEqual(text(plain.ipynb), undefined);
  });

  test('unchanged content isn’t rewritten, and the extension’s own writes are recognised', async () => {
    const files = notebookFiles(root, 'Load');
    const known = new KnownText();
    try {
      await write(files.py, PY);
      assert.strictEqual(await syncNotebookFiles(files, 'py'), true);
      assert.ok(known.isKnown(files.ipynb.toString(), text(files.ipynb)), 'the .ipynb, as the extension wrote it');
      assert.ok(!known.isKnown(files.py.toString(), text(files.py)), 'the .py was written by the test, not the extension');
    } finally {
      known.dispose();
    }

    const before = (await vscode.workspace.fs.stat(files.ipynb)).mtime;
    assert.strictEqual(await syncNotebookFiles(files, 'py'), false);
    assert.strictEqual((await vscode.workspace.fs.stat(files.ipynb)).mtime, before);
    assert.strictEqual(await syncNotebookFiles(files, 'ipynb'), false, 'the .py generated from the .ipynb is the same');
  });

  test('a notebook with no cells never replaces one with cells (e.g. a .py emptied, or read half-written)', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    await write(files.ipynb, IPYNB);
    for (const empty of ['', `${FABRIC_PY_HEADER}\n`]) {
      await write(files.py, empty);
      await assert.rejects(syncNotebookFiles(files, 'py'), EmptyNotebookError);
      assert.strictEqual(text(files.ipynb), IPYNB, 'the .ipynb keeps its cells and outputs');
    }
    // The same the other way: an .ipynb with no cells doesn't empty the .py.
    await write(files.py, PY);
    const emptyIpynb = JSON.parse(IPYNB);
    emptyIpynb.metadata.microsoft = { language: 'python', language_group: 'synapse_pyspark' };
    emptyIpynb.cells = [];
    await write(files.ipynb, JSON.stringify(emptyIpynb));
    await assert.rejects(syncNotebookFiles(files, 'ipynb'), EmptyNotebookError);
    assert.strictEqual(text(files.py), PY);
    // With nothing to lose, an empty notebook still syncs (e.g. a brand-new .py).
    const fresh = notebookFiles(root, 'Fresh');
    await write(fresh.py, '');
    assert.strictEqual(await syncNotebookFiles(fresh, 'py'), true);
    assert.strictEqual(JSON.parse(text(fresh.ipynb)!).cells.length, 0);
  });

  test('raw (and other non-Fabric) cells in the .ipynb: syncing to the .py is refused, and the .py is left alone', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    const ipynb = JSON.parse(IPYNB);
    ipynb.cells.push({ cell_type: 'raw', id: 'r1', metadata: {}, source: ['some text'] });
    await write(files.ipynb, JSON.stringify(ipynb));
    await assert.rejects(syncNotebookFiles(files, 'ipynb'), (err: Error) => {
      assert.ok(err instanceof NonFabricCellsError && err instanceof NotebookFormatError);
      assert.deepStrictEqual(err.cellTypes, { raw: 1 });
      assert.match(err.message, /The \.ipynb has 1 raw cell; Fabric notebooks only have code and markdown cells\. Change it to code or markdown, or delete it\./);
      return true;
    });
    assert.strictEqual(text(files.py), PY);
    assert.throws(() => ipynbToFabric(JSON.stringify(ipynb)), NonFabricCellsError);
  });

  test('the .py is the source of truth: rewriting the .ipynb from it removes raw cells, and says so', async () => {
    const dropped: DroppedCells[] = [];
    const listening = onNonFabricCellsDropped((d) => dropped.push(d));
    try {
      const files = notebookFiles(root, 'Load');
      const ipynb = JSON.parse(IPYNB);
      ipynb.cells.push({ cell_type: 'raw', id: 'r1', metadata: {}, source: ['some text'] });
      await write(files.ipynb, JSON.stringify(ipynb));
      await write(files.py, PY.replace('print("héllo")', 'print("changed")'));
      assert.strictEqual(await syncNotebookFiles(files, 'py'), true);
      assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells.map((c: { cell_type: string }) => c.cell_type), ['code']);
      assert.deepStrictEqual(dropped.map((d) => [d.files.name, d.cellTypes]), [['Load', { raw: 1 }]]);
      assert.match(
        droppedCellsMessage(dropped[0]),
        /^Load\.ipynb had 1 raw cell, which was removed when it was updated from Load\.py: the \.py is the source of truth/,
      );

      // Downloading again (which replaces the .ipynb from Fabric's .py) says so too.
      await write(files.ipynb, JSON.stringify(ipynb));
      await downloadNotebook(fakeClient([gitDefinition(PY)]).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
      assert.strictEqual(dropped.length, 2);
    } finally {
      listening.dispose();
    }
  });

  test('syncs of the same notebook run one at a time (e.g. a save and a command at once)', async () => {
    const files = notebookFiles(root, 'Load');
    await write(files.py, PY);
    // Both start before either has written: one at a time, the second finds the .ipynb already current.
    assert.deepStrictEqual(await Promise.all([syncNotebookFiles(files, 'py'), syncNotebookFiles(files, 'py')]), [true, false]);
  });

  test('Windows line endings: a CRLF .py syncs, keeps its CRLF when rewritten, and uploads as LF', async () => {
    const files = notebookFiles(root, 'Load');
    const crlf = PY.replace(/\n/g, '\r\n');
    await write(files.py, crlf);
    assert.strictEqual(await syncNotebookFiles(files, 'py'), true);
    assert.deepStrictEqual(JSON.parse(text(files.ipynb)!).cells[0].source, ['print("héllo")'], 'cell sources have no CR');
    // Regenerating the .py from the .ipynb changes nothing but line endings, so it isn't rewritten.
    assert.strictEqual(await syncNotebookFiles(files, 'ipynb'), false);
    assert.strictEqual(text(files.py), crlf);
    // A real change is written with the file's own (CRLF) line endings.
    const ipynb = JSON.parse(text(files.ipynb)!);
    ipynb.cells[0].source = ['print("changed")'];
    await write(files.ipynb, JSON.stringify(ipynb, undefined, 1));
    assert.strictEqual(await syncNotebookFiles(files, 'ipynb'), true);
    assert.strictEqual(text(files.py), crlf.replace('print("héllo")', 'print("changed")'));
    // Fabric gets LF.
    const { client, bodies } = fakeClient([json({ value: [{ id: 'n1', displayName: 'Load' }] }), new Response(null, { status: 200 })]);
    await uploadNotebook(client, files, 'w1', async () => true);
    assert.deepStrictEqual(bodies[1], { definition: { parts: [part('notebook-content.py', PY.replace('print("héllo")', 'print("changed")'))] } });
  });

  test('download keeps a local CRLF .py’s line endings, so git sees no change', async () => {
    const files = notebookFiles(root, 'Load');
    const crlf = PY.replace(/\n/g, '\r\n');
    await write(files.py, crlf);
    await downloadNotebook(fakeClient([gitDefinition(PY)]).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
    assert.strictEqual(text(files.py), crlf);
  });

  test('the notebook editor keeps the file’s line endings, and writes cell text typed with CRLF as the file’s', () => {
    const serializer = new FabricNotebookSerializer();
    const crlf = PY.replace(/\n/g, '\r\n');
    const data = serializer.deserializeNotebook(encode(crlf));
    assert.strictEqual(new TextDecoder().decode(serializer.serializeNotebook(data)), crlf);
    data.cells[0].value = 'a = 1\r\nb = 2';
    const saved = new TextDecoder().decode(serializer.serializeNotebook(data));
    assert.ok(saved.includes('a = 1\r\nb = 2\r\n'), JSON.stringify(saved));
    assert.ok(!/[^\r]\n/.test(saved), 'every line ends in CRLF');
    // An LF file stays LF, even if a cell's text has CRLF.
    const lf = serializer.deserializeNotebook(encode(PY));
    lf.cells[0].value = 'a = 1\r\nb = 2';
    assert.ok(!new TextDecoder().decode(serializer.serializeNotebook(lf)).includes('\r'));
  });

  test('unknown header keys are left out: on download, on upload, and when saving in the notebook editor', async () => {
    const withExtra = PY.replace(
      '# Fabric notebook source\n',
      '# Fabric notebook source\n\n# METADATA ********************\n\n# META {\n# META   "kernel_info": {\n# META     "name": "synapse_pyspark"\n# META   },\n# META   "future_key": true\n# META }\n',
    );
    const known = withExtra.replace(',\n# META   "future_key": true', '');
    const files = notebookFiles(root, 'Load');
    await downloadNotebook(fakeClient([gitDefinition(withExtra)]).client, root, 'w1', { id: 'n1', displayName: 'Load' }, async () => true);
    assert.strictEqual(text(files.py), known);

    await write(files.py, withExtra);
    const { client, bodies } = fakeClient([json({ value: [{ id: 'n1', displayName: 'Load' }] }), new Response(null, { status: 200 })]);
    await uploadNotebook(client, files, 'w1', async () => true);
    assert.deepStrictEqual(bodies[1], { definition: { parts: [part('notebook-content.py', known)] } });

    const serializer = new FabricNotebookSerializer();
    assert.strictEqual(new TextDecoder().decode(serializer.serializeNotebook(serializer.deserializeNotebook(encode(withExtra)))), known);
  });
});

suite('Download Notebook: the open notebook', () => {
  const root = vscode.Uri.file('/project');
  const nb = (displayName: string) => ({ id: `id-${displayName}`, displayName, type: 'Notebook' as const, workspaceId: 'ws' });
  const items = [nb('Load Sales'), nb('Other')];

  test('either of a notebook\'s files gives that notebook, with the workspace\'s notebook of that name', () => {
    const py = openNotebookToDownload(root, vscode.Uri.joinPath(root, 'src/Notebooks/Load Sales/Load Sales.py'), items);
    assert.strictEqual(py?.files.name, 'Load Sales');
    assert.strictEqual(py?.kind, 'py');
    assert.strictEqual(py?.remote?.id, 'id-Load Sales');
    const ipynb = openNotebookToDownload(root, vscode.Uri.joinPath(root, '.fabric-supersat/Notebooks/load sales/load sales.ipynb'), items);
    assert.strictEqual(ipynb?.kind, 'ipynb');
    assert.strictEqual(ipynb?.remote?.id, 'id-Load Sales', 'matched ignoring case, as upload does');
  });

  test('a notebook the workspace doesn\'t have is given without its remote', () => {
    const local = openNotebookToDownload(root, vscode.Uri.joinPath(root, 'src/Notebooks/New/New.py'), items);
    assert.strictEqual(local?.files.name, 'New');
    assert.strictEqual(local?.remote, undefined);
  });

  test('no file, or one that isn\'t a notebook\'s, gives nothing (the list opens)', () => {
    assert.strictEqual(openNotebookToDownload(root, undefined, items), undefined);
    assert.strictEqual(openNotebookToDownload(root, vscode.Uri.joinPath(root, 'src/helpers.py'), items), undefined);
    assert.strictEqual(openNotebookToDownload(root, vscode.Uri.joinPath(root, 'src/Notebooks/Load Sales/other.py'), items), undefined);
  });
});

suite('Opening what a download got', () => {
  function fakeUi(openWhenDone?: boolean) {
    const calls: string[] = [];
    const clicks: (() => unknown)[] = [];
    return {
      calls,
      clicks,
      open: async () => void calls.push('open'),
      ui: {
        openWhenDone,
        notify: (level: string, message: string, buttons: readonly string[], onChoice?: (choice: string) => unknown) => {
          calls.push(`${level}: ${message} [${buttons.join(', ')}]`);
          if (onChoice) {
            clicks.push(() => onChoice(buttons[0]));
          }
        },
      },
    };
  }

  test('opens it by default, without a message', async () => {
    const { calls, open, ui } = fakeUi(true);
    await finishDownload('Downloaded notebook "A" from Dev.', 'Open Notebook', open, ui);
    assert.deepStrictEqual(calls, ['open']);
  });

  test('with the setting off, a notification offers to open it', async () => {
    const { calls, clicks, open, ui } = fakeUi(false);
    await finishDownload('Downloaded notebook "A" from Dev.', 'Open Notebook', open, ui);
    assert.deepStrictEqual(calls, ['info: Downloaded notebook "A" from Dev. [Open Notebook]']);
    await clicks[0]();
    assert.deepStrictEqual(calls.slice(1), ['open']);
  });

  test('the setting defaults to on, and is read when not given', async () => {
    const settings = vscode.workspace.getConfiguration(ID_PREFIX);
    assert.strictEqual(settings.inspect<boolean>('downloads.openWhenDone')?.defaultValue, true);
    await settings.update('downloads.openWhenDone', false, vscode.ConfigurationTarget.Global);
    try {
      const { calls, open, ui } = fakeUi();
      await finishDownload('Downloaded environment "E" from Dev.', 'Show in Explorer', open, ui);
      assert.deepStrictEqual(calls, ['info: Downloaded environment "E" from Dev. [Show in Explorer]']);
    } finally {
      await settings.update('downloads.openWhenDone', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
