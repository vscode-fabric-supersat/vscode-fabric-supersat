/**
 * The items cache: every workspace the user can see, with all its items (of every type) and
 * folders, as last listed from Fabric. Held in memory, and saved in the project's local state
 * folder so it survives a restart:
 *
 *     .fabric-supersat/cache/workspace-items.json
 *
 * It holds every workspace, and when every workspace was last listed (`lastFullRefreshAt`). It
 * is read into memory when first needed.
 *
 * Pickers list it at once (with a refresh button), and it gives names for the IDs in notebook
 * headers. It is refreshed:
 *
 * - **On first use in a session** (`ensureFresh`), silently: never at startup.
 * - **After signing in**, and at the start of the bulk commands that work with a workspace
 *   (`refreshInBackground`), silently.
 * - **For one workspace**, silently, when an ID looked up in it isn't in the cache (`findById`).
 * - **On request**: "Refresh Items Cache", and a picker's refresh button (these may ask to
 *   sign in, since the user asked for them).
 *
 * There is no refresh on a timer: it would use up Fabric's per-minute request quota for
 * nothing. A full refresh takes 1 + 2 requests per workspace. Silent refreshes are skipped
 * when a refresh (from any VS Code window on the project) listed everything less than a
 * minute ago (the file's `lastFullRefreshAt`). Workspaces no longer listed (deleted, or no longer
 * accessible) are removed.
 *
 * Several windows on one project share the file. Each window rereads it when it changed since
 * this one read or wrote it (its size and time differ), and writes it whole through a
 * temporary file renamed over it (so no window reads half a file). Reading the file to change
 * it and writing it back is done holding a lock file, `workspace-items.lock`, so no window
 * writes in between: a one-workspace refresh changes only that workspace in the file as it
 * is then. A window that can't get the lock (another holds it, or one that closed left it)
 * waits a few seconds, then asks whether to remove the lock file and continue (a silent
 * refresh doesn't ask: it offers to remove it in a notification, and saves next time). If
 * another window deletes the file (a tenant change; sign-in settings are shared by every
 * window), this window forgets its copy too.
 *
 * Without a project folder, or in Restricted Mode (an untrusted folder could ship its own
 * cache), the cache is kept in memory only. Silent refreshes never create `.fabric-supersat`.
 */
import * as vscode from 'vscode';
import { FabricApiError, type Folder, type Item, type JsonRecord, type Workspace } from '../fabric/client';
import { isQuiet } from '../util/errorFix';
import { assertSafeWritePath, exists, localStateDir } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { deleteLocalStatePath, writeLocalStateFile } from '../workspace/state';
import {
  type CachedWorkspace,
  cachedWorkspace,
  type CacheRenames,
  findItemById,
  findRenames,
  type FoundItem,
  isFabricId,
  isRecent,
  parseCache,
  sameContents,
  serializeCache,
  workspaceInfo,
} from './cache';

export const CACHE_DIR = 'cache';
export const CACHE_FILE = 'workspace-items.json';
export const LOCK_FILE = 'workspace-items.lock';
/** How long to wait for another window's lock before asking whether to remove it. */
const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 100;

/** A silent refresh is skipped if everything was listed less than this long ago, in any window. */
export const RECENT_MS = 60_000;
/** After a silent refresh failed (e.g. not signed in), the next first use tries again after this long. */
const RETRY_MS = 60_000;
/** One workspace is refreshed for a missed lookup at most this often. */
const MISS_REFRESH_MS = 60_000;
/** A temporary file left this long (e.g. by a window that closed while writing) is removed. */
const STALE_TEMP_MS = 60_000;
const TEMP_SUFFIX = '.tmp';

/** What the cache needs from the Fabric client. */
export interface ListsWorkspaceItems {
  listWorkspaces(): Promise<Workspace[]>;
  listItems(workspaceId: string): Promise<Item[]>;
  listFolders(workspaceId: string): Promise<Folder[]>;
  getWorkspace(workspaceId: string): Promise<JsonRecord>;
}

