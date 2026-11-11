import * as assert from 'assert';
import * as vscode from 'vscode';
import { FabricApiError, type Folder, type Item, type JsonRecord, type Workspace } from '../../fabric/client';
import {
  type CachedWorkspace,
  cachedWorkspace,
  findItemById,
  groupItemsByWorkspace,
  isFabricId,
  isRecent,
  parseCache,
  sameContents,
  serializeCache,
  workspaceInfo,
  workspaceLabels,
} from '../../items/cache';
import { setSharedWorkspaceLabel, workspaceFolderName } from '../../workspace/state';
import { ItemsCache, type ListsWorkspaceItems } from '../../items/itemsCache';
import { MemFs } from './memFs';

const W_A = 'aaaaaaaa-0000-0000-0000-00000000000a';
const W_B = 'bbbbbbbb-0000-0000-0000-00000000000b';
const W_C = 'cccccccc-0000-0000-0000-00000000000c';
const LH_1 = '11111111-0000-0000-0000-000000000001';
const LH_2 = '22222222-0000-0000-0000-000000000002';
const ENV_3 = '33333333-0000-0000-0000-000000000003';
const NB_4 = '44444444-0000-0000-0000-000000000004';
const T0 = Date.parse('2026-12-05T10:00:00.000Z');

const ws = (id: string, displayName: string): Workspace => ({ id, displayName, type: 'Workspace', capacityId: 'cap-1' });
const item = (id: string, displayName: string, type: string, workspaceId: string, folderId?: string): Item => ({
  id,
  displayName,
  type,
  workspaceId,
  description: 'not cached',
  ...(folderId ? { folderId } : {}),
});

