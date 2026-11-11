import * as assert from 'assert';
import * as vscode from 'vscode';
import { EXTENSION_FULL_ID, ID_PREFIX } from '../../constants';
import type { Workspace } from '../../fabric/client';
import {
  ensureLocalStateDir,
  LOCAL_GITIGNORE,
  LocalStateDirDeclinedError,
  setLocalStateDirConfirmation,
} from '../../util/localState';
import {
  NEW_SETTINGS_FILE,
  type SettingsFileEdit,
  WorkspaceNameError,
  WorkspaceService,
  type WorkspaceServiceOptions,
  workspacePortalUrl,
  workspacesNamed,
} from '../../workspace/service';
import { setSharedWorkspaceLabel, workspaceFolderName } from '../../workspace/state';
import { checkEditedWorkspace } from '../../features/workspace';
import type { ItemsCache } from '../../items/itemsCache';
import type { notify } from '../../util/notify';
import { MemFs } from './memFs';

const ws = (id: string, displayName: string): Workspace => ({ id, displayName, type: 'Workspace' });
const settings = () => vscode.workspace.getConfiguration(ID_PREFIX);
const clearSettings = () => settings().update('workspace.name', undefined, vscode.ConfigurationTarget.Global);

/**
 * A service over a fake Fabric whose workspaces are `fabric` (editable by the test), and a
 * picker that returns the queued workspaces, recording the current name and the workspaces it was given.
 */
function createService(
  localDir: vscode.Uri | undefined,
  options: Partial<Pick<WorkspaceServiceOptions, 'isTrusted' | 'isFocused' | 'quietSave' | 'onDidLeave' | 'settleMs'>> = {},
) {
  const fabric: Workspace[] = [ws('w1', 'Sales'), ws('w2', 'Finance')];
  const picks: (Workspace | undefined)[] = [];
  const pickerCalls: (string | undefined)[] = [];
  const pickerLists: string[][] = [];
  let listCalls = 0;
  const service = new WorkspaceService({
    list: async () => {
      listCalls++;
      return [...fabric];
    },
    pick: async (all, selectedName) => {
      pickerCalls.push(selectedName);
      pickerLists.push(all.map((w) => w.id));
      return picks.shift();
    },
    localDir: () => localDir,
    // Not focused unless a test says so, so automatic syncs don't race the test's own steps.
    isFocused: () => false,
    ...options,
  });
  return { service, fabric, picks, pickerCalls, pickerLists, listCalls: () => listCalls };
}

