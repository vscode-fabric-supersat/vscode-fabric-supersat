/**
 * Keeps the lakehouse and environment names in a notebook's `<Name>.yaml` and the IDs in its
 * `.py` header in step (see `notebooks/referenceNames.ts`):
 *
 * - **Saving `<Name>.yaml` in the editor** applies the names that save changed to the header,
 *   compared with the file as it was on disk just before. Their IDs come from the items cache
 *   (a workspace is refreshed once if a name isn't in it); nothing is asked. If a name can't be
 *   found, or two items or workspaces have it, the header is left as it is and a warning says
 *   why. The `.ipynb` follows the `.py`, and the names are written back from the header
 *   afterwards, as every header change writes them.
 * - **Checking** (`checkNotebookNames`) finds notebooks whose names and header disagree, e.g.
 *   after a checkout, pull or merge changed one of them. It never fixes anything on its own:
 *   uploads and Sync Workspace ask first (`resolveNameMismatches`), and a `.yaml` or `.py`
 *   changed on disk outside the extension gets a warning, each offering **Use Header** (write
 *   the names from the header) or **Use Names** (set the header from the names).
 */
import * as vscode from 'vscode';
import type { ItemsCache } from '../items/itemsCache';
import {
  findNotebookContent,
  deleteIfEmptied,
  isNotebookContent,
  NEW_PROPERTIES_FILE,
  type NotebookFiles,
  notebookFiles,
  NOTEBOOKS_DIR,
  PROPERTIES_EXTENSION,
  readText,
  readTextIfExists,
  SOURCE_DIR,
  wasWrittenByExtension,
  writeNotebookPy,
  writeReferenceNames,
} from '../notebooks/files';
import type { NotebookSettings } from '../notebooks/notebookSettings';
import {
  alignHeaderNames,
  compareNames,
  diffNames,
  findByName,
  type HeaderNames,
  headerYamlNames,
  type Lookup,
  nameFinder,
  nameKey,
  namesFromHeader,
  type NamesDiff,
  namesToFind,
  namesToHeader,
  readYamlNames,
  type Refresh,
  type ResolvedItem,
  yamlNames,
} from '../notebooks/referenceNames';
import { runAsCommand } from '../util/commands';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { KeyedLock } from '../util/keyedLock';
import { projectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { parseYamlText } from '../util/yamlFile';
import type { Feature } from './feature';
import { openDocument } from './notebookSync';
import { applyCacheRenames } from './notebookRenames';

const TITLE = 'Apply Notebook Names';
const FIX_TITLE = 'Fix Notebook Names';

export const USE_HEADER = 'Use Header';
export const USE_NAMES = 'Use Names';
export type NamesFix = typeof USE_HEADER | typeof USE_NAMES;

/** What checking and fixing a notebook's names needs. */
export interface NamesServices {
  cache: ItemsCache;
  notebookSettings: NotebookSettings;
  /** The workspace an all-zeros workspace ID stands for: the selected one, the notebooks' own. */
  ownWorkspaceId(): string | undefined;
}

/** A notebook whose `<Name>.yaml` names and `.py` header disagree, and where; or whose `<Name>.yaml` can't be read, so they can't be compared. */
export interface NamesMismatch {
  files: NotebookFiles;
  differences: string[];
  /** The `<Name>.yaml`'s YAML error, naming its line: neither fix can be made until it's fixed. */
  unreadable?: string;
}

/** How long after a change on disk the watcher checks, so a burst (e.g. a checkout) is checked once. */
const WATCH_DELAY_MS = 1000;
/** How long after a save in the editor the watcher ignores the file's change on disk. */
const SAVED_WINDOW_MS = 3000;

export const notebookNames: Feature = {
  name: 'notebookNames',
  activate(context, { items: cache, workspace: selected, notebookSettings }) {
    context.subscriptions.push(
      watchNotebookNames({ cache, notebookSettings, ownWorkspaceId: () => selected.selectedId }),
      // Renames a refresh saw update the names (waited for by the refresh, so the checks after it see them).
      cache.onDidRename(async (renamed) => {
        const root = projectRoot();
        if (root) {
          await applyCacheRenames(root, renamed);
        }
      }),
    );
  },
};

/** What a file system watcher reports (`vscode.FileSystemWatcher`). */
export type FileEvents = Pick<vscode.FileSystemWatcher, 'onDidChange' | 'onDidCreate' | 'onDidDelete' | 'dispose'>;

/** What `watchNotebookNames` takes from VS Code and the rest of the extension; tests pass their own. */
export interface NamesWatchOptions {
  /** The project folder; defaults to `projectRoot`. */
  root?: () => vscode.Uri | undefined;
  /** Shows a message; defaults to `notify`. */
  notify?: typeof notify;
  /** Reports why a save's names weren't applied; defaults to `reportError`. */
  report?: (title: string, err: unknown) => Promise<void>;
  /** Watches the files a pattern matches on disk; defaults to `vscode.workspace.createFileSystemWatcher`. */
  watch?: (pattern: vscode.RelativePattern) => FileEvents;
  /** How long after a change on disk the watcher checks; defaults to 1s. */
  watchDelayMs?: number;
}

/** `watchNotebookNames`' handlers, to dispose of. */
export interface NamesWatcher extends vscode.Disposable {
  /** Resolves once every save and change on disk seen so far has been handled (for tests). */
  settled(): Promise<void>;
}

/**
 * Applies the names a save of a notebook's `<Name>.yaml` in the editor changed to its header,
 * and warns about notebooks whose `.yaml` or `.py` changed on disk outside the extension so
 * that their names and header disagree (see the top of this file).
 */
export function watchNotebookNames(services: NamesServices, options: NamesWatchOptions = {}): NamesWatcher {
  const { cache } = services;
  const root = options.root ?? projectRoot;
  const show = options.notify ?? notify;
  const report = options.report ?? reportError;
  /** Each `<Name>.yaml` being saved: its text on disk just before the save. */
  const before = new Map<string, Promise<string | undefined>>();
  /** Files saved in the editor, and when: their change on disk is the save handlers' to handle. */
  const saved = new Map<string, number>();
  const lock = new KeyedLock();
  /** Work started and not yet finished (`settled`). */
  const inFlight = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    inFlight.add(work);
    const done = () => inFlight.delete(work);
    work.then(done, done);
  };

  const disposables = [
    vscode.workspace.onWillSaveTextDocument((event) => {
      if (!notebookOfFile(root(), event.document.uri, [PROPERTIES_EXTENSION])) {
        return;
      }
      const read = readTextIfExists(event.document.uri).catch(() => undefined);
      before.set(event.document.uri.toString(), read);
      event.waitUntil(read.then(() => []));
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (notebookOfFile(root(), document.uri, ['.py', PROPERTIES_EXTENSION])) {
        saved.set(document.uri.toString(), Date.now());
      }
      const files = notebookOfFile(root(), document.uri, [PROPERTIES_EXTENSION]);
      const key = document.uri.toString();
      const previous = before.get(key);
      before.delete(key);
      if (!files || !previous) {
        return;
      }
      const text = document.getText();
      track(
        lock.run(key, async () => {
          const old = await previous;
          const diff = changedNames(files, old, text, show);
          if (diff) {
            await runAsCommand(TITLE, async () => {
              try {
                await applySaved(files, old, diff);
              } catch (err) {
                await report(TITLE, err);
              }
            });
          }
          // After the names it changed are applied: a file that sets nothing now is deleted (or asked about).
          await deleteIfEmptied(files.root, files.properties, NEW_PROPERTIES_FILE).catch((err: unknown) =>
            getLogger().warn(`${files.name}.yaml not deleted: ${err instanceof Error ? err.message : String(err)}`),
          );
        }),
      );
    }),
    watchNames(services, {
      root,
      show,
      track,
      watch: options.watch ?? ((pattern) => vscode.workspace.createFileSystemWatcher(pattern)),
      delayMs: options.watchDelayMs ?? WATCH_DELAY_MS,
      savedInEditor: (uri) => {
        const at = saved.get(uri.toString());
        return at !== undefined && Date.now() - at < SAVED_WINDOW_MS;
      },
    }),
  ];

  /** Applies the names a save changed (`diff`) to the notebook's header; `old` is the `.yaml` before the save. */
  async function applySaved(files: NotebookFiles, old: string | undefined, diff: NamesDiff): Promise<void> {
    const file = `${files.name}.yaml`;
    const py = await readNotebookPy(files, `The names in ${file} weren't applied`);
    const oldNames = yamlNames(old === undefined ? undefined : safeParse(files.properties, old));
    const aligned = alignHeaderNames(await namesFromHeader(py, cache, services.ownWorkspaceId()), oldNames, nameFinder(await cache.workspaces()));
    const changes = await applyNames(files, py, diff, aligned, services, { failure: `The names in ${file} weren't applied`, retry: `save ${file} again` });
    if (!changes.length) {
      getLogger().info(`Notebook "${files.name}": the names saved in ${file} are what its header already has`);
      return;
    }
    show('info', `Notebook "${files.name}" from ${file}: ${changes.join('; ')}. Upload it to apply it in Fabric.`);
  }

  return {
    dispose: () => disposables.forEach((d) => d.dispose()),
    settled: async () => {
      while (inFlight.size) {
        await Promise.allSettled([...inFlight]);
      }
    },
  };
}