export interface ItemsCacheOptions {
  /** Lists for the user's own requests: may ask them to sign in. */
  fabric: ListsWorkspaceItems;
  /** Lists for automatic refreshes: never asks to sign in (fails instead). */
  silent: ListsWorkspaceItems;
  /** The project folder; without one, the cache is kept in memory only. */
  root: () => vscode.Uri | undefined;
  /** Whether the folder is trusted; defaults to `vscode.workspace.isTrusted`. Untrusted: memory only. */
  isTrusted?: () => boolean;
  now?: () => number;
  /**
   * Another window's lock is still held after waiting: whether to remove the lock file and
   * continue. Defaults to asking (see `askToRemoveLock`).
   */
  onLocked?: (lock: HeldLock, interactive: boolean) => Promise<boolean>;
  /** How long to wait for a lock before `onLocked` (default 5s), and the wait between tries. */
  lockWaitMs?: number;
  delay?: (ms: number) => Promise<void>;
}

/** What a refresh saw renamed (`findRenames`), with the cache before and after it. */
export interface CacheRenamed extends CacheRenames {
  before: readonly CachedWorkspace[];
  after: readonly CachedWorkspace[];
}

export type RenameListener = (renamed: CacheRenamed) => Promise<void>;

/** A lock file found held: when it was taken, if it says. */
export interface HeldLock {
  uri: vscode.Uri;
  since?: string;
}

export interface RefreshOptions {
  /** May ask the user to sign in (their own request). Otherwise silent. */
  interactive?: boolean;
  /** Refresh even if everything was listed less than a minute ago. */
  force?: boolean;
}

export interface RefreshResult {
  /** How many workspaces are cached now. */
  workspaces: number;
  /** Workspaces whose items or folders couldn't be listed (e.g. no access), with why: not cached. */
  skipped: { workspace: string; reason: string }[];
}

export class ItemsCache implements vscode.Disposable {
  private readonly options: ItemsCacheOptions;
  private readonly now: () => number;
  /** The cache, by lowercase workspace ID; read from the file when first needed. */
  private memory: Map<string, CachedWorkspace> | undefined;
  private loading: Promise<Map<string, CachedWorkspace>> | undefined;
  /** When every workspace was last listed (by any window), as in memory and the file. */
  private lastFullRefreshAt: string | undefined;
  /** The file's text as this window last read or wrote it (`undefined`: none). */
  private fileText: string | undefined;
  /** The file's size and time then, to see whether another window changed it since. */
  private fileStamp: string | undefined;
  /** Writes (and the reads they depend on), one at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The full refresh under way, shared by everyone asking for one meanwhile. */
  private refreshing: Promise<RefreshResult | undefined> | undefined;
  /** Whether everything was listed (or found recent) this session. */
  private fresh = false;
  private lastSilentAttempt = -Infinity;
  /** When each workspace was last refreshed for a missed lookup, by lowercase ID. */
  private readonly missRefreshed = new Map<string, number>();
  /** The silent refreshes' "Remove Lock File" notification is shown once a session. */
  private lockNotified = false;
  /** Bumped by `clear`, so a refresh started before it doesn't keep its (other tenant's) results. */
  private generation = 0;
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly renameListeners = new Set<RenameListener>();

  /** Fires after the cache changed. */
  readonly onDidChange = this.changed.event;

  /**
   * Calls `listener` when a refresh in this window sees items or workspaces renamed (as the
   * file was before it, so one window acts on each rename), and waits for it before the refresh
   * ends: whatever waits for the refresh then sees what the listener did. An error it throws
   * is logged. It mustn't wait for a refresh itself.
   */
  onDidRename(listener: RenameListener): vscode.Disposable {
    this.renameListeners.add(listener);
    return new vscode.Disposable(() => this.renameListeners.delete(listener));
  }

