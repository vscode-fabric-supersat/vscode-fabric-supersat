// Live tests: the extension's own commands against three dedicated Fabric workspaces (Dev, Test,
// Prod), defined by `defineLiveSuite` for the host they run in: desktop VS Code signed in with
// the Azure CLI (live.test.ts, `npm run test:live`), or VS Code for the Web signed in with a
// pasted token (src/test/web/live.ts, `npm run test:live-web`). See
// docs/development/tests.md, "Live Tests"; never part of `npm test`. Prompts are answered by
// rule (prompts.ts), and the results checked in the project folder and in Fabric, through a REST
// client of the tests' own (fabricRest.ts). Tests run in order and build on each other.
// Everything they make has the prefix in safety.ts, and teardown deletes it all. No Node APIs:
// it runs in a browser too.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { deletableItems, NEWEST_WINDOW_MS, splitStagingSets, type StagingSet, stagingSets, stagingSetTime } from '../../dataflows/staging';
import type { StagingDeleteResult } from '../../features/dataflowStaging';
import { workspaceLabels } from '../../items/cache';
import { type LiveConfig, PUBLISH_VARIABLE, SAME_NAME_VARIABLE } from './config';
import { type LiveFabric, type Item, type Workspace } from './fabricRest';
import { checkWorkspaces, deleteMade, PREFIX, runName, STAGING_OLD_DATAFLOW, type LiveWorkspaces, SAME_NAME, SAME_NAME_RENAMED, type SameNamePair, sameNamePair } from './safety';
import { type Answered, confirm, confirmPick, confirmType, dismiss, format, pick, type Prompt, Prompts, press, strip, type } from './prompts';
import { waitFor } from './waitFor';

/** Where the suite runs, and how it reaches Fabric. */
export interface LiveHost {
  /** `desktop`: signed in with the Azure CLI; `web`: VS Code for the Web, with a pasted token. */
  kind: 'desktop' | 'web';
  config: LiveConfig;
  /** The tests' own REST client; on the web, its token is also the one pasted. */
  fabric: LiveFabric;
}

const EXTENSION_ID = 'vscode-fabric-supersat.vscode-fabric-supersat';
let host: LiveHost;
let config: LiveConfig;
let fabric: LiveFabric;
let DEV: string;
let TEST: string;
let PROD: string;
const LAKEHOUSE = `${PREFIX}Lakehouse`;
/** Attached as another lakehouse. Like LAKEHOUSE, in Dev and Test only. */
const OTHER = `${PREFIX}Other`;
const PYSPARK = `${PREFIX}PySpark`;
const PYTHON = `${PREFIX}Python`;
const SQL = `${PREFIX}SparkSQL`;
const EMPTY = `${PREFIX}Empty`;
const ENV = `${PREFIX}Env`;
const ENV2 = `${PREFIX}Env2`;
const DATAFLOW = `${PREFIX}Dataflow`;
const DATAFLOW2 = `${PREFIX}Dataflow2`;
const DATAFLOW3 = `${PREFIX}Dataflow3`;
const DATAFLOW4 = `${PREFIX}Dataflow4`;
const DATAFLOW_DEST = `${PREFIX}DataflowDest`;
/** The start of the name of the dataflow made in Prod after STAGING_OLD_DATAFLOW's is deleted, so Fabric makes a new staging set next to the old one. */
const STAGING_DATAFLOW = `${PREFIX}StagingDataflow`;
/** The command's title, as its prompts show it: a rule matches the exact wording. */
const DELETE_OLD_STAGING_TITLE = 'Delete Old Dataflow Staging Items';
const LIBRARY = 'live_helper.py';
/** The custom library's content: non-ASCII, to show it comes back byte for byte. */
const LIBRARY_TEXT = 'def greet():\n    return "héllo from the live tests"\n';
/** A notebook only in Fabric, made through the REST client: the item the suite didn't upload. */
const FABRIC_ONLY = `${PREFIX}FabricOnly`;
const FOLDER = `${PREFIX}Folder`;
const SUBFOLDER = `${PREFIX}Sub`;
const DESCRIPTION = 'Made by the live tests';

/** A PySpark notebook as Fabric's Git format has it, with one cell. */
/** A dataflow's definition: one query reading a table of the lakehouse (its IDs in the M code, as Fabric writes them). */
const dataflowParts = (workspaceId: string, lakehouseId: string) => ({
  'queryMetadata.json': JSON.stringify({
    formatVersion: '202502',
    name: DATAFLOW,
    queriesMetadata: { Sales: { queryId: '6a1f3c52-5c38-4d3c-9d0e-0d7b0e6c1a01', queryName: 'Sales', loadEnabled: false } },
  }),
  'mashup.pq': [
    'section Section1;',
    'shared Sales = let',
    '  Source = Lakehouse.Contents([]),',
    `  #"Navigation 1" = Source{[workspaceId = "${workspaceId}"]}[Data],`,
    `  #"Navigation 2" = #"Navigation 1"{[lakehouseId = "${lakehouseId}"]}[Data],`,
    '  #"Navigation 3" = #"Navigation 2"{[Id = "sales", ItemKind = "Table"]}[Data]',
    'in',
    '  #"Navigation 3";',
    '',
  ].join('\n'),
});

/** A dataflow with one lakehouse data destination, as Microsoft's Data destinations page writes one (by ID). */
const destinationParts = (workspaceId: string, lakehouseId: string) => ({
  'queryMetadata.json': JSON.stringify({
    formatVersion: '202502',
    name: DATAFLOW_DEST,
    queriesMetadata: {
      Orders: { queryId: '6a1f3c52-5c38-4d3c-9d0e-0d7b0e6c1a02', queryName: 'Orders' },
      Orders_DataDestination: { queryId: '6a1f3c52-5c38-4d3c-9d0e-0d7b0e6c1a03', queryName: 'Orders_DataDestination', isHidden: true, loadEnabled: false },
    },
  }),
  'mashup.pq': [
    'section Section1;',
    '[DataDestinations = {[Definition = [Kind = "Reference", QueryName = "Orders_DataDestination", IsNewTarget = true], Settings = [Kind = "Automatic", TypeSettings = [Kind = "Table"]]]}]',
    'shared Orders = #table({"Id"}, {{1}});',
    'shared Orders_DataDestination = let',
    '  Pattern = Lakehouse.Contents([CreateNavigationProperties = false, EnableFolding = false]),',
    `  Navigation_1 = Pattern{[workspaceId = "${workspaceId}"]}[Data],`,
    `  Navigation_2 = Navigation_1{[lakehouseId = "${lakehouseId}"]}[Data],`,
    '  TableNavigation = Navigation_2{[Id = "orders", ItemKind = "Table"]}?[Data]?',
    'in',
    '  TableNavigation;',
    '',
  ].join('\n'),
});

const pysparkPy = (code: string) => `# Fabric notebook source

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
/** A Spark SQL notebook as Fabric's Git format has it, with one cell (src/test/suite/fixtures/fabricSamples.ts). */
const sparkSql = (code: string) => `-- Fabric notebook source

-- METADATA ********************

-- META {
-- META   "kernel_info": {
-- META     "name": "synapse_pyspark"
-- META   },
-- META   "dependencies": {}
-- META }

-- CELL ********************

${code}

-- METADATA ********************

