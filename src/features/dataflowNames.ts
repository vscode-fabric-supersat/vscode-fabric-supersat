/**
 * Keeps the lakehouse and warehouse names in a dataflow's `<Name>.yaml` and the IDs in its
 * `mashup.pq` in step (see `dataflows/referenceNames.ts`), as notebooks keep theirs with their
 * `.py` header: the watching, checking and fixing are shared (`namesSync.ts`).
 *
 * - **Saving `<Name>.yaml`** applies the names the save changed to `mashup.pq`: the item's ID and
 *   its workspace's, only that text. A changed entry must be for a query that refers to an item
 *   of its type by ID.
 * - **Downloads, Sync Workspace and the fixes** write the names from `mashup.pq`.
 * - **Uploads and Sync Workspace** check first, offering **Use mashup.pq** or **Use Names**;
 *   a file changed on disk outside the extension gets a warning offering the same.
 * - **Renames the items cache sees** update the entries that named the item; `mashup.pq` has
 *   only IDs, so it doesn't change.
 *
 * And "Use Current Workspace for Dataflow Destinations" (one dataflow, or all): writes the
 * destinations by ID in the dataflow's own workspace by name in the current workspace, as the
 * portal does when "current workspace" is picked (`toCurrentWorkspace`), so they need no
 * pointing at another workspace's items on upload.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import { NEW_DATAFLOW_PROPERTIES_FILE, type DataflowFiles, dataflowFiles, dataflowFilesFor, listLocalDataflows, mashupOf, renameDataflowNames, writeDataflowNames } from '../dataflows/files';
import {
  alignDataflowNames,
  compareDataflowNames,
  type DataflowNameChange,
  dataflowIds,
  dataflowNameFinder,
  dataflowNamesToFind,
  dataflowYamlNames,
  destinationsById,
  diffDataflowNames,
  namesFromMashup,
  namesToMashup,
  readDataflowYamlNames,
  slotYamlNames,
  toCurrentWorkspace,
} from '../dataflows/referenceNames';
import { findItemById, sameId, workspaceLabels } from '../items/cache';
import type { CacheRenamed, ItemsCache } from '../items/itemsCache';
import { noteOwnWrite, readText, readTextIfExists } from '../notebooks/files';
import { NotebookQueue } from '../notebooks/notebookQueue';
import { registerCommand } from '../util/commands';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { projectRoot, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { notify } from '../util/notify';
import { pathBelow } from '../util/uris';
import { parseYamlText } from '../util/yamlFile';
import { SOURCE_DIR } from '../notebooks/files';
import { ITEM_KINDS } from '../items/kinds';
import type { ResolvedWorkspace, WorkspaceService } from '../workspace/service';
import type { Feature } from './feature';
import {
  capitalize,
  type CheckWhen,
  checkSaved,
  findNames,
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

export const USE_MASHUP = 'Use mashup.pq';

/** What checking and fixing a dataflow's names needs. */
export interface DataflowNamesServices {
  cache: ItemsCache;
  /** The workspace a reference with no workspace step is in: the selected one, the dataflows' own. */
  ownWorkspaceId(): string | undefined;
}

/** The extension's queue per dataflow, for everything that reads or changes its names and `mashup.pq` together. */
export const dataflowQueue = new NotebookQueue((line) => getLogger().debug(line));

const DATAFLOWS_DIR = ITEM_KINDS.dataflow.sourceDir;
const MASHUP = 'mashup.pq';

