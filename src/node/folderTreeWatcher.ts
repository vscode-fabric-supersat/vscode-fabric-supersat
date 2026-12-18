/**
 * A backstop for VS Code's file watcher on Linux and macOS (issues #17, #20): watches a folder
 * tree with Node's `fs.watch`: on Linux one watch per folder (inotify), on macOS one recursive
 * watch on the top folder (FSEvents).
 *
 * **Why:** VS Code's recursive watcher (`@parcel/watcher`, inotify backend) doesn't scan or
 * watch a folder created while it runs, so the files written into a new folder, and sometimes
 * every later change in it, are never reported for the rest of the session
 * (parcel-bundler/watcher#97, microsoft/vscode#227252, microsoft/vscode#350854). On macOS
 * (FSEvents backend) a new folder's files were missed once in CI too (#20). Every
 * `createFileSystemWatcher` inside the workspace goes through that watcher, so no VS Code API
 * avoids it. This watcher is used alongside VS Code's, not instead of it: callers get some
 * events twice, and already skip files whose text hasn't changed.
 *
 * **How:**
 * - Each folder of the tree, down to `depth` levels below its top folder, gets its own
 *   `fs.watch`. When a folder appears, it is watched first and then read, so a file written
 *   into it before its watch started is still reported (as created), and so are folders
 *   created several levels deep at once.
 * - **macOS** (`recursive`): libuv puts all of a process's `fs.watch`es in one FSEvents stream,
 *   and restarts it whenever one is added or closed, losing the events in between, for every
 *   watch in the process (#20: with a watch added per new folder, most were lost). So there the
 *   top folder alone is watched, recursively, and an event's path (`Clean/Clean.py`) goes to the
 *   folder it's in; a folder not known yet is read like a new one. After any watch of these
 *   trees starts or stops, every tree is read again shortly after (`RESYNC_MS`), for what the
 *   restart lost: files created or deleted then are reported, but not a change to a file (VS
 *   Code's own watcher, in another process, still reports that). macOS also reports the
 *   watched folder's own name as an event in it: looked up, it isn't there, so it's ignored.
 * - Files and folders already there when watching starts aren't reported; everything after
 *   that is: created, changed, deleted (a deleted folder reports each file it held).
 * - If the top folder doesn't exist (yet), or is deleted, its nearest existing parent is
 *   watched until it appears; then everything in it is reported as created.
 * - Only files `match` accepts are reported, by their path relative to the top folder.
 * - Events are handled one at a time, in order. `fs.watch` gives a name, not what happened,
 *   so each is looked up (`stat`): there, a file → created or changed; gone → deleted; a
 *   folder → watched (again, if it's a new folder of the same name).
 * - **Errors:** a folder that vanishes while it's being watched or read is just skipped. Any
 *   other failure (above all `ENOSPC`: no inotify watches left, `fs.inotify.max_user_watches`)
 *   calls `onError` once and stops watching the whole tree, leaving it to VS Code's watcher.
 */
import { watch as fsWatch } from 'fs';
import { readdir, stat } from 'fs/promises';
import * as path from 'path';

/**
 * The platforms (`process.platform`) the extension uses this backstop on: where VS Code's
 * watcher has been seen to miss new folders. Not Windows, where `fs.watch` locks the folders it
 * watches (they can't be deleted) and doesn't report a deleted folder's files.
 */
export const BACKSTOP_PLATFORMS: readonly NodeJS.Platform[] = ['linux', 'darwin'];

/** How long after a watch starts or stops (macOS) the trees are read again: see the top of this file. */
export const RESYNC_MS = 1000;

/** What happened to a file. */
export type TreeEventKind = 'create' | 'change' | 'delete';

/** One folder's watch (what `fs.watch` returns, as used here). */
export interface RawWatcher {
  close(): void;
}

/**
 * Starts watching one folder, not its subfolders unless `recursive`: `onEvent` gets the name of
 * what changed in it (a relative path if `recursive`; `undefined` if not known), `onError` a
 * failure after it started. Throws if it can't start.
 */
export type WatchFolder = (folder: string, onEvent: (name: string | undefined) => void, onError: (err: unknown) => void, recursive: boolean) => RawWatcher;