  constructor(options: ItemsCacheOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  /** Whether everything was listed (or found recently listed) this session, so using the cache sends no requests. */
  get isFresh(): boolean {
    return this.fresh;
  }

  /** Every cached workspace, after refreshing silently if this is the session's first use. */
  async workspaces(): Promise<CachedWorkspace[]> {
    await this.ensureFresh();
    return [...(await this.load()).values()];
  }

  /** The cached workspace with this ID, after the first-use refresh. */
  async workspace(id: string): Promise<CachedWorkspace | undefined> {
    await this.ensureFresh();
    return (await this.load()).get(id.toLowerCase());
  }

  /**
   * The workspaces for a picker the user opened: the cache, refreshed silently on the session's
   * first use. If that leaves it empty (e.g. not signed in, in a fresh checkout), it is
   * refreshed asking the user to sign in if needed, since they want the list.
   */
  async workspacesForPicker(): Promise<CachedWorkspace[]> {
    const workspaces = await this.workspaces();
    if (workspaces.length) {
      return workspaces;
    }
    await this.refresh({ interactive: true, force: true });
    return [...(await this.load()).values()];
  }

  /**
   * The item with ID `id` (of `type`, if given), in whichever cached workspace it is. If it
   * isn't cached and `workspaceId` names the workspace it should be in, that workspace is
   * refreshed silently (at most once a minute) and looked in again.
   */
  async findById(id: string, { workspaceId, type }: { workspaceId?: string; type?: string } = {}): Promise<FoundItem | undefined> {
    const found = findItemById(await this.workspaces(), id, type);
    if (found || !isFabricId(workspaceId)) {
      return found;
    }
    if ((await this.refreshWorkspaceForMiss(workspaceId)) === 'recent') {
      return undefined;
    }
    return findItemById((await this.load()).values(), id, type);
  }

  /**
   * Lists one workspace again, silently, for a lookup that missed: unless it was listed for a
   * miss less than a minute ago (`'recent'`). Never throws: `'failed'` if it couldn't be listed
   * (logged; e.g. not signed in).
   */
  async refreshWorkspaceForMiss(workspaceId: string): Promise<'listed' | 'recent' | 'failed'> {
    const key = workspaceId.toLowerCase();
    const last = this.missRefreshed.get(key);
    if (last !== undefined && this.now() - last < MISS_REFRESH_MS) {
      getLogger().debug(`Items cache: workspace ${workspaceId} not listed again for a missed lookup: it was less than a minute ago.`);
      return 'recent';
    }
    this.missRefreshed.set(key, this.now());
    try {
      await this.refreshWorkspace(workspaceId);
      return 'listed';
    } catch (err) {
      getLogger().debug(`Items cache: couldn't refresh workspace ${workspaceId} for a missed lookup: ${message(err)}`);
      return 'failed';
    }
  }

  /**
   * Every cached workspace as it is (read from the file if not yet in memory), never
   * refreshed: for what mustn't send requests to Fabric, such as hovers.
   */
  async cached(): Promise<CachedWorkspace[]> {
    return [...(await this.load()).values()];
  }

  /** Refreshes silently on the session's first use, unless done recently. Never throws. */
  async ensureFresh(): Promise<void> {
    if (this.fresh || this.now() - this.lastSilentAttempt < RETRY_MS) {
      return;
    }
    this.lastSilentAttempt = this.now();
    try {
      await this.refresh();
    } catch (err) {
      getLogger().debug(`Items cache: not refreshed (${message(err)}); using the cache as it is.`);
    }
  }

  /**
   * Starts a silent refresh, without waiting for it: unless one listed everything less than a
   * minute ago, or always with `force` (e.g. after signing in: the account may have changed).
   * Never throws. Resolves when it ends: `true` if everything was listed (or had been just
   * now), `false` if not (e.g. not signed in yet), for a command that later needs it.
   */
  refreshInBackground(reason: string, { force = false }: { force?: boolean } = {}): Promise<boolean> {
    return this.refresh({ force }).then(
      () => true,
      (err: unknown) => {
        getLogger().debug(`Items cache: not refreshed for ${reason} (${message(err)}).`);
        return false;
      },
    );
  }

  /**
   * Lists every workspace's items and folders, replacing the cache. Silent unless
   * `interactive`; skipped (`undefined`) if everything was listed less than a minute ago,
   * unless `force`. Throws if the workspaces can't be listed, every workspace fails, or the
   * user cancelled signing in. A refresh already under way is shared.
   */
  refresh(options: RefreshOptions = {}): Promise<RefreshResult | undefined> {
    if (this.refreshing && !options.force) {
      return this.refreshing;
    }
    // A forced refresh waits for one under way (which may have been skipped as recent), then runs.
    const run = (this.refreshing ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => this.runRefresh(options));
    const shared = run.finally(() => {
      if (this.refreshing === shared) {
        this.refreshing = undefined;
      }
    });
    this.refreshing = shared;
    return shared;
  }

  /** Lists one workspace's properties, items and folders, replacing its cache entry. Silent unless `interactive`. */
  async refreshWorkspace(workspaceId: string, { interactive = false }: { interactive?: boolean } = {}): Promise<void> {
    if (!isFabricId(workspaceId)) {
      return;
    }
    const generation = this.generation;
    const fabric = interactive ? this.options.fabric : this.options.silent;
    let entry: CachedWorkspace | undefined;
    try {
      const [workspace, items, folders] = await Promise.all([
        fabric.getWorkspace(workspaceId),
        fabric.listItems(workspaceId),
        fabric.listFolders(workspaceId),
      ]);
      const info = workspaceInfo(workspace);
      entry = info && cachedWorkspace(info, items, folders, new Date(this.now()).toISOString());
    } catch (err) {
      if (!(err instanceof FabricApiError && (err.status === 403 || err.status === 404))) {
        throw err;
      }
      // Deleted, or no longer accessible: forget it.
    }
    const key = workspaceId.toLowerCase();
    let before: CachedWorkspace[] = [];
    let after: CachedWorkspace[] = [];
    const changed = await this.inQueue(() => this.withLock(interactive, async (canWrite) => {
      if (generation !== this.generation) {
        return false;
      }
      // As the file is now (under the lock): only this workspace's entry changes.
      const memory = await this.readIfChanged();
      const previous = memory.get(key);
      if (entry ? previous && sameContents(previous, entry) : !previous) {
        return false;
      }
      before = [...memory.values()];
      if (entry) {
        memory.set(key, entry);
      } else {
        memory.delete(key);
      }
      after = [...memory.values()];
      await this.save(interactive, canWrite);
      return true;
    }));
    const name = entry?.workspace.displayName ?? before.find((w) => w.workspace.id.toLowerCase() === key)?.workspace.displayName;
    getLogger().info(
      entry
        ? `Items cache: listed workspace "${name}" from Fabric${changed ? '' : ' (no change)'}.`
        : `Items cache: workspace ${name ? `"${name}"` : workspaceId} can't be listed (deleted, or no access)${changed ? ', so it\'s removed' : ''}.`,
    );
    if (changed) {
      this.changed.fire();
      await this.announceRenames(before, after);
    }
  }

  /** The next use refreshes again, e.g. after signing out or changing the sign-in method (the account may change). */
  forgetSession(): void {
    this.fresh = false;
    this.lastSilentAttempt = -Infinity;
    this.missRefreshed.clear();
  }

  /** Empties the cache and deletes its files, e.g. when the tenant changes: its workspaces belong to the old one. */
  async clear(): Promise<void> {
    this.generation++;
    this.forgetSession();
    await this.inQueue(async () => {
      this.memory = new Map();
      this.loading = undefined;
      this.lastFullRefreshAt = undefined;
      this.fileText = undefined;
      this.fileStamp = undefined;
      const root = this.writableRoot();
      if (root && (await exists(localStateDir(root)))) {
        // Deleted even without the lock: its workspaces belong to the old tenant.
        const token = await this.tryLock(root);
        await deleteLocalStatePath(root, [CACHE_DIR, CACHE_FILE]);
        if (token) {
          await this.unlock(root, token);
        }
      }
    });
    this.changed.fire();
  }

  dispose(): void {
    this.changed.dispose();
  }

  private async runRefresh({ interactive = false, force = false }: RefreshOptions): Promise<RefreshResult | undefined> {
    const generation = this.generation;
    if (!force && (await this.listedRecently())) {
      // Another refresh (perhaps in another window) listed everything just now: its file is read when needed.
      this.fresh = true;
      return undefined;
    }
    const fabric = interactive ? this.options.fabric : this.options.silent;
    const workspaces = await fabric.listWorkspaces();
    const listedAt = new Date(this.now()).toISOString();
    const results = await Promise.allSettled(
      workspaces.map((w) => Promise.all([fabric.listItems(w.id), fabric.listFolders(w.id)])),
    );
    const quiet = results.find((r): r is PromiseRejectedResult => r.status === 'rejected' && isQuiet(r.reason));
    if (quiet) {
      throw quiet.reason;
    }
    if (workspaces.length && results.every((r) => r.status === 'rejected')) {
      throw (results[0] as PromiseRejectedResult).reason;
    }
    const skipped: RefreshResult['skipped'] = [];
    let before: CachedWorkspace[] = [];
    const stored = await this.inQueue(() => this.withLock(interactive, async (canWrite) => {
      if (generation !== this.generation) {
        return false;
      }
      const previous = await this.readIfChanged();
      before = [...previous.values()];
      const next = new Map<string, CachedWorkspace>();
      results.forEach((result, i) => {
        const info = workspaceInfo(workspaces[i]);
        if (!info || !isFabricId(info.id)) {
          return;
        }
        if (result.status === 'rejected') {
          // Not kept from before either: the cache holds only what Fabric listed.
          skipped.push({ workspace: info.displayName, reason: message(result.reason) });
          return;
        }
        const key = info.id.toLowerCase();
        const entry = cachedWorkspace(info, result.value[0], result.value[1], listedAt);
        const old = previous.get(key);
        next.set(key, old && sameContents(old, entry) ? old : entry);
      });
      this.memory = next;
      this.lastFullRefreshAt = listedAt;
      this.loading = undefined;
      this.fresh = true;
      await this.save(interactive, canWrite);
      return true;
    }));
    if (!stored) {
      return undefined;
    }
    if (skipped.length) {
      getLogger().warn(
        `Items cache: couldn't list ${skipped.length === 1 ? 'workspace' : `${skipped.length} workspaces`}, so ${skipped.length === 1 ? 'it isn\'t' : 'they aren\'t'} cached: ` +
          skipped.map((s) => `"${s.workspace}" (${s.reason})`).join('; '),
      );
    }
    const count = this.memory?.size ?? 0;
    getLogger().info(`Items cache: listed ${count} ${count === 1 ? 'workspace' : 'workspaces'}.`);
    this.changed.fire();
    await this.announceRenames(before, [...(this.memory?.values() ?? [])]);
    return { workspaces: count, skipped };
  }

  /** Tells the `onDidRename` listeners what changed name from `before` to `after`, if anything, and waits for them. */
  private async announceRenames(before: CachedWorkspace[], after: CachedWorkspace[]): Promise<void> {
    const renames = findRenames(before, after);
    if (!renames.items.length && !renames.workspaces.length) {
      return;
    }
    getLogger().info(
      `Items cache: renamed in Fabric: ${[
        ...renames.workspaces.map((w) => `workspace "${w.from}" is now "${w.to}"`),
        ...renames.items.map((i) => `${i.type} "${i.from}" is now "${i.to}"`),
      ].join('; ')}`,
    );
    for (const listener of this.renameListeners) {
      try {
        await listener({ ...renames, before, after });
      } catch (err) {
        getLogger().error('Applying renames from the items cache failed', err);
      }
    }
  }

  /** Whether everything was listed less than a minute ago, by this window or (as the file says) another. */
  private async listedRecently(): Promise<boolean> {
    await this.inQueue(() => this.readIfChanged());
    return isRecent(this.lastFullRefreshAt, this.now(), RECENT_MS);
  }

  /** Runs `task` after the writes before it, so reads and writes of the file don't interleave in this window. */
  private inQueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(task);
    this.queue = run;
    return run;
  }