suite('Items cache data', () => {
  const entry = (listedAt = '2026-12-05T10:00:00.000Z') =>
    cachedWorkspace(
      workspaceInfo(ws(W_A, 'Alpha'))!,
      [item(LH_2, 'Silver', 'Lakehouse', W_A, 'f-1'), item(NB_4, 'Load', 'Notebook', W_A), item(LH_1, 'Bronze', 'Lakehouse', W_A)],
      [{ id: 'f-2', displayName: 'Ingest', parentFolderId: 'f-1' }, { id: 'f-1', displayName: 'Bronze' }],
      listedAt,
    );

  test('an entry keeps the workspace, every item (id, name, type, folder) and folder, sorted, without descriptions', () => {
    const e = entry();
    assert.deepStrictEqual(e.workspace, { id: W_A, displayName: 'Alpha', type: 'Workspace', capacityId: 'cap-1' });
    assert.deepStrictEqual(e.items, [
      { id: LH_1, displayName: 'Bronze', type: 'Lakehouse' },
      { id: LH_2, displayName: 'Silver', type: 'Lakehouse', folderId: 'f-1' },
      { id: NB_4, displayName: 'Load', type: 'Notebook' },
    ]);
    assert.deepStrictEqual(e.folders.map((f) => f.displayName), ['Bronze', 'Ingest']);
    assert.ok(sameContents(e, entry('2026-12-06T00:00:00.000Z')), 'the listing time doesn\'t count');
    assert.ok(!sameContents(e, { ...e, items: e.items.slice(1) }));
  });

  test('the cache file reads back as written, workspaces by name; odd workspaces, items and repeats are dropped', () => {
    const b = cachedWorkspace(workspaceInfo(ws(W_B, 'aardvark'))!, [], [], '2026-12-05T10:00:00.000Z');
    const lastFullRefreshAt = '2026-12-05T10:00:00.000Z';
    const text = serializeCache({ lastFullRefreshAt, workspaces: new Map([[W_A, entry()], [W_B, b]]) });
    assert.deepStrictEqual((JSON.parse(text) as { workspaces: CachedWorkspace[] }).workspaces.map((w) => w.workspace.displayName), ['aardvark', 'Alpha']);
    assert.deepStrictEqual(parseCache(text), { lastFullRefreshAt, workspaces: new Map([[W_B, b], [W_A, entry()]]) });
    assert.strictEqual(parseCache('not json'), undefined);
    assert.strictEqual(parseCache('{"workspaces": {}}'), undefined);
    const odd = JSON.parse(text) as { workspaces: unknown[] };
    (odd.workspaces[1] as { items: unknown[] }).items.push({ id: 5 }, 'x', { id: LH_1 });
    odd.workspaces.push(
      { workspace: { id: W_C, displayName: 'C' }, items: [], folders: [] }, // no listedAt
      { workspace: { id: '../x', displayName: 'D' }, items: [], folders: [], listedAt: '2026-12-05T10:00:00.000Z' },
      { ...entry(), items: [] }, // a second Alpha
    );
    (odd as { lastFullRefreshAt?: string }).lastFullRefreshAt = 'soon';
    assert.deepStrictEqual(parseCache(JSON.stringify(odd)), { workspaces: new Map([[W_B, b], [W_A, entry()]]) });
  });

  test('workspace labels add the start of the ID only when another workspace has the same name (ignoring case)', () => {
    const labels = workspaceLabels([
      { id: W_A, displayName: 'Finance' },
      { id: W_B.toUpperCase(), displayName: 'finance' },
      { id: W_C, displayName: 'Sales' },
    ]);
    assert.deepStrictEqual([...labels], [[W_A, 'Finance (aaaaaaaa)'], [W_B, 'finance (bbbbbbbb)'], [W_C, 'Sales']]);
    const sameStart = workspaceLabels([{ id: W_A, displayName: 'X' }, { id: 'aaaaaaaa-1111-0000-0000-000000000000', displayName: 'X' }]);
    assert.deepStrictEqual([...sameStart.values()], [`X (${W_A})`, 'X (aaaaaaaa-1111-0000-0000-000000000000)'], 'the whole ID if the start isn\'t enough');
  });

  test('a workspace\'s local folder gets its label while other workspaces share its name', () => {
    assert.strictEqual(workspaceFolderName('Finance'), 'Finance');
    setSharedWorkspaceLabel('Finance', 'Finance (aaaaaaaa)');
    try {
      assert.strictEqual(workspaceFolderName('finance'), 'Finance (aaaaaaaa)');
      assert.strictEqual(workspaceFolderName('Sales'), 'Sales');
    } finally {
      setSharedWorkspaceLabel('Finance', undefined);
    }
    assert.strictEqual(workspaceFolderName('Finance'), 'Finance');
  });

  test('IDs that name cache files are GUIDs, never all zeros', () => {
    assert.ok(isFabricId(W_A));
    assert.ok(!isFabricId('00000000-0000-0000-0000-000000000000'));
    assert.ok(!isFabricId('../x'));
    assert.ok(!isFabricId(undefined));
  });

  test('recent means listed less than the given time ago, and not in the future', () => {
    assert.ok(isRecent('2026-12-05T09:59:30.000Z', T0, 60_000));
    assert.ok(!isRecent('2026-12-05T09:58:59.000Z', T0, 60_000));
    assert.ok(!isRecent('2026-12-05T10:00:01.000Z', T0, 60_000));
    assert.ok(!isRecent(undefined, T0, 60_000));
    assert.ok(!isRecent('yesterday', T0, 60_000));
  });

  test('items are found by ID in any workspace, ignoring case, optionally of one type', () => {
    const b = cachedWorkspace(workspaceInfo(ws(W_B, 'Beta'))!, [item(ENV_3, 'Env', 'Environment', W_B)], [], 'x');
    assert.deepStrictEqual(findItemById([entry(), b], ENV_3.toUpperCase()), { item: { id: ENV_3, displayName: 'Env', type: 'Environment' }, workspace: b.workspace });
    assert.strictEqual(findItemById([entry(), b], ENV_3, 'Lakehouse'), undefined);
    assert.strictEqual(findItemById([entry(), b], LH_1, 'Lakehouse')?.workspace.displayName, 'Alpha');
  });

  test('groups one type by workspace, selected first (by ID, else by name), then by name; items sorted; workspaces without any left out', () => {
    const lakehouses = (id: string, name: string, ...names: string[]) =>
      cachedWorkspace(workspaceInfo(ws(id, name))!, names.map((n, i) => item(`${id}-${i}`, n, 'Lakehouse', id)), [], 'x');
    const all: CachedWorkspace[] = [
      lakehouses(W_B, 'Beta', 'Zeta', 'Bronze'),
      lakehouses(W_A, 'Alpha', 'Silver'),
      lakehouses(W_C, 'Selected', 'Gold'),
      cachedWorkspace(workspaceInfo(ws('dddddddd-0000-0000-0000-00000000000d', 'Empty'))!, [item(ENV_3, 'Env', 'Environment', 'd')], [], 'x'),
    ];
    const names = (groups: ReturnType<typeof groupItemsByWorkspace>) => groups.map((g) => `${g.workspace.displayName}: ${g.items.map((i) => i.displayName).join(', ')}`);
    assert.deepStrictEqual(names(groupItemsByWorkspace(all, 'Lakehouse', { id: W_C.toUpperCase(), name: 'Alpha' })), ['Selected: Gold', 'Alpha: Silver', 'Beta: Bronze, Zeta']);
    assert.deepStrictEqual(names(groupItemsByWorkspace(all, 'Lakehouse', { name: 'beta' })), ['Beta: Bronze, Zeta', 'Alpha: Silver', 'Selected: Gold']);
    assert.deepStrictEqual(names(groupItemsByWorkspace(all, 'Lakehouse')), ['Alpha: Silver', 'Beta: Bronze, Zeta', 'Selected: Gold']);
    assert.deepStrictEqual(names(groupItemsByWorkspace(all, 'Environment')), ['Empty: Env']);
  });
});