/** Waits until `condition` holds (e.g. after a file watcher event), failing after `timeoutMs`. */
async function until(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs} ms`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

suite('workspacesNamed', () => {
  test('matches names ignoring case, and returns every match', () => {
    const all = [ws('a', 'Sales'), ws('b', 'sales'), ws('c', 'Sales Dev')];
    assert.deepStrictEqual(workspacesNamed(all, 'SALES').map((w) => w.id), ['a', 'b']);
    assert.deepStrictEqual(workspacesNamed(all, 'Sales Dev').map((w) => w.id), ['c']);
    assert.deepStrictEqual(workspacesNamed(all, 'Ops'), []);
  });
});

suite('WorkspaceService: no folder open (user settings)', () => {
  let t: ReturnType<typeof createService>;

  setup(async () => {
    await clearSettings();
    t = createService(undefined);
    await t.service.refresh();
  });

  teardown(async () => {
    t.service.dispose();
    await clearSettings();
  });

  test('has no selected workspace until one is selected', () => {
    assert.strictEqual(t.service.selected, undefined);
    assert.strictEqual(t.service.localFile, undefined);
  });

  test('select saves only the picked workspace’s name in user settings', async () => {
    t.picks.push(ws('w1', 'Sales'));
    assert.deepStrictEqual(await t.service.select(), { id: 'w1', name: 'Sales' });
    assert.deepStrictEqual(t.service.selected, { name: 'Sales' });
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');
    assert.strictEqual(settings().inspect('workspace.id')?.globalValue, undefined);
    const properties = vscode.extensions.getExtension(EXTENSION_FULL_ID)?.packageJSON.contributes.configuration.properties;
    assert.ok(!(`${ID_PREFIX}.workspace.id` in properties), 'there is no workspace.id setting');
  });

  test('select keeps the saved workspace when the picker is cancelled, and marks it current', async () => {
    await t.service.save({ name: 'Sales' });
    assert.strictEqual(await t.service.select(), undefined);
    assert.deepStrictEqual(t.pickerCalls, ['Sales']);
    assert.deepStrictEqual(t.service.selected, { name: 'Sales' });
  });

  test('select lets the user pick one of several same-named workspaces by ID, for this session only', async () => {
    t.fabric.push(ws('w9', 'sales'));
    t.picks.push(ws('w9', 'sales'));
    assert.deepStrictEqual(await t.service.select(), { id: 'w9', name: 'sales', nameShared: true, label: 'sales (w9)' });
    assert.deepStrictEqual(t.service.selected, { name: 'sales' }, 'only the name is saved');
    // The picked ID is used for the rest of the session, without asking or listing again.
    const listed = t.listCalls();
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w9', name: 'sales', nameShared: true, label: 'sales (w9)' });
    assert.strictEqual(t.listCalls(), listed);
    // A new session (or a sign-in change) can't tell them apart from the name: the user is asked again.
    t.service.forgetIds();
    t.picks.push(ws('w1', 'Sales'));
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w1', name: 'Sales', nameShared: true, label: 'Sales (w1)' });
    assert.deepStrictEqual(t.pickerLists.at(-1), ['w1', 'w9'], 'only the workspaces with that name are offered');
    // Its local folder and status bar name show which one it is.
    assert.strictEqual(t.service.selectedLabel, 'Sales (w1)');
    assert.strictEqual(workspaceFolderName('Sales'), 'Sales (w1)');
    setSharedWorkspaceLabel('Sales', undefined);
  });

  test('select of a uniquely named workspace is not marked as shared', async () => {
    t.picks.push(ws('w2', 'Finance'));
    assert.strictEqual((await t.service.select())?.nameShared, undefined);
    assert.strictEqual(t.service.selectedLabel, 'Finance');
    assert.strictEqual(workspaceFolderName('Finance'), 'Finance');
  });

  test('resolve prompts only when no workspace is saved', async () => {
    t.picks.push(ws('w2', 'Finance'));
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' });
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' });
    assert.strictEqual(t.pickerCalls.length, 1);
  });

  test('resolve looks the ID up by name once per session, using Fabric’s spelling', async () => {
    await settings().update('workspace.name', 'finance', vscode.ConfigurationTarget.Global);
    await t.service.refresh();
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' });
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' });
    assert.strictEqual(t.listCalls(), 1);
    assert.strictEqual(t.pickerCalls.length, 0);

    t.service.forgetIds();
    t.fabric[1] = ws('w2-new', 'Finance');
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2-new', name: 'Finance' });
    assert.strictEqual(t.listCalls(), 2);
  });

  test('resolve asks which workspace when the name matches more than one, and remembers it for the session', async () => {
    t.fabric.push(ws('w3', 'Sales'));
    await t.service.save({ name: 'Sales' });
    t.picks.push(ws('w3', 'Sales'));
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w3', name: 'Sales', nameShared: true, label: 'Sales (w3)' });
    assert.deepStrictEqual(t.pickerLists, [['w1', 'w3']]);
    assert.deepStrictEqual(t.pickerCalls, ['Sales']);
    assert.deepStrictEqual(t.service.selected, { name: 'Sales' }, 'the saved name is unchanged');
    // Asked once: the pick is used for the rest of the session.
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w3', name: 'Sales', nameShared: true, label: 'Sales (w3)' });
    assert.strictEqual(t.pickerLists.length, 1);
  });

  test('commands resolving at the same time share one lookup, and one picker', async () => {
    t.fabric.push(ws('w3', 'Sales'));
    await t.service.save({ name: 'Sales' });
    const listed = t.listCalls();
    t.picks.push(ws('w3', 'Sales'));
    const [a, b] = await Promise.all([t.service.resolve(), t.service.resolve()]);
    assert.deepStrictEqual([a?.id, b?.id], ['w3', 'w3']);
    assert.strictEqual(t.pickerLists.length, 1, 'asked once');
    assert.strictEqual(t.listCalls(), listed + 1, 'listed once');
  });

  test('resolve returns undefined when the user cancels picking among same-named workspaces', async () => {
    t.fabric.push(ws('w3', 'Sales'));
    await t.service.save({ name: 'Sales' });
    t.picks.push(undefined);
    assert.strictEqual(await t.service.resolve(), undefined);
  });

  test('resolve fails when no workspace has the name (renamed, deleted or another tenant)', async () => {
    await t.service.save({ name: 'Gone' });
    await assert.rejects(t.service.resolve(), (err: Error) => {
      assert.ok(err instanceof WorkspaceNameError);
      assert.match(err.message, /No Fabric workspace you can access is named "Gone"/);
      return true;
    });
  });

  test('fires onDidChange when the setting is edited', async () => {
    const changed = new Promise<unknown>((resolve) => {
      const sub = t.service.onDidChange((value) => {
        if (value?.name === 'Ops') {
          sub.dispose();
          resolve(value);
        }
      });
    });
    await settings().update('workspace.name', 'Ops', vscode.ConfigurationTarget.Global);
    assert.deepStrictEqual(await changed, { name: 'Ops' });
  });
});

suite('WorkspaceService: folder open (local .fabric-supersat folder)', () => {
  const memFs = new MemFs();
  const readOnlyFs = new MemFs();
  let registrations: vscode.Disposable[];
  let run = 0;
  let dir: vscode.Uri;
  let t: ReturnType<typeof createService>;
  const file = () => memFs.text(`${dir.path}/settings.yaml`);
  const writeFile = (text: string) =>
    vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, 'settings.yaml'), new TextEncoder().encode(text));

  suiteSetup(() => {
    registrations = [
      vscode.workspace.registerFileSystemProvider('fss-test', memFs),
      vscode.workspace.registerFileSystemProvider('fss-test-ro', readOnlyFs, { isReadonly: true }),
    ];
  });

  suiteTeardown(() => registrations.forEach((r) => r.dispose()));

  setup(async () => {
    await clearSettings();
    // A fresh project folder per test.
    const project = vscode.Uri.parse(`fss-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(project);
    dir = vscode.Uri.joinPath(project, '.fabric-supersat');
    t = createService(dir);
    await t.service.refresh();
  });

  teardown(async () => {
    t.service.dispose();
    await clearSettings();
  });

  test('select creates settings.yaml (name only) from the template, git-ignores the folder, and sets the user setting too', async () => {
    t.picks.push(ws('w1', 'Sales'));
    assert.deepStrictEqual(await t.service.select(), { id: 'w1', name: 'Sales' });
    assert.strictEqual(file(), NEW_SETTINGS_FILE.replace('name: ""', 'name: "Sales"'));
    assert.doesNotMatch(file() ?? '', /\bid:/);
    assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), LOCAL_GITIGNORE);
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');
    assert.strictEqual(t.service.localFile?.toString(), vscode.Uri.joinPath(dir, 'settings.yaml').toString());
  });

  test('saving keeps comments and other settings', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    await writeFile('# my notes\nworkspace:\n  name: Finance # dev workspace\n\nother: keep me\n');
    assert.deepStrictEqual(await t.service.refresh(), { name: 'Finance' });
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' }, 'the ID comes from Fabric');
    await t.service.save({ name: 'Sales' });
    assert.strictEqual(
      file(),
      '# my notes\nworkspace:\n  name: "Sales" # dev workspace\n\nother: keep me\n',
    );
  });

  test('a notebooks section left in settings.yaml is ignored, and select leaves it as it is', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    await writeFile('workspace:\n  name: ""\nnotebooks:\n  upload:\n    environment: keep # mine\n');
    t.picks.push(ws('w1', 'Sales'));
    await t.service.select();
    assert.strictEqual(file(), 'workspace:\n  name: "Sales"\nnotebooks:\n  upload:\n    environment: keep # mine\n');
  });

  test('opening a folder copies the workspace in its settings.yaml to the user setting', async () => {
    await settings().update('workspace.name', 'Global', vscode.ConfigurationTarget.Global);
    await vscode.workspace.fs.createDirectory(dir);
    await writeFile('workspace:\n  name: "Finance"\n');
    t.service.dispose();
    t = createService(dir);
    assert.deepStrictEqual(await t.service.resolve(), { id: 'w2', name: 'Finance' });
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Finance');

    // A folder with no workspace named leaves the setting alone.
    await writeFile('workspace:\n  name: ""\n');
    t.service.dispose();
    t = createService(dir);
    await t.service.refresh();
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Finance');
  });

  test('a change to settings.yaml made in this window is copied to the user setting', async () => {
    await t.service.save({ name: 'Sales' });
    await writeFile('workspace:\n  name: "Finance"\n');
    await t.service.syncFromFile(); // not focused
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');

    t.service.dispose();
    t = createService(dir, { isFocused: () => true });
    await writeFile('workspace:\n  name: "Finance"\n');
    await t.service.syncFromFile();
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Finance');
    assert.deepStrictEqual(t.service.selected, { name: 'Finance' });

    // Blanking it clears the setting; an invalid file changes nothing.
    await writeFile('workspace:\n  name: ""\n');
    await t.service.syncFromFile();
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, undefined);
    await t.service.save({ name: 'Sales' });
    await writeFile('workspace:\n  name: "Fin\n');
    await t.service.syncFromFile();
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');
  });

  test("the file watcher's event for Select Workspace's own write, before it's done, isn't taken for a hand edit", async () => {
    await t.service.save({ name: 'Sales' });
    t.service.dispose();
    t = createService(dir, { isFocused: () => true });
    await t.service.refresh();
    const edits: SettingsFileEdit[] = [];
    t.service.onDidEditFile((e) => edits.push(e));
    // The watcher's event comes as soon as the file is written, before `save` has updated `selected`.
    const settingsFile = t.service.settings;
    const write = settingsFile.writeWorkspaceName.bind(settingsFile);
    settingsFile.writeWorkspaceName = async (name: string) => {
      await write(name);
      await t.service.syncFromFile();
    };
    await t.service.save({ name: 'My workspace' });
    assert.deepStrictEqual(edits, [], 'its own write is no hand edit (which would warn that two workspaces have the name)');
    assert.deepStrictEqual(t.service.selected, { name: 'My workspace' });
    settingsFile.writeWorkspaceName = write;
    // A hand edit after it still is one.
    await writeFile('workspace:\n  name: "Finance"\n');
    await t.service.syncFromFile();
    assert.deepStrictEqual(edits, [{ name: 'Finance' }]);
  });

  test('settings.yaml autosaved while being edited is synced only once the user leaves it; a save they make, at once', async () => {
    await t.service.save({ name: 'Sales' });
    t.service.dispose();
    let quiet = true;
    const left = new vscode.EventEmitter<vscode.Uri>();
    t = createService(dir, { isFocused: () => true, quietSave: () => quiet, onDidLeave: (listener) => left.event(listener), settleMs: 600_000 });
    await t.service.refresh();
    const edits: SettingsFileEdit[] = [];
    t.service.onDidEditFile((e) => edits.push(e));
    const uri = t.service.localFile!;
    const saveAs = async (name: string) => {
      const document = await vscode.workspace.openTextDocument(uri);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), `workspace:\n  name: "${name}"\n`);
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(await document.save());
    };
    try {
      await saveAs('Fin');
      await new Promise((r) => setTimeout(r, 300)); // time for the file watcher's event
      assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales', 'a half-typed name isn’t synced');
      assert.deepStrictEqual([t.service.selected, edits], [{ name: 'Sales' }, []]);
      await saveAs('Finance');
      left.fire(uri);
      await until(() => settings().inspect('workspace.name')?.globalValue === 'Finance');
      // `selected` follows the setting, once the sync's refresh is done.
      await until(() => t.service.selected?.name === 'Finance');
      await until(() => edits.length === 1);
      assert.deepStrictEqual(edits, [{ name: 'Finance' }], 'the new name, to check');

      quiet = false;
      await saveAs('Sales');
      await until(() => settings().inspect('workspace.name')?.globalValue === 'Sales');
      await until(() => edits.length === 2);

      // A YAML error, from a save the user meant, is said too.
      const document = await vscode.workspace.openTextDocument(uri);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(0, 0, document.lineCount, 0), 'workspace:\n  name: "Fin\n');
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.ok(await document.save());
      await until(() => edits.length === 3);
      assert.match((edits[2] as SettingsFileEdit).error ?? '', /settings\.yaml/);
    } finally {
      left.dispose();
    }
  });

  test('a name written in settings.yaml is checked in the items cache: found, its ID is noted; otherwise a warning says why', async () => {
    const cache = (workspaces: Workspace[]) => workspaces.map((w) => ({ workspace: { id: w.id, displayName: w.displayName, type: 'Workspace' }, items: [], folders: [], listedAt: '' }));
    let cached = cache([ws('w1', 'Sales'), ws('w2', 'Finance'), ws('w3', 'Shared'), ws('w4', 'shared')]);
    let refreshed = 0;
    const items = {
      workspaces: async () => cached,
      refreshInBackground: async () => {
        refreshed++;
        return true;
      },
    } as unknown as Pick<ItemsCache, 'workspaces' | 'refreshInBackground'>;
    const noted: [string, string][] = [];
    const service = { localFile: undefined, noteFound: (name: string, w: { id: string }) => void noted.push([name, w.id]) };
    const shown: [string, string][] = [];
    const show = ((level: string, message: string) => void shown.push([level, message])) as typeof notify;

    await checkEditedWorkspace({ name: 'finance' }, service, items, show);
    assert.deepStrictEqual([noted, shown, refreshed], [[['finance', 'w2']], [], 0], 'found in the cache: no refresh, no message');

    await checkEditedWorkspace({ name: 'Shared' }, service, items, show);
    assert.match(shown[0][1], /^2 of your Fabric workspaces are named "Shared"/);

    await checkEditedWorkspace({ name: 'Salse' }, service, items, show);
    assert.strictEqual(refreshed, 1, 'not in the cache: refreshed once to look again');
    assert.match(shown[1][1], /^No Fabric workspace you can access is named "Salse"/);

    cached = [];
    await checkEditedWorkspace({ name: 'Sales' }, service, items, show);
    assert.match(shown[2][1], /couldn't be checked: the items cache is empty/);

    await checkEditedWorkspace({ error: 'line 2: bad' }, service, items, show);
    assert.deepStrictEqual(shown[3], ['warning', "settings.yaml can't be read, so no Fabric workspace is selected until it's fixed: line 2: bad"]);
    await checkEditedWorkspace({ name: undefined }, service, items, show);
    assert.strictEqual(shown.length, 4, 'a blanked name is no mistake');
  });

  test('a change to the user setting made in this window is copied to settings.yaml, if it exists', async () => {
    t.service.dispose();
    t = createService(dir, { isFocused: () => true });
    await settings().update('workspace.name', 'Sales', vscode.ConfigurationTarget.Global);
    await t.service.syncFromSetting();
    assert.strictEqual(file(), undefined, 'a project without settings.yaml still starts with no workspace');
    assert.strictEqual(t.service.selected, undefined);

    await vscode.workspace.fs.createDirectory(dir);
    await writeFile('# mine\nworkspace:\n  name: "Finance" # dev\n');
    // The file watcher sees that as a hand edit in this (focused) window, and copies it to the setting...
    await until(() => settings().get('workspace.name') === 'Finance');
    // ...and a change to the setting made here is copied to the file.
    await settings().update('workspace.name', 'Sales', vscode.ConfigurationTarget.Global);
    await t.service.syncFromSetting();
    assert.strictEqual(file(), '# mine\nworkspace:\n  name: "Sales" # dev\n');
    assert.deepStrictEqual(t.service.selected, { name: 'Sales' });

    await settings().update('workspace.name', undefined, vscode.ConfigurationTarget.Global);
    await t.service.syncFromSetting();
    assert.strictEqual(file(), '# mine\nworkspace:\n  name: "" # dev\n');
    assert.strictEqual(t.service.selected, undefined);

    // Not focused: another window's change, so this folder's file is left alone.
    t.service.dispose();
    t = createService(dir);
    await settings().update('workspace.name', 'Other', vscode.ConfigurationTarget.Global);
    await t.service.syncFromSetting();
    assert.strictEqual(file(), '# mine\nworkspace:\n  name: "" # dev\n');
  });

  test('creating .fabric-supersat (e.g. for a download’s .ipynb) doesn’t create settings.yaml', async () => {
    await ensureLocalStateDir(dir);
    assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), LOCAL_GITIGNORE);
    assert.strictEqual(file(), undefined);
  });

  test('asks before creating .fabric-supersat; declining writes nothing', async () => {
    const asked: string[] = [];
    let answer = false;
    setLocalStateDirConfirmation(async (folder) => {
      asked.push(folder.path);
      return answer;
    });
    try {
      await assert.rejects(t.service.save({ name: 'Sales' }), LocalStateDirDeclinedError);
      await assert.rejects(ensureLocalStateDir(dir), LocalStateDirDeclinedError, 'commands ask again');
      assert.deepStrictEqual(asked, [dir.path, dir.path]);
      assert.strictEqual(await vscode.workspace.fs.stat(dir).then(() => true, () => false), false);

      // Background writes don't ask again once declined.
      await assert.rejects(ensureLocalStateDir(dir, { background: true }), LocalStateDirDeclinedError);
      assert.strictEqual(asked.length, 2);

      // Writes at the same time share one question; once the folder exists, nothing is asked.
      answer = true;
      await Promise.all([ensureLocalStateDir(dir), ensureLocalStateDir(dir)]);
      assert.strictEqual(asked.length, 3);
      await t.service.save({ name: 'Sales' });
      assert.strictEqual(asked.length, 3);
      assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), LOCAL_GITIGNORE);
      assert.strictEqual(file(), NEW_SETTINGS_FILE.replace('name: ""', 'name: "Sales"'));
    } finally {
      setLocalStateDirConfirmation(undefined);
    }
  });

  test('keeps an existing .gitignore in the folder that ignores everything; replaces one that doesn’t', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, '.gitignore'), new TextEncoder().encode('# mine\n*\n'));
    await t.service.save({ name: 'Sales' });
    assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), '# mine\n*\n');

    await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(dir, '.gitignore'), new TextEncoder().encode('mine\n'));
    await t.service.save({ name: 'Finance' });
    assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), LOCAL_GITIGNORE);
  });

  test('reads the folder’s file, not the user setting, while a folder is open; saving writes both', async () => {
    await settings().update('workspace.name', 'Global', vscode.ConfigurationTarget.Global);
    assert.strictEqual(await t.service.refresh(), undefined);
    await t.service.save({ name: 'Local' });
    assert.deepStrictEqual(t.service.selected, { name: 'Local' });
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Local');
  });

  test('picks up hand edits, including unquoted values', async () => {
    await t.service.save({ name: 'Sales' });
    await writeFile('workspace:\n  name:  2024 \n');
    assert.deepStrictEqual(await t.service.refresh(), { name: '2024' });
    await writeFile('workspace:\n  name: ""\n');
    assert.strictEqual(await t.service.refresh(), undefined);
  });

  test('treats an invalid file as no workspace, and refuses to overwrite it', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    const broken = 'workspace:\n  name: "Sales\n';
    await writeFile(broken);
    assert.strictEqual(await t.service.refresh(), undefined);
    await assert.rejects(t.service.save({ name: 'Finance' }), /settings\.yaml: line \d+/);
    assert.strictEqual(file(), broken);
  });

  test('clearing blanks the name (keeping the comments) and clears the user setting', async () => {
    await settings().update('workspace.name', 'Global', vscode.ConfigurationTarget.Global);
    await t.service.save({ name: 'Sales' });
    await t.service.save(undefined);
    assert.strictEqual(file(), NEW_SETTINGS_FILE);
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, undefined);
    assert.strictEqual(t.service.selected, undefined);
  });

  test('clearing does not create the file', async () => {
    await t.service.save(undefined);
    assert.strictEqual(file(), undefined);
  });

  test('in Restricted Mode, ignores the folder’s settings.yaml (it may be the repo author’s) and uses user settings', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    await writeFile('workspace:\n  name: "Planted"\n');
    t.service.dispose();
    let trusted = false;
    t = createService(dir, { isTrusted: () => trusted });
    assert.strictEqual(t.service.localFile, undefined);
    assert.strictEqual(await t.service.refresh(), undefined);
    await t.service.save({ name: 'Sales' });
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');
    assert.match(file() ?? '', /Planted/, 'the folder’s file is not written either');
    trusted = true;
    assert.deepStrictEqual(await t.service.refresh(), { name: 'Planted' });
  });

  test('never writes settings.yaml through a symlinked .fabric-supersat folder', async () => {
    await vscode.workspace.fs.createDirectory(dir);
    memFs.markSymlink(dir.path);
    await assert.rejects(t.service.save({ name: 'Sales' }), /symbolic link/);
    assert.strictEqual(file(), undefined);
    assert.strictEqual(memFs.text(`${dir.path}/.gitignore`), undefined);
  });

  test('uses user settings, for reading and saving, when the folder is read-only', async () => {
    t.service.dispose();
    await settings().update('workspace.name', 'Global', vscode.ConfigurationTarget.Global);
    t = createService(vscode.Uri.parse('fss-test-ro:/project/.fabric-supersat'));
    assert.strictEqual(t.service.localFile, undefined);
    assert.deepStrictEqual(await t.service.refresh(), { name: 'Global' });
    await t.service.save({ name: 'Sales' });
    assert.strictEqual(settings().inspect('workspace.name')?.globalValue, 'Sales');
    assert.deepStrictEqual(t.service.selected, { name: 'Sales' });
  });
});

suite('workspacePortalUrl', () => {
  const id = '11111111-2222-3333-4444-555555555555';

  test("opens the workspace's page in the Fabric portal's Fabric Developer experience", () => {
    assert.strictEqual(workspacePortalUrl(id), `https://app.fabric.microsoft.com/groups/${id}?experience=fabric-developer`);
    assert.strictEqual(workspacePortalUrl(id, ''), `https://app.fabric.microsoft.com/groups/${id}?experience=fabric-developer`);
  });

  test('adds a tenant ID as ctid, so the portal opens that tenant', () => {
    assert.strictEqual(
      workspacePortalUrl(id, 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'),
      `https://app.fabric.microsoft.com/groups/${id}?experience=fabric-developer&ctid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`,
    );
  });

  test('leaves out a tenant domain, which ctid does not take', () => {
    assert.strictEqual(workspacePortalUrl(id, 'contoso.onmicrosoft.com'), `https://app.fabric.microsoft.com/groups/${id}?experience=fabric-developer`);
  });

  test('encodes the ID into the path', () => {
    assert.strictEqual(workspacePortalUrl('a/b?c'), 'https://app.fabric.microsoft.com/groups/a%2Fb%3Fc?experience=fabric-developer');
  });
});