export interface FolderTreeOptions {
  /** The tree's top folder (absolute). It needn't exist yet. */
  root: string;
  /** How many folder levels below `root` to watch: 0 is `root` alone, 1 also its subfolders, and so on. */
  depth: number;
  /** Which files to report, by their path relative to `root`, with `/` between folders. */
  match: (relative: string) => boolean;
  /** Called for each file created, changed or deleted, with its absolute path. */
  onEvent: (kind: TreeEventKind, file: string) => void;
  /** Called once if watching fails; the tree is then no longer watched. */
  onError: (err: unknown) => void;
  /** One recursive watch on the top folder, not one per folder; defaults to true on macOS (see the top of this file). */
  recursive?: boolean;
  /** Watches one folder; defaults to Node's `fs.watch` (for tests). */
  watch?: WatchFolder;
}

export interface FolderTreeWatcher {
  dispose(): void;
  /** Resolves once every event seen so far has been handled (for tests). */
  settled(): Promise<void>;
}

/** The default `WatchFolder`: Node's `fs.watch`, which doesn't keep the process running. */
export const nodeWatchFolder: WatchFolder = (folder, onEvent, onError, recursive) => {
  const watcher = fsWatch(folder, { persistent: false, recursive }, (_event, name) => onEvent(name ? String(name) : undefined));
  watcher.on('error', onError);
  return watcher;
};

/** A watched folder of the tree. */
interface Folder {
  readonly dir: string;
  /** Its path relative to the top folder ('' for the top folder). */
  readonly rel: string;
  readonly level: number;
  /** Its inode, to tell a folder deleted and made again under the same name. */
  readonly ino: number;
  watcher?: RawWatcher;
  /** The files in it `match` accepts, by name. */
  readonly files: Set<string>;
  readonly dirs: Map<string, Folder>;
  closed: boolean;
}

/** The trees watching with `recursive`: each is read again after any of them starts or stops a watch. */
const recursiveTrees = new Set<Tree>();

/** Watches the folder tree at `options.root` (see the top of this file). */
export function watchFolderTree(options: FolderTreeOptions): FolderTreeWatcher {
  return new Tree(options);
}