/** A fake Fabric: workspaces, their items and folders; counts requests; `fail` makes a workspace's listing fail. */
class FakeFabric implements ListsWorkspaceItems {
  workspaces: Workspace[] = [ws(W_A, 'Alpha'), ws(W_B, 'Beta')];
  items: Record<string, Item[]> = {
    [W_A]: [item(LH_1, 'Bronze', 'Lakehouse', W_A), item(NB_4, 'Load', 'Notebook', W_A, 'f-1')],
    [W_B]: [item(ENV_3, 'Env', 'Environment', W_B)],
  };
  folders: Record<string, Folder[]> = { [W_A]: [{ id: 'f-1', displayName: 'Bronze' }], [W_B]: [] };
  fail = new Map<string, Error>();
  requests: string[] = [];

  listWorkspaces(): Promise<Workspace[]> {
    this.requests.push('workspaces');
    return this.failing('workspaces') ?? Promise.resolve(this.workspaces);
  }

  listItems(id: string): Promise<Item[]> {
    this.requests.push(`items ${id}`);
    return this.failing(id) ?? Promise.resolve(this.items[id] ?? []);
  }

  listFolders(id: string): Promise<Folder[]> {
    this.requests.push(`folders ${id}`);
    return this.failing(id) ?? Promise.resolve(this.folders[id] ?? []);
  }

  getWorkspace(id: string): Promise<JsonRecord> {
    this.requests.push(`workspace ${id}`);
    const workspace = this.workspaces.find((w) => w.id === id);
    return this.failing(id) ?? (workspace ? Promise.resolve({ ...workspace }) : Promise.reject(new FabricApiError(404, 'WorkspaceNotFound', 'Not found')));
  }

  private failing(key: string): Promise<never> | undefined {
    const err = this.fail.get(key);
    return err ? Promise.reject(err) : undefined;
  }
}