// ---------------------------------------------------------------------------------------
// Checking

/**
 * Whether a notebook's `<Name>.yaml` names say what its `.py` header does (`compareNames`):
 * the mismatch, or `undefined` if they agree, or if there is nothing to compare (a notebook
 * kept for source control only, or no `.py`). A `.yaml` with a YAML error is a mismatch with
 * `unreadable` set, so it is reported, not passed over. Names not in the cache are looked for again once, after a quiet
 * refresh of their workspace.
 */
export async function checkNotebookNames(files: NotebookFiles, services: NamesServices): Promise<NamesMismatch | undefined> {
  if ((await findNotebookContent(files))?.extension !== 'py') {
    return undefined;
  }
  const py = await readTextIfExists(files.py);
  if (py === undefined || !isNotebookContent('py', py)) {
    return undefined;
  }
  const text = await readTextIfExists(files.properties);
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : parseYamlText(files.properties, text).document.toJS();
  } catch (err) {
    return { files, differences: [], unreadable: err instanceof Error ? err.message : String(err) };
  }
  const { names, problems } = readYamlNames(parsed);
  const header: HeaderNames = await namesFromHeader(py, services.cache, services.ownWorkspaceId());
  const compare = async () => compareNames(header, names, nameFinder(await services.cache.workspaces()));
  let result = await compare();
  if (result.refresh.length) {
    await refreshQuietly(services.cache, result.refresh);
    result = await compare();
  }
  const differences = [...problems.map((p) => `In ${files.name}.yaml, ${p}`), ...result.differences];
  return differences.length ? { files, differences } : undefined;
}

