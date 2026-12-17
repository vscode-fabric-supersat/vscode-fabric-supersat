/**
 * Keeps the lakehouse and environment names in a notebook's `<Name>.yaml` and the IDs in its
 * `.py` header in step (see `notebooks/referenceNames.ts`), with what every kind shares
 * (`namesSync.ts`, where the watching is done):
 *
 * - **Saving `<Name>.yaml` in the editor** applies the names that save changed to the header,
 *   compared with the file as it was on disk just before. Their IDs come from the items cache
 *   (a workspace is refreshed once if a name isn't in it, at most once a minute); nothing is
 *   asked. If a name can't be found, or two items or workspaces have it, the header is left as
 *   it is and a warning says why. The `.ipynb` follows the `.py`, and the names are written back
 *   from the header afterwards, as every header change writes them.
 * - **An autosave while the file is being edited** (`util/autosave.ts`) does nothing, and logs
 *   nothing: no lookups, no header change, no warnings. Once the user is done with the file (a
 *   pause, another tab, or a save they meant), it is handled as a save, compared with the file
 *   as it was before the first of those autosaves, so a half-typed name is never looked up and
 *   a failure is a warning then.
 * - **Checking** (`checkNotebookNames`) finds notebooks whose names and header disagree, e.g.
 *   after a checkout, pull or merge changed one of them. It never fixes anything on its own:
 *   uploads and Sync Workspace ask first (`resolveNameMismatches`), and a `.yaml` or `.py`
 *   changed on disk outside the extension gets a warning, each offering **Use Header** (write
 *   the names from the header) or **Use Names** (set the header from the names).
 * - **One at a time per notebook**: applying a save, a check, Use Header and Use Names run in
 *   the notebook's queue (`notebookQueue`, shared with renames from the items cache), so a check
 *   never sees a half-applied change, and one change never makes another fail because a file
 *   "changed meanwhile". They use the items cache only through the queue's `Unit.cache`.
 * - **A change on disk is told apart from the extension's own writes and saves in the editor
 *   by the file's text** (`OwnChanges`), not by how long ago they were: a change straight after
 *   a save is checked, and an own write whose event comes late is still ignored.
 */