suite('Items cache', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let fabric: FakeFabric;
  let silent: FakeFabric;
  let now: number;
  let trusted: boolean;
  const cachePath = () => `${root.path}/.fabric-supersat/cache/workspace-items.json`;
  const lastFullRefreshAt = () => (JSON.parse(memFs.text(cachePath())!) as { lastFullRefreshAt?: string }).lastFullRefreshAt;
  const lockPath = () => `${root.path}/.fabric-supersat/cache/workspace-items.lock`;
  /** What the "lock still held" question was asked about, and the answer each time. */
  let lockAsked: { since?: string; interactive: boolean }[];
  let removeLock: boolean;
  /** The cached workspace `id` as the file has it. */
  const inFile = (id: string) => (JSON.parse(memFs.text(cachePath()) ?? '{"workspaces":[]}') as { workspaces: CachedWorkspace[] }).workspaces.find((w) => w.workspace.id === id);
  const cacheFile = (id: string) => (inFile(id) ? JSON.stringify(inFile(id)) : undefined);
  const make = () =>
    new ItemsCache({
      fabric,
      silent,
      root: () => root,
      isTrusted: () => trusted,
      now: () => now,
      lockWaitMs: 50,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5))),
      onLocked: (lock, interactive) => {
        lockAsked.push({ since: lock.since, interactive });
        return Promise.resolve(removeLock);
      },
    });
  /** A lock file as another window leaves it. */
  const holdLock = async () => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, '.fabric-supersat', 'cache'));
    await vscode.workspace.fs.writeFile(
      vscode.Uri.joinPath(root, '.fabric-supersat', 'cache', 'workspace-items.lock'),
      new TextEncoder().encode(JSON.stringify({ token: 'other-window', since: '2026-12-05T09:00:00.000Z' })),
    );
  };
  const mtime = (path: string) => memFs.stat(vscode.Uri.from({ scheme: root.scheme, path })).mtime;

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-items-cache-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-items-cache-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    // The silent client sees the same Fabric, but counts its own requests.
    fabric = new FakeFabric();
    silent = Object.assign(new FakeFabric(), { workspaces: fabric.workspaces, items: fabric.items, folders: fabric.folders });
    now = T0;
    trusted = true;
    lockAsked = [];
    removeLock = false;
  });

  test('a full refresh caches every workspace (1 + 2 requests each), in one file, and when it listed them', async () => {
    const cache = make();
    assert.deepStrictEqual(await cache.refresh({ interactive: true }), { workspaces: 2, skipped: [] });
    assert.deepStrictEqual(fabric.requests.sort(), ['folders ' + W_A, 'folders ' + W_B, 'items ' + W_A, 'items ' + W_B, 'workspaces'].sort());
    const a = inFile(W_A)!;
    assert.deepStrictEqual(a.workspace, { id: W_A, displayName: 'Alpha', type: 'Workspace', capacityId: 'cap-1' });
    assert.deepStrictEqual(a.items, [{ id: LH_1, displayName: 'Bronze', type: 'Lakehouse' }, { id: NB_4, displayName: 'Load', type: 'Notebook', folderId: 'f-1' }]);
    assert.deepStrictEqual(a.folders, [{ id: 'f-1', displayName: 'Bronze' }]);
    assert.strictEqual(lastFullRefreshAt(), new Date(T0).toISOString());
    assert.ok(cache.isFresh);
    assert.strictEqual((await cache.findById(ENV_3))?.workspace.displayName, 'Beta');
  });

  test('the first use in a session refreshes silently, once; later uses send no requests', async () => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, '.fabric-supersat'));
    const cache = make();
    assert.strictEqual((await cache.workspaces()).length, 2);
    assert.strictEqual(fabric.requests.length, 0, 'never asks to sign in');
    assert.strictEqual(silent.requests.length, 5);
    await cache.workspaces();
    await cache.findById(LH_1);
    assert.strictEqual(silent.requests.length, 5);
    assert.ok(cacheFile(W_B));
  });

  test('a silent refresh that can\'t sign in leaves the cache as it is, and is tried again after a minute', async () => {
    silent.fail.set('workspaces', new Error('Not signed in to Fabric'));
    const cache = make();
    assert.deepStrictEqual(await cache.workspaces(), []);
    await cache.workspaces();
    assert.strictEqual(silent.requests.length, 1);
    now += 61_000;
    silent.fail.delete('workspaces');
    assert.strictEqual((await cache.workspaces()).length, 2);
  });

  test('a picker with an empty cache after the silent refresh lists everything, asking to sign in if needed', async () => {
    silent.fail.set('workspaces', new Error('Not signed in to Fabric'));
    const cache = make();
    assert.strictEqual((await cache.workspacesForPicker()).length, 2);
    assert.ok(fabric.requests.includes('workspaces'));
  });

  test('silent refreshes never create .fabric-supersat (memory only); one the user asked for does', async () => {
    const cache = make();
    await cache.refresh();
    assert.strictEqual(memFs.text(cachePath()), undefined);
    assert.strictEqual((await cache.findById(LH_1))?.item.displayName, 'Bronze');
    await cache.refresh({ interactive: true, force: true });
    assert.ok(cacheFile(W_A));
  });

  test('a refresh within a minute of the last full one (from any window) is skipped, and reads that one\'s files', async () => {
    await make().refresh({ interactive: true });
    fabric.requests = [];
    now += 30_000;
    const other = make();
    assert.strictEqual(await other.refresh(), undefined);
    assert.strictEqual(silent.requests.length, 0);
    assert.ok(other.isFresh);
    assert.strictEqual((await other.findById(ENV_3))?.item.displayName, 'Env');
    assert.ok((await other.refresh({ force: true }))?.workspaces === 2, 'unless forced');
    now += 61_000;
    assert.ok(await make().refresh(), 'and not once a minute has passed');
  });

  test('each full refresh saves when it listed everything; an unchanged workspace keeps its time; workspaces no longer listed are removed', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    now += 120_000;
    fabric.items[W_B] = [...fabric.items[W_B], item(LH_2, 'Silver', 'Lakehouse', W_B)];
    await cache.refresh({ interactive: true });
    assert.strictEqual(lastFullRefreshAt(), new Date(now).toISOString());
    assert.strictEqual(inFile(W_A)?.listedAt, new Date(T0).toISOString(), 'unchanged: listed with these contents then');
    assert.strictEqual(inFile(W_B)?.listedAt, new Date(now).toISOString());
    const dir = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, '.fabric-supersat', 'cache'));
    assert.deepStrictEqual(dir.map(([n]) => n), ['workspace-items.json'], 'no temporary file left');
    const written = mtime(cachePath());
    await cache.refreshWorkspace(W_A, { interactive: true });
    assert.strictEqual(mtime(cachePath()), written, 'a one-workspace refresh that changes nothing doesn\'t write');
    fabric.workspaces.splice(0, 1);
    await cache.refresh({ interactive: true, force: true });
    assert.strictEqual(cacheFile(W_A), undefined);
    assert.strictEqual(await cache.findById(LH_1), undefined);
  });

  test('a temporary file left by a write that never finished is removed at the next write', async () => {
    await make().refresh({ interactive: true });
    const left = vscode.Uri.joinPath(root, '.fabric-supersat', 'cache', 'workspace-items.json.abc.tmp');
    await vscode.workspace.fs.writeFile(left, new TextEncoder().encode('{'));
    now += 120_000;
    fabric.items[W_B] = [];
    await make().refresh({ interactive: true });
    assert.strictEqual(memFs.text(left.path), undefined);
  });

  test('windows share the file: each rereads it when another changed it, and a one-workspace refresh changes only that workspace', async () => {
    const one = make();
    const two = make();
    await one.refresh({ interactive: true });
    assert.strictEqual((await two.findById(ENV_3))?.item.displayName, 'Env', 'read from the file (listed less than a minute ago)');
    fabric.items[W_A] = [...fabric.items[W_A], item(LH_2, 'Silver', 'Lakehouse', W_A)];
    await one.refresh({ interactive: true, force: true });
    assert.strictEqual((await two.findById(LH_2))?.workspace.displayName, 'Alpha', 'two rereads what one wrote');
    // Two refreshes Beta; one's newer Alpha (already in the file) is kept.
    fabric.items[W_B] = [item(ENV_3, 'Env renamed', 'Environment', W_B)];
    fabric.items[W_A] = [...fabric.items[W_A], item('55555555-0000-0000-0000-000000000005', 'Gold', 'Lakehouse', W_A)];
    await one.refresh({ interactive: true, force: true });
    await two.refreshWorkspace(W_B, { interactive: true });
    assert.deepStrictEqual(inFile(W_A)?.items.map((i) => i.displayName), ['Bronze', 'Gold', 'Silver', 'Load']);
    assert.deepStrictEqual(inFile(W_B)?.items.map((i) => i.displayName), ['Env renamed']);
    assert.strictEqual((await one.findById(ENV_3))?.item.displayName, 'Env renamed');
  });

  test('the file deleted by another window (a tenant change) empties this window\'s cache too', async () => {
    const one = make();
    const two = make();
    await one.refresh({ interactive: true });
    assert.ok(await two.findById(LH_1));
    await one.clear();
    assert.strictEqual(memFs.text(cachePath()), undefined);
    silent.fail.set('workspaces', new Error('Not signed in to Fabric'));
    assert.strictEqual(await two.findById(LH_1), undefined);
    assert.ok(!two.isFresh, 'and the next use refreshes');
  });

  test('a workspace that can\'t be listed is skipped, and not kept from before; all failing, or a cancelled sign-in, throws', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    fabric.fail.set(W_A, new FabricApiError(403, 'InsufficientPrivileges', 'No access'));
    assert.deepStrictEqual(await cache.refresh({ interactive: true, force: true }), { workspaces: 1, skipped: [{ workspace: 'Alpha', reason: 'No access' }] });
    assert.strictEqual(cacheFile(W_A), undefined);
    fabric.fail.set(W_B, new Error('Down'));
    await assert.rejects(cache.refresh({ interactive: true, force: true }), /No access/);
    fabric.fail.clear();
    fabric.fail.set(W_B, Object.assign(new Error('Sign-in cancelled'), { quiet: true }));
    await assert.rejects(cache.refresh({ interactive: true, force: true }), /cancelled/);
  });

  test('a lookup that misses refreshes the workspace it should be in, silently, at most once a minute', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    fabric.items[W_B] = [...fabric.items[W_B], item(LH_2, 'Silver', 'Lakehouse', W_B)];
    silent.requests = [];
    assert.strictEqual(await cache.findById(LH_2), undefined, 'no workspace to look in');
    assert.strictEqual((await cache.findById(LH_2, { workspaceId: W_B, type: 'Lakehouse' }))?.item.displayName, 'Silver');
    assert.deepStrictEqual(silent.requests.sort(), [`folders ${W_B}`, `items ${W_B}`, `workspace ${W_B}`]);
    assert.ok(cacheFile(W_B)?.includes('Silver'));
    silent.requests = [];
    assert.strictEqual(await cache.findById('99999999-0000-0000-0000-000000000009', { workspaceId: W_B }), undefined);
    assert.strictEqual(await cache.findById(LH_1, { workspaceId: '00000000-0000-0000-0000-000000000000', type: 'Environment' }), undefined);
    assert.deepStrictEqual(silent.requests, [], 'refreshed less than a minute ago; all zeros names no workspace');
  });

  test('a workspace looked up that no longer exists is forgotten', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    fabric.workspaces.splice(1, 1);
    assert.strictEqual(await cache.findById('99999999-0000-0000-0000-000000000009', { workspaceId: W_B }), undefined);
    assert.strictEqual(cacheFile(W_B), undefined);
    assert.strictEqual(await cache.findById(ENV_3), undefined);
  });

  test('saving takes the lock file and removes it after; a lock released while waiting is taken without asking', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    assert.strictEqual(memFs.text(lockPath()), undefined, 'removed after saving');
    await holdLock();
    setTimeout(() => void vscode.workspace.fs.delete(vscode.Uri.joinPath(root, '.fabric-supersat', 'cache', 'workspace-items.lock')), 10);
    fabric.items[W_B] = [];
    await cache.refreshWorkspace(W_B, { interactive: true });
    assert.deepStrictEqual(lockAsked, []);
    assert.deepStrictEqual(inFile(W_B)?.items, []);
    assert.strictEqual(memFs.text(lockPath()), undefined);
  });

  test('a lock still held after waiting asks; declined, the cache is kept in memory but not saved, and the lock is left', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    await holdLock();
    fabric.items[W_B] = [];
    await cache.refreshWorkspace(W_B, { interactive: true });
    assert.deepStrictEqual(lockAsked, [{ since: '2026-12-05T09:00:00.000Z', interactive: true }]);
    assert.strictEqual(inFile(W_B)?.items.length, 1, 'not saved');
    assert.ok(memFs.text(lockPath())?.includes('other-window'), 'another window\'s lock is never removed without asking');
    assert.strictEqual(await cache.findById(ENV_3), undefined, 'but used in memory');
  });

  test('a lock still held after waiting, removed when the answer is yes: the cache is saved and the lock released', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    await holdLock();
    removeLock = true;
    fabric.items[W_B] = [];
    now += 120_000;
    await cache.refresh();
    assert.deepStrictEqual(lockAsked, [{ since: '2026-12-05T09:00:00.000Z', interactive: false }]);
    assert.deepStrictEqual(inFile(W_B)?.items, []);
    assert.strictEqual(memFs.text(lockPath()), undefined);
  });

  test('in Restricted Mode the cache\'s files are neither read nor written', async () => {
    await make().refresh({ interactive: true });
    trusted = false;
    fabric.workspaces.splice(0, 2);
    const cache = make();
    assert.strictEqual(await cache.findById(LH_1), undefined, 'the files aren\'t read');
    await cache.refresh({ interactive: true });
    assert.ok(cacheFile(W_A), 'nor changed');
  });

  test('clearing (a tenant change) deletes the files, and a refresh under way then writes nothing', async () => {
    const cache = make();
    await cache.refresh({ interactive: true });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let listing!: () => void;
    const listed = new Promise<void>((resolve) => (listing = resolve));
    const listItems = fabric.listItems.bind(fabric);
    fabric.listItems = async (id) => {
      listing();
      await held;
      return listItems(id);
    };
    const refreshing = cache.refresh({ interactive: true, force: true });
    await listed;
    await cache.clear();
    assert.strictEqual(memFs.text(cachePath()), undefined);
    assert.ok(!cache.isFresh);
    release();
    assert.strictEqual(await refreshing, undefined);
    assert.strictEqual(memFs.text(cachePath()), undefined);
  });
});