  /** The cache in memory: read from the file when first needed, and again if another window changed it since. */
  private load(): Promise<Map<string, CachedWorkspace>> {
    this.loading ??= this.inQueue(() => this.readIfChanged()).finally(() => (this.loading = undefined));
    return this.loading;
  }

  /**
   * The cache in memory, reread from the file if its size or time changed since this window
   * read or wrote it (another window wrote it). A file deleted by another window (a tenant
   * change) empties the cache. Memory only without a trusted project folder. In the queue.
   */
  private async readIfChanged(): Promise<Map<string, CachedWorkspace>> {
    const root = this.writableRoot();
    if (!root) {
      return (this.memory ??= new Map());
    }
    const uri = this.uri(root, CACHE_FILE);
    const stamp = await statStamp(uri);
    if (this.memory && stamp === this.fileStamp) {
      return this.memory;
    }
    const text = stamp === undefined ? undefined : await readText(uri);
    const read = text === undefined ? undefined : parseCache(text);
    if (read) {
      this.memory = read.workspaces;
      this.lastFullRefreshAt = read.lastFullRefreshAt;
      this.fileText = text;
      this.fileStamp = stamp;
    } else if (this.fileStamp !== undefined && stamp === undefined) {
      // Another window deleted it: its workspaces may be another tenant's.
      this.memory = new Map();
      this.lastFullRefreshAt = undefined;
      this.fileText = undefined;
      this.fileStamp = undefined;
      this.forgetSession();
    } else {
      // None yet (or unreadable: rewritten at the next save); keep what's in memory, e.g. from a silent refresh.
      this.memory ??= new Map();
      this.fileStamp = stamp;
    }
    return this.memory;
  }