/** Dataflows as a kind whose names are kept in step with its content (see `namesSync.ts`). */
const DATAFLOW_NAMES: NamesKind<DataflowFiles, DataflowNameChange[], DataflowNamesServices> = {
  noun: 'dataflow',
  nouns: 'dataflows',
  what: 'lakehouse and warehouse',
  content: 'mashup.pq',
  contentShort: 'mashup.pq',
  useContent: USE_MASHUP,
  titles: { apply: 'Apply Dataflow Names', fix: 'Fix Dataflow Names' },
  queue: dataflowQueue,
  template: NEW_DATAFLOW_PROPERTIES_FILE,
  filesOf: dataflowOfFile,
  filesNamed: (root, name) => dataflowFiles(root, name),
  watchGlob: `${SOURCE_DIR}/${DATAFLOWS_DIR}/*/{*.yaml,${MASHUP}}`,
  changed: changedNames,
  applySave,
  check: (files, services) => checkDataflowNames(files, services),
  useContentNames: (files, services) =>
    inQueue(dataflowQueue, files.name, `${USE_MASHUP} for ${files.name}`, services, async (unit) => {
      checkSaved([files.properties], `The names in ${files.name}.yaml weren't written`, 'try again');
      const pq = await readMashup(files, `The names in ${files.name}.yaml weren't written`);
      return (await writeDataflowNames(files, pq, unit.cache, unit.ownWorkspaceId())).unnamed;
    }),
  useYamlNames: (files, services) => inQueue(dataflowQueue, files.name, `${USE_NAMES} for ${files.name}`, services, (unit) => applyYamlNames(files, unit)),
  explain: {
    upload: `${USE_MASHUP} writes the names from mashup.pq, which is what is uploaded. ${USE_NAMES} sets mashup.pq's IDs from the names, then uploads that. Upload As Is changes neither: mashup.pq is uploaded.`,
    sync: `${USE_MASHUP} writes the names from mashup.pq. ${USE_NAMES} sets mashup.pq's IDs from the names. Leave changes neither. The sync then compares the files as they are.`,
    synced: `${USE_MASHUP} writes the names from mashup.pq, as the sync's downloads do. ${USE_NAMES} sets mashup.pq's IDs from the names, so the dataflow then differs from the workspace's. Leave changes neither.`,
  },
  unnamedMessage: (unnamed: readonly UnnamedReferences[]) => {
    const which = unnamed.map((u) => `"${u.name}" (${u.ids.join(', ')})`).join(', ');
    return `${USE_MASHUP}: mashup.pq of ${unnamed.length === 1 ? 'dataflow' : 'dataflows'} ${which} refers to items with no name in the .yaml: ${UNNAMED_REASON}. Run Refresh Items Cache to name them.`;
  },
};

export const dataflowNames: Feature = {
  name: 'dataflowNames',
  activate(context, { items: cache, workspace: selected }) {
    const services: DataflowNamesServices = { cache, ownWorkspaceId: () => selected.selectedId };
    context.subscriptions.push(
      watchDataflowNames(services),
      // Renames a refresh saw update the names (waited for by the refresh, so the checks after it see them).
      cache.onDidRename(async (renamed) => {
        const root = projectRoot();
        if (root) {
          await applyDataflowRenames(root, renamed);
        }
      }),
      ...registerCurrentWorkspaceCommands(cache, selected),
    );
  },
};

/** Applies the names saves of dataflows' `<Name>.yaml` changed, and warns about names changed on disk (see `watchNames`). */
export function watchDataflowNames(services: DataflowNamesServices, options: NamesWatchOptions = {}): NamesWatcher {
  return watchNames(DATAFLOW_NAMES, services, options);
}

/** Checks dataflows' names before an upload or a sync, or after a sync, offering to fix them (see `resolveMismatches`): whether to go on. */
export function resolveDataflowNameMismatches(dataflows: readonly DataflowFiles[], services: DataflowNamesServices, when: CheckWhen): Promise<boolean> {
  return resolveMismatches(DATAFLOW_NAMES, dataflows, services, when);
}

/** `<Name>.yaml` (or, `watched`, `mashup.pq`) of a dataflow: `src/Dataflows/<Name>/<file>` in `root`. */
function dataflowOfFile(root: vscode.Uri | undefined, uri: vscode.Uri, watched: boolean): DataflowFiles | undefined {
  if (!root || uri.scheme !== root.scheme || uri.authority !== root.authority) {
    return undefined;
  }
  const below = pathBelow(vscode.Uri.joinPath(root, SOURCE_DIR, DATAFLOWS_DIR), uri);
  const [name, file, ...rest] = below?.split('/') ?? [];
  return name && !rest.length && (file === `${name}.yaml` || (watched && file === MASHUP)) ? dataflowFiles(root, name) : undefined;
}