class Tree implements FolderTreeWatcher {
  private readonly root: string;
  private readonly watchFolder: WatchFolder;
  private readonly recursive: boolean;
  private resyncTimer: ReturnType<typeof setTimeout> | undefined;
  /** When a watch last started or stopped (with `recursive`), for `resync`. */
  private lastWatchChange = 0;
  private top: Folder | undefined;
  /** The top folder's nearest existing parent, watched while the top folder doesn't exist. */
  private waiting: RawWatcher | undefined;
  /** `waiting`'s folder, path and inode: kept while it's the same folder. */
  private waitingDir: string | undefined;
  private queue: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: FolderTreeOptions) {
    this.root = path.resolve(options.root);
    this.watchFolder = options.watch ?? nodeWatchFolder;
    this.recursive = options.recursive ?? process.platform === 'darwin';
    if (this.recursive) {
      recursiveTrees.add(this);
    }
    this.enqueue(() => this.attach(false));
  }

  dispose(): void {
    this.stopped = true;
    recursiveTrees.delete(this);
    clearTimeout(this.resyncTimer);
    this.closeWatch(this.waiting);
    this.waiting = undefined;
    this.waitingDir = undefined;
    if (this.top) {
      this.close(this.top, false);
      this.top = undefined;
    }
  }

  /** Closes a watch; with `recursive`, every tree is read again shortly after. */
  private closeWatch(watcher: RawWatcher | undefined): void {
    if (watcher) {
      watcher.close();
      this.watchesChanged();
    }
  }

  /** With `recursive`: a watch started or stopped, so the shared stream restarted (see the top of this file). */
  private watchesChanged(): void {
    if (this.recursive) {
      recursiveTrees.forEach((tree) => tree.scheduleResync());
    }
  }

  /**
   * Reads the tree again within `RESYNC_MS` of the last watch change: at once if one is due,
   * and again if watches changed since it was scheduled, so a stream of changes can't put it off.
   */
  private scheduleResync(): void {
    this.lastWatchChange = Date.now();
    this.resyncTimer ??= setTimeout(() => this.resync(), RESYNC_MS);
  }

  private resync(): void {
    this.resyncTimer = undefined;
    this.enqueue(async () => {
      if (!this.top) {
        await this.attach(true); // the top folder may have been made while the stream restarted
      } else if (!this.top.closed) {
        await this.syncTree(this.top);
      }
    });
    const since = Date.now() - this.lastWatchChange;
    if (since < RESYNC_MS) {
      this.resyncTimer = setTimeout(() => this.resync(), RESYNC_MS - since);
    }
  }

  /** Reads a folder and its subfolders again, reporting what was created or deleted. */
  private async syncTree(folder: Folder): Promise<void> {
    await this.sync(folder, true);
    for (const child of [...folder.dirs.values()]) {
      if (!child.closed) {
        await this.syncTree(child);
      }
    }
  }

  async settled(): Promise<void> {
    let last: Promise<void> | undefined;
    while (last !== this.queue) {
      last = this.queue;
      await last;
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(async () => {
      if (this.stopped) {
        return;
      }
      try {
        await task();
      } catch (err) {
        this.fail(err);
      }
    });
  }

  /** Stops for good, telling the caller once. */
  private fail(err: unknown): void {
    if (this.stopped) {
      return;
    }
    this.dispose();
    this.options.onError(err);
  }

  /**
   * Watches the top folder, or, while it doesn't exist, its nearest existing parent (any
   * change there tries again). `report`: whether the top folder's files are new.
   */
  private async attach(report: boolean): Promise<void> {
    for (;;) {
      // Already open: the waiting parent watch can queue several attaches for one folder made (#23).
      if (this.stopped || this.top) {
        return;
      }
      const info = await folderInfo(this.root);
      if (info) {
        this.closeWatch(this.waiting);
        this.waiting = undefined;
        this.waitingDir = undefined;
        this.top = await this.open(this.root, '', 0, info.ino, report);
        if (this.top) {
          return;
        }
        continue; // gone again meanwhile
      }
      let parent = path.dirname(this.root);
      let parentInfo = await folderInfo(parent);
      while (!parentInfo && path.dirname(parent) !== parent) {
        parent = path.dirname(parent);
        parentInfo = await folderInfo(parent);
      }
      const parentId = `${parent}\0${parentInfo?.ino}`;
      // Kept while it's the same folder: on macOS every watch started or stopped loses events.
      if (!this.waiting || this.waitingDir !== parentId) {
        this.closeWatch(this.waiting);
        this.waiting = this.start(parent, () => this.enqueue(() => this.attach(true)), false);
        this.waitingDir = this.waiting ? parentId : undefined;
      }
      // Made meanwhile, before the parent's watch started?
      const next = path.join(parent, path.relative(parent, this.root).split(path.sep)[0]);
      if (!this.waiting || (await folderInfo(next))) {
        continue;
      }
      return;
    }
  }

  /** Starts a folder's watch; `undefined` if it's gone. Any other failure throws. */
  private start(dir: string, onEvent: (name: string | undefined) => void, recursive: boolean): RawWatcher | undefined {
    try {
      const watcher = this.watchFolder(
        dir,
        onEvent,
        (err) => {
          if (!isGone(err)) {
            this.fail(err);
          }
        },
        recursive,
      );
      this.watchesChanged();
      return watcher;
    } catch (err) {
      if (isGone(err)) {
        return undefined;
      }
      throw err;
    }
  }

  /**
   * Watches a folder, then reads it (reporting what's in it if `report`); `undefined` if it's
   * gone. With `recursive`, only the top folder is watched: its watch covers the rest.
   */
  private async open(dir: string, rel: string, level: number, ino: number, report: boolean): Promise<Folder | undefined> {
    const folder: Folder = { dir, rel, level, ino, files: new Set(), dirs: new Map(), closed: false };
    if (!this.recursive || level === 0) {
      folder.watcher = this.start(dir, (name) => this.enqueue(() => this.onFolderEvent(folder, name)), this.recursive);
      if (!folder.watcher) {
        return undefined;
      }
    }
    await this.sync(folder, report);
    return folder;
  }

  /** Reads a folder, and updates what's known about it (all of it, if `fs.watch` gave no name). */
  private async sync(folder: Folder, report: boolean): Promise<void> {
    let names: string[];
    try {
      names = await readdir(folder.dir);
    } catch (err) {
      if (!isGone(err)) {
        throw err;
      }
      names = []; // its parent's watch reports it gone
    }
    for (const name of names) {
      await this.update(folder, name, report, false);
    }
    const present = new Set(names);
    for (const name of [...folder.files, ...folder.dirs.keys()].filter((n) => !present.has(n))) {
      await this.update(folder, name, report, false);
    }
  }

  private async onFolderEvent(folder: Folder, name: string | undefined): Promise<void> {
    if (folder.closed) {
      return;
    }
    if (folder === this.top && (await folderInfo(this.root))?.ino !== folder.ino) {
      // The top folder was deleted (or replaced): report what it held, and wait for it again.
      this.close(folder, true);
      this.top = undefined;
      await this.attach(true);
      return;
    }
    if (name === undefined) {
      await (this.recursive ? this.syncTree(folder) : this.sync(folder, true));
    } else {
      await this.updatePath(folder, name);
    }
  }

  /**
   * Looks up a name an event gave, relative to the folder whose watch gave it: one name, or with
   * `recursive` a path. It goes to the deepest known folder on that path: there, the name
   * itself (changed), or the first folder below it not known yet (read like a new folder).
   */
  private async updatePath(folder: Folder, name: string): Promise<void> {
    const parts = name.split(/[\\/]/).filter((part) => part !== '');
    if (parts.length === 0) {
      return;
    }
    let at = folder;
    let i = 0;
    for (let next = at.dirs.get(parts[i]); i < parts.length - 1 && next; next = at.dirs.get(parts[i])) {
      at = next;
      i++;
    }
    await this.update(at, parts[i], true, i === parts.length - 1);
  }

  /**
   * Looks up one name in a folder and updates what's known: a new subfolder is watched, a
   * file `match` accepts is reported created (or, if `changed` and already known, changed),
   * and whatever is gone is reported deleted. Reports only if `report`.
   */
  private async update(folder: Folder, name: string, report: boolean, changed: boolean): Promise<void> {
    const full = path.join(folder.dir, name);
    const rel = folder.rel ? `${folder.rel}/${name}` : name;
    const info = await entryInfo(full);
    const known = folder.dirs.get(name);
    if (known && (info?.kind !== 'dir' || info.ino !== known.ino)) {
      folder.dirs.delete(name);
      this.close(known, report);
    }
    if (folder.files.has(name) && info?.kind !== 'file') {
      folder.files.delete(name);
      this.emit(report, 'delete', full);
    }
    if (info?.kind === 'dir' && !folder.dirs.has(name) && folder.level < this.options.depth) {
      const child = await this.open(full, rel, folder.level + 1, info.ino, report);
      if (child && !folder.closed) {
        folder.dirs.set(name, child);
      } else if (child) {
        this.close(child, false);
      }
    } else if (info?.kind === 'file' && this.options.match(rel)) {
      if (!folder.files.has(name)) {
        folder.files.add(name);
        this.emit(report, 'create', full);
      } else if (changed) {
        this.emit(report, 'change', full);
      }
    }
  }

  /** Stops watching a folder and its subfolders, reporting their files deleted if `report`. */
  private close(folder: Folder, report: boolean): void {
    folder.closed = true;
    this.closeWatch(folder.watcher);
    for (const name of folder.files) {
      this.emit(report, 'delete', path.join(folder.dir, name));
    }
    folder.files.clear();
    for (const child of folder.dirs.values()) {
      this.close(child, report);
    }
    folder.dirs.clear();
  }

  private emit(report: boolean, kind: TreeEventKind, file: string): void {
    if (report && !this.stopped) {
      this.options.onEvent(kind, file);
    }
  }
}

/** Whether an error says the file or folder isn't there (any more). */
function isGone(err: unknown): boolean {
  const code = (err as { code?: unknown } | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** What's at a path: a folder, a file (anything else that isn't a folder), or nothing. */
async function entryInfo(full: string): Promise<{ kind: 'dir' | 'file'; ino: number } | undefined> {
  try {
    const s = await stat(full);
    return { kind: s.isDirectory() ? 'dir' : 'file', ino: s.ino };
  } catch (err) {
    if (isGone(err)) {
      return undefined;
    }
    throw err;
  }
}

async function folderInfo(full: string): Promise<{ ino: number } | undefined> {
  const info = await entryInfo(full);
  return info?.kind === 'dir' ? info : undefined;
}