  /**
   * Saves the cache in memory, if it differs from what this window last read or wrote: to a
   * temporary file, renamed over the cache file. Silently (not `interactive`), only into an existing
   * `.fabric-supersat`; not without the lock (`canWrite`). A failure is logged: the cache in
   * memory is still used. In the queue.
   */
  private async save(interactive: boolean, canWrite: boolean): Promise<void> {
    const root = this.writableRoot();
    if (!canWrite || !root || !this.memory || !(await this.mayWrite(root, interactive))) {
      return;
    }
    try {
      const text = serializeCache({ lastFullRefreshAt: this.lastFullRefreshAt, workspaces: this.memory });
      if (text !== this.fileText) {
        await this.removeStaleTemporaryFiles(root);
        const temp = `${CACHE_FILE}.${Math.random().toString(36).slice(2, 10)}${TEMP_SUFFIX}`;
        const tempUri = await writeLocalStateFile(root, [CACHE_DIR, temp], text);
        const uri = this.uri(root, CACHE_FILE);
        await assertSafeWritePath(root, uri);
        await vscode.workspace.fs.rename(tempUri, uri, { overwrite: true });
        this.fileText = text;
        this.fileStamp = await statStamp(uri);
      }
    } catch (err) {
      if (!isQuiet(err)) {
        getLogger().warn(`Items cache: couldn't save it: ${message(err)}`);
      }
    }
  }

