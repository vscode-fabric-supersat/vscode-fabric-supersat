// What every kind of item shares (src/items/, and the item-generic parts of workspace/state.ts and
// workspace/metadata.ts): sync state by kind, comparing, deleting; and environments' content
// model (hash and comparison) on top of it.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { changedFiles, contentFiles, type EnvironmentFile, hashEnvironment } from '../../environments/definition';
import { environmentFiles, localEnvironments } from '../../environments/files';
import { type EnvironmentRecipe, RECIPES } from '../live/fixtures/recipes';
import { ENVIRONMENT_API_SPARK_SETTINGS } from './fixtures/fabric';

const SPARK_SETTINGS_RECIPE = RECIPES.find((r) => r.name === 'ENVIRONMENT_API_SPARK_SETTINGS') as EnvironmentRecipe;
import { FabricApiError, FabricClient } from '../../fabric/client';
import { deleteItems, explainEnvironmentRefusal } from '../../items/delete';
import { isWarning } from '../../util/errorFix';
import { KINDS_BY_RANK, ITEM_KINDS, kindOfType } from '../../items/kinds';
import { confirmDeleteAll, deleteInWorkspaceOnly } from '../../features/notebooks';
import { workspaceLabel } from '../../workspace/service';
import { compareContent, compareItemProperties } from '../../workspace/metadata';
import {
  changedSinceSync,
  forgetItemSync,
  itemChangedSinceSync,
  onDidRecordSync,
  readSyncState,
  recordItemSync,
  recordSync,
  type SyncRecorded,
  workspaceStateDir,
} from '../../workspace/state';
import { MemFs } from './memFs';