// ---------------------------------------------------------------------------------------
// Saving, checking, fixing

/**
 * What a save changed in the names. A file saved with a YAML error, or with entries that
 * aren't `{ query, name, workspace }`, is a `problem` to warn about: nothing is applied.
 */
function changedNames(files: DataflowFiles, old: string | undefined, saved: string): { diff?: DataflowNameChange[]; problem?: string } {
  const failure = `The names in ${files.name}.yaml weren't applied, so dataflow "${files.name}" is unchanged`;
  let parsed: unknown;
  try {
    parsed = parseYamlText(files.properties, saved).document.toJS();
  } catch (err) {
    return { problem: `${failure}: ${err instanceof Error ? err.message : String(err)}` };
  }
  const { names, problems } = readDataflowYamlNames(parsed);
  const oldParsed = old === undefined ? undefined : safeParse(files.properties, old);
  const diff = diffDataflowNames(dataflowYamlNames(oldParsed), names);
  if (problems.length && (diff || problems.join('\n') !== readDataflowYamlNames(oldParsed).problems.join('\n'))) {
    return { problem: `${failure}: ${problems.join('; ')}.` };
  }
  return { diff };
}

/** Applies the names a save changed to the dataflow's `mashup.pq`. */
async function applySave(files: DataflowFiles, _old: string | undefined, diff: DataflowNameChange[], services: DataflowNamesServices, show: typeof notify): Promise<void> {
  const file = `${files.name}.yaml`;
  const pq = await readMashup(files, `The names in ${file} weren't applied`);
  const { changes, source } = await applyNames(files, pq, diff, services, { failure: `The names in ${file} weren't applied`, retry: `save ${file} again` });
  if (!changes.length) {
    getLogger().info(`Dataflow "${files.name}": the names saved in ${file} are what its mashup.pq already has`);
    return;
  }
  show('info', `Dataflow "${files.name}" from ${file}: ${changes.join('; ')}. ${source} Upload it to apply it in Fabric.`);
}

/**
 * Whether a dataflow's `<Name>.yaml` names say what its `mashup.pq` does (`compareDataflowNames`),
 * in its queue: the mismatch, or `undefined` if they agree or it has no `mashup.pq`. Names not in
 * the cache are looked for again once, after a quiet refresh.
 */
export function checkDataflowNames(files: DataflowFiles, services: DataflowNamesServices): Promise<Mismatch<DataflowFiles> | undefined> {
  return inQueue(dataflowQueue, files.name, `the check of ${files.name}.yaml against its mashup.pq`, services, async (unit) => {
    const pq = await readTextIfExists(mashupOf(files));
    if (pq === undefined) {
      return undefined;
    }
    const read = await readNamesFile(files);
    if ('mismatch' in read) {
      return read.mismatch;
    }
    const { names, problems } = readDataflowYamlNames(read.parsed);
    const slots = await namesFromMashup(pq, unit.cache, unit.ownWorkspaceId());
    const compare = async () => compareDataflowNames(slots, names, dataflowNameFinder(await unit.cache.workspaces()));
    let result = await compare();
    if (result.refresh.length) {
      await refreshQuietly(unit.cache, result.refresh);
      result = await compare();
    }
    const differences = [...problems.map((p) => `In ${files.name}.yaml, ${p}`), ...result.differences];
    if (!differences.length) {
      noteInStep('dataflow', files.name);
      return undefined;
    }
    return { files, differences };
  });
}