  /** Whether the cache's files may be written: silently, only into an existing `.fabric-supersat`. */
  private async mayWrite(root: vscode.Uri, interactive: boolean): Promise<boolean> {
    return interactive || exists(localStateDir(root));
  }

  /**
   * Runs `task` (reading the file and writing it back) holding the lock file, so no other window
   * writes in between. `task` gets whether it may write: not if the lock couldn't be got (it
   * still updates the cache in memory). Without files to write, runs it without a lock.
   */
  private async withLock<T>(interactive: boolean, task: (canWrite: boolean) => Promise<T>): Promise<T> {
    const root = this.writableRoot();
    if (!root || !(await this.mayWrite(root, interactive))) {
      return task(true);
    }
    let token: string | undefined;
    try {
      token = await this.lock(root, interactive);
    } catch (err) {
      if (!isQuiet(err)) {
        getLogger().warn(`Items cache: couldn't take its lock, so it isn't saved: ${message(err)}`);
      }
    }
    try {
      return await task(token !== undefined);
    } finally {
      if (token) {
        await this.unlock(root, token);
      }
    }
  }

  /**
   * Takes the lock: tries for a few seconds, then, if another window still holds it, asks
   * whether to remove the lock file (`onLocked`) and tries once more. The token to unlock
   * with, or `undefined` if not got.
   */
  private async lock(root: vscode.Uri, interactive: boolean): Promise<string | undefined> {
    const wait = this.options.lockWaitMs ?? LOCK_WAIT_MS;
    const delay = this.options.delay ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const started = Date.now();
    for (;;) {
      const token = await this.tryLock(root);
      if (token) {
        return token;
      }
      if (Date.now() - started >= wait) {
        break;
      }
      await delay(LOCK_RETRY_MS);
    }
    const uri = this.uri(root, LOCK_FILE);
    const held: HeldLock = { uri, since: lockSince(await readText(uri)) };
    getLogger().warn(`Items cache: couldn't obtain its lock, ${vscode.workspace.asRelativePath(uri)}${held.since ? ` (held since ${held.since})` : ''}.`);
    const remove = await (this.options.onLocked ?? ((lock, asked) => this.askToRemoveLock(root, lock, asked)))(held, interactive);
    if (!remove) {
      return undefined;
    }
    await deleteLocalStatePath(root, [CACHE_DIR, LOCK_FILE]);
    getLogger().info('Items cache: removed its lock file.');
    return this.tryLock(root);
  }