-- META {
-- META   "language": "sparksql",
-- META   "language_group": "synapse_pyspark"
-- META }
`;

const prompts = new Prompts();
let ws: LiveWorkspaces;
let root: vscode.Uri;
/** The staging sets made in Prod for the staging test, in the background from suiteSetup on, or why they couldn't be. */
let stagingSetup: Promise<{ sets: StagingSet[] } | { error: string }>;
/** Set by teardown: the background setup stops waiting. */
let stagingStopped = false;

/**
 * Makes an old and a new staging set in `workspaceId`, for the staging test, while the other
 * tests run (it takes about 4 minutes, mostly waiting): the runner made STAGING_OLD_DATAFLOW
 * (`prepareLiveRun`), so Fabric makes its set; that dataflow is deleted, leaving the set old;
 * once the newest-set window has passed, STAGING_DATAFLOW gets a new set. REST calls only: no
 * command or prompt, which run one at a time in the tests. Returns the workspace's sets.
 */
async function prepareStagingSets(workspaceId: string): Promise<StagingSet[]> {
  const log = (line: string) => console.log(`  [staging sets in ${PROD}] ${line}`);
  const until = async <T>(what: string, check: () => Promise<T | false>, timeoutMs: number): Promise<T> => {
    const value = await waitFor(async () => stagingStopped || (await check()), { what, timeoutMs, intervalMs: 5000 });
    if (stagingStopped) {
      throw new Error('the suite ended first');
    }
    return value as T;
  };
  // A set's lakehouse and warehouse can appear seconds apart: wait for both.
  const setsAfter = (after: number, what: string) =>
    until(
      what,
      async () => {
        const found = stagingSets(await fabric.items(workspaceId));
        const made = found.filter((s) => s.time > after);
        return made.length > 0 && made.every((s) => ['Lakehouse', 'Warehouse'].every((t) => s.items.some((i) => i.type === t))) && found;
      },
      5 * 60_000,
    );
  const oldFlow =
    (await fabric.items(workspaceId, 'Dataflow')).find((i) => i.displayName.startsWith(STAGING_OLD_DATAFLOW)) ?? (await fabric.createDataflow(workspaceId, runName(STAGING_OLD_DATAFLOW)));
  const old = await setsAfter(0, `a staging set for ${STAGING_OLD_DATAFLOW}`);
  await fabric.deleteItem(workspaceId, oldFlow.id);
  // A set made within NEWEST_WINDOW_MS of the newest counts as the newest (kept); 15 s for the clocks.
  const at = old[0].time + NEWEST_WINDOW_MS + 15_000;
  const newFlow = runName(STAGING_DATAFLOW);
  log(`old set ${stagingSetTime(old[0])}; ${newFlow} in ${Math.max(0, Math.round((at - Date.now()) / 1000))} s`);
  await until('the newest-set window to pass', async () => Date.now() >= at, at - Date.now() + 10_000);
  await fabric.createDataflow(workspaceId, newFlow);
  const sets = await setsAfter(old[0].time, `a new staging set for ${newFlow}`);
  log(`new set ${stagingSetTime(sets[0])}: ready`);
  return sets;
}
const id = (name: string) => ({ [DEV]: ws.dev.id, [TEST]: ws.test.id, [PROD]: ws.prod.id })[name];
const file = (...path: string[]) => vscode.Uri.joinPath(root, ...path);
const nb = (name: string, ext = '.py') => file('src', 'Notebooks', name, `${name}${ext}`);
const ipynb = (name: string) => file('.fabric-supersat', 'Notebooks', name, `${name}.ipynb`);
const envFile = (name: string) => file('src', 'Environments', name, 'Setting', 'Sparkcompute.yml');
const library = (name: string) => file('src', 'Environments', name, 'Libraries', 'CustomLibraries', LIBRARY);
/** A file's bytes, as numbers (a `Buffer` on desktop and a `Uint8Array` on the web compare alike). */
const readBytes = async (uri: vscode.Uri) => Array.from(await vscode.workspace.fs.readFile(uri));
const utf8 = (text: string) => Array.from(new TextEncoder().encode(text));
const read = async (uri: vscode.Uri) => new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
const write = (uri: vscode.Uri, text: string) => vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
const exists = (uri: vscode.Uri) => vscode.workspace.fs.stat(uri).then(() => true, () => false);
const lf = (s: string) => s.replace(/\r\n/g, '\n');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const closeEditors = () => vscode.commands.executeCommand('workbench.action.closeAllEditors');

interface RunOptions {
  args?: unknown[];
  /** The rules answering the command's prompts (prompts.ts). */
  answer?: Parameters<Prompts['during']>[0];
}

/** Does `task` with `rules`, prints what it showed, and fails on anything the rules didn't expect. */
async function act<T>(what: string, rules: RunOptions['answer'], task: () => Thenable<T>): Promise<Answered<T>> {
  const answered = await prompts.during(rules ?? [], task);
  console.log(`  > ${what}\n${answered.prompts.map((p) => `    ${format(p)}`).join('\n')}`);
  assert.deepStrictEqual(answered.problems, [], `prompts in ${what} that the rules didn't expect`);
  return answered;
}
/** Runs a command with its rules (see `act`). */
function run<T = unknown>(command: string, options: RunOptions = {}): Promise<Answered<T>> {
  return act(command, options.answer, () => vscode.commands.executeCommand<T>(`fabric-supersat.${command}`, ...(options.args ?? [])));
}
/** Replaces a text in a file through its editor and saves it there, as a person would. */
async function editAndSave(uri: vscode.Uri, from: string | RegExp, to: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  // An open document follows a write on disk (e.g. by the extension) a moment later.
  if (!doc.isDirty) {
    await waitFor(async () => doc.getText() === (await read(uri)), { what: `the open ${uri.path} to match the file` });
  }
  const text = doc.getText();
  const changed = text.replace(from, to);
  assert.notStrictEqual(changed, text, `${uri.path} has ${String(from)}`);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), changed);
  assert.ok(await vscode.workspace.applyEdit(edit));
  assert.ok(await doc.save());
}
/** The other lakehouse's entry in a notebook's <Name>.yaml, in `workspace`. */
const otherEntry = (workspace: string) => `- name: "${OTHER}"\n    workspace: "${workspace}"`;
/** The ID of a workspace's item. */
async function itemId(workspace: LiveWorkspaces[keyof LiveWorkspaces], type: string, name: string): Promise<string> {
  const item = await fabric.item(workspace.id, type, name);
  assert.ok(item, `${type} ${name} in ${workspace.displayName}`);
  return item.id;
}
const notified = (shown: Prompt[], re: RegExp) => shown.some((p) => re.test(p.text));
const errors = (shown: Prompt[]) => shown.filter((p) => p.level === 'error' || (p.level === 'warning' && /could not proceed|failed/.test(p.text)));
const noErrors = (shown: Prompt[]) => assert.deepStrictEqual(errors(shown).map(format), []);

async function notebookIn(workspace: string, name: string): Promise<Item | undefined> {
  return fabric.item(id(workspace), 'Notebook', name);
}
/** A notebook in Fabric and its Git-format content (LF); the workspace by one of the three names, or itself. */
async function fabricContent(workspace: string | Workspace, name: string): Promise<{ item: Item; content: string }> {
  const workspaceId = typeof workspace === 'string' ? id(workspace) : workspace.id;
  const item = await fabric.item(workspaceId, 'Notebook', name);
  assert.ok(item, `${name} is in ${typeof workspace === 'string' ? workspace : `${workspace.displayName} (${workspace.id})`}`);
  const parts = await fabric.notebookDefinition(workspaceId, item.id);
  const content = Object.entries(parts).find(([path]) => path.startsWith('notebook-content.'));
  assert.ok(content, `${name} has a notebook-content part`);
  return { item, content: lf(content[1]) };
}

/** Appends a Python code cell to a notebook's .py, as Fabric writes one. */
function addCell(py: string, code: string): string {
  const group = py.includes('jupyter_python') ? 'jupyter_python' : 'synapse_pyspark';
  const meta = `# METADATA ********************\n\n# META {\n# META   "language": "python",\n# META   "language_group": "${group}"\n# META }`;
  return `${py.trimEnd()}\n\n# CELL ********************\n\n${code}\n\n${meta}\n`;
}

const selectWorkspace = async (name: string) => noErrors((await run('selectWorkspace', { answer: [pick('Fabric: Select a Workspace', name)] })).prompts);
const createButton = (name: string, workspace: string) => press(`Create notebook "${name}" in ${workspace}?`, 'Create');
const overwriteButton = (name: string, workspace: string) => confirm(`Overwrite notebook "${name}" in ${workspace}?`, 'Overwrite');
/** The offer to publish after an environment upload, a notification: closed. */
const notNowPublish = dismiss(/The changes are saved in Fabric, not yet published\.$/);

/** Defines the live suite for `liveHost`: call it once, before mocha runs. */
export function defineLiveSuite(liveHost: LiveHost): void {
  host = liveHost;
  config = host.config;
  fabric = host.fabric;
  ({ dev: DEV, test: TEST, prod: PROD } = config);
  // VS Code's version in the title: scripts/live-results.mjs reads it from the output (LIVE_TITLE there).
  suite(`Live (${host.kind}, VS Code ${vscode.version}): the extension against real Fabric workspaces`, liveTests);
}