/** Sets a dataflow's `mashup.pq` IDs from its `<Name>.yaml` names, as saving the file would. Returns what changed. */
async function applyYamlNames(files: DataflowFiles, services: DataflowNamesServices): Promise<string[]> {
  const failure = `The names in ${files.name}.yaml weren't applied`;
  checkSaved([files.properties], failure, 'try again');
  const pq = await readMashup(files, failure);
  const read = await readNamesFile(files);
  if ('mismatch' in read) {
    throw new ActionNeededError(`${failure}: ${read.mismatch.unreadable}`);
  }
  const { names, problems } = readDataflowYamlNames(read.parsed);
  if (problems.length) {
    throw new ActionNeededError(`${failure}, so dataflow "${files.name}" is unchanged: ${problems.join('; ')}.`);
  }
  const aligned = alignDataflowNames(await namesFromMashup(pq, services.cache, services.ownWorkspaceId()), names, dataflowNameFinder(await services.cache.workspaces()));
  const diff = diffDataflowNames(slotYamlNames(aligned).names, names);
  return diff ? (await applyNames(files, pq, diff, services, { failure, retry: 'try again' })).changes : [];
}

/**
 * Applies `diff` to `mashup.pq` (`namesToMashup`) and writes it, then the names back from it
 * (unless the `.yaml` has unsaved changes). Throws, changing nothing, if a name isn't found
 * (after listing its workspace again), a change has no reference to apply to, or `mashup.pq`
 * has unsaved changes or changed meanwhile.
 */
async function applyNames(
  files: DataflowFiles,
  pq: string,
  diff: readonly DataflowNameChange[],
  services: DataflowNamesServices,
  { failure, retry }: { failure: string; retry: string },
): Promise<{ changes: string[]; source: string }> {
  const { resolved, problems, source } = await findNames(services.cache, dataflowNamesToFind(diff));
  const result = namesToMashup(pq, diff, resolved);
  const all = [...problems, ...result.problems];
  if (all.length) {
    throw new ActionNeededError(`${failure}, so dataflow "${files.name}" is unchanged: ${all.join('; ')}. ${source}`);
  }
  if (result.pq === pq) {
    return { changes: [], source };
  }
  await writeMashup(files, pq, result.pq, failure, retry);
  await writeNamesBack(files, result.pq, services);
  return { changes: result.changes, source };
}

/** Writes `mashup.pq` as `next`, if it is still `pq` and has no unsaved changes. */
async function writeMashup(files: DataflowFiles, pq: string, next: string, failure: string, retry: string): Promise<void> {
  const uri = mashupOf(files);
  checkSaved([uri], failure, retry);
  if ((await readText(uri)) !== pq) {
    throw new ActionNeededError(`${failure}: ${files.name}/mashup.pq changed meanwhile. ${capitalize(retry)}.`);
  }
  noteOwnWrite(uri, next);
  await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(next));
}

/** Writes the names from `pq` to `<Name>.yaml`, unless it has unsaved changes (its own save applies it). */
async function writeNamesBack(files: DataflowFiles, pq: string, services: DataflowNamesServices): Promise<void> {
  if (openDocument(files.properties)?.isDirty) {
    getLogger().debug(`Dataflow "${files.name}": names not written back to ${files.name}.yaml, which has unsaved changes`);
    return;
  }
  await writeDataflowNames(files, pq, services.cache, services.ownWorkspaceId());
}

/** A dataflow's `mashup.pq`; throws if it has none. */
async function readMashup(files: DataflowFiles, failure: string): Promise<string> {
  const pq = await readTextIfExists(mashupOf(files));
  if (pq === undefined) {
    throw new ActionNeededError(`${failure}: dataflow "${files.name}" has no mashup.pq.`);
  }
  return pq;
}

// ---------------------------------------------------------------------------------------
// Renames

/**
 * Updates the `<Name>.yaml` entries that named an item the items cache saw renamed (or whose
 * workspace's label changed), in each local dataflow whose `mashup.pq` refers to it, and says
 * what changed in one warning. One with unsaved changes or a YAML error is left as it is and
 * listed: uploads and Sync Workspace then report its names.
 */