import * as vscode from 'vscode';
import type { FileEvents } from '../util/fileWatcher';
import type { ItemsCache } from '../items/itemsCache';
import {
  findNotebookContent,
  isNotebookContent,
  NEW_PROPERTIES_FILE,
  type NotebookFiles,
  notebookFiles,
  NOTEBOOKS_DIR,
  PROPERTIES_EXTENSION,
  readText,
  readTextIfExists,
  SOURCE_DIR,
  writeNotebookPy,
  writeReferenceNames,
} from '../notebooks/files';
import type { ItemSettings } from '../items/itemSettings';
import {
  alignHeaderNames,
  compareNames,
  diffNames,
  type HeaderNames,
  headerYamlNames,
  nameFinder,
  namesFromHeader,
  type NamesDiff,
  namesToFind,
  namesToHeader,
  readYamlNames,
  yamlNames,
} from '../notebooks/referenceNames';
import { ActionNeededError } from '../util/errorFix';
import { projectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { notify } from '../util/notify';
import { parseYamlText } from '../util/yamlFile';
import type { Feature } from './feature';
import {
  capitalize,
  checkAll,
  checkSaved,
  findNames,
  fixMismatches,
  inQueue,
  type Mismatch,
  type NamesKind,
  type NamesWatcher,
  type NamesWatchOptions,
  noteInStep,
  readNamesFile,
  refreshQuietly,
  resolveMismatches,
  safeParse,
  UNNAMED_REASON,
  type UnnamedReferences,
  USE_NAMES,
  watchNames,
} from './namesSync';
import { openDocument } from './notebookSync';
import { notebookQueue } from './notebookQueue';
import { applyCacheRenames } from './notebookRenames';
import { pathBelow } from '../util/uris';

export const USE_HEADER = 'Use Header';
export { USE_NAMES };
export type NamesFix = typeof USE_HEADER | typeof USE_NAMES;
export type { FileEvents, NamesWatcher, NamesWatchOptions };

/** What checking and fixing a notebook's names needs. */
export interface NamesServices {
  cache: ItemsCache;
  itemSettings: ItemSettings;
  /** The workspace an all-zeros workspace ID stands for: the selected one, the notebooks' own. */
  ownWorkspaceId(): string | undefined;
}

/** A notebook whose `<Name>.yaml` names and `.py` header disagree, and where; or whose `<Name>.yaml` can't be read, so they can't be compared. */
export type NamesMismatch = Mismatch<NotebookFiles>;

/** A notebook whose `<Name>.yaml` was written from its `.py` header without a name for some of its attachments (their IDs). */
export type UnnamedAttachments = UnnamedReferences;

/** Notebooks as a kind whose names are kept in step with its content (see `namesSync.ts`). */
const NOTEBOOK_NAMES: NamesKind<NotebookFiles, NamesDiff, NamesServices> = {
  noun: 'notebook',
  nouns: 'notebooks',
  what: 'lakehouse and environment',
  content: '.py header',
  contentShort: 'header',
  useContent: USE_HEADER,
  titles: { apply: 'Apply Notebook Names', fix: 'Fix Notebook Names' },
  queue: notebookQueue,
  template: NEW_PROPERTIES_FILE,
  filesOf: (root, uri, watched) => notebookOfFile(root, uri, watched ? ['.py', PROPERTIES_EXTENSION] : [PROPERTIES_EXTENSION]),
  filesNamed: (root, name) => notebookFiles(root, name),
  watchGlob: `${SOURCE_DIR}/${NOTEBOOKS_DIR}/*/*.{py,yaml}`,
  changed: changedNames,
  applySave: applySaved,
  check: (files, services) => checkNotebookNames(files, services),
  useContentNames: (files, services) => useHeaderNames(files, services),
  useYamlNames: (files, services) => useYamlNames(files, services),
  explain: {
    upload: `${USE_HEADER} writes the names from the .py header, which is what is uploaded. ${USE_NAMES} sets the .py header (and .ipynb) from the names, then uploads that. Upload As Is changes neither: the header is uploaded.`,
    sync: `${USE_HEADER} writes the names from the .py header. ${USE_NAMES} sets the .py header (and .ipynb) from the names. Leave changes neither. The sync then compares the files as they are.`,
    synced: `${USE_HEADER} writes the names from the .py header, as the sync's downloads do. ${USE_NAMES} sets the .py header (and .ipynb) from the names, so the notebook then differs from the workspace's. Leave changes neither.`,
  },
  unnamedMessage,
};

export const notebookNames: Feature = {
  name: 'notebookNames',
  activate(context, { items: cache, workspace: selected, itemSettings }) {
    context.subscriptions.push(
      watchNotebookNames({ cache, itemSettings, ownWorkspaceId: () => selected.selectedId }),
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

/**
 * Applies the names a save of a notebook's `<Name>.yaml` in the editor changed to its header,
 * and warns about notebooks whose `.yaml` or `.py` changed on disk outside the extension so
 * that their names and header disagree (see the top of this file).
 */
export function watchNotebookNames(services: NamesServices, options: NamesWatchOptions = {}): NamesWatcher {
  return watchNames(NOTEBOOK_NAMES, services, options);
}

/** Applies the names a save changed (`diff`) to the notebook's header; `old` is the `.yaml` before the save. */
async function applySaved(files: NotebookFiles, old: string | undefined, diff: NamesDiff, unitServices: NamesServices, show: typeof notify): Promise<void> {
  const file = `${files.name}.yaml`;
  const { cache } = unitServices;
  const py = await readNotebookPy(files, `The names in ${file} weren't applied`);
  const oldNames = yamlNames(old === undefined ? undefined : safeParse(files.properties, old));
  const aligned = alignHeaderNames(await namesFromHeader(py, cache, unitServices.ownWorkspaceId()), oldNames, nameFinder(await cache.workspaces()));
  const { changes, source } = await applyNames(files, py, diff, aligned, unitServices, { failure: `The names in ${file} weren't applied`, retry: `save ${file} again` });
  if (!changes.length) {
    getLogger().info(`Notebook "${files.name}": the names saved in ${file} are what its header already has`);
    return;
  }
  show('info', `Notebook "${files.name}" from ${file}: ${changes.join('; ')}. ${source} Upload it to apply it in Fabric.`);
}

// ---------------------------------------------------------------------------------------
// Checking

/**
 * Whether a notebook's `<Name>.yaml` names say what its `.py` header does (`compareNames`):
 * the mismatch, or `undefined` if they agree, or if there is nothing to compare (a notebook
 * kept for source control only, or no `.py`). A `.yaml` with a YAML error is a mismatch with
 * `unreadable` set, so it is reported, not passed over. Names not in the cache are looked for
 * again once, after a quiet refresh of their workspace. Runs in the notebook's queue, so it
 * sees no change half-applied.
 */
export function checkNotebookNames(files: NotebookFiles, services: NamesServices): Promise<NamesMismatch | undefined> {
  return inQueue(notebookQueue, files.name, `the check of ${files.name}.yaml against its header`, services, async (unitServices) => {
    const mismatch = await checkNames(files, unitServices);
    if (!mismatch) {
      noteInStep('notebook', files.name);
    }
    return mismatch;
  });
}

async function checkNames(files: NotebookFiles, services: NamesServices): Promise<NamesMismatch | undefined> {
  if ((await findNotebookContent(files))?.extension !== 'py') {
    return undefined;
  }
  const py = await readTextIfExists(files.py);
  if (py === undefined || !isNotebookContent('py', py)) {
    return undefined;
  }
  const read = await readNamesFile(files);
  if ('mismatch' in read) {
    return read.mismatch;
  }
  const { names, problems } = readYamlNames(read.parsed);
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
export function checkAllNotebookNames(notebooks: readonly NotebookFiles[], services: NamesServices): Promise<NamesMismatch[]> {
  return checkAll(NOTEBOOK_NAMES, notebooks, services);
}

/**
 * Checks `notebooks` before an upload or a sync (`'sync'`: one making the workspace match
 * `src/`), or after a sync made `src/` match the workspace (`'synced'`), and, if any names
 * don't match their header, asks (modal) whether to use the header, use the names, or leave
 * them, and does it (see `resolveMismatches`). Returns whether to go on.
 */
export function resolveNameMismatches(notebooks: readonly NotebookFiles[], services: NamesServices, when: 'upload' | 'sync' | 'synced'): Promise<boolean> {
  return resolveMismatches(NOTEBOOK_NAMES, notebooks, services, when);
}

/**
 * Applies `fix` to each mismatched notebook, one at a time; one failure doesn't stop the rest.
 * `unnamed` are the notebooks fixed by `USE_HEADER` whose header has attachments the items
 * cache can't name: left out of the `.yaml`, so the files still don't say the same.
 */
export function fixNames(
  mismatches: readonly NamesMismatch[],
  fix: NamesFix,
  services: NamesServices,
): Promise<{ fixed: string[]; failed: { name: string; reason: string }[]; unnamed: UnnamedAttachments[] }> {
  return fixMismatches(NOTEBOOK_NAMES, mismatches, fix, services);
}

/**
 * Writes a notebook's `<Name>.yaml` names from its `.py` header. Returns the IDs of the
 * attachments the items cache can't name (and the file had no name to keep for): the header
 * keeps them, the `.yaml` leaves them out.
 */
export function useHeaderNames(files: NotebookFiles, services: NamesServices): Promise<string[]> {
  return inQueue(notebookQueue, files.name, `${USE_HEADER} for ${files.name}`, services, async (unitServices) => {
    const file = `${files.name}.yaml`;
    checkSaved([files.properties], `The names in ${file} weren't written`, 'try again');
    const py = await readNotebookPy(files, `The names in ${file} weren't written`);
    return (await writeReferenceNames(files, py, unitServices.cache, unitServices.ownWorkspaceId())).unnamed;
  });
}

/** Says which notebooks' `.py` header still has attachments their `<Name>.yaml` doesn't name, and what to do. */
function unnamedMessage(unnamed: readonly UnnamedAttachments[]): string {
  const which = unnamed.map((u) => `"${u.name}" (${u.ids.join(', ')})`).join(', ');
  return (
    `${USE_HEADER}: the .py header of ${unnamed.length === 1 ? 'notebook' : 'notebooks'} ${which} has ` +
    `${unnamed.length === 1 && unnamed[0].ids.length === 1 ? 'an attachment' : 'attachments'} with no name in the .yaml: ${UNNAMED_REASON}. ` +
    'Run Refresh Items Cache to name it, or remove it with Remove Notebook Default Lakehouse, Other Lakehouse or Environment.'
  );
}

/**
 * Sets a notebook's `.py` header (and `.ipynb`) from its `<Name>.yaml` names, as the whole
 * state: what the names add, change or leave out is applied, as saving the file would apply
 * it. An attachment the cache can't name, kept by a name the cache can't find either, stays.
 * Returns what changed.
 */
export function useYamlNames(files: NotebookFiles, services: NamesServices): Promise<string[]> {
  return inQueue(notebookQueue, files.name, `${USE_NAMES} for ${files.name}`, services, (unitServices) => applyYamlNames(files, unitServices));
}

async function applyYamlNames(files: NotebookFiles, services: NamesServices): Promise<string[]> {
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
  return diff ? (await applyNames(files, py, diff, aligned, services, { failure, retry: 'try again' })).changes : [];
}

// ---------------------------------------------------------------------------------------
// Shared

/**
 * Applies `diff` to the notebook's header (`namesToHeader`), with `aligned` naming its current
 * attachments, and writes the `.py` (and `.ipynb`), then the names back from it (unless the
 * `.yaml` has unsaved changes). Throws, changing nothing, if a name isn't found (after
 * listing its workspace again), or the notebook's files have unsaved changes or changed
 * meanwhile. Returns what changed (none: the header already says it), and where the IDs came
 * from (`findNames`' `source`).
 */
async function applyNames(
  files: NotebookFiles,
  py: string,
  diff: NamesDiff,
  aligned: HeaderNames,
  services: NamesServices,
  { failure, retry }: { failure: string; retry: string },
): Promise<{ changes: string[]; source: string }> {
  const { resolved, problems, source } = await findNames(services.cache, namesToFind(diff));
  if (problems.length) {
    throw new ActionNeededError(`${failure}, so notebook "${files.name}" is unchanged: ${problems.join('; ')}. ${source}`);
  }
  const result = namesToHeader(py, diff, aligned, resolved);
  if (result.py === py) {
    return { changes: [], source };
  }
  checkSaved([files.py, files.ipynb], failure, retry);
  if ((await readText(files.py)) !== py) {
    throw new ActionNeededError(`${failure}: ${files.name}.py changed meanwhile. ${capitalize(retry)}.`);
  }
  await services.itemSettings.createFile();
  await writeNotebookPy(files, result.py);
  // Written back from the header: e.g. a workspace written as its label. Not over unsaved typing: its own save applies it.
  if (openDocument(files.properties)?.isDirty) {
    getLogger().debug(`Notebook "${files.name}": names not written back to ${files.name}.yaml, which has unsaved changes`);
  } else {
    await writeReferenceNames(files, result.py, services.cache, services.ownWorkspaceId());
  }
  return { changes: result.changes, source };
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
  const below = pathBelow(vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR), uri);
  if (!below) {
    return undefined;
  }
  const [name, file, ...rest] = below.split('/');
  return name && !rest.length && extensions.some((e) => file === `${name}${e}`) ? notebookFiles(root, name) : undefined;
}

/**
 * What a save changed in the names (`diff`: none, nothing). A file saved with a YAML error, or
 * with names that aren't `{ name, workspace }`, is a `problem` to warn about: nothing is applied.
 */
function changedNames(files: NotebookFiles, old: string | undefined, saved: string): { diff?: NamesDiff; problem?: string } {
  let parsed: unknown;
  try {
    parsed = parseYamlText(files.properties, saved).document.toJS();
  } catch (err) {
    return { problem: `The names in ${files.name}.yaml weren't applied, so notebook "${files.name}" is unchanged: ${err instanceof Error ? err.message : String(err)}` };
  }
  const { names, problems } = readYamlNames(parsed);
  const oldParsed = old === undefined ? undefined : safeParse(files.properties, old);
  const diff = diffNames(yamlNames(oldParsed), names);
  // Warned about if the save changed the names, or the entries that aren't names (e.g. one just
  // written as a plain name, which would otherwise change nothing, silently); not on every save
  // of a file that already had them.
  if (problems.length && (diff || problems.join('\n') !== readYamlNames(oldParsed).problems.join('\n'))) {
    return { problem: `The names in ${files.name}.yaml weren't applied, so notebook "${files.name}" is unchanged: ${problems.join('; ')}.` };
  }
  return { diff };
}