function liveTests(): void {
  suiteSetup(async () => {
    root = vscode.workspace.workspaceFolders![0].uri;
    // The runner checked them, and deleted what an earlier run left, before VS Code started; check again.
    ws = await checkWorkspaces(fabric, config);
    stagingSetup = prepareStagingSets(ws.prod.id).then(
      (sets) => ({ sets }),
      (err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }),
    );
    // A lakehouse of the same name in Dev and Test (not Prod), for pointing IDs at on upload.
    for (const workspace of [ws.dev, ws.test]) {
      await fabric.createLakehouse(workspace.id, LAKEHOUSE);
      await fabric.createLakehouse(workspace.id, OTHER);
    }
    await fabric.createNotebook(ws.dev.id, FABRIC_ONLY, { 'notebook-content.py': pysparkPy('print("made through the REST API")') });
    prompts.install();
    await vscode.extensions.getExtension(EXTENSION_ID)!.activate();
  });

  suiteTeardown(async () => {
    prompts.restore();
    // Before deleting: it may still make a dataflow.
    stagingStopped = true;
    await stagingSetup;
    for (const workspace of ws ? Object.values(ws) : []) {
      const { deleted, failed } = await deleteMade(fabric, workspace.id);
      console.log(`  teardown, ${workspace.displayName}: deleted ${deleted.join(', ') || 'nothing'}`);
      for (const f of failed) {
        console.log(`  teardown, ${workspace.displayName}: COULDN'T DELETE ${f}`);
      }
    }
  });

  if (host.kind === 'desktop') {
    test('sign in with the Azure CLI, as the account az reports', async () => {
      const account = await fabric.account();
      const { prompts: shown } = await run('signIn');
      assert.ok(notified(shown, new RegExp(`^Signed in to Fabric as ${escape(account)} \\(Azure CLI\\)`)), 'signed in message');
    });
  } else {
    test('sign in with a pasted token (the web has no Azure CLI), as the account az reports', async () => {
      const account = await fabric.account();
      // The token the tests' own client uses: the runner got it from the Azure CLI. Hidden in the output.
      const token = await fabric.accessToken();
      const { prompts: shown } = await run('signIn', { answer: [type('Fabric: Paste an Access Token', token, { secret: true })] });
      assert.ok(notified(shown, new RegExp(`^Signed in to Fabric as ${escape(account)} \\(Pasted access token\\)`)), 'signed in message');
    });
  }

  test('select workspace: Dev', async () => {
    const { prompts: shown } = await run('selectWorkspace', {
      answer: [pick('Fabric: Select a Workspace', DEV), press(/^Create a \.fabric-supersat folder in /, 'Create Folder')],
    });
    noErrors(shown);
    assert.match(await read(file('.fabric-supersat', 'settings.yaml')), new RegExp(`name: "${escape(DEV)}"`));
    assert.match(await read(file('.fabric-supersat', '.gitignore')), /^\*$/m);
  });

  test('refresh items cache sees the three workspaces and the lakehouses', async () => {
    noErrors((await run('refreshItemsCache')).prompts);
    const cache = await read(file('.fabric-supersat', 'cache', 'workspace-items.json'));
    for (const name of [DEV, TEST, PROD, LAKEHOUSE, FABRIC_ONLY]) {
      assert.ok(cache.includes(name), `cache has ${name}`);
    }
  });

  test('create new PySpark and Python notebooks', async () => {
    noErrors(
      (
        await run('newNotebook', {
          answer: [pick('Fabric: Create New Fabric Notebook', 'PySpark'), type('Fabric: Create New Fabric Notebook (PySpark)', PYSPARK)],
        })
      ).prompts,
    );
    noErrors((await run('newNotebook', { args: [PYTHON, 'python'] })).prompts);
    for (const name of [PYSPARK, PYTHON]) {
      assert.ok(await exists(nb(name)), `${name}.py`);
      assert.ok(await exists(ipynb(name)), `${name}.ipynb`);
    }
    assert.match(await read(nb(PYSPARK)), /synapse_pyspark/);
    assert.match(await read(nb(PYTHON)), /jupyter_python/);
    assert.ok(await exists(file('src', 'fabric-supersat.yaml')));
  });

  test('add cells in the notebook editor (.py): code, %%sql, markdown; the .ipynb follows', async () => {
    const doc = await vscode.workspace.openNotebookDocument(nb(PYSPARK));
    assert.strictEqual(doc.notebookType, 'fabric-supersat-notebook');
    const edit = new vscode.WorkspaceEdit();
    edit.set(doc.uri, [
      vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0, doc.cellCount), [
        new vscode.NotebookCellData(vscode.NotebookCellKind.Markup, '# Live test\nMade by the live tests.', 'markdown'),
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'df = spark.range(10)\ndisplay(df)', 'python'),
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '%%sql\nSELECT 1 AS one', 'python'),
      ]),
    ]);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(await doc.save());
    const py = await read(nb(PYSPARK));
    assert.match(py, /# MAGIC %%sql\n# MAGIC SELECT 1 AS one/, 'the %%sql cell is written as Fabric does');
    assert.match(py, /"language": "sparksql"/);
    assert.match(py, /# MARKDOWN \*+\n\n# # Live test/);
    const copy = await waitFor(async () => ((await read(ipynb(PYSPARK))).includes('SELECT 1 AS one') ? read(ipynb(PYSPARK)) : undefined), {
      what: `${PYSPARK}.ipynb to follow the .py`,
    });
    assert.match(copy, /spark\.range\(10\)/);

    // The Python notebook: through its .ipynb this time (VS Code's own ipynb serializer).
    const ipy = await vscode.workspace.openNotebookDocument(ipynb(PYTHON));
    const edit2 = new vscode.WorkspaceEdit();
    edit2.set(ipy.uri, [
      vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0, ipy.cellCount), [
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, 'import pandas as pd\nprint(pd.__version__)', 'python'),
        new vscode.NotebookCellData(vscode.NotebookCellKind.Code, '%%tsql\nSELECT 1 AS one', 'python'),
      ]),
    ]);
    assert.ok(await vscode.workspace.applyEdit(edit2));
    assert.ok(await ipy.save());
    const pythonPy = await waitFor(async () => ((await read(nb(PYTHON))).includes('pandas') ? read(nb(PYTHON)) : undefined), {
      what: `${PYTHON}.py to follow the .ipynb`,
    });
    assert.match(pythonPy, /import pandas as pd/);
    assert.match(pythonPy, /# MAGIC %%tsql/);
    await closeEditors();
  });

  test('description, folder and default lakehouse via the properties commands', async () => {
    noErrors((await run('addItemDescription', { args: [nb(PYSPARK)], answer: [type(/^Fabric: Add Item Description /, DESCRIPTION)] })).prompts);
    noErrors(
      (
        await run('addItemFolder', {
          args: [nb(PYSPARK)],
          answer: [pick(/^Fabric: Add Item Folder /, /^Enter a Folder Path/), type(/^Fabric: Add Item Folder /, `${FOLDER}/${SUBFOLDER}`)],
        })
      ).prompts,
    );
    const yaml = await read(nb(PYSPARK, '.yaml'));
    assert.match(yaml, new RegExp(`description: "${DESCRIPTION}"`));
    assert.match(yaml, new RegExp(`folder: "${FOLDER}/${SUBFOLDER}"`));

    // The selected workspace's lakehouses are listed first.
    noErrors((await run('addNotebookDefaultLakehouse', { args: [nb(PYSPARK)], answer: [pick(/^Fabric: Add Notebook Default Lakehouse /, new RegExp(`^${LAKEHOUSE}`))] })).prompts);
    const devLakehouse = await fabric.item(ws.dev.id, 'Lakehouse', LAKEHOUSE);
    assert.ok((await read(nb(PYSPARK))).includes(devLakehouse!.id), 'header has the Dev lakehouse ID');
    assert.match(await read(nb(PYSPARK, '.yaml')), new RegExp(`name: "${LAKEHOUSE}"`));
  });

  test('other lakehouse: attach one, named in <Name>.yaml', async () => {
    noErrors((await run('addNotebookOtherLakehouse', { args: [nb(PYSPARK)], answer: [pick(/^Fabric: Add Notebook Other Lakehouse /, [new RegExp(`^${OTHER}`)])] })).prompts);
    assert.ok((await read(nb(PYSPARK))).includes(await itemId(ws.dev, 'Lakehouse', OTHER)), "header has Dev's other lakehouse");
    assert.ok((await read(nb(PYSPARK, '.yaml'))).includes(otherEntry(DEV)), 'named in otherLakehouses');
  });

  test('save and upload both notebooks to Dev (created, in their folder)', async () => {
    const a = await run<string>('uploadNotebook', { args: [nb(PYSPARK)], answer: [createButton(PYSPARK, DEV)] });
    noErrors(a.prompts);
    assert.strictEqual(a.result, 'created');
    const b = await run<string>('uploadNotebook', { args: [nb(PYTHON)], answer: [createButton(PYTHON, DEV)] });
    noErrors(b.prompts);
    assert.strictEqual(b.result, 'created');

    const { item, content } = await fabricContent(DEV, PYSPARK);
    assert.strictEqual(item.description, DESCRIPTION);
    const folders = await fabric.folders(ws.dev.id);
    const sub = folders.find((f) => f.id === item.folderId);
    assert.strictEqual(sub?.displayName, SUBFOLDER);
    assert.strictEqual(folders.find((f) => f.id === sub.parentFolderId)?.displayName, FOLDER);
    assert.strictEqual(content, lf(await read(nb(PYSPARK))), 'Fabric has the local .py');
    assert.ok(content.includes(await itemId(ws.dev, 'Lakehouse', OTHER)), 'with the other lakehouse');
    assert.strictEqual((await fabricContent(DEV, PYTHON)).content, lf(await read(nb(PYTHON))));
  });

  test('compare notebook with workspace: Same', async () => {
    const { result, prompts: shown } = await run('compareNotebookWithWorkspace', { args: [nb(PYSPARK)] });
    noErrors(shown);
    assert.strictEqual(result, 'Same');
    assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYTHON)] })).result, 'Same');
  });

  test('names in <Name>.yaml: editing a name and saving it changes the header', async () => {
    const [devOther, testOther] = [await itemId(ws.dev, 'Lakehouse', OTHER), await itemId(ws.test, 'Lakehouse', OTHER)];
    noErrors((await act(`save ${PYSPARK}.yaml: the other lakehouse in Test`, [], () => editAndSave(nb(PYSPARK, '.yaml'), otherEntry(DEV), otherEntry(TEST)))).prompts);
    await waitFor(async () => (await read(nb(PYSPARK))).includes(testOther), { what: "the header to have Test's other lakehouse" });
    assert.ok(!(await read(nb(PYSPARK))).includes(devOther), "Dev's is detached");
    noErrors((await act(`save ${PYSPARK}.yaml: back to Dev`, [], () => editAndSave(nb(PYSPARK, '.yaml'), otherEntry(TEST), otherEntry(DEV)))).prompts);
    await waitFor(async () => (await read(nb(PYSPARK))).includes(devOther), { what: "the header to have Dev's other lakehouse again" });
    assert.ok(!(await read(nb(PYSPARK))).includes(testOther));
    await closeEditors();
    assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYSPARK)] })).result, 'Same');
  });

  test('names that don’t match the header: a change on disk warns; upload offers Use Names, then Use Header', async () => {
    const [devOther, testOther] = [await itemId(ws.dev, 'Lakehouse', OTHER), await itemId(ws.test, 'Lakehouse', OTHER)];
    const onDisk = new RegExp(`^Notebook "${PYSPARK}" changed on disk: the names in ${PYSPARK}\\.yaml don't match its \\.py header`);
    const mismatch = `The lakehouse and environment names in ${PYSPARK}.yaml don't match notebook "${PYSPARK}"'s .py header.`;
    const setYaml = async (from: string, to: string) => write(nb(PYSPARK, '.yaml'), (await read(nb(PYSPARK, '.yaml'))).replace(from, to));

    // Use Names: the header gets Test's lakehouse; the uploaded copy points at Dev's, of the same name.
    await act('the names changed on disk (to Test)', [dismiss(onDisk)], () => setYaml(otherEntry(DEV), otherEntry(TEST)));
    noErrors((await run('uploadNotebook', { args: [nb(PYSPARK)], answer: [press(mismatch, 'Use Names'), overwriteButton(PYSPARK, DEV)] })).prompts);
    assert.ok((await read(nb(PYSPARK))).includes(testOther), "the header has Test's other lakehouse");
    let content = (await fabricContent(DEV, PYSPARK)).content;
    assert.ok(content.includes(devOther) && !content.includes(testOther), "Fabric's copy points at Dev's");

    // Use Header: the names are written from the header (Test's) again.
    await act('the names changed on disk (to Dev)', [dismiss(onDisk)], () => setYaml(otherEntry(TEST), otherEntry(DEV)));
    noErrors((await run('uploadNotebook', { args: [nb(PYSPARK)], answer: [press(mismatch, 'Use Header'), overwriteButton(PYSPARK, DEV)] })).prompts);
    assert.ok((await read(nb(PYSPARK, '.yaml'))).includes(otherEntry(TEST)), 'names written from the header');
    content = (await fabricContent(DEV, PYSPARK)).content;
    assert.ok(content.includes(devOther), "Fabric's copy still points at Dev's");
  });

  test('quick in a row: a change on disk straight after a save is warned about; Use Header, then two quick saves, give one correct result', async () => {
    const [devOther, testOther] = [await itemId(ws.dev, 'Lakehouse', OTHER), await itemId(ws.test, 'Lakehouse', OTHER)];
    const onDisk = new RegExp(`^Notebook "${PYSPARK}" changed on disk: the names in ${PYSPARK}\\.yaml don't match its \\.py header`);
    const yaml = nb(PYSPARK, '.yaml');
    const comment = '# Saved in the editor.\n';
    // The header and names have Test's other lakehouse (the test before). A save, then at once a change on disk to Dev's.
    const shown = await act('save in the editor, then at once a change on disk', [press(onDisk, 'Use Header')], async () => {
      await editAndSave(yaml, /^/, comment);
      await write(yaml, (await read(yaml)).replace(otherEntry(TEST), otherEntry(DEV)));
    });
    noErrors(shown.prompts);
    await waitFor(async () => (await read(yaml)).includes(otherEntry(TEST)), { what: 'Use Header to write the names from the header' });
    assert.ok((await read(yaml)).startsWith(comment), 'the comment saved in the editor is kept');
    // Two saves straight after one another: to Dev's, then back to Test's.
    const saves = await act('two saves in a row', [], async () => {
      await editAndSave(yaml, otherEntry(TEST), otherEntry(DEV));
      await editAndSave(yaml, otherEntry(DEV), otherEntry(TEST));
    });
    noErrors(saves.prompts);
    await waitFor(async () => (await read(nb(PYSPARK))).includes(testOther) && !(await read(nb(PYSPARK))).includes(devOther), {
      what: "the header to end with Test's other lakehouse only",
    });
    noErrors((await act('remove the comment', [], () => editAndSave(yaml, comment, ''))).prompts);
    await closeEditors();
    assert.ok((await read(yaml)).includes(otherEntry(TEST)) && !(await read(yaml)).includes(comment));
  });

  test('a new notebook, uploaded untouched, compares Same (empty cell as Fabric writes it)', async () => {
    noErrors((await run('newNotebook', { args: [EMPTY, 'pyspark'] })).prompts);
    assert.strictEqual((await run('uploadNotebook', { args: [nb(EMPTY)], answer: [createButton(EMPTY, DEV)] })).result, 'created');
    const { content } = await fabricContent(DEV, EMPTY);
    const local = lf(await read(nb(EMPTY)));
    const { result } = await run('compareNotebookWithWorkspace', { args: [nb(EMPTY)] });
    await closeEditors();
    assert.strictEqual(content, local, "Fabric keeps the new notebook's .py as written");
    assert.strictEqual(result, 'Same');
  });

  test('a change made in Fabric: compare Different, Download Notebook brings it', async () => {
    const { item, content } = await fabricContent(DEV, PYTHON);
    await fabric.updateNotebook(ws.dev.id, item.id, { 'notebook-content.py': addCell(content, 'print("changed in Fabric")') });
    assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYTHON)] })).result, 'Different');
    await closeEditors();
    noErrors((await run('downloadNotebook', { args: [nb(PYTHON)], answer: [confirm(`Download notebook "${PYTHON}" from ${DEV}?`, 'Download')] })).prompts);
    await closeEditors();
    const local = lf(await read(nb(PYTHON)));
    assert.match(local, /changed in Fabric/);
    assert.strictEqual(local, (await fabricContent(DEV, PYTHON)).content);
    assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYTHON)] })).result, 'Same');
  });

  test('Upload All Notebooks → Upload Changed sends only the changed one', async () => {
    await write(nb(PYTHON), addCell(await read(nb(PYTHON)), 'print("changed locally")'));
    noErrors((await run('uploadAllNotebooks', { answer: [confirm(`Upload 3 notebooks to ${DEV}?`, 'Upload Changed (1)')] })).prompts);
    assert.match((await fabricContent(DEV, PYTHON)).content, /changed locally/);
  });

  test('Test Notebook Formats on Dev: every notebook passes every check', async () => {
    await run('testNotebookFormats');
    await closeEditors();
    const report = await read(file('.fabric-supersat', 'diagnostics', 'format-test.md'));
    const rows = Object.fromEntries(
      report
        .split('\n')
        .filter((l) => /^\| [^-]/.test(l) && !/^\| Notebook \|/.test(l))
        .map((l) => {
          const cells = l.split('|').map((c) => c.trim());
          return [cells[1].replace(/\\/g, ''), cells.slice(3, 9).map((c) => (c === '✅' ? 'ok' : 'FAIL')).join(' ')];
        }),
    );
    console.log('    format test:', JSON.stringify(rows, undefined, 1));
    assert.deepStrictEqual(Object.keys(rows).sort(), [EMPTY, FABRIC_ONLY, PYSPARK, PYTHON].sort(), 'a row for each notebook');
    for (const [name, checks] of Object.entries(rows)) {
      assert.strictEqual(checks, 'ok ok ok ok ok ok', name);
    }
  });

  test('Refresh Workspace Information on Dev', async () => {
    noErrors((await run('refreshWorkspaceInformation', { answer: [pick(`Fabric: Refresh Workspace Information (${DEV})`, 'all')] })).prompts);
    await closeEditors();
    const entries = await vscode.workspace.fs.readDirectory(file('.fabric-supersat', 'workspaces', DEV));
    assert.ok(entries.some(([name]) => name === `${DEV}.md`), entries.map(([n]) => n).join(', '));
  });

  test('Compare All Notebooks with Workspace lists each notebook’s status', async () => {
    let listed: string[] | undefined;
    const { prompts: shown } = await run('compareAllNotebooksWithWorkspace', {
      answer: [pick(/^Fabric: Compare All Notebooks/, (items) => ((listed = items.map((i) => `${strip(i.label)} — ${i.description}`)), undefined))],
    });
    noErrors(shown);
    assert.ok(listed, 'the list was shown');
    for (const [name, status] of [[PYSPARK, 'Same'], [PYTHON, 'Same'], [EMPTY, 'Same'], [FABRIC_ONLY, 'Only in Fabric']]) {
      assert.ok(listed.some((i) => i.startsWith(`${name} — ${status}`)), `${name} — ${status} in:\n${listed.join('\n')}`);
    }
  });

  test('a Spark SQL notebook (source control only): download and upload as is', async () => {
    await fabric.createNotebook(ws.dev.id, SQL, { 'notebook-content.sql': sparkSql('SELECT 42 AS answer') });
    noErrors((await run('downloadNotebook', { answer: [pick(new RegExp(`^Fabric: Notebooks in ${escape(DEV)} `), SQL)] })).prompts);
    await closeEditors();
    const local = file('src', 'Notebooks', SQL, `${SQL}.sql`);
    assert.strictEqual(lf(await read(local)), (await fabricContent(DEV, SQL)).content);
    assert.ok(!(await exists(nb(SQL))), 'no .py');
    await write(local, (await read(local)).replace('SELECT 42 AS answer', 'SELECT 43 AS answer'));
    const { result, prompts: shown } = await run('uploadNotebook', { args: [local], answer: [overwriteButton(SQL, DEV)] });
    noErrors(shown);
    assert.strictEqual(result, 'updated');
    assert.match((await fabricContent(DEV, SQL)).content, /SELECT 43 AS answer/);
  });

  test('Download All Notebooks (Skip Existing) gets the one only in Fabric', async () => {
    noErrors((await run('downloadAllNotebooks', { answer: [press(`Download 5 notebooks from ${DEV}?`, 'Skip Existing')] })).prompts);
    assert.ok(await exists(nb(FABRIC_ONLY)), `${FABRIC_ONLY} downloaded`);
    // It stands for a notebook someone else made: kept out of the uploads and syncs below (local files only).
    await vscode.workspace.fs.delete(file('src', 'Notebooks', FABRIC_ONLY), { recursive: true });
    await vscode.workspace.fs.delete(file('.fabric-supersat', 'Notebooks', FABRIC_ONLY), { recursive: true });
  });

  test('environment: create, upload (no publish), attach to a notebook, upload', async () => {
    noErrors((await run('newEnvironment', { args: [ENV] })).prompts);
    await closeEditors();
    noErrors((await run('uploadEnvironment', { args: [envFile(ENV)], answer: [press(`Create environment "${ENV}" in ${DEV}?`, 'Create'), notNowPublish] })).prompts);
    const env = await fabric.item(ws.dev.id, 'Environment', ENV);
    assert.ok(env, 'environment created in Dev');
    await run('refreshItemsCache');
    noErrors((await run('addNotebookEnvironment', { args: [nb(PYSPARK)], answer: [pick(/^Fabric: Add Notebook Environment /, new RegExp(`^${ENV}`))] })).prompts);
    assert.ok((await read(nb(PYSPARK))).includes(env.id), 'header has the environment');
    assert.strictEqual((await run('uploadNotebook', { args: [nb(PYSPARK)], answer: [overwriteButton(PYSPARK, DEV)] })).result, 'updated');
    assert.ok((await fabricContent(DEV, PYSPARK)).content.includes(env.id), 'Fabric has the environment');
  });

  test('environment custom library and a quoted Spark setting: add, upload, Compare Environment Same', async () => {
    noErrors((await run('addEnvironmentCustomLibrary', { args: [envFile(ENV)], answer: [type(`Add Custom Library to "${ENV}"`, LIBRARY)] })).prompts);
    await closeEditors();
    await write(library(ENV), LIBRARY_TEXT);
    // Fabric saves this as `16`, unquoted (and with CRLF): still the same content.
    await write(envFile(ENV), `${await read(envFile(ENV))}spark_conf:\n  spark.sql.shuffle.partitions: '16'\n`);
    noErrors((await run('uploadEnvironment', { args: [envFile(ENV)], answer: [confirm(`Overwrite environment "${ENV}" in ${DEV}?`, 'Overwrite'), notNowPublish] })).prompts);
    const { result, prompts: shown } = await run('compareEnvironmentWithWorkspace', { args: [envFile(ENV)] });
    noErrors(shown);
    assert.strictEqual(result, 'Same');
  });

  test('Download Environment brings the custom library back byte for byte', async () => {
    await write(library(ENV), '# changed locally\n');
    noErrors(
      (
        await run('downloadEnvironment', {
          answer: [pick(`Download an Environment from ${DEV}`, ENV), confirm(`Replace your local copy of "${ENV}"?`, 'Replace')],
        })
      ).prompts,
    );
    assert.deepStrictEqual(await readBytes(library(ENV)), utf8(LIBRARY_TEXT));
  });

  test('Upload All Environments → Upload Changed sends only the new one', async () => {
    noErrors((await run('newEnvironment', { args: [ENV2] })).prompts);
    await closeEditors();
    noErrors((await run('uploadAllEnvironments', { answer: [confirm(`Upload 2 environments to ${DEV}?`, 'Upload Changed (1)'), notNowPublish] })).prompts);
    assert.ok(await fabric.item(ws.dev.id, 'Environment', ENV2), `${ENV2} created in Dev`);
  });

  test('Compare All Environments, then Download All Environments (Replace Existing)', async () => {
    noErrors((await run('refreshWorkspaceInformation', { answer: [pick(`Fabric: Refresh Workspace Information (${DEV})`, 'all')] })).prompts);
    await closeEditors();
    let listed: string[] | undefined;
    noErrors(
      (
        await run('compareAllEnvironmentsWithWorkspace', {
          answer: [pick(/^Fabric: Compare All Environments with /, (items) => ((listed = items.map((i) => `${strip(i.label)} — ${i.description}`)), undefined))],
        })
      ).prompts,
    );
    assert.ok(listed, 'the list was shown');
    for (const name of [ENV, ENV2]) {
      assert.ok(listed.some((i) => i.startsWith(`${name} — Same`)), `${name} — Same in:\n${listed.join('\n')}`);
    }
    await write(library(ENV), '# changed locally\n');
    noErrors((await run('downloadAllEnvironments', { answer: [confirm(`Download 2 environments from ${DEV}?`, 'Replace Existing')] })).prompts);
    assert.deepStrictEqual(await readBytes(library(ENV)), utf8(LIBRARY_TEXT));
  });

  test('Download Dataflow, then Download All Dataflows (Replace Existing): every part exactly as Fabric gives it', async () => {
    const made = await fabric.createDataflow(ws.dev.id, DATAFLOW, dataflowParts(ws.dev.id, await itemId(ws.dev, 'Lakehouse', LAKEHOUSE)));
    await fabric.createDataflow(ws.dev.id, DATAFLOW2);
    const dataflowFile = (name: string, path: string) => file('src', 'Dataflows', name, path);
    noErrors((await run('downloadDataflow', { answer: [pick(`Download a Dataflow from ${DEV}`, DATAFLOW)] })).prompts);
    const parts = Object.entries(await fabric.dataflowDefinition(ws.dev.id, made.id)).filter(([path]) => path !== '.platform');
    assert.deepStrictEqual(parts.map(([path]) => path).sort(), ['mashup.pq', 'queryMetadata.json']);
    for (const [path, text] of parts) {
      assert.strictEqual(await read(dataflowFile(DATAFLOW, path)), text, path);
    }
    // No description, in the root: only the name of the lakehouse its query reads.
    assert.match(await read(dataflowFile(DATAFLOW, `${DATAFLOW}.yaml`)), new RegExp(`^lakehouses:\\n {2}- query: "Sales"\\n {4}name: "${escape(LAKEHOUSE)}"\\n {4}workspace: "${escape(DEV)}"\\n`, 'm'));

    await write(dataflowFile(DATAFLOW, 'mashup.pq'), '// changed locally\n');
    noErrors((await run('downloadAllDataflows', { answer: [confirm(`Download 2 dataflows from ${DEV}?`, 'Replace Existing')] })).prompts);
    assert.strictEqual(await read(dataflowFile(DATAFLOW, 'mashup.pq')), Object.fromEntries(parts)['mashup.pq']);
    for (const path of ['mashup.pq', 'queryMetadata.json']) {
      assert.ok(await exists(dataflowFile(DATAFLOW2, path)), `${DATAFLOW2}/${path}`);
    }
  });

  test('Upload Dataflow takes effect at once; Upload All Dataflows → Upload Changed creates only the new one, in its folder', async () => {
    const dataflowFile = (name: string, path: string) => file('src', 'Dataflows', name, path);
    const mashup = dataflowFile(DATAFLOW, 'mashup.pq');
    const changed = (await read(mashup)).replace('Id = "sales"', 'Id = "orders"');
    await write(mashup, changed);
    noErrors((await run('uploadDataflow', { args: [mashup], answer: [confirm(`Overwrite dataflow "${DATAFLOW}" in ${DEV}?`, 'Overwrite')] })).prompts);
    const made = await fabric.item(ws.dev.id, 'Dataflow', DATAFLOW);
    assert.ok(made, `${DATAFLOW} in Dev`);
    assert.strictEqual((await fabric.dataflowDefinition(ws.dev.id, made.id))['mashup.pq'], lf(changed), 'Fabric has the local mashup.pq, with no publish step');

    // A new dataflow: a copy of the blank one, with a description and folder.
    for (const path of ['mashup.pq', 'queryMetadata.json']) {
      await vscode.workspace.fs.copy(dataflowFile(DATAFLOW2, path), dataflowFile(DATAFLOW3, path));
    }
    await write(dataflowFile(DATAFLOW3, `${DATAFLOW3}.yaml`), `description: "${DESCRIPTION}"\nfolder: "${FOLDER}"\n`);
    noErrors((await run('uploadAllDataflows', { answer: [confirm(`Upload 3 dataflows to ${DEV}?`, 'Upload Changed (1)')] })).prompts);
    const created = await fabric.item(ws.dev.id, 'Dataflow', DATAFLOW3);
    assert.ok(created, `${DATAFLOW3} created in Dev`);
    assert.strictEqual(created.description, DESCRIPTION);
    assert.strictEqual((await fabric.folders(ws.dev.id)).find((f) => f.id === created.folderId)?.displayName, FOLDER);
    assert.strictEqual((await fabric.dataflowDefinition(ws.dev.id, created.id))['mashup.pq'], await read(dataflowFile(DATAFLOW3, 'mashup.pq')));
  });

  test('Compare Dataflow: Same though Fabric drops queryMetadata.json\'s default-valued keys; Compare All; Create New, upload, Delete Dataflow', async () => {
    const dataflowFile = (name: string, path: string) => file('src', 'Dataflows', name, path);
    // Every documented default spelled out: Fabric leaves them out when it saves.
    const metadataFile = dataflowFile(DATAFLOW, 'queryMetadata.json');
    const metadata = JSON.parse(await read(metadataFile)) as Record<string, unknown> & { queriesMetadata: Record<string, Record<string, unknown>> };
    const spelled = {
      ...metadata,
      computeEngineSettings: { allowFastCopy: true },
      fastCombine: false,
      allowNativeQueries: true,
      skipAutomaticTypeAndHeaderDetection: false,
      parametric: false,
      queriesMetadata: Object.fromEntries(Object.entries(metadata.queriesMetadata).map(([n, q]) => [n, { ...q, isHidden: false }])),
    };
    await write(metadataFile, `${JSON.stringify(spelled, undefined, 2)}\n`);
    noErrors((await run('uploadDataflow', { args: [metadataFile], answer: [confirm(`Overwrite dataflow "${DATAFLOW}" in ${DEV}?`, 'Overwrite')] })).prompts);
    const made = await fabric.item(ws.dev.id, 'Dataflow', DATAFLOW);
    const saved = JSON.parse((await fabric.dataflowDefinition(ws.dev.id, made!.id))['queryMetadata.json']) as Record<string, unknown>;
    assert.deepStrictEqual(['fastCombine', 'allowNativeQueries', 'parametric'].filter((k) => k in saved), [], `Fabric left out the defaults: ${JSON.stringify(saved)}`);
    assert.strictEqual((await run('compareDataflowWithWorkspace', { args: [metadataFile] })).result, 'Same');

    noErrors((await run('refreshWorkspaceInformation', { answer: [pick(`Fabric: Refresh Workspace Information (${DEV})`, 'all')] })).prompts);
    await closeEditors();
    let listed: string[] | undefined;
    noErrors(
      (
        await run('compareAllDataflowsWithWorkspace', {
          answer: [pick(/^Fabric: Compare All Dataflows with /, (items) => ((listed = items.map((i) => `${strip(i.label)} — ${i.description}`)), undefined))],
        })
      ).prompts,
    );
    assert.ok(listed, 'the list was shown');
    for (const name of [DATAFLOW, DATAFLOW2, DATAFLOW3]) {
      assert.ok(listed.some((i) => i.startsWith(`${name} — Same`)), `${name} — Same in:\n${listed.join('\n')}`);
    }

    noErrors((await run('newDataflow', { args: [DATAFLOW4] })).prompts);
    await closeEditors();
    const mashup = dataflowFile(DATAFLOW4, 'mashup.pq');
    noErrors((await run('uploadDataflow', { args: [mashup], answer: [press(`Create dataflow "${DATAFLOW4}" in ${DEV}?`, 'Create')] })).prompts);
    assert.strictEqual((await run('compareDataflowWithWorkspace', { args: [mashup] })).result, 'Same', 'a new dataflow, as Fabric keeps it');
    noErrors((await run('deleteDataflow', { args: [mashup], answer: [confirm(`Delete dataflow "${DATAFLOW4}"?`, 'Both')] })).prompts);
    assert.ok(!(await fabric.item(ws.dev.id, 'Dataflow', DATAFLOW4)), `${DATAFLOW4} gone from Dev`);
    assert.ok(!(await exists(dataflowFile(DATAFLOW4, 'mashup.pq'))), `${DATAFLOW4} gone locally`);
  });

  test('Dataflow names: a download names its destination, a saved name points mashup.pq at that lakehouse; Use Current Workspace writes it by name', async () => {
    const dataflowFile = (path: string) => file('src', 'Dataflows', DATAFLOW_DEST, path);
    const [mashup, yaml] = [dataflowFile('mashup.pq'), dataflowFile(`${DATAFLOW_DEST}.yaml`)];
    await fabric.createDataflow(ws.dev.id, DATAFLOW_DEST, destinationParts(ws.dev.id, await itemId(ws.dev, 'Lakehouse', LAKEHOUSE)));
    noErrors((await run('downloadDataflow', { answer: [pick(`Download a Dataflow from ${DEV}`, DATAFLOW_DEST)] })).prompts);
    assert.match(await read(yaml), new RegExp(`^lakehouses:\\n {2}- query: "Orders_DataDestination"\\n {4}name: "${escape(LAKEHOUSE)}"\\n {4}workspace: "${escape(DEV)}"\\n`, 'm'));

    // Another lakehouse's name, saved: the destination's ID follows.
    const otherId = await itemId(ws.dev, 'Lakehouse', OTHER);
    noErrors((await act(`save ${DATAFLOW_DEST}.yaml: the other lakehouse`, [], () => editAndSave(yaml, `name: "${LAKEHOUSE}"`, `name: "${OTHER}"`))).prompts);
    await waitFor(async () => (await read(mashup)).includes(`lakehouseId = "${otherId}"`), { what: 'mashup.pq pointed at the other lakehouse' });

    // By name in the current workspace: no IDs left, so no names in the .yaml either.
    await closeEditors();
    noErrors((await run('useCurrentWorkspaceForDataflow', { args: [mashup] })).prompts);
    const pq = await read(mashup);
    assert.ok(pq.includes('Pattern{[workspaceId = "."]}[Data]') && pq.includes(`Navigation_1{[lakehouseName = "${OTHER}"]}[Data]`), pq);
    assert.ok(!pq.includes(otherId) && !pq.includes(ws.dev.id), 'no IDs left');
    assert.ok(!(await exists(yaml)) || !(await read(yaml)).includes('lakehouses:'), 'no names left');
    noErrors((await run('uploadDataflow', { args: [mashup], answer: [confirm(`Overwrite dataflow "${DATAFLOW_DEST}" in ${DEV}?`, 'Overwrite')] })).prompts);
    const made = await fabric.item(ws.dev.id, 'Dataflow', DATAFLOW_DEST);
    assert.strictEqual((await fabric.dataflowDefinition(ws.dev.id, made!.id))['mashup.pq'], lf(pq), 'Fabric takes a destination by name');
    assert.strictEqual((await run('compareDataflowWithWorkspace', { args: [mashup] })).result, 'Same');
  });

  test(`Publish Environment (it can take many minutes; off with ${PUBLISH_VARIABLE}=0)`, async function () {
    if (!config.publish) {
      this.skip();
    }
    this.timeout(70 * 60_000);
    const { prompts: shown } = await run('publishEnvironment', {
      answer: [pick(`Publish an Environment in ${DEV}`, ENV), confirm(`Publish environment "${ENV}" in ${DEV}?`, 'Publish')],
    });
    noErrors(shown);
    const env = await fabric.api<{ properties?: { publishDetails?: { state?: string } } }>('GET', `/workspaces/${ws.dev.id}/environments/${await itemId(ws.dev, 'Environment', ENV)}`);
    assert.strictEqual(env.properties?.publishDetails?.state?.toLowerCase(), 'success', JSON.stringify(env.properties?.publishDetails));
  });

  test('Sync Workspace to Test: creates everything, IDs pointed at Test’s items', async () => {
    await selectWorkspace(TEST);
    const { prompts: shown } = await run('syncWorkspace', {
      args: ['toWorkspace'],
      answer: [
        confirmPick(`Fabric: Sync Workspace (src → ${TEST})`, 'all'),
        confirm(`Make ${TEST} match src/?`, 'Sync'),
        // Don't write Test's IDs to the local files.
        pick(`Fabric: Upload to ${TEST}`, () => []),
        notNowPublish,
      ],
    });
    noErrors(shown);
    const names = (await fabric.items(ws.test.id)).map((i) => `${i.type} ${i.displayName}`);
    for (const n of [
      `Notebook ${PYSPARK}`,
      `Notebook ${PYTHON}`,
      `Notebook ${SQL}`,
      `Notebook ${EMPTY}`,
      `Environment ${ENV}`,
      `Environment ${ENV2}`,
      `Dataflow ${DATAFLOW}`,
      `Dataflow ${DATAFLOW2}`,
      `Dataflow ${DATAFLOW3}`,
      `Dataflow ${DATAFLOW_DEST}`,
    ]) {
      assert.ok(names.includes(n), `${n} in Test: ${names.join(', ')}`);
    }
    // A dataflow's IDs pointed at Test's lakehouse; one by name in the current workspace sent as it is.
    const dataflowPq = async (name: string) => (await fabric.dataflowDefinition(ws.test.id, (await fabric.item(ws.test.id, 'Dataflow', name))!.id))['mashup.pq'];
    const sales = await dataflowPq(DATAFLOW);
    assert.ok(sales.includes(`lakehouseId = "${await itemId(ws.test, 'Lakehouse', LAKEHOUSE)}"`) && sales.includes(`workspaceId = "${ws.test.id}"`), sales);
    assert.ok(!sales.includes(ws.dev.id), 'no Dev IDs in the dataflow');
    assert.strictEqual(await dataflowPq(DATAFLOW_DEST), lf(await read(file('src', 'Dataflows', DATAFLOW_DEST, 'mashup.pq'))));
    const testLakehouse = await fabric.item(ws.test.id, 'Lakehouse', LAKEHOUSE);
    const testEnv = await fabric.item(ws.test.id, 'Environment', ENV);
    const { item, content } = await fabricContent(TEST, PYSPARK);
    assert.ok(content.includes(testLakehouse!.id), 'Test’s lakehouse');
    assert.ok(content.includes(await itemId(ws.test, 'Lakehouse', OTHER)), 'Test’s other lakehouse');
    assert.ok(content.includes(testEnv!.id), 'Test’s environment');
    assert.ok(content.includes(ws.test.id), 'Test’s workspace ID');
    assert.ok(!content.includes(ws.dev.id), 'no Dev IDs');
    assert.ok((await read(nb(PYSPARK))).includes(ws.dev.id), 'local files keep Dev’s IDs');
    assert.strictEqual(item.description, DESCRIPTION);
    // The IDs an upload would change don't count.
    assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYSPARK)] })).result, 'Same');
  });

  test('"keep" settings: Dev’s lakehouses stay in what is uploaded to Test; the environment is still replaced', async () => {
    const settings = file('src', 'fabric-supersat.yaml');
    const before = await read(settings);
    const kept = before.replace(/defaultLakehouse: "replace"/, 'defaultLakehouse: "keep"').replace(/otherLakehouses: "replace"/, 'otherLakehouses: "keep"');
    assert.notStrictEqual(kept, before, 'src/fabric-supersat.yaml has the lakehouse settings');
    // "Use Header" above left Test's other lakehouse in the header: Dev's again, so both are Dev's.
    noErrors((await act(`save ${PYSPARK}.yaml: the other lakehouse in Dev`, [], () => editAndSave(nb(PYSPARK, '.yaml'), otherEntry(TEST), otherEntry(DEV)))).prompts);
    const devOther = await itemId(ws.dev, 'Lakehouse', OTHER);
    await waitFor(async () => (await read(nb(PYSPARK))).includes(devOther), { what: "the header to have Dev's other lakehouse" });
    await closeEditors();
    await write(settings, kept);
    try {
      noErrors((await run('uploadNotebook', { args: [nb(PYSPARK)], answer: [overwriteButton(PYSPARK, TEST)] })).prompts);
      const { content } = await fabricContent(TEST, PYSPARK);
      assert.ok(content.includes(await itemId(ws.dev, 'Lakehouse', LAKEHOUSE)), 'Dev’s default lakehouse kept');
      assert.ok(content.includes(devOther), 'Dev’s other lakehouse kept');
      assert.ok(content.includes(ws.dev.id), 'with Dev’s workspace ID');
      assert.ok(!content.includes(await itemId(ws.test, 'Lakehouse', LAKEHOUSE)), 'not Test’s lakehouse');
      assert.ok(!content.includes(await itemId(ws.test, 'Lakehouse', OTHER)), 'not Test’s other lakehouse');
      assert.ok(content.includes(await itemId(ws.test, 'Environment', ENV)), 'Test’s environment (still "replace")');
      // Compared as an upload would send it: with the settings as they are.
      assert.strictEqual((await run('compareNotebookWithWorkspace', { args: [nb(PYSPARK)] })).result, 'Same');
    } finally {
      await write(settings, before);
    }
  });

  test('Upload All Notebooks to Prod, which has no lakehouse or environment: references kept', async () => {
    await selectWorkspace(PROD);
    const { prompts: shown } = await run('uploadAllNotebooks', { answer: [confirm(`Upload 4 notebooks to ${PROD}?`, 'Upload')] });
    const names = (await fabric.items(ws.prod.id, 'Notebook')).map((i) => i.displayName).sort();
    assert.deepStrictEqual(names, [EMPTY, PYSPARK, PYTHON, SQL].sort());
    const { content } = await fabricContent(PROD, PYSPARK);
    assert.ok(content.includes(ws.dev.id), 'the Dev references are kept');
    assert.ok(notified(shown, /^3 lakehouse or environment references couldn't be matched to an item in /), 'warned that they were kept');
    noErrors(shown);
  });

  test('Delete All Notebooks in Prod', async () => {
    noErrors(
      (
        await run('deleteAllNotebooks', {
          answer: [confirm(`Delete all 4 notebooks in ${PROD}?`, 'Delete 4 notebooks'), confirmType(`Fabric: Delete All Notebooks in Workspace (${PROD})`, PROD)],
        })
      ).prompts,
    );
    assert.deepStrictEqual((await fabric.items(ws.prod.id, 'Notebook')).map((i) => i.displayName), []);
  });

  test('a lakehouse renamed in Fabric: refreshing the cache updates <Name>.yaml and the .py header', async () => {
    // PYSPARK's default lakehouse, so its header's default_lakehouse_name changes too.
    const header = (name: string) => `"default_lakehouse_name": "${name}"`;
    const lakehouse = (await fabric.item(ws.dev.id, 'Lakehouse', LAKEHOUSE))!;
    await fabric.renameItem(ws.dev.id, lakehouse.id, `${LAKEHOUSE}Renamed`);
    try {
      await run('refreshItemsCache');
      assert.match(await read(nb(PYSPARK, '.yaml')), new RegExp(`name: "${LAKEHOUSE}Renamed"`));
      assert.ok((await read(nb(PYSPARK))).includes(header(`${LAKEHOUSE}Renamed`)), 'the .py header has the new name');
    } finally {
      await fabric.renameItem(ws.dev.id, lakehouse.id, LAKEHOUSE);
    }
    await run('refreshItemsCache');
    assert.match(await read(nb(PYSPARK, '.yaml')), new RegExp(`name: "${LAKEHOUSE}"\n`));
    assert.ok((await read(nb(PYSPARK))).includes(header(LAKEHOUSE)), 'the .py header has the old name back');
  });

  test('Delete Notebook (Workspace Only) in Test, then Sync Workspace to src/ deletes the local files', async () => {
    await selectWorkspace(TEST);
    noErrors((await run('deleteNotebook', { args: [nb(PYTHON)], answer: [confirm(`Delete notebook "${PYTHON}"?`, 'Workspace Only')] })).prompts);
    assert.ok(!(await notebookIn(TEST, PYTHON)), 'gone from Test');
    assert.ok(await exists(nb(PYTHON)), 'local files kept');
    noErrors(
      (
        await run('syncWorkspace', {
          args: ['toLocal'],
          answer: [confirmPick(`Fabric: Sync Workspace (${TEST} → src)`, 'all'), confirm(`Make src/ match ${TEST}?`, 'Sync')],
        })
      ).prompts,
    );
    assert.ok(!(await exists(nb(PYTHON))), 'local files deleted');
  });

  test('Sync Workspace to src/ from Dev: downloads it back (the one only in Fabric unticked)', async () => {
    await selectWorkspace(DEV);
    noErrors(
      (
        await run('syncWorkspace', {
          args: ['toLocal'],
          answer: [
            confirmPick(`Fabric: Sync Workspace (${DEV} → src)`, (items) => items.filter((i) => !strip(i.label).startsWith(FABRIC_ONLY))),
            confirm(`Make src/ match ${DEV}?`, 'Sync'),
          ],
        })
      ).prompts,
    );
    assert.ok(await exists(nb(PYTHON)), 'downloaded again');
    assert.ok(!(await exists(nb(FABRIC_ONLY))), `${FABRIC_ONLY} left alone (unticked)`);
  });

  test('switch between .py and .ipynb', async () => {
    noErrors((await run('switchNotebookFile', { args: [nb(PYSPARK)] })).prompts);
    const active = vscode.window.activeNotebookEditor?.notebook.uri.path ?? vscode.window.activeTextEditor?.document.uri.path;
    assert.ok(active?.endsWith(`${PYSPARK}.ipynb`), `opened ${active}`);
    await closeEditors();
  });

  test('remove properties: description, folder, lakehouse, environment; upload applies them', async () => {
    noErrors((await run('removeItemDescription', { args: [nb(PYSPARK)] })).prompts);
    noErrors((await run('removeItemFolder', { args: [nb(PYSPARK)] })).prompts);
    noErrors((await run('removeNotebookDefaultLakehouse', { args: [nb(PYSPARK)], answer: [press(/default lakehouse/i, 'Remove')] })).prompts);
    noErrors((await run('removeNotebookEnvironment', { args: [nb(PYSPARK)] })).prompts);
    noErrors((await run('removeNotebookOtherLakehouse', { args: [nb(PYSPARK)], answer: [pick(`Fabric: Remove Notebook Other Lakehouse ("${PYSPARK}")`, 'all')] })).prompts);
    const devOther = await itemId(ws.dev, 'Lakehouse', OTHER);
    assert.ok(!(await read(nb(PYSPARK))).includes(ws.dev.id), 'no references left in the header');
    assert.ok(!(await read(nb(PYSPARK))).includes(devOther), 'no other lakehouse left in the header');
    noErrors((await run('uploadNotebook', { args: [nb(PYSPARK)], answer: [overwriteButton(PYSPARK, DEV)] })).prompts);
    const { item, content } = await fabricContent(DEV, PYSPARK);
    assert.ok(!item.description, 'description cleared');
    assert.ok(!item.folderId, 'moved to the workspace root');
    assert.ok(!content.includes(ws.dev.id) && !content.includes(devOther), 'detached in Fabric');
  });

  test('Delete All Environments in Test skips the one a notebook uses, and says why', async () => {
    await selectWorkspace(TEST);
    assert.ok((await fabricContent(TEST, PYSPARK)).content.includes(await itemId(ws.test, 'Environment', ENV)), `${PYSPARK} in Test uses ${ENV}`);
    const { result, prompts: shown } = await run<{ done: string[]; skipped: { name: string; reason: string }[] }>('deleteAllEnvironments', {
      answer: [confirm(`Delete all 2 environments in ${TEST}?`, 'Delete 2 environments'), confirmType(`Fabric: Delete All Environments in Workspace (${TEST})`, TEST)],
    });
    noErrors(shown);
    assert.ok(result, 'the command finished');
    assert.ok(notified(shown, new RegExp(`^Deleted 1 environment from ${escape(TEST)}\\. 1 skipped\\.`)), 'the summary counts the one skipped');
    assert.deepStrictEqual(result.done, [ENV2]);
    assert.deepStrictEqual(result.skipped.map((s) => s.name), [ENV]);
    assert.match(result.skipped[0].reason, /Fabric doesn't delete an environment that is in use/);
    assert.ok(await fabric.item(ws.test.id, 'Environment', ENV), `${ENV} still in Test`);
    assert.ok(!(await fabric.item(ws.test.id, 'Environment', ENV2)), `${ENV2} gone from Test`);
    const log = file('.fabric-supersat', 'diagnostics', 'fabric-supersat.log');
    await waitFor(async () => (await read(log)).includes(`Skipped environment "${ENV}": Fabric refused`) || undefined, { what: 'the log to say why it was skipped' });
  });

  test('Delete Notebook (Both) and Delete Environment in Dev; Delete All Notebooks, Environments and Dataflows in Test', async () => {
    await selectWorkspace(DEV);
    for (const [name, path] of [[PYSPARK, nb(PYSPARK)], [PYTHON, nb(PYTHON)], [EMPTY, nb(EMPTY)], [SQL, file('src', 'Notebooks', SQL, `${SQL}.sql`)]] as const) {
      noErrors((await run('deleteNotebook', { args: [path], answer: [confirm(`Delete notebook "${name}"?`, 'Both')] })).prompts);
      assert.ok(!(await notebookIn(DEV, name)), `${name} gone from Dev`);
      assert.ok(!(await exists(path)), `${name} gone locally`);
    }
    for (const name of [ENV, ENV2]) {
      noErrors((await run('deleteEnvironment', { args: [envFile(name)], answer: [confirm(`Delete environment "${name}"?`, 'Both')] })).prompts);
      assert.ok(!(await fabric.item(ws.dev.id, 'Environment', name)), `${name} gone from Dev`);
    }

    await selectWorkspace(TEST);
    noErrors(
      (
        await run('deleteAllNotebooks', {
          answer: [confirm(`Delete all 3 notebooks in ${TEST}?`, 'Delete 3 notebooks'), confirmType(`Fabric: Delete All Notebooks in Workspace (${TEST})`, TEST)],
        })
      ).prompts,
    );
    noErrors(
      (
        await run('deleteAllEnvironments', {
          // The one left after its notebook is gone.
          answer: [confirm(`Delete all 1 environment in ${TEST}?`, 'Delete 1 environment'), confirmType(`Fabric: Delete All Environments in Workspace (${TEST})`, TEST)],
        })
      ).prompts,
    );
    noErrors(
      (
        await run('deleteAllDataflows', {
          answer: [confirm(`Delete all 4 dataflows in ${TEST}?`, 'Delete 4 dataflows'), confirmType(`Fabric: Delete All Dataflows in Workspace (${TEST})`, TEST)],
        })
      ).prompts,
    );
    assert.deepStrictEqual((await fabric.items(ws.test.id)).filter((i) => ['Notebook', 'Environment', 'Dataflow'].includes(i.type)).map((i) => i.displayName), []);
  });

  test('Delete Old Dataflow Staging Items in Prod: a new dataflow’s set is kept, the old set is listed, and deleted once picked', async function () {
    // The sets were made in the background since the run started (prepareStagingSets): usually ready by now.
    this.timeout(10 * 60_000);
    const started = Date.now();
    const setup = await stagingSetup;
    if ('error' in setup) {
      assert.fail(`making the staging sets in ${PROD} failed: ${setup.error}`);
    }
    console.log(`  the staging sets in ${PROD} were ${Date.now() - started < 1000 ? 'ready' : `ready after ${Math.round((Date.now() - started) / 1000)} s more`}`);
    const { kept, deletable } = splitStagingSets(setup.sets, { dataflows: true });
    assert.ok(kept.length && deletable.length, 'a newest set to keep, and an old one');
    const toDelete = deletable.flatMap(deletableItems).map((i) => i.displayName);

    await selectWorkspace(PROD);
    const count = `${deletable.length} old staging set${deletable.length === 1 ? '' : 's'}`;
    let offered: string[] = [];
    // The picker's labels are sets, not items: `pick`, not `confirmPick`. The confirmation lists every item, and its rule checks them.
    const { result, prompts: shown } = await run<StagingDeleteResult>('deleteOldDataflowStagingItems', {
      answer: [
        pick(`Fabric: ${DELETE_OLD_STAGING_TITLE} (${PROD})`, (items) => ((offered = items.map((i) => strip(i.label))), items)),
        confirm(`Delete ${count} in ${PROD}?`, `Delete ${count}`),
        confirmType(`Fabric: ${DELETE_OLD_STAGING_TITLE} (${PROD})`, PROD),
      ],
    });
    noErrors(shown);
    assert.deepStrictEqual(offered, deletable.map((s) => `Staging set of ${stagingSetTime(s)}`), 'only the old sets can be picked, newest first');
    assert.ok(shown.some((p) => p.kind === 'quickPick' && p.text.endsWith('The newest set is kept.')), 'the picker says the newest set is kept');
    assert.deepStrictEqual(result?.failed, []);
    assert.deepStrictEqual([...(result?.deleted ?? [])].sort(), [...toDelete].sort());
    const keptIds = kept.flatMap((s) => s.items.map((i) => i.id));
    await waitFor(
      async () => {
        const left = stagingSets(await fabric.items(ws.prod.id));
        return left.flatMap((s) => s.items.map((i) => i.id)).sort().join() === [...keptIds].sort().join() || undefined;
      },
      { what: 'only the newest set (with its SQL analytics endpoint) left in Prod', timeoutMs: 60_000, intervalMs: 5000 },
    );

    // Run again: only the newest set is left, and it's kept.
    const again = await run('deleteOldDataflowStagingItems');
    noErrors(again.prompts);
    assert.ok(notified(again.prompts, new RegExp(`^${escape(PROD)} has only its newest dataflow staging set .*nothing to delete\\.$`)), 'nothing to delete');
  });

  suite(`two workspaces named "${SAME_NAME}": the personal one and a shared one (off with ${SAME_NAME_VARIABLE}=0)`, sameNameTests);
}

/**
 * The account's personal "My workspace" and a shared workspace of that name (made by
 * `sameNamePair` if missing; never deleted): the only way Fabric gives two workspaces one name.
 * Runs after the tests above, in the same session. In the personal workspace the tests make and
 * delete only prefixed items, and run no command that acts on the whole workspace.
 */
function sameNameTests(): void {
  let pair: SameNamePair;
  let P: Workspace;
  let S: Workspace;
  /** The labels that tell them apart, as the extension makes them: `My workspace (3f2a9c1e)`. */
  let labelP: string;
  let labelS: string;
  const A = `${PREFIX}SameA`;
  const B = `${PREFIX}SameB`;
  /** A lakehouse of this name in both. */
  const SAME_LAKEHOUSE = `${PREFIX}SameLakehouse`;
  const log = () => read(file('.fabric-supersat', 'diagnostics', 'fabric-supersat.log'));
  const syncState = (label: string) => read(file('.fabric-supersat', 'workspaces', label, 'sync-state.json')).catch(() => '');
  /** Picks the workspace with this ID in the workspace picker (both are listed as "My workspace", with their IDs). */
  const pickWorkspace = (id: string, seen?: (items: readonly vscode.QuickPickItem[]) => void) =>
    pick('Fabric: Select a Workspace', (items) => {
      seen?.(items);
      return items.find((i) => (i as { ws?: { id: string } }).ws?.id === id);
    });
  const select = async (id: string) => noErrors((await run('selectWorkspace', { answer: [pickWorkspace(id)] })).prompts);
  /** Signs in again, which forgets which workspace a name meant this session. */
  const signInAgain = async () =>
    noErrors((await run('signIn', host.kind === 'web' ? { answer: [type('Fabric: Paste an Access Token', await fabric.accessToken(), { secret: true })] } : {})).prompts);
  const inWorkspace = async (w: Workspace, name: string) => !!(await fabric.item(w.id, 'Notebook', name));

  suiteSetup(async function () {
    if (!config.sameName) {
      this.skip();
    }
    pair = await sameNamePair(fabric, ws.dev);
    ({ personal: P, shared: S } = pair);
    const labels = workspaceLabels([P, S]);
    [labelP, labelS] = [labels.get(P.id.toLowerCase())!, labels.get(S.id.toLowerCase())!];
    assert.notStrictEqual(labelP, labelS);
    for (const w of [P, S]) {
      await fabric.createLakehouse(w.id, SAME_LAKEHOUSE);
    }
    await run('refreshItemsCache');
  });

  suiteTeardown(async () => {
    for (const w of pair ? [P, S] : []) {
      const { deleted, failed } = await deleteMade(fabric, w.id);
      console.log(`  teardown, ${w.displayName} (${w.id}): deleted ${deleted.join(', ') || 'nothing'}`);
      for (const f of failed) {
        console.log(`  teardown, ${w.displayName} (${w.id}): COULDN'T DELETE ${f}`);
      }
    }
  });

  test('Select Workspace lists both with their IDs; picking the shared one saves only the name', async () => {
    let listed: string[] = [];
    noErrors(
      (
        await run('selectWorkspace', {
          answer: [pickWorkspace(S.id, (items) => (listed = items.filter((i) => strip(i.label) === SAME_NAME).map((i) => `${i.description} | ${i.detail}`)))],
        })
      ).prompts,
    );
    assert.strictEqual(listed.length, 2, `both listed:\n${listed.join('\n')}`);
    for (const [w, label] of [[P, labelP], [S, labelS]] as const) {
      assert.ok(listed.some((l) => l.includes(`ID ${w.id}, local folder "${label}"`)), `${w.id} with its ID and folder in:\n${listed.join('\n')}`);
    }
    const settings = await read(file('.fabric-supersat', 'settings.yaml'));
    assert.match(settings, new RegExp(`name: "${SAME_NAME}"`));
    assert.ok(!settings.includes(S.id) && !settings.includes(S.id.slice(0, 8)), 'no ID saved');
    await waitFor(async () => (await log()).includes(`Selected Fabric workspace "${SAME_NAME}" (${S.id}); other workspaces share this name`) || undefined, {
      what: 'the log to say which one was picked',
    });
  });

  test('an upload goes only to the workspace picked, named by its label', async () => {
    noErrors((await run('newNotebook', { args: [A, 'pyspark'] })).prompts);
    noErrors((await run('newNotebook', { args: [B, 'pyspark'] })).prompts);
    await closeEditors();
    const { result, prompts: shown } = await run('uploadNotebook', { args: [nb(A)], answer: [createButton(A, labelS)] });
    noErrors(shown);
    assert.strictEqual(result, 'created');
    assert.ok(notified(shown, new RegExp(`^Created notebook "${A}" in ${escape(labelS)}\\.`)), 'the message names the label');
    assert.ok(await inWorkspace(S, A), 'in the shared one');
    assert.ok(!(await inWorkspace(P, A)), 'not in the personal one');
  });

  test('after signing in again, the next command asks which one; the upload goes there only', async () => {
    await signInAgain();
    const { result, prompts: shown } = await run('uploadNotebook', { args: [nb(B)], answer: [pickWorkspace(P.id), createButton(B, labelP)] });
    noErrors(shown);
    assert.strictEqual(result, 'created');
    assert.ok(await inWorkspace(P, B), 'in the personal one');
    assert.ok(!(await inWorkspace(S, B)), 'not in the shared one');
  });

  test('each has its own local folder: sync state, so Upload Changed sees what each is missing; report and caches', async () => {
    assert.match(await syncState(labelS), new RegExp(A));
    assert.ok(!(await syncState(labelS)).includes(B), `${labelS}'s sync state hasn't ${B}`);
    assert.match(await syncState(labelP), new RegExp(B));
    assert.ok(!(await syncState(labelP)).includes(A), `${labelP}'s sync state hasn't ${A}`);
    // In the personal one (this session's pick): A was never synced there.
    noErrors((await run('uploadAllNotebooks', { answer: [confirm(`Upload 2 notebooks to ${labelP}?`, 'Upload Changed (1)')] })).prompts);
    assert.ok(await inWorkspace(P, A), `${A} now in the personal one too`);
    // In the shared one: B was never synced there.
    await select(S.id);
    noErrors((await run('uploadAllNotebooks', { answer: [confirm(`Upload 2 notebooks to ${labelS}?`, 'Upload Changed (1)')] })).prompts);
    assert.ok(await inWorkspace(S, B), `${B} now in the shared one too`);
    noErrors((await run('refreshWorkspaceInformation', { answer: [pick(`Fabric: Refresh Workspace Information (${labelS})`, 'all')] })).prompts);
    await closeEditors();
    const folder = file('.fabric-supersat', 'workspaces', labelS);
    assert.ok(await exists(vscode.Uri.joinPath(folder, `${labelS}.md`)), 'the report in its own folder, named by its label');
    for (const name of [A, B]) {
      assert.ok(await exists(vscode.Uri.joinPath(folder, 'notebooks-cache', name)), `${name} in its notebook cache`);
    }
    assert.ok(!(await exists(file('.fabric-supersat', 'workspaces', labelP, `${labelP}.md`))), "no report in the personal one's folder");
    assert.ok(!(await exists(file('.fabric-supersat', 'workspaces', SAME_NAME))), 'no folder named by the name alone');
  });

  test('a lakehouse in both: the picker heads each with its label; <Name>.yaml writes it; upload points at the picked workspace’s', async () => {
    let headings: string[] = [];
    const picked = pick(/^Fabric: Add Notebook Default Lakehouse /, (items) => {
      const withWorkspace = items as readonly (vscode.QuickPickItem & { pick?: { workspace: { id: string }; workspaceLabel: string } })[];
      headings = [...new Set(withWorkspace.filter((i) => strip(i.label) === SAME_LAKEHOUSE).map((i) => i.pick?.workspaceLabel ?? ''))];
      // The personal one's: another workspace than the one selected.
      return withWorkspace.find((i) => strip(i.label) === SAME_LAKEHOUSE && i.pick?.workspace.id === P.id);
    });
    noErrors((await run('addNotebookDefaultLakehouse', { args: [nb(A)], answer: [picked] })).prompts);
    assert.deepStrictEqual(headings.sort(), [labelP, labelS].sort(), 'listed under each label');
    const [lakeP, lakeS] = [await itemId(P, 'Lakehouse', SAME_LAKEHOUSE), await itemId(S, 'Lakehouse', SAME_LAKEHOUSE)];
    assert.ok((await read(nb(A))).includes(lakeP), "the header has the personal one's");
    assert.match(await read(nb(A, '.yaml')), new RegExp(`defaultLakehouse:\\n  name: "${SAME_LAKEHOUSE}"\\n  workspace: "${escape(labelP)}"`));
    noErrors((await run('uploadNotebook', { args: [nb(A)], answer: [overwriteButton(A, labelS)] })).prompts);
    const content = (await fabricContent(S, A)).content;
    assert.ok(content.includes(lakeS) && !content.includes(lakeP), "Fabric's copy points at the shared one's lakehouse");
  });

  test('a name in <Name>.yaml without the label warns that two workspaces have it, and changes nothing', async () => {
    const yaml = nb(A, '.yaml');
    const header = await read(nb(A));
    const warned = await act(`save ${A}.yaml: the workspace by its name only`, [], () => editAndSave(yaml, `workspace: "${labelP}"`, `workspace: "${SAME_NAME}"`));
    const twoNamed = new RegExp(`2 of your workspaces are named "${SAME_NAME}"; write it as one of (?:"${escape(labelP)}", "${escape(labelS)}"|"${escape(labelS)}", "${escape(labelP)}")`);
    await waitFor(async () => twoNamed.test(await log()) || undefined, { what: 'the warning that two workspaces have the name' });
    assert.ok(warned.prompts.every((p) => p.level !== 'error'), 'a warning, not an error');
    assert.strictEqual(await read(nb(A)), header, 'the header is left alone');
    noErrors((await act(`save ${A}.yaml: the label again`, [], () => editAndSave(yaml, `workspace: "${SAME_NAME}"`, `workspace: "${labelP}"`))).prompts);
    await closeEditors();
    assert.strictEqual(await read(nb(A)), header);
  });

  test('the shared one renamed: refreshing the items cache drops the ID from the labels in <Name>.yaml (and back)', async () => {
    const yaml = nb(A, '.yaml');
    await fabric.renameWorkspace(S.id, SAME_NAME_RENAMED);
    try {
      await run('refreshItemsCache');
      await waitFor(async () => (await read(yaml)).includes(`workspace: "${SAME_NAME}"\n`), { what: `${A}.yaml to name "${SAME_NAME}" without its ID` });
    } finally {
      await fabric.renameWorkspace(S.id, SAME_NAME);
    }
    await run('refreshItemsCache');
    await waitFor(async () => (await read(yaml)).includes(`workspace: "${labelP}"`), { what: `${A}.yaml to name "${labelP}" again` });
  });

  test('settings.yaml edited by hand to the shared name warns at once', async () => {
    await selectWorkspace(DEV);
    const settings = file('.fabric-supersat', 'settings.yaml');
    const warned = await act('save settings.yaml: the shared name', [dismiss(new RegExp(`^2 of your Fabric workspaces are named "${SAME_NAME}" \\(from settings\\.yaml\\): the next command asks which one`))], () =>
      editAndSave(settings, `name: "${DEV}"`, `name: "${SAME_NAME}"`),
    );
    noErrors(warned.prompts);
    await closeEditors();
  });

  test('Delete Notebook and Delete All Notebooks in the shared one name it by its label', async () => {
    await select(S.id);
    const one = await run('deleteNotebook', { args: [nb(A)], answer: [confirm(`Delete notebook "${A}"?`, 'Workspace Only')] });
    noErrors(one.prompts);
    const asked = one.prompts.find((p) => p.text === `Delete notebook "${A}"?`);
    assert.match(asked?.detail ?? '', new RegExp(`Workspace: deletes it in ${escape(labelS)}, for everyone`));
    assert.ok(notified(one.prompts, new RegExp(`in ${escape(labelS)}`)), 'the result names the label');
    const all = await run('deleteAllNotebooks', {
      answer: [confirm(`Delete all 1 notebook in ${labelS}?`, 'Delete 1 notebook'), confirmType(`Fabric: Delete All Notebooks in Workspace (${labelS})`, labelS)],
    });
    noErrors(all.prompts);
    assert.deepStrictEqual((await fabric.items(S.id, 'Notebook')).map((i) => i.displayName), [], 'the shared one has none left');
    assert.ok((await inWorkspace(P, A)) && (await inWorkspace(P, B)), 'the personal one keeps its own');
  });
}