export async function applyDataflowRenames(root: vscode.Uri, renamed: CacheRenamed, show: typeof notify = notify): Promise<void> {
  const now: Promise<RenameOutcome>[] = [];
  const later: Promise<RenameOutcome>[] = [];
  for (const files of await listLocalDataflows(root)) {
    const run = dataflowQueue.forRename(files.name, 'a rename in Fabric', () => renameOutcome(files, renamed));
    if ('now' in run) {
      now.push(run.now);
    } else {
      later.push(run.later);
    }
  }
  reportRenames(await Promise.all(now), show);
  if (later.length) {
    void Promise.all(later).then((outcomes) => reportRenames(outcomes, show));
  }
}

interface RenameOutcome {
  files: DataflowFiles;
  lines?: string[];
  reason?: string;
}

async function renameOutcome(files: DataflowFiles, renamed: CacheRenamed): Promise<RenameOutcome> {
  try {
    const pq = await readTextIfExists(mashupOf(files));
    if (pq === undefined) {
      return { files };
    }
    const ids = dataflowIds(pq);
    const affected = (id: string) =>
      renamed.items.some((i) => sameId(i.id, id)) ||
      renamed.workspaces.some((w) => {
        const found = findItemById(renamed.before, id);
        return found && sameId(found.workspace.id, w.id);
      });
    if (![...ids.lakehouses, ...ids.warehouses].some(affected)) {
      return { files };
    }
    if (openDocument(files.properties)?.isDirty) {
      throw new ActionNeededError(`${vscode.workspace.asRelativePath(files.properties)} has unsaved changes`);
    }
    const changes = await renameDataflowNames(files, pq, renamed.before, renamed.after);
    return { files, lines: changes.map(({ from, to }) => `"${from.name}" (${from.workspace}) is now "${to.name}" (${to.workspace})`) };
  } catch (err) {
    return { files, reason: err instanceof Error ? err.message : String(err) };
  }
}

function reportRenames(outcomes: readonly RenameOutcome[], show: typeof notify): void {
  const log = getLogger();
  const descriptions = new Set<string>();
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const { files, lines, reason } of outcomes) {
    if (reason !== undefined) {
      log.warn(`Dataflow "${files.name}": names not updated after a rename in Fabric: ${reason}`);
      skipped.push(`"${files.name}" (${reason})`);
    } else if (lines?.length) {
      lines.forEach((line) => descriptions.add(line));
      log.info(`Dataflow "${files.name}", after a rename in Fabric: ${lines.join('; ')}`);
      updated.push(`${files.name}.yaml`);
    }
  }
  const parts: string[] = [];
  if (updated.length) {
    parts.push(`Renamed in Fabric: ${[...descriptions].join('; ')}. Updated ${updated.join(', ')}.`);
  }
  if (skipped.length) {
    parts.push(`Not updated after a rename in Fabric: ${skipped.join('; ')}. Their names no longer match their mashup.pq: Upload and Sync Workspace offer to fix them.`);
  }
  if (parts.length) {
    show('warning', parts.join(' '));
  }
}

// ---------------------------------------------------------------------------------------
// Use Current Workspace for Dataflow Destinations

const ONE_TITLE = 'Use Current Workspace for Dataflow Destinations';
const ALL_TITLE = 'Use Current Workspace for All Dataflow Destinations';

/** What one dataflow's conversion did. */
interface Converted {
  name: string;
  converted: string[];
  skipped: string[];
}