/** `checkNotebookNames` for each notebook, one at a time (a refresh for one helps the next). A notebook that can't be checked is logged and left out. */
export async function checkAllNotebookNames(notebooks: readonly NotebookFiles[], services: NamesServices): Promise<NamesMismatch[]> {
  const mismatches: NamesMismatch[] = [];
  for (const files of notebooks) {
    try {
      const mismatch = await checkNotebookNames(files, services);
      if (mismatch) {
        mismatches.push(mismatch);
      }
    } catch (err) {
      getLogger().warn(`Notebook "${files.name}": lakehouse and environment names not checked: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return mismatches;
}

/**
 * Checks `notebooks` before an upload or a sync (`'sync'`: one making the workspace match
 * `src/`), or after a sync made `src/` match the workspace (`'synced'`), and, if any names
 * don't match their header, asks (modal) whether to use the header, use the names, or leave
 * them, and does it. Returns whether to go on: `false` if the question was dismissed, or a fix
 * failed and going on was declined (after a sync, there is nothing left to go on with).
 */
export async function resolveNameMismatches(notebooks: readonly NotebookFiles[], services: NamesServices, when: 'upload' | 'sync' | 'synced'): Promise<boolean> {
  const checked = await withProgress('Checking lakehouse and environment names…', () => checkAllNotebookNames(notebooks, services));
  const unreadable = checked.filter((m) => m.unreadable);
  // An upload reports them itself: reading the description stops it (Upload All skips the notebook, saying why).
  if (unreadable.length && when !== 'upload') {
    warnUnreadable(unreadable);
  }
  const mismatches = checked.filter((m) => !m.unreadable);
  if (!mismatches.length) {
    return true;
  }
  logMismatches(mismatches);
  const leave = when === 'upload' ? 'Upload As Is' : 'Leave';
  const explain = {
    upload: `${USE_HEADER} writes the names from the .py header, which is what is uploaded. ${USE_NAMES} sets the .py header (and .ipynb) from the names, then uploads that. ${leave} changes neither: the header is uploaded.`,
    sync: `${USE_HEADER} writes the names from the .py header. ${USE_NAMES} sets the .py header (and .ipynb) from the names. ${leave} changes neither. The sync then compares the files as they are.`,
    synced: `${USE_HEADER} writes the names from the .py header, as the sync's downloads do. ${USE_NAMES} sets the .py header (and .ipynb) from the names, so the notebook then differs from the workspace's. ${leave} changes neither.`,
  }[when];
  const choice = await ask('warning', mismatchTitle(mismatches), { modal: true, detail: [mismatchDetail(mismatches), explain].join('\n\n') }, USE_HEADER, USE_NAMES, leave);
  if (!choice) {
    return false;
  }
  if (choice !== USE_HEADER && choice !== USE_NAMES) {
    return true;
  }
  const { failed } = await withProgress('Fixing lakehouse and environment names…', () => fixNames(mismatches, choice, services));
  if (!failed.length) {
    return true;
  }
  if (when === 'synced') {
    notify('warning', `${choice} didn't work for ${failed.map((f) => `"${f.name}"`).join(', ')}: ${failed.map((f) => f.reason).join(' ')}`, [], undefined, { logged: true });
    return true;
  }
  const go = when === 'upload' ? 'Upload As Is' : 'Continue';
  const answer = await ask(
    'warning',
    `${choice} didn't work for ${failed.length === 1 ? `notebook "${failed[0].name}"` : `${failed.length} notebooks`}. ${when === 'upload' ? 'Upload anyway?' : 'Sync anyway?'}`,
    { modal: true, detail: failed.map((f) => f.reason).join('\n\n') },
    go,
  );
  return answer === go;
}

/** Applies `fix` to each mismatched notebook, one at a time; one failure doesn't stop the rest. */
export async function fixNames(
  mismatches: readonly NamesMismatch[],
  fix: NamesFix,
  services: NamesServices,
): Promise<{ fixed: string[]; failed: { name: string; reason: string }[] }> {
  const fixed: string[] = [];
  const failed: { name: string; reason: string }[] = [];
  const log = getLogger();
  for (const { files } of mismatches) {
    try {
      if (fix === USE_HEADER) {
        await useHeaderNames(files, services);
        log.info(`Notebook "${files.name}": wrote the names in ${files.name}.yaml from its .py header`);
      } else {
        const changes = await useYamlNames(files, services);
        log.info(`Notebook "${files.name}" from ${files.name}.yaml: ${changes.length ? changes.join('; ') : 'nothing to change'}`);
      }
      fixed.push(files.name);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log.warn(reason);
      failed.push({ name: files.name, reason });
    }
  }
  return { fixed, failed };
}

/** Writes a notebook's `<Name>.yaml` names from its `.py` header. */
export async function useHeaderNames(files: NotebookFiles, services: NamesServices): Promise<void> {
  const file = `${files.name}.yaml`;
  checkSaved([files.properties], `The names in ${file} weren't written`, 'try again');
  const py = await readNotebookPy(files, `The names in ${file} weren't written`);
  await writeReferenceNames(files, py, services.cache, services.ownWorkspaceId());
}

/**
 * Sets a notebook's `.py` header (and `.ipynb`) from its `<Name>.yaml` names, as the whole
 * state: what the names add, change or leave out is applied, as saving the file would apply
 * it. An attachment the cache can't name, kept by a name the cache can't find either, stays.
 * Returns what changed.
 */
export async function useYamlNames(files: NotebookFiles, services: NamesServices): Promise<string[]> {
  const file = `${files.name}.yaml`;
  const failure = `The names in ${file} weren't applied`;
  checkSaved([files.properties], failure, 'try again');
  const py = await readNotebookPy(files, failure);
  const text = await readTextIfExists(files.properties);
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : parseYamlText(files.properties, text).document.toJS();
  } catch (err) {
    throw new ActionNeededError(`${failure}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const { names, problems } = readYamlNames(parsed);
  if (problems.length) {
    throw new ActionNeededError(`${failure}, so notebook "${files.name}" is unchanged: ${problems.join('; ')}.`);
  }
  const header = await namesFromHeader(py, services.cache, services.ownWorkspaceId());
  const aligned = alignHeaderNames(header, names, nameFinder(await services.cache.workspaces()));
  const diff = diffNames(headerYamlNames(aligned), names);
  return diff ? applyNames(files, py, diff, aligned, services, { failure, retry: 'try again' }) : [];
}

function mismatchTitle(mismatches: readonly NamesMismatch[]): string {
  return mismatches.length === 1
    ? `The lakehouse and environment names in ${mismatches[0].files.name}.yaml don't match notebook "${mismatches[0].files.name}"'s .py header.`
    : `The lakehouse and environment names in ${mismatches.length} notebooks' <Name>.yaml don't match their .py header.`;
}

/** Each mismatch on a line, the first few only. */
function mismatchDetail(mismatches: readonly NamesMismatch[], max = 8): string {
  const lines = mismatches.slice(0, max).map((m) => `${m.files.name}: ${m.differences.join('; ')}.`);
  if (mismatches.length > max) {
    lines.push(`…and ${mismatches.length - max} more (see the log).`);
  }
  return lines.join('\n');
}

/** Warns that these notebooks' `<Name>.yaml` can't be read, so their names weren't checked, with the file a click away. */
function warnUnreadable(unreadable: readonly NamesMismatch[], show = notify): void {
  const message =
    unreadable.length === 1
      ? `The lakehouse and environment names of notebook "${unreadable[0].files.name}" weren't checked against its .py header: ${unreadable[0].unreadable}`
      : `The lakehouse and environment names of ${unreadable.length} notebooks weren't checked against their .py header, as their <Name>.yaml can't be read: ${unreadable.map((m) => m.unreadable).join(' ')}`;
  const open = unreadable.length === 1 ? [`Open ${unreadable[0].files.name}.yaml`] : [];
  show('warning', message, open, () => vscode.window.showTextDocument(unreadable[0].files.properties));
}

function logMismatches(mismatches: readonly NamesMismatch[]): void {
  const log = getLogger();
  for (const { files, differences } of mismatches) {
    log.warn(`Notebook "${files.name}": the names in ${files.name}.yaml don't match its .py header: ${differences.join('; ')}`);
  }
}

// ---------------------------------------------------------------------------------------
// Watching

/**
 * Watches each notebook's `<Name>.yaml` and `.py` for changes on disk made outside the
 * extension (checkout, pull, merge, another tool): the extension's own writes and saves in
 * the editor (`savedInEditor`) are left out. A short while after the last change, it checks
 * the notebooks changed and warns once about those whose names and header disagree, offering
 * to fix them. The same disagreement isn't warned about twice in a session.
 */
function watchNames(
  services: NamesServices,
  {
    root: projectFolder,
    show,
    track,
    watch: createWatcher,
    delayMs,
    savedInEditor,
  }: {
    root: () => vscode.Uri | undefined;
    show: typeof notify;
    /** Notes work started, for `NamesWatcher.settled`. */
    track: (work: Promise<unknown>) => void;
    watch: (pattern: vscode.RelativePattern) => FileEvents;
    delayMs: number;
    savedInEditor: (uri: vscode.Uri) => boolean;
  },
): vscode.Disposable {
  const pending = new Map<string, vscode.Uri[]>();
  /** What each notebook was last warned about. */
  const warned = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the work `track`ed while a check is waiting for its timer. */
  let waited: (() => void) | undefined;
  let running = Promise.resolve();
  let watcher: vscode.Disposable | undefined;

  const onChange = (uri: vscode.Uri) => {
    const files = notebookOfFile(projectFolder(), uri, ['.py', PROPERTIES_EXTENSION]);
    if (!files || wasWrittenByExtension(uri) || savedInEditor(uri)) {
      return;
    }
    pending.set(files.name, [...(pending.get(files.name) ?? []), uri]);
    clearTimeout(timer);
    if (!waited) {
      track(new Promise<void>((resolve) => (waited = resolve)));
    }
    timer = setTimeout(() => {
      const done = waited;
      waited = undefined;
      running = running.then(check).catch((err: unknown) => {
        getLogger().warn(`Notebook names not checked after a change on disk: ${err instanceof Error ? err.message : String(err)}`);
      });
      track(running);
      done?.();
    }, delayMs);
  };

  const check = async () => {
    const root = projectFolder();
    // Checked again: the watcher can report a save before VS Code's save event arrives.
    const names = [...pending].filter(([, uris]) => uris.some((uri) => !savedInEditor(uri) && !wasWrittenByExtension(uri))).map(([name]) => name);
    pending.clear();
    if (!root || !names.length) {
      return;
    }
    const mismatches: NamesMismatch[] = [];
    for (const name of names) {
      const key = name.toLowerCase();
      const [mismatch] = await checkAllNotebookNames([notebookFiles(root, name)], services);
      const signature = mismatch && (mismatch.unreadable ?? mismatch.differences.join('\n'));
      if (!signature) {
        warned.delete(key);
      } else if (warned.get(key) !== signature) {
        warned.set(key, signature);
        mismatches.push(mismatch!);
      }
    }
    const unreadable = mismatches.filter((m) => m.unreadable);
    if (unreadable.length) {
      warnUnreadable(unreadable, show);
    }
    const fixable = mismatches.filter((m) => !m.unreadable);
    if (fixable.length) {
      warnChanged(fixable);
    }
  };

  const warnChanged = (mismatches: NamesMismatch[]) => {
    logMismatches(mismatches);
    const message =
      mismatches.length === 1
        ? `Notebook "${mismatches[0].files.name}" changed on disk: the names in ${mismatches[0].files.name}.yaml don't match its .py header: ${mismatches[0].differences.join('; ')}.`
        : `${mismatches.length} notebooks changed on disk: the names in their <Name>.yaml don't match their .py header: ${mismatches.map((m) => m.files.name).join(', ')} (see the log).`;
    const buttons = mismatches.length === 1 ? [USE_HEADER, USE_NAMES] : [USE_HEADER, USE_NAMES, 'Show Log'];
    show('warning', message, buttons, async (choice) => {
      if (choice === 'Show Log') {
        getLogger().show();
        return;
      }
      await runAsCommand(FIX_TITLE, async () => {
        const { fixed, failed } = await fixNames(mismatches, choice as NamesFix, services);
        fixed.forEach((name) => warned.delete(name.toLowerCase()));
        if (failed.length) {
          show('warning', `${choice} didn't work for ${failed.map((f) => `"${f.name}"`).join(', ')}: ${failed.map((f) => f.reason).join(' ')}`, [], undefined, { logged: true });
        } else {
          show('info', `${choice}: ${fixed.map((n) => `"${n}"`).join(', ')} ${fixed.length === 1 ? 'is' : 'are'} in step. Upload to apply any header change in Fabric.`);
        }
      });
    });
  };

  const watch = () => {
    watcher?.dispose();
    watcher = undefined;
    const root = projectFolder();
    if (!root) {
      return;
    }
    const fsWatcher = createWatcher(new vscode.RelativePattern(root, `${SOURCE_DIR}/${NOTEBOOKS_DIR}/*/*.{py,yaml}`));
    const subscriptions = [
      fsWatcher.onDidChange(onChange),
      fsWatcher.onDidCreate(onChange),
      // A deleted .yaml no longer names what the header has; a deleted .py has no header to check.
      fsWatcher.onDidDelete((uri) => uri.path.endsWith(PROPERTIES_EXTENSION) && onChange(uri)),
    ];
    watcher = { dispose: () => [...subscriptions, fsWatcher].forEach((d) => d.dispose()) };
  };
  watch();
  const folders = vscode.workspace.onDidChangeWorkspaceFolders(watch);
  return {
    dispose: () => {
      clearTimeout(timer);
      waited?.();
      folders.dispose();
      watcher?.dispose();
    },
  };
}

// ---------------------------------------------------------------------------------------
// Shared

/**
 * Applies `diff` to the notebook's header (`namesToHeader`), with `aligned` naming its current
 * attachments, and writes the `.py` (and `.ipynb`), then the names back from it. Throws,
 * changing nothing, if a name isn't found, or the notebook's files have unsaved changes or
 * changed meanwhile. Returns what changed (none: the header already says it).
 */
async function applyNames(
  files: NotebookFiles,
  py: string,
  diff: NamesDiff,
  aligned: HeaderNames,
  services: NamesServices,
  { failure, retry }: { failure: string; retry: string },
): Promise<string[]> {
  const { resolved, problems } = await findNames(services.cache, namesToFind(diff));
  if (problems.length) {
    throw new ActionNeededError(`${failure}, so notebook "${files.name}" is unchanged: ${problems.join('; ')}.`);
  }
  const result = namesToHeader(py, diff, aligned, resolved);
  if (result.py === py) {
    return [];
  }
  checkSaved([files.py, files.ipynb], failure, retry);
  if ((await readText(files.py)) !== py) {
    throw new ActionNeededError(`${failure}: ${files.name}.py changed meanwhile. ${capitalize(retry)}.`);
  }
  await services.notebookSettings.createFile();
  await writeNotebookPy(files, result.py);
  // Written back from the header: e.g. a workspace written as its label.
  await writeReferenceNames(files, result.py, services.cache, services.ownWorkspaceId());
  return result.changes;
}

/** A notebook's `.py`, checked to be one the extension changes. */
async function readNotebookPy(files: NotebookFiles, failure: string): Promise<string> {
  const content = await findNotebookContent(files);
  if (content && content.extension !== 'py') {
    throw new ActionNeededError(`${failure}: notebook "${files.name}" is kept for source control only, so the extension doesn't change its file.`);
  }
  if (!content) {
    throw new ActionNeededError(`${failure}: notebook "${files.name}" has no ${files.name}.py.`);
  }
  const py = await readText(files.py);
  if (!isNotebookContent('py', py)) {
    throw new ActionNeededError(`${failure}: ${files.name}.py isn't a Fabric notebook.`);
  }
  return py;
}

/** The notebook `uri` is a file of: `src/Notebooks/<Name>/<Name><extension>` in `root`, for one of `extensions`. */
function notebookOfFile(root: vscode.Uri | undefined, uri: vscode.Uri, extensions: readonly string[]): NotebookFiles | undefined {
  if (!root || uri.scheme !== root.scheme || uri.authority !== root.authority) {
    return undefined;
  }
  const prefix = `${vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR).path}/`;
  if (!uri.path.startsWith(prefix)) {
    return undefined;
  }
  const [name, file, ...rest] = uri.path.slice(prefix.length).split('/');
  return name && !rest.length && extensions.some((e) => file === `${name}${e}`) ? notebookFiles(root, name) : undefined;
}

/**
 * What a save changed in the names, or `undefined` if nothing. A file saved with a YAML error,
 * or with names that aren't `{ name, workspace }`, is a warning: nothing is applied.
 */
function changedNames(files: NotebookFiles, old: string | undefined, saved: string, show: typeof notify): NamesDiff | undefined {
  let parsed: unknown;
  try {
    parsed = parseYamlText(files.properties, saved).document.toJS();
  } catch (err) {
    show('warning', `The names in ${files.name}.yaml weren't applied, so notebook "${files.name}" is unchanged: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
  const { names, problems } = readYamlNames(parsed);
  const oldParsed = old === undefined ? undefined : safeParse(files.properties, old);
  const diff = diffNames(yamlNames(oldParsed), names);
  // Warned about if the save changed the names, or the entries that aren't names (e.g. one just
  // written as a plain name, which would otherwise change nothing, silently); not on every save
  // of a file that already had them.
  if (problems.length && (diff || problems.join('\n') !== readYamlNames(oldParsed).problems.join('\n'))) {
    show('warning', `The names in ${files.name}.yaml weren't applied, so notebook "${files.name}" is unchanged: ${problems.join('; ')}.`);
    return undefined;
  }
  return diff;
}

/** A YAML file's content, or `undefined` if it isn't valid YAML (logged). */
function safeParse(uri: vscode.Uri, text: string): unknown {
  try {
    return parseYamlText(uri, text).document.toJS() as unknown;
  } catch (err) {
    getLogger().debug(`Names in ${uri.path.split('/').pop()} not read: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** Throws if any of `uris` has unsaved changes in an editor (writing it would overwrite them, or the disk isn't what's shown). */
function checkSaved(uris: readonly vscode.Uri[], failure: string, retry: string): void {
  const dirty = uris.find((uri) => openDocument(uri)?.isDirty);
  if (dirty) {
    throw new ActionNeededError(`${failure}: ${vscode.workspace.asRelativePath(dirty)} has unsaved changes. Save or revert it, then ${retry}.`);
  }
}

/** Refreshes the items cache quietly where names weren't found: those workspaces, or every one. */
async function refreshQuietly(cache: ItemsCache, refresh: Iterable<Refresh>): Promise<void> {
  const wanted = new Set(refresh);
  const quietly = (p: Promise<unknown>) =>
    p.catch((err: unknown) => getLogger().debug(`Items cache: not refreshed for names: ${err instanceof Error ? err.message : String(err)}`));
  await (wanted.has('all') ? quietly(cache.refresh()) : Promise.all([...wanted].map((id) => quietly(cache.refreshWorkspace(id)))));
}

/**
 * Finds names in the items cache. Names not found are looked for again once, after refreshing
 * (silently) the workspace they should be in, or every workspace if theirs isn't cached.
 * `optional` names that can't be found aren't problems.
 */
async function findNames(
  cache: ItemsCache,
  wanted: readonly { ref: Parameters<typeof nameKey>[0]; type: string; optional?: boolean }[],
): Promise<{ resolved: Map<string, ResolvedItem>; problems: string[] }> {
  const lookAll = async () => {
    const workspaces = await cache.workspaces();
    return wanted.map((w) => ({ ...w, found: findByName(workspaces, w.ref, w.type) }));
  };
  let results = await lookAll();
  const refresh = results.flatMap((r) => ('refresh' in r.found && r.found.refresh ? [r.found.refresh] : []));
  if (refresh.length) {
    await refreshQuietly(cache, refresh);
    results = await lookAll();
  }
  const resolved = new Map<string, ResolvedItem>();
  const problems: string[] = [];
  for (const { ref, type, optional, found } of results) {
    if ('item' in found) {
      resolved.set(nameKey(ref, type), found.item);
    } else if (!optional) {
      problems.push((found as Exclude<Lookup, { item: ResolvedItem }>).problem);
    }
  }
  return { resolved, problems };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