const encode = (text: string) => new TextEncoder().encode(text);
const file = (path: string, content: string | Uint8Array): EnvironmentFile => ({ path, bytes: typeof content === 'string' ? encode(content) : content });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A FabricClient whose fetch replays `responses`, recording "METHOD url". */
function fakeClient(responses: Response[]) {
  const calls: string[] = [];
  const client = new FabricClient({
    getToken: async () => 'tok',
    delay: async () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input).replace('https://api.fabric.microsoft.com/v1', '')}`);
      const next = responses.shift();
      if (!next) {
        throw new Error(`Unexpected request: ${String(input)}`);
      }
      return next;
    }) as typeof fetch,
  });
  return { client, calls };
}

suite('Items: kinds, comparing and environment content', () => {
  test('each kind has its Fabric type, API path, src/ folder and sync state key', () => {
    assert.deepStrictEqual(
      Object.values(ITEM_KINDS).map((k) => [k.kind, k.fabricType, k.apiPath, k.sourceDir, k.stateKey]),
      [
        ['notebook', 'Notebook', 'notebooks', 'Notebooks', 'notebooks'],
        ['environment', 'Environment', 'environments', 'Environments', 'environments'],
        ['dataflow', 'Dataflow', 'dataflows', 'Dataflows', 'dataflows'],
      ],
    );
  });

  test('kinds by rank: environments (which notebooks refer to) first; a Fabric type gives its kind', () => {
    assert.deepStrictEqual(KINDS_BY_RANK.map((k) => k.kind), ['environment', 'notebook', 'dataflow']);
    assert.deepStrictEqual(Object.values(ITEM_KINDS).map((k) => k.cacheDir), ['notebooks-cache', 'environments-cache', 'dataflows-cache']);
    assert.strictEqual(kindOfType('Dataflow'), 'dataflow');
    assert.strictEqual(kindOfType('Environment'), 'environment');
    assert.strictEqual(kindOfType('Notebook'), 'notebook');
    assert.strictEqual(kindOfType('Lakehouse'), undefined);
  });

  test('compareContent: not fetched, not supported, only in Fabric, same or different', () => {
    const same = (a: string, b: string) => a === b;
    assert.strictEqual(compareContent(undefined, 'x', 'x', same), 'Not Fetched');
    assert.strictEqual(compareContent({ error: 'boom' }, 'x', 'x', same), 'Not Fetched');
    assert.strictEqual(compareContent({ unsupported: 'T-SQL' }, 'x', 'x', same), 'Not Supported');
    assert.strictEqual(compareContent({}, undefined, 'x', same), 'Not Fetched');
    assert.strictEqual(compareContent({}, 'x', undefined, same), 'Only in Fabric');
    assert.strictEqual(compareContent({}, 'x', 'x', same), 'Same');
    assert.strictEqual(compareContent({}, 'x', 'y', same), 'Different');
  });

  test('environment content: text parts ignore line endings, binary parts don\'t; other files don\'t count', async () => {
    const fabric = [file('Setting/Sparkcompute.yml', 'a: 1\nb: 2\n'), file('Libraries/CustomLibraries/x.whl', Uint8Array.of(1, 13, 10))];
    const crlf = [file('Setting/Sparkcompute.yml', 'a: 1\r\nb: 2\r\n'), file('Libraries/CustomLibraries/x.whl', Uint8Array.of(1, 13, 10)), file('NOTES.md', 'mine')];
    assert.deepStrictEqual(changedFiles(fabric, crlf), []);
    assert.strictEqual(await hashEnvironment(fabric), await hashEnvironment(crlf));
    assert.deepStrictEqual(contentFiles(crlf).map((f) => f.path), ['Libraries/CustomLibraries/x.whl', 'Setting/Sparkcompute.yml']);
    const binary = [fabric[0], file('Libraries/CustomLibraries/x.whl', Uint8Array.of(1, 10))];
    assert.deepStrictEqual(changedFiles(fabric, binary), ['Libraries/CustomLibraries/x.whl'], 'a binary\'s bytes count, CR included');
    assert.notStrictEqual(await hashEnvironment(fabric), await hashEnvironment(binary));
    const moreAndLess = [file('Setting/Sparkcompute.yml', 'a: 1\nb: 3\n'), file('Libraries/PublicLibraries/environment.yml', 'dependencies: []\n')];
    assert.deepStrictEqual(changedFiles(fabric, moreAndLess), [
      'Libraries/CustomLibraries/x.whl',
      'Libraries/PublicLibraries/environment.yml',
      'Setting/Sparkcompute.yml',
    ]);
  });

  test('environment YAML parts compare by content: Fabric\'s rewrite of an uploaded Sparkcompute.yml is the same', async () => {
    // What was uploaded (the recipe of ENVIRONMENT_API_SPARK_SETTINGS) and what Fabric sent back.
    const sent = SPARK_SETTINGS_RECIPE.parts!['Setting/Sparkcompute.yml'];
    const back = ENVIRONMENT_API_SPARK_SETTINGS.parts['Setting/Sparkcompute.yml'];
    assert.notStrictEqual(sent.replace(/\r/g, ''), back.replace(/\r/g, ''), 'Fabric rewrote it');
    const local = [file('Setting/Sparkcompute.yml', sent)];
    const fabric = [file('Setting/Sparkcompute.yml', back)];
    assert.deepStrictEqual(changedFiles(fabric, local), []);
    assert.strictEqual(await hashEnvironment(fabric), await hashEnvironment(local));

    const settings = (text: string) => [file('Setting/Sparkcompute.yml', text)];
    const same = (a: string, b: string) => changedFiles(settings(a), settings(b)).length === 0;
    assert.ok(same('a: 1\nb:\n  c: "x"\n', '# mine\nb: {c: x}  # note\na: \'1\'\n'), 'quotes, key order, flow style and comments');
    assert.ok(same('runtime_version: 1.3\n', 'runtime_version: "1.3"\n'));
    assert.ok(!same('runtime_version: 1.3\n', 'runtime_version: 1.30\n'), 'the text of a value counts, not the number');
    assert.ok(!same('a: 1\n', 'a: 2\n'));
    assert.ok(!same('l: [1, 2]\n', 'l: [2, 1]\n'), 'list order counts');
    assert.ok(!same('a: [1\n', 'a: [1 \n'), 'not valid YAML: compared as text');
    assert.ok(
      changedFiles([file('Libraries/PublicLibraries/environment.yml', 'dependencies:\n  - pip:\n      - "x==1"\n')], [file('Libraries/PublicLibraries/environment.yml', 'dependencies:\n- pip:\n  - x==1\n')]).length === 0,
      'environment.yml too',
    );
  });
});

suite('Items: sync state, local environments and deleting', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const text = (uri: vscode.Uri) => memFs.text(uri.path);
  const write = async (uri: vscode.Uri, content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, encode(content));
  };
  const syncStateText = () => text(vscode.Uri.joinPath(workspaceStateDir(root, 'Sales'), 'sync-state.json'));

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-items-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-items-test:/project${++run}`);
    await write(vscode.Uri.joinPath(root, '.fabric-supersat', '.gitignore'), '*\n');
  });

  test('each kind has its own sync state; a notebook-only file keeps its shape', async () => {
    const events: SyncRecorded[] = [];
    const listener = onDidRecordSync((e) => events.push(e));
    try {
      await recordSync(root, 'Sales', 'Load', 'print(1)\r\n', 'download', 'n1');
      assert.deepStrictEqual(Object.keys(JSON.parse(syncStateText()!)), ['notebooks', 'environments', 'dataflows'], 'every kind\'s key');
      await recordItemSync(root, 'Sales', 'environment', 'Load', 'hash-1', 'upload', 'e1');
      const state = await readSyncState(root, 'Sales');
      assert.deepStrictEqual(Object.keys(state.notebooks), ['Load']);
      assert.strictEqual(state.environments.Load.hash, 'hash-1');
      assert.strictEqual(await changedSinceSync(state, 'Load', 'print(1)\n'), false, 'notebooks compare as LF, as before');
      assert.strictEqual(itemChangedSinceSync(state, 'environment', 'Load', 'hash-1'), false);
      assert.strictEqual(itemChangedSinceSync(state, 'environment', 'Load', 'hash-2'), true);
      assert.strictEqual(itemChangedSinceSync(state, 'environment', 'Other', 'hash-1'), true, 'never synced');
      // Forgetting one kind leaves the other kind's item of the same name.
      await forgetItemSync(root, 'Sales', 'environment', 'load');
      const after = await readSyncState(root, 'Sales');
      assert.deepStrictEqual([Object.keys(after.notebooks), Object.keys(after.environments)], [['Load'], []]);
      assert.deepStrictEqual(
        events.map((e) => [e.kind, e.name, e.synced, e.itemId]),
        [
          ['notebook', 'Load', true, 'n1'],
          ['environment', 'Load', true, 'e1'],
          ['environment', 'load', false, undefined],
        ],
      );
    } finally {
      listener.dispose();
    }
  });

  test('local environments: names, content files and properties, for comparing with Fabric', async () => {
    const files = environmentFiles(root, 'Shared');
    await write(vscode.Uri.joinPath(files.folder, 'Setting', 'Sparkcompute.yml'), 'a: 1\n');
    await write(vscode.Uri.joinPath(files.folder, 'NOTES.md'), 'mine');
    await write(files.properties, 'description: "Here"\nfolder: "Shared"\n');
    const local = await localEnvironments(root);
    assert.deepStrictEqual(local.names, ['Shared']);
    assert.deepStrictEqual((await local.readFiles('Shared'))?.map((f) => f.path), ['Setting/Sparkcompute.yml']);
    assert.strictEqual(await local.readFiles('Missing'), undefined);
    const properties = await compareItemProperties('shared', { description: 'There', folder: '' }, local);
    assert.deepStrictEqual(
      properties.differences.map((d) => [d.property, d.local, d.fabric]),
      [
        ['description', 'Here', 'There'],
        ['folder', 'Shared', ''],
      ],
    );
  });

  test('deleteItems deletes through the kind\'s API, records history and forgets the sync state', async () => {
    await recordItemSync(root, 'Sales', 'environment', 'Shared', 'hash-1', 'download');
    const { client, calls } = fakeClient([new Response(null, { status: 200 }), json({ errorCode: 'ItemNotFound', message: 'Gone' }, 404)]);
    const tidied: string[] = [];
    const result = await deleteItems(client, 'w1', 'environment', [{ id: 'e1', displayName: 'Shared' }, { id: 'e2', displayName: 'Gone' }], {
      root,
      workspaceName: 'Sales',
      afterDelete: async (name) => {
        tidied.push(name);
      },
    });
    assert.deepStrictEqual(calls, ['DELETE /workspaces/w1/environments/e1', 'DELETE /workspaces/w1/environments/e2']);
    assert.deepStrictEqual(result.done, ['Shared']);
    assert.deepStrictEqual(result.failed.map((f) => f.name).concat(result.skipped.map((s) => s.name)), ['Gone']);
    assert.deepStrictEqual(tidied, ['Shared']);
    assert.deepStrictEqual((await readSyncState(root, 'Sales')).environments, {});
  });

  test('an environment Fabric refuses to delete (e.g. in use) is skipped with an explanation; sign-in and access aren\'t', async () => {
    const { client } = fakeClient([
      json({ message: 'An unexpected error occurred while processing the request' }, 400),
      json({ errorCode: 'Unauthorized', message: 'No access' }, 403),
    ]);
    const items = [{ id: 'e1', displayName: 'InUse' }, { id: 'e2', displayName: 'Private' }];
    const result = await deleteItems(client, 'w1', 'environment', items, { workspaceName: 'Sales' });
    assert.deepStrictEqual(result.failed, []);
    assert.deepStrictEqual(result.skipped.map((s) => s.name), ['InUse', 'Private']);
    assert.match(result.skipped[0].reason, /^Fabric refused \(An unexpected error occurred while processing the request, no error code\)\. Fabric doesn't delete an environment that is in use/);
    assert.strictEqual(result.skipped[1].reason, 'No access');
    const conflict = explainEnvironmentRefusal(new FabricApiError(409, 'Conflict', 'In use.'));
    assert.strictEqual(isWarning(conflict), true, '409 is a refusal too');
    assert.match((conflict as Error).message, /^Fabric refused \(In use, Conflict\)\. /);
    for (const other of [new FabricApiError(500, undefined, 'Down'), new FabricApiError(0, 'OperationTimeout', 'Slow'), new FabricApiError(0, 'OperationFailed', 'Failed')]) {
      assert.strictEqual(explainEnvironmentRefusal(other), other, `${other.status} ${other.errorCode ?? ''} is left alone`);
    }
  });

  test('with no project folder, deleting picks from the workspace and deletes there only', async () => {
    const window = vscode.window as { -readonly [K in keyof typeof vscode.window]: (typeof vscode.window)[K] };
    const original = { showQuickPick: window.showQuickPick, showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage };
    const picks: string[][] = [];
    const confirms: unknown[][] = [];
    let confirm: string | undefined = 'Workspace Only';
    window.showQuickPick = (async (items: readonly vscode.QuickPickItem[]) => {
      picks.push(items.map((i) => i.label));
      return items.find((i) => i.label === 'Shared');
    }) as unknown as typeof window.showQuickPick;
    window.showWarningMessage = (async (...args: unknown[]) => {
      confirms.push(args);
      return (args[1] as vscode.MessageOptions | undefined)?.modal ? confirm : undefined;
    }) as typeof window.showWarningMessage;
    window.showInformationMessage = (async () => undefined) as typeof window.showInformationMessage;
    try {
      const workspace = { id: 'w1', name: 'Sales' };
      const items = [{ id: 'e2', displayName: 'Other' }, { id: 'e1', displayName: 'Shared' }];
      const { client, calls } = fakeClient([new Response(null, { status: 200 })]);
      assert.deepStrictEqual(await deleteInWorkspaceOnly(client, 'environment', workspace, items, { title: 'Delete' }), {});
      assert.deepStrictEqual(picks, [['Other', 'Shared']]);
      assert.deepStrictEqual(confirms[0]?.slice(2), ['Workspace Only'], 'only the workspace choice is offered');
      assert.deepStrictEqual(calls, ['DELETE /workspaces/w1/environments/e1']);

      confirm = undefined;
      const cancelled = fakeClient([]);
      assert.strictEqual(await deleteInWorkspaceOnly(cancelled.client, 'notebook', workspace, items, { title: 'Delete' }), undefined);
      assert.deepStrictEqual(cancelled.calls, [], 'nothing deleted when the dialog is dismissed');
    } finally {
      Object.assign(window, original);
    }
  });

  test('destructive confirmations name a workspace that shares its name by its label, and Delete All asks for the label to be typed', async () => {
    const window = vscode.window as { -readonly [K in keyof typeof vscode.window]: (typeof vscode.window)[K] };
    const original = { showWarningMessage: window.showWarningMessage, showInputBox: window.showInputBox, showQuickPick: window.showQuickPick, showInformationMessage: window.showInformationMessage };
    const shown: string[] = [];
    let typed: (options: vscode.InputBoxOptions) => string | undefined = () => undefined;
    window.showWarningMessage = (async (message: string, ...rest: unknown[]) => {
      const options = rest[0] as vscode.MessageOptions | undefined;
      shown.push(`${message} | ${options?.detail ?? ''}`);
      return options?.modal ? (rest.find((r) => typeof r === 'string' && /^(Delete \d|Workspace Only)/.test(r)) as string | undefined) : undefined;
    }) as typeof window.showWarningMessage;
    window.showInputBox = (async (options: vscode.InputBoxOptions) => {
      shown.push(`input: ${options.title} | ${options.prompt} | ${options.validateInput?.('My workspace') ?? 'ok'}`);
      return typed(options);
    }) as typeof window.showInputBox;
    window.showInformationMessage = (async (message: string) => (shown.push(message), undefined)) as typeof window.showInformationMessage;
    window.showQuickPick = (async (items: readonly vscode.QuickPickItem[], options?: vscode.QuickPickOptions) => {
      shown.push(`pick: ${options?.placeHolder}`);
      return items[0];
    }) as unknown as typeof window.showQuickPick;
    try {
      const shared = { id: 'bae3f296-0000-4000-8000-000000000001', name: 'My workspace', nameShared: true as const, label: 'My workspace (bae3f296)' };
      assert.strictEqual(workspaceLabel(shared), 'My workspace (bae3f296)');
      assert.strictEqual(workspaceLabel({ name: 'Sales' }), 'Sales');

      // Typing only the name, which both workspaces have, isn't enough.
      typed = () => 'My workspace';
      assert.strictEqual(await confirmDeleteAll(shared, 'notebook', ['A', 'B'], 'Delete All Notebooks in Workspace'), false);
      assert.match(shown[0], /^Delete all 2 notebooks in My workspace \(bae3f296\)\? \| /);
      assert.strictEqual(
        shown[1],
        'input: Fabric: Delete All Notebooks in Workspace (My workspace (bae3f296)) | Type the workspace name with the start of its ID, My workspace (bae3f296), to delete its 2 notebooks. | ' +
          'Type the workspace name with the start of its ID exactly, or press Escape to cancel.',
      );
      typed = (options) => options.placeHolder;
      assert.strictEqual(await confirmDeleteAll(shared, 'environment', ['E'], 'Delete All Environments in Workspace'), true);

      // A name of its own is typed as it is.
      shown.length = 0;
      assert.strictEqual(await confirmDeleteAll({ id: 'w1', name: 'Sales' }, 'notebook', ['A'], 'Delete All Notebooks in Workspace'), true);
      assert.ok(shown[0].startsWith('Delete all 1 notebook in Sales? | "A".'), shown[0]);
      assert.ok(shown[1].startsWith('input: Fabric: Delete All Notebooks in Workspace (Sales) | Type the workspace name, Sales, to delete its 1 notebook. | '), shown[1]);

      shown.length = 0;
      const { client } = fakeClient([new Response(null, { status: 200 })]);
      assert.deepStrictEqual(await deleteInWorkspaceOnly(client, 'notebook', shared, [{ id: 'n1', displayName: 'Nb' }], { title: 'Delete' }), {});
      assert.ok(shown.every((s) => !/My workspace(?! \(bae3f296\))/.test(s)), `every message names the label:\n${shown.join('\n')}`);
      assert.ok(shown.some((s) => s.startsWith('Delete notebook "Nb"? | Workspace: deletes it in My workspace (bae3f296), for everyone')));
      assert.ok(shown.includes('Deleted notebook "Nb" in My workspace (bae3f296).'));
    } finally {
      Object.assign(window, original);
    }
  });

  test('the client sends property updates and deletes to the kind\'s API', async () => {
    const { client, calls } = fakeClient([json({ id: 'e1', displayName: 'Shared' }), new Response(null, { status: 200 })]);
    await client.updateItem('w1', 'environment', 'e1', { description: 'New' });
    await client.deleteNotebook('w1', 'n1');
    assert.deepStrictEqual(calls, ['PATCH /workspaces/w1/environments/e1', 'DELETE /workspaces/w1/notebooks/n1']);
  });
});