function registerCurrentWorkspaceCommands(cache: ItemsCache, selected: WorkspaceService): vscode.Disposable[] {
  const run = async (title: string, pick: (root: vscode.Uri) => Promise<DataflowFiles[] | undefined>) => {
    try {
      const root = requireProjectRoot('change dataflows in');
      const dataflows = await pick(root);
      if (!dataflows?.length) {
        return;
      }
      const workspace = await selected.resolve();
      if (!workspace) {
        return;
      }
      const results: Converted[] = [];
      for (const files of dataflows) {
        results.push(await useCurrentWorkspace(files, workspace, { cache, ownWorkspaceId: () => workspace.id }));
      }
      reportConverted(results, workspace);
    } catch (err) {
      await reportError(title, err);
    }
  };
  return [
    registerCommand(Commands.useCurrentWorkspaceForDataflow, ONE_TITLE, (arg?: unknown) =>
      run(ONE_TITLE, async (root) => {
        const uri = arg instanceof vscode.Uri ? arg : vscode.window.activeTextEditor?.document.uri;
        const found = uri && dataflowFilesFor(root, uri);
        if (found) {
          return [found];
        }
        const local = await listLocalDataflows(root);
        if (!local.length) {
          notify('info', `No dataflows in src/${DATAFLOWS_DIR}. Download one first.`);
          return undefined;
        }
        const picked = await vscode.window.showQuickPick(
          local.map((files) => ({ label: files.name, files })),
          { title: `${ONE_TITLE}: pick a dataflow from src/${DATAFLOWS_DIR}` },
        );
        return picked && [picked.files];
      }),
    ),
    registerCommand(Commands.useCurrentWorkspaceForAllDataflows, ALL_TITLE, () =>
      run(ALL_TITLE, async (root) => {
        const local = await listLocalDataflows(root);
        if (!local.length) {
          notify('info', `No dataflows in src/${DATAFLOWS_DIR}. Download one first.`);
        }
        return local;
      }),
    ),
  ];
}

/**
 * Writes one dataflow's destinations by ID in `workspace` (the selected one: its own) by name in
 * the current workspace (`toCurrentWorkspace`), names from the items cache, then the names in
 * `<Name>.yaml` from the new `mashup.pq` (those destinations have none now). In its queue.
 */
export function useCurrentWorkspace(files: DataflowFiles, workspace: ResolvedWorkspace, services: DataflowNamesServices): Promise<Converted> {
  return inQueue(dataflowQueue, files.name, `${ONE_TITLE} for ${files.name}`, services, async (unit) => {
    const failure = `Dataflow "${files.name}" wasn't changed`;
    const pq = await readMashup(files, failure);
    const destinations = destinationsById(pq);
    if (!destinations.length) {
      return { name: files.name, converted: [], skipped: [] };
    }
    const names = new Map<string, string>();
    for (const r of destinations) {
      const found = await unit.cache.findById(r.id, { type: r.type, workspaceId: r.workspaceId ?? workspace.id });
      if (found) {
        names.set(r.id.toLowerCase(), found.item.displayName);
      }
    }
    const labels = workspaceLabels((await unit.cache.workspaces()).map((w) => w.workspace));
    const result = toCurrentWorkspace(pq, workspace.id, names, (id) => labels.get(id.toLowerCase()));
    if (result.pq !== pq) {
      await writeMashup(files, pq, result.pq, failure, 'try again');
      await writeNamesBack(files, result.pq, unit);
    }
    const log = getLogger();
    result.converted.forEach((line) => log.info(`Dataflow "${files.name}": ${line} now in the current workspace, by name`));
    result.skipped.forEach((line) => log.warn(`Dataflow "${files.name}": ${line}, so left by ID`));
    return { name: files.name, converted: result.converted, skipped: result.skipped };
  });
}

function reportConverted(results: readonly Converted[], workspace: ResolvedWorkspace): void {
  const changed = results.filter((r) => r.converted.length);
  const skipped = results.flatMap((r) => r.skipped.map((s) => `"${r.name}" ${s}`));
  const count = changed.reduce((n, r) => n + r.converted.length, 0);
  const parts: string[] = [];
  if (changed.length) {
    parts.push(
      `${count} destination${count === 1 ? '' : 's'} in ${changed.map((r) => `"${r.name}"`).join(', ')} now ${count === 1 ? 'uses' : 'use'} the current workspace, by name. Upload to apply it in Fabric.`,
    );
  } else if (!skipped.length) {
    parts.push(`${results.length === 1 ? `Dataflow "${results[0].name}" has` : 'The dataflows have'} no destinations by ID.`);
  }
  if (skipped.length) {
    parts.push(`Left by ID: ${skipped.join('; ')}. The selected workspace is ${workspace.name}.`);
  }
  notify(skipped.length ? 'warning' : 'info', parts.join(' '), skipped.length ? ['Show Log'] : [], () => getLogger().show());
}