  /** Creates the lock file if there is none (a temporary file renamed to it, refused if it exists); its token, or `undefined`. */
  private async tryLock(root: vscode.Uri): Promise<string | undefined> {
    const token = `${vscode.env.sessionId}:${Math.random().toString(36).slice(2, 10)}`;
    const temp = await writeLocalStateFile(
      root,
      [CACHE_DIR, `${LOCK_FILE}.${Math.random().toString(36).slice(2, 10)}${TEMP_SUFFIX}`],
      `${JSON.stringify({ token, since: new Date().toISOString() })}\n`,
    );
    const uri = this.uri(root, LOCK_FILE);
    try {
      await assertSafeWritePath(root, uri);
      await vscode.workspace.fs.rename(temp, uri, { overwrite: false });
      return token;
    } catch {
      await vscode.workspace.fs.delete(temp).then(undefined, () => undefined);
      return undefined;
    }
  }

  /** Removes the lock file, if it is still this one's. */
  private async unlock(root: vscode.Uri, token: string): Promise<void> {
    const text = await readText(this.uri(root, LOCK_FILE));
    if (text && lockToken(text) === token) {
      await deleteLocalStatePath(root, [CACHE_DIR, LOCK_FILE]);
    }
  }

  /**
   * The default for a lock still held: the user's own request asks (modal); a silent refresh
   * doesn't wait for an answer, but offers to remove it in a notification (once a session),
   * and isn't saved this time.
   */
  private async askToRemoveLock(root: vscode.Uri, lock: HeldLock, interactive: boolean): Promise<boolean> {
    const file = vscode.workspace.asRelativePath(lock.uri);
    const held = lock.since ? ` It was taken at ${new Date(lock.since).toLocaleString()}.` : '';
    const detail =
      `Another VS Code window on this project is saving the items cache, or one closed while saving and left ${file}.${held} ` +
      'Remove it only if no other window is saving the cache.';
    const button = 'Remove Lock File and Continue';
    if (interactive) {
      return (await ask('warning', 'Could not obtain the items cache lock. Remove the lock file and continue?', { modal: true, detail }, button)) === button;
    }
    if (!this.lockNotified) {
      this.lockNotified = true;
      notify('warning', `Could not obtain the items cache lock, so the cache wasn't saved. ${detail}`, ['Remove Lock File'], async () => {
        await deleteLocalStatePath(root, [CACHE_DIR, LOCK_FILE]);
        getLogger().info('Items cache: removed its lock file.');
      });
    }
    return false;
  }

  /** Removes temporary files left by a write that never finished (e.g. a window closed meanwhile). */
  private async removeStaleTemporaryFiles(root: vscode.Uri): Promise<void> {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(localStateDir(root), CACHE_DIR));
    } catch {
      return;
    }
    const isTemporary = (n: string) => (n.startsWith(`${CACHE_FILE}.`) || n.startsWith(`${LOCK_FILE}.`)) && n.endsWith(TEMP_SUFFIX);
    for (const [name] of entries.filter(([n]) => isTemporary(n))) {
      try {
        const { mtime } = await vscode.workspace.fs.stat(this.uri(root, name));
        if (this.now() - mtime > STALE_TEMP_MS) {
          await deleteLocalStatePath(root, [CACHE_DIR, name]);
        }
      } catch {
        // Gone already.
      }
    }
  }

  private uri(root: vscode.Uri, file: string): vscode.Uri {
    return vscode.Uri.joinPath(localStateDir(root), CACHE_DIR, file);
  }

  /** The project folder, if there is one and it is trusted. */
  private writableRoot(): vscode.Uri | undefined {
    const trusted = this.options.isTrusted ? this.options.isTrusted() : vscode.workspace.isTrusted;
    return trusted ? this.options.root() : undefined;
  }
}

/** A file's size and modified time, to see whether it changed; `undefined` if there is none. */
async function statStamp(uri: vscode.Uri): Promise<string | undefined> {
  try {
    const { mtime, size } = await vscode.workspace.fs.stat(uri);
    return `${mtime}:${size}`;
  } catch {
    return undefined;
  }
}

function lockField(text: string | undefined, field: 'token' | 'since'): string | undefined {
  try {
    const value = (JSON.parse(text ?? '') as Record<string, unknown>)[field];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function lockToken(text: string): string | undefined {
  return lockField(text, 'token');
}

function lockSince(text: string | undefined): string | undefined {
  const since = lockField(text, 'since');
  return since && !Number.isNaN(Date.parse(since)) ? since : undefined;
}

async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
