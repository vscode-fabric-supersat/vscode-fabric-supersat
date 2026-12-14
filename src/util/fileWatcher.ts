/**
 * File watchers for the extension's folder trees (`src/Notebooks/`, the Fabric Data Engineering
 * work folder): VS Code's watcher, merged on desktop Linux and macOS with a backstop that sees new
 * folders VS Code's misses (issues #17, #15; the why and how are in `node/folderTreeWatcher.ts`).
 *
 * - `watchFiles` is used like `vscode.workspace.createFileSystemWatcher` with a
 *   `RelativePattern`. Where the platform has a backstop (`setFolderTreeWatch`, from
 *   `Platform.watchFolderTree`), and the folder is on disk (`file:`), its events are merged in.
 *   Both report most changes, so callers get them twice: every caller already waits briefly
 *   and skips a file whose text hasn't changed, or rebuilds once per burst.
 * - The backstop's tree comes from the glob: its leading plain folders are the tree's top
 *   folder, the rest says how deep to watch and which files to report (`globTree`). A `**`
 *   has no depth of its own: the caller gives one, or there's no backstop.
 * - If the backstop fails (e.g. no inotify watches left on Linux), a warning is logged once per folder,
 *   and VS Code's watcher carries on alone.
 * - Several watchers of the same folder cost the kernel one watch (libuv shares it).
 */
import * as vscode from 'vscode';
import { getLogger } from './logger';

/** What a file system watcher reports (`vscode.FileSystemWatcher`). */
export type FileEvents = Pick<vscode.FileSystemWatcher, 'onDidChange' | 'onDidCreate' | 'onDidDelete' | 'dispose'>;

/** Starts a backstop watcher on a folder tree on disk (see `node/folderTreeWatcher.ts`'s `FolderTreeOptions`). */
export type FolderTreeWatch = (options: {
  root: string;
  depth: number;
  match: (relative: string) => boolean;
  onEvent: (kind: 'create' | 'change' | 'delete', file: string) => void;
  onError: (err: unknown) => void;
}) => vscode.Disposable;

let folderTreeWatch: FolderTreeWatch | undefined;
/** Folders whose backstop failure was logged already. */
const warned = new Set<string>();

/** Sets the platform's backstop (desktop Linux and macOS), or none. */
export function setFolderTreeWatch(watch: FolderTreeWatch | undefined): void {
  folderTreeWatch = watch;
}

export interface WatchFilesOptions {
  ignoreCreate?: boolean;
  ignoreChange?: boolean;
  ignoreDelete?: boolean;
  /** How many folder levels below the glob's plain folders a `**` reaches, for the backstop. */
  depth?: number;
}

/** Watches the files `pattern` matches, with the backstop merged in where there is one (see the top of this file). */
export function watchFiles(pattern: vscode.RelativePattern, options: WatchFilesOptions = {}): FileEvents {
  const watcher = vscode.workspace.createFileSystemWatcher(pattern, options.ignoreCreate, options.ignoreChange, options.ignoreDelete);
  const tree = folderTreeWatch && pattern.baseUri.scheme === 'file' ? globTree(pattern.pattern, options.depth) : undefined;
  if (!folderTreeWatch || !tree) {
    return watcher;
  }
  const created = new vscode.EventEmitter<vscode.Uri>();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  const deleted = new vscode.EventEmitter<vscode.Uri>();
  const emitters = { create: created, change: changed, delete: deleted };
  const ignored = { create: options.ignoreCreate, change: options.ignoreChange, delete: options.ignoreDelete };
  const top = vscode.Uri.joinPath(pattern.baseUri, ...tree.folders);
  const backstop = folderTreeWatch({
    root: top.fsPath,
    depth: tree.depth,
    match: (relative) => tree.match.test(relative),
    onEvent: (kind, file) => {
      if (!ignored[kind]) {
        emitters[kind].fire(vscode.Uri.file(file));
      }
    },
    onError: (err) => {
      if (!warned.has(top.fsPath)) {
        warned.add(top.fsPath);
        getLogger().warn(
          `Watching ${vscode.workspace.asRelativePath(top)} for new folders stopped (${err instanceof Error ? err.message : String(err)}): ` +
            'changes in folders made from now on may go unseen until the window is reloaded.',
        );
      }
    },
  });
  getLogger().debug(`Watching ${vscode.workspace.asRelativePath(top)} for new folders too (fs.watch, ${tree.depth} level${tree.depth === 1 ? '' : 's'} deep)`);
  const subscriptions = [watcher.onDidCreate((uri) => created.fire(uri)), watcher.onDidChange((uri) => changed.fire(uri)), watcher.onDidDelete((uri) => deleted.fire(uri))];
  return {
    onDidCreate: created.event,
    onDidChange: changed.event,
    onDidDelete: deleted.event,
    dispose: () => [...subscriptions, watcher, backstop, created, changed, deleted].forEach((d) => d.dispose()),
  };
}

/**
 * The backstop's tree for a glob: its leading plain folders, how many folder levels below them
 * to watch, and the files to report (by their path below those folders). Handles `*`, `?`,
 * `{a,b}` and `**`; a `**` needs `depth`. `undefined` if there is no such tree.
 */
export function globTree(glob: string, depth?: number): { folders: string[]; depth: number; match: RegExp } | undefined {
  const segments = glob.split('/');
  const plain = segments.findIndex((s) => /[*?{[]/.test(s));
  if (plain < 0) {
    return undefined; // one file: nothing new to find in it
  }
  const rest = segments.slice(plain);
  if (rest.some((s) => s.includes('['))) {
    return undefined;
  }
  const deep = rest.includes('**');
  if (deep && depth === undefined) {
    return undefined;
  }
  const source = rest.map((s, i) => (s === '**' ? (i === rest.length - 1 ? '.*' : '(?:[^/]+/)*') : `${segment(s)}${i === rest.length - 1 ? '' : '/'}`)).join('');
  return { folders: segments.slice(0, plain), depth: deep ? depth! : rest.length - 1, match: new RegExp(`^${source}$`) };
}

/** One glob segment (no `/`) as a regular expression. */
function segment(glob: string): string {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      source += '[^/]*';
    } else if (c === '?') {
      source += '[^/]';
    } else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) {
        source += '\\{';
        continue;
      }
      source += `(?:${glob
        .slice(i + 1, end)
        .split(',')
        .map((alt) => segment(alt))
        .join('|')})`;
      i = end;
    } else {
      source += c.replace(/[.+^$()|\\\]}]/g, '\\$&');
    }
  }
  return source;
}
