import * as vscode from 'vscode';
import { accountLabel, decodeJwt } from '../auth/jwt';
import type { FabricAuth } from '../auth/service';
import { Commands } from '../constants';
import type { FabricClient } from '../fabric/client';
import { BULK_CONCURRENCY } from '../fabric/requestLimiter';
import {
  findNotebookContent,
  listLocalNotebooks,
  type NotebookFiles,
  notebookFiles,
  notebookForUri,
  notebookPropertiesText,
  readNotebookProperties,
  readReferenceNames,
  readText,
  readTextIfExists,
} from '../notebooks/files';
import { WorkspaceFolders } from '../notebooks/folders';
import {
  checkNotebookFormats,
  hasFailure,
  type NotebookFormatResult,
  renderFormatReport,
  replaceIds,
} from '../notebooks/formatTest';
import { referenceMapperFor } from '../notebooks/references';
import { addFolderPaths, fetchNotebookSources, type RemoteNotebook } from '../notebooks/remote';
import { getConfig } from '../util/config';
import { duration } from '../util/diagnostics';
import { reportError } from '../util/errors';
import { type Notify, notify, type NotifyLevel } from '../util/notify';
import { ActionNeededError } from '../util/errorFix';
import { safeFolderName } from '../util/folderNames';
import { requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { findByName } from '../util/names';
import { withProgress } from '../util/progress';
import {
  collectWorkspaceMetadata,
  type CompareStatus,
  comparisonNote,
  comparePropertiesWithLocal,
  compareWithLocal,
  describePropertyDifferences,
  type LocalNotebookContent,
  type LocalNotebooks,
  localName,
  type NotebookComparison,
  ONLY_LOCAL,
  type PropertyComparison,
  type ReferenceComparer,
  renderMetadataMarkdown,
  UPLOAD_CHANGES_IDS_NOTE,
} from '../workspace/metadata';
import {
  cacheEntry,
  cachedSources,
  type CacheWriteResult,
  readNotebookCache,
  updateCachedNotebook,
  writeNotebookCache,
} from '../workspace/notebookCache';
import type { ItemSettings } from '../items/itemSettings';
import type { ItemsCache } from '../items/itemsCache';
import { type ResolvedWorkspace, type WorkspaceService, workspaceLabel } from '../workspace/service';
import {
  deleteLocalStatePath,
  forgetSync,
  recordSync,
  workspaceInfoFileName,
  writeLocalStateFile,
  writeWorkspaceFile,
} from '../workspace/state';
import type { Feature } from './feature';
import { registerCommand } from '../util/commands';
import { localEnvironments } from '../environments/files';
import { recordEnvironmentComparison } from '../environments/compare';
import { writeEnvironmentCache } from '../workspace/environmentCache';
import { DATAFLOW_PARTS } from '../dataflows/definition';
import { DATAFLOW_CACHE, DATAFLOW_KIND } from '../dataflows/transfer';
import { recordPartsComparison } from '../items/parts/compare';
import { dataflowReferenceMapper, dataflowUploadTransform } from './dataflowReferences';
import { localPartsItems } from '../items/parts/files';
import { referenceComparer } from './notebooks';

/** Read-only scheme for notebooks as they are in Fabric (the left side of the compare commands' diffs). */
const REMOTE_SCHEME = 'fabric-supersat-remote';
const DIAGNOSTICS_DIR = 'diagnostics';

/**
 * Commands that look at a whole workspace (or one notebook in it) without changing it or `src/`:
 *
 * - "Refresh Workspace Information": everything readable about the workspace, saved as
 *   `.fabric-supersat/workspaces/<Workspace Name>/<Workspace Name>.md` and `.json`; with
 *   notebook details, also the notebook cache and the sync state of notebooks found the same;
 *   with environment details, the same for environments (the environment cache); with dataflow
 *   details, for dataflows (the dataflow cache).
 * - "Test Notebook Formats": checks the format conversions against every notebook as
 *   Fabric exports it; report in `.fabric-supersat/diagnostics/format-test.md`.
 * - "Compare All Notebooks with Workspace": which notebooks differ between `src/Notebooks`
 *   and the workspace as last fetched (the notebook cache), with a diff view of each.
 * - "Compare Notebook with Workspace": the open notebook against Fabric's current version.
 */
export const workspaceTools: Feature = {
  name: 'workspaceTools',
  activate(context, { auth, fabric, workspace: selected, itemSettings, items }) {
    const remoteDocs = remoteDocuments;
    const refresh = (options?: RefreshOptions) => refreshInformation(auth, fabric, selected, items, itemSettings, options);
    context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(REMOTE_SCHEME, remoteDocs),
      registerCommand(Commands.refreshWorkspaceInformation, 'Refresh Workspace Information', () =>
        run('Refresh Workspace Information', () => refresh()),
      ),
      registerCommand(Commands.testNotebookFormats, 'Test Notebook Formats', () =>
        run('Test Notebook Formats', () => testFormats(fabric, selected, itemSettings)),
      ),
      registerCommand(Commands.compareAllNotebooksWithWorkspace, 'Compare All Notebooks with Workspace', () =>
        run('Compare All Notebooks with Workspace', () => compareAll(selected, items, itemSettings, remoteDocs, refresh)),
      ),
      registerCommand(Commands.compareNotebookWithWorkspace, 'Compare Notebook with Workspace', (arg?: unknown) =>
        run('Compare Notebook with Workspace', () =>
          compareOne(fabric, selected, items, itemSettings, remoteDocs, arg instanceof vscode.Uri ? arg : activeUri()),
        ),
      ),
    );
  },
};

/** Runs a command's task, with errors reported (the command itself is timed by `registerCommand`). */
async function run<T>(title: string, task: () => Promise<T>): Promise<T | undefined> {
  try {
    return await task();
  } catch (err) {
    await reportError(title, err);
    return undefined;
  }
}

export function localNotebooks(root: vscode.Uri): Promise<LocalNotebooks> {
  return listLocalNotebooks(root).then((files) => ({
    names: files.map((f) => f.name),
    readContent: (name: string) => readLocalContent(notebookFiles(root, name)),
    readProperties: (name: string) => readNotebookProperties(notebookFiles(root, name)),
    readNames: (name: string) => readReferenceNames(notebookFiles(root, name)),
  }));
}

/**
 * Compares notebooks with `workspace` by what an upload would send too (`referenceComparer`), or
 * `undefined` (text only) if the notebook settings can't be read: uploads say why.
 */
export async function comparerFor(
  cache: ItemsCache,
  itemSettings: ItemSettings,
  workspace: ResolvedWorkspace,
  refreshed?: Promise<boolean>,
): Promise<ReferenceComparer | undefined> {
  try {
    return referenceComparer(cache, workspace, await itemSettings.readNotebooks(), refreshed);
  } catch (err) {
    getLogger().warn(`Notebooks compared as text only, IDs included: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** A notebook's content file and text (its `.py`, or source-only file), or `undefined` if it has none. */
async function readLocalContent(files: NotebookFiles): Promise<LocalNotebookContent | undefined> {
  const found = await findNotebookContent(files);
  return found && { file: found.uri.path.split('/').pop()!, text: await readText(found.uri) };
}

function activeUri(): vscode.Uri | undefined {
  return vscode.window.activeNotebookEditor?.notebook.uri ?? vscode.window.activeTextEditor?.document.uri;
}

/** A cancellable progress notification. */
export function withCancellableProgress<T>(
  title: string,
  task: (report: (message: string) => void, isCancelled: () => boolean) => Promise<T>,
): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fabric: ${title}`, cancellable: true },
    (progress, token) => task((message) => progress.report({ message }), () => token.isCancellationRequested),
  );
}

/**
 * Records in the sync state what a comparison with Fabric found: a notebook the same as
 * Fabric's counts as synced (so "Upload Changed" skips it), and one no longer in Fabric is
 * forgotten (so it counts as changed). Other statuses leave the sync state as it is: a
 * different notebook may have been changed in Fabric, not locally. Returns whether it recorded anything.
 */
export async function recordComparison(
  root: vscode.Uri,
  workspaceName: string,
  local: LocalNotebooks,
  name: string,
  status: CompareStatus,
  uploadChangesIds = false,
): Promise<boolean> {
  const localName = local.names.find((n) => n === name) ?? local.names.find((n) => n.toLowerCase() === name.toLowerCase());
  if (localName === undefined) {
    return false;
  }
  // The same as Fabric's file, but uploading it would change its IDs: Upload Changed uploads it.
  if (uploadChangesIds) {
    await forgetSync(root, workspaceName, localName);
    return false;
  }
  if (status === ONLY_LOCAL) {
    await forgetSync(root, workspaceName, localName);
    return true;
  }
  const content = status === 'Same' ? await local.readContent(localName) : undefined;
  if (content === undefined) {
    return false;
  }
  await recordSync(root, workspaceName, localName, content.text, 'compare');
  return true;
}

// ---------------------------------------------------------------------------------------
// Refresh Workspace Information

export interface RefreshOptions {
  /** Ask which options to use (otherwise notebook, environment and dataflow details are fetched). Default true. */
  ask?: boolean;
  /**
   * Finish as a command: open the Markdown page when done, or offer to (setting
   * `reports.openWhenDone`). False when another command refreshes first. Default true.
   */
  open?: boolean;
}

/** "Refresh Workspace Information" (also run by the Compare All commands, to fill their caches). Returns the Markdown page. */
export async function refreshInformation(
  auth: FabricAuth,
  fabric: FabricClient,
  selected: WorkspaceService,
  itemsCache: ItemsCache,
  itemSettings: ItemSettings,
  { ask = true, open = true }: RefreshOptions = {},
): Promise<vscode.Uri | undefined> {
  const root = requireProjectRoot('save workspace information in');
  const workspace = await selected.resolve();
  if (!workspace) {
    return undefined;
  }
  const refreshed = itemsCache.refreshInBackground('Refresh Workspace Information');
  let notebookDetails = true;
  let environmentDetails = true;
  let dataflowDetails = true;
  if (ask) {
    const options = await vscode.window.showQuickPick(
      [
        {
          label: 'Notebook details',
          description: 'slower: fetches each notebook',
          detail:
            'Language, lakehouse, environment and warehouses of each notebook, and how it compares with src/Notebooks. ' +
            'Also caches the notebooks for Compare All Notebooks with Workspace, and updates the sync state for Upload Changed.',
          picked: true,
          id: 'notebookDetails',
        },
        {
          label: 'Environment details',
          description: 'slower: fetches each environment, custom libraries included',
          detail:
            'How each environment compares with src/Environments. ' +
            'Also caches the environments for Compare All Environments with Workspace, and updates the sync state for Upload Changed.',
          picked: true,
          id: 'environmentDetails',
        },
        {
          label: 'Dataflow details',
          description: 'slower: fetches each dataflow',
          detail:
            'How each dataflow compares with src/Dataflows. ' +
            'Also caches the dataflows for Compare All Dataflows with Workspace, and updates the sync state for Upload Changed.',
          picked: true,
          id: 'dataflowDetails',
        },
      ],
      {
        title: `Fabric: Refresh Workspace Information (${workspaceLabel(workspace)})`,
        placeHolder: 'Press Enter to refresh. Untick what you don’t need.',
        canPickMany: true,
      },
    );
    if (!options) {
      return undefined;
    }
    notebookDetails = options.some((o) => o.id === 'notebookDetails');
    environmentDetails = options.some((o) => o.id === 'environmentDetails');
    dataflowDetails = options.some((o) => o.id === 'dataflowDetails');
  }
  const config = getConfig();
  const local = await localNotebooks(root);
  const localEnvs = await localEnvironments(root);
  const localFlows = await localPartsItems(DATAFLOW_PARTS, root);
  const references = notebookDetails ? await comparerFor(itemsCache, itemSettings, workspace, refreshed) : undefined;
  const dataflowMapper = dataflowDetails ? dataflowReferenceMapper(itemsCache, workspace, await itemSettings.readDataflows(), refreshed) : undefined;
  const dataflowSent = dataflowMapper && dataflowUploadTransform(dataflowMapper, true);
  const started = Date.now();
  const { metadata, notebooks, environments, dataflows } = await withCancellableProgress(`Refreshing information for ${workspaceLabel(workspace)}`, async (report, isCancelled) =>
    collectWorkspaceMetadata(fabric, workspace, {
      notebookDetails,
      memberRoles: config.metadata.includeMemberRoles,
      concurrency: BULK_CONCURRENCY,
      account: await signedInAccount(auth),
      local,
      references,
      environmentDetails,
      localEnvironments: localEnvs,
      dataflowDetails,
      localDataflows: localFlows,
      dataflowSent: dataflowSent,
      environments: {
        local: localEnvs.names,
        // Other workspaces' environments are named from the cache, once its refresh has ended.
        cache: async () => {
          await refreshed;
          return itemsCache.cached();
        },
      },
      onProgress: report,
      isCancelled,
    }),
  );
  const jsonFile = workspaceInfoFileName(workspace.name, 'json');
  await writeWorkspaceFile(root, workspace.name, jsonFile, `${JSON.stringify(metadata, undefined, 2)}\n`);
  const md = await writeWorkspaceFile(root, workspace.name, workspaceInfoFileName(workspace.name, 'md'), renderMetadataMarkdown(metadata, jsonFile));

  let synced = 0;
  let cache: CacheWriteResult = { kept: [], missing: [] };
  if (notebooks) {
    cache = await writeNotebookCache(root, workspace.name, notebooks);
    for (const n of metadata.notebooks) {
      if (n.local === 'Same' && (await recordComparison(root, workspace.name, local, n.name, n.local, n.localNote === UPLOAD_CHANGES_IDS_NOTE))) {
        synced++;
      }
    }
    for (const { name } of metadata.onlyLocal ?? []) {
      await recordComparison(root, workspace.name, local, name, ONLY_LOCAL);
    }
  }
  let environmentCache: CacheWriteResult = { kept: [], missing: [] };
  let environmentsSynced = 0;
  if (environments) {
    environmentCache = await writeEnvironmentCache(root, workspace.name, environments);
    for (const e of metadata.environments) {
      const name = e.local === 'Same' ? localName(localEnvs, e.name) : undefined;
      if (name !== undefined) {
        await recordEnvironmentComparison(root, workspace.name, localEnvs, name, 'Same', e.id);
        environmentsSynced++;
      }
    }
    for (const { name } of metadata.onlyLocalEnvironments ?? []) {
      await recordEnvironmentComparison(root, workspace.name, localEnvs, name, ONLY_LOCAL);
    }
  }

  let dataflowCache: CacheWriteResult = { kept: [], missing: [] };
  let dataflowsSynced = 0;
  if (dataflows) {
    dataflowCache = await DATAFLOW_CACHE.write(root, workspace.name, dataflows);
    for (const d of metadata.dataflows ?? []) {
      const name = d.local === 'Same' ? localName(localFlows, d.name) : undefined;
      if (name !== undefined) {
        await recordPartsComparison(DATAFLOW_KIND, root, workspace.name, localFlows, name, 'Same', d.id);
        dataflowsSynced++;
      }
    }
    for (const { name } of metadata.onlyLocalDataflows ?? []) {
      await recordPartsComparison(DATAFLOW_KIND, root, workspace.name, localFlows, name, ONLY_LOCAL);
    }
  }

  const items = metadata.summary.itemTypes.reduce((sum, t) => sum + t.count, 0);
  const cached =
    (notebooks ? `, ${notebooks.length} notebooks cached, ${synced} the same as local recorded as synced` : '') +
    (environments ? `, ${environments.length} environments cached, ${environmentsSynced} the same as local recorded as synced` : '') +
    (dataflows ? `, ${dataflows.length} dataflows cached, ${dataflowsSynced} the same as local recorded as synced` : '');
  getLogger().info(
    `Refreshed information for ${workspaceLabel(workspace)} (${items} items, ${metadata.unavailable.length} sections not available${cached}) in ${duration(Date.now() - started)}: ${vscode.workspace.asRelativePath(md)}`,
  );
  // Called by another command (open: false), the page isn't opened or offered: only warnings show.
  const report = open ? md : undefined;
  const { notebooksCancelled, environmentsCancelled, dataflowsCancelled } = metadata.summary;
  if (notebooksCancelled || environmentsCancelled || dataflowsCancelled) {
    const notFetched = [
      notebooksCancelled && `${notebooksCancelled} notebook(s)`,
      environmentsCancelled && `${environmentsCancelled} environment(s)`,
      dataflowsCancelled && `${dataflowsCancelled} dataflow(s)`,
    ].filter(Boolean);
    const message =
      `Refreshed information for ${workspaceLabel(workspace)}, but cancelled: ${notFetched.join(' and ')} weren't fetched.` +
      (cache.kept.length ? ` The notebook cache keeps the previous version of ${nameList(cache.kept)}, which may be out of date.` : '') +
      (cache.missing.length ? ` The notebook cache has no version of ${nameList(cache.missing)} (Not Fetched).` : '') +
      (environmentCache.kept.length ? ` The environment cache keeps the previous version of ${nameList(environmentCache.kept)}, which may be out of date.` : '') +
      (environmentCache.missing.length ? ` The environment cache has no version of ${nameList(environmentCache.missing)} (Not Fetched).` : '') +
      (dataflowCache.kept.length ? ` The dataflow cache keeps the previous version of ${nameList(dataflowCache.kept)}, which may be out of date.` : '') +
      (dataflowCache.missing.length ? ` The dataflow cache has no version of ${nameList(dataflowCache.missing)} (Not Fetched).` : '') +
      ' Run Refresh Workspace Information again to update them.';
    getLogger().warn(message);
    await showReport('warning', message, report);
  } else if (metadata.unavailable.length) {
    await showReport(
      'warning',
      `Refreshed information for ${workspaceLabel(workspace)}. ${metadata.unavailable.length} section(s) weren't available; they're listed at the end.`,
      report,
    );
  } else if (report) {
    // Opening the page says it's done; the message is only needed to offer opening it.
    await showReport(undefined, `Refreshed information for ${workspaceLabel(workspace)}.`, report);
  }
  return md;
}

const OPEN_REPORT = 'Open Report';

/** Opens a Markdown report in a preview. */
function openReport(report: vscode.Uri): Thenable<unknown> {
  return vscode.commands.executeCommand('markdown.showPreview', report);
}

/**
 * Ends a command that wrote a Markdown report. With `reports.openWhenDone` on (the default),
 * opens the report and shows the message (if it has a `level`) without buttons; with it off,
 * shows the message with an "Open Report" button instead (`level` undefined counts as info).
 * Without a report, only shows the message. `ui` replaces the real calls in tests.
 */
export async function showReport(
  level: NotifyLevel | undefined,
  message: string,
  report: vscode.Uri | undefined,
  ui: { open: (report: vscode.Uri) => Thenable<unknown>; notify: Notify; openWhenDone?: boolean } = {
    open: openReport,
    notify,
  },
): Promise<void> {
  if (report && !(ui.openWhenDone ?? getConfig().reports.openWhenDone)) {
    ui.notify(level ?? 'info', message, [OPEN_REPORT], () => ui.open(report));
    return;
  }
  if (report) {
    await ui.open(report);
  }
  if (level) {
    ui.notify(level, message, []);
  }
}

/** Item names for a message: quoted, and at most `max` before "and N more". */
function nameList(names: readonly string[], max = 5): string {
  const shown = names.slice(0, max).map((n) => `"${n}"`).join(', ');
  return names.length > max ? `${shown} and ${names.length - max} more` : shown;
}

/** The signed-in account's name, from the Fabric token, for the information page's header. */
async function signedInAccount(auth: FabricAuth): Promise<string | undefined> {
  try {
    return accountLabel(decodeJwt(await auth.getToken('fabric', 'Fabric Supersat needs to sign in to read your workspace.')));
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------
// Test Notebook Formats

async function testFormats(
  fabric: FabricClient,
  selected: WorkspaceService,
  itemSettings: ItemSettings,
): Promise<NotebookFormatResult[] | undefined> {
  const root = requireProjectRoot('save the format test report in');
  const workspace = await selected.resolve();
  if (!workspace) {
    return undefined;
  }
  const notebooks = await withProgress('Loading notebooks…', () => fabric.listNotebooks(workspace.id));
  if (!notebooks.length) {
    notify('info', `No notebooks in "${workspaceLabel(workspace)}".`);
    return undefined;
  }
  notebooks.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const settings = await itemSettings.readNotebooks();
  const references = referenceMapperFor((id, type) => fabric.listItems(id, type), workspace.id, settings);
  const results = await withCancellableProgress(`Testing notebook formats in ${workspaceLabel(workspace)}`, async (report, isCancelled) => {
    const remote = await fetchNotebookSources(fabric, workspace.id, notebooks, {
      source: 'both',
      concurrency: BULK_CONCURRENCY,
      isCancelled,
      onProgress: (name, done, total) => report(`${done}/${total} fetched (${name})`),
    });
    const checked: NotebookFormatResult[] = [];
    for (const r of remote) {
      checked.push(await checkNotebookFormats(r, references));
    }
    return { checked, remote };
  });

  const time = new Date().toISOString();
  const report = await writeLocalStateFile(root, [DIAGNOSTICS_DIR, 'format-test.md'], renderFormatReport(workspaceLabel(workspace), time, results.checked));
  await writeLocalStateFile(
    root,
    [DIAGNOSTICS_DIR, 'format-test.json'],
    `${JSON.stringify({ workspace: workspace.name, time, results: results.checked }, undefined, 2)}\n`,
  );
  const cancelled = results.checked.filter((r) => r.cancelled).length;
  // A cancelled run keeps the previous run's samples, rather than replacing them with a partial set.
  if (!cancelled) {
    await saveFailingSamples(root, results.remote, results.checked);
  }

  const failing = results.checked.filter(hasFailure).length;
  const checked = results.checked.length - cancelled;
  const message = cancelled
    ? `Format test cancelled: ${checked} of ${results.checked.length} notebooks in ${workspaceLabel(workspace)} checked, ${failing} failed a check.`
    : failing
      ? `Format test: ${failing} of ${results.checked.length} notebooks in ${workspaceLabel(workspace)} failed a check.`
      : `Format test: all ${results.checked.length} notebooks in ${workspaceLabel(workspace)} passed.`;
  getLogger().info(`${message} Report: ${vscode.workspace.asRelativePath(report)}`);
  await showReport(failing || cancelled ? 'warning' : 'info', message, report);
  return results.checked;
}

/** Saves both Fabric exports of each failing notebook in `diagnostics/samples/<Name>/`, with IDs replaced. */
async function saveFailingSamples(root: vscode.Uri, remote: readonly RemoteNotebook[], results: readonly NotebookFormatResult[]): Promise<void> {
  await deleteLocalStatePath(root, [DIAGNOSTICS_DIR, 'samples']);
  for (const result of results.filter(hasFailure)) {
    const source = remote.find((r) => r.notebook.displayName === result.name);
    if (!source?.gitText || !source.gitPath) {
      continue;
    }
    // The notebook's folder name: the same rules as its src/Notebooks folder (encoded if it can't be one).
    const folder = safeFolderName(result.name);
    const [git, ipynb] = replaceIds([source.gitText, source.ipynbText ?? '']);
    await writeLocalStateFile(root, [DIAGNOSTICS_DIR, 'samples', folder, source.gitPath], git);
    if (source.ipynbText !== undefined) {
      await writeLocalStateFile(root, [DIAGNOSTICS_DIR, 'samples', folder, 'notebook-content.ipynb'], ipynb);
    }
  }
}

// ---------------------------------------------------------------------------------------
// Compare All Notebooks with Workspace, Compare Notebook with Workspace

/** Notebooks as fetched from Fabric, served read-only for diffs. */
export class RemoteDocuments implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  set(workspace: ResolvedWorkspace, name: string, path: string, text: string): vscode.Uri {
    const extension = path.split('.').pop() ?? 'py';
    const uri = vscode.Uri.from({
      scheme: REMOTE_SCHEME,
      path: `/${encodeURIComponent(workspace.name)}/${encodeURIComponent(name)}.${extension}`,
    });
    this.texts.set(uri.toString(), text);
    this.changed.fire(uri);
    return uri;
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? '';
  }
}

/** The one provider for the remote scheme, shared by the compare commands and "Sync Workspace" (registered by this feature). */
export const remoteDocuments = new RemoteDocuments();

export interface CompareItem extends vscode.QuickPickItem {
  name?: string;
  status?: CompareStatus;
  /** Why it's `Same` though its files differ, or how its lakehouses and environment differ (see `comparisonNote`). */
  note?: string;
  remote?: RemoteNotebook;
  /** How its description and folder compare with `<Name>.yaml`. */
  properties?: PropertyComparison;
}

const STATUS_ORDER: CompareStatus[] = ['Different', 'Only in Fabric', ONLY_LOCAL, 'Not Supported', 'Not Fetched', 'Same'];
const STATUS_ICONS: Record<CompareStatus, string> = {
  Different: '$(diff)',
  'Only in Fabric': '$(cloud)',
  [ONLY_LOCAL]: '$(file)',
  'Not Supported': '$(circle-slash)',
  'Not Fetched': '$(warning)',
  Same: '$(check)',
};

/** The list button that opens a notebook's `<Name>.yaml` comparison. */
export const PROPERTIES_BUTTON: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('symbol-property'),
  tooltip: 'Compare description and folder (<Name>.yaml)',
};

/** Compares `src/Notebooks` with the workspace's notebooks as last fetched (the notebook cache): no requests to Fabric. */
async function compareAll(
  selected: WorkspaceService,
  itemsCache: ItemsCache,
  itemSettings: ItemSettings,
  remoteDocs: RemoteDocuments,
  refresh: (options: RefreshOptions) => Promise<unknown>,
): Promise<void> {
  const root = requireProjectRoot('compare notebooks in');
  const workspace = await selected.resolve();
  if (!workspace) {
    return;
  }
  const cache = await readNotebookCache(root, workspace.name);
  if (!cache) {
    // Not awaited, so the command finishes now: "Refresh Now" refreshes, then compares.
    notify(
      'info',
      `No notebooks cached for ${workspaceLabel(workspace)} yet. Compare All Notebooks with Workspace uses the notebooks fetched by Refresh Workspace Information (with notebook details).`,
      ['Refresh Now'],
      () =>
        run('Compare All Notebooks with Workspace', async () => {
          await refresh({ ask: false, open: false });
          if (await readNotebookCache(root, workspace.name)) {
            await compareAll(selected, itemsCache, itemSettings, remoteDocs, refresh);
          }
        }),
    );
    return;
  }
  const local = await localNotebooks(root);
  const remote = cachedSources(cache, workspace.id);
  // The items cache as it is (no refresh), as the notebooks are compared as last fetched.
  const references = await comparerFor(itemsCache, itemSettings, workspace, Promise.resolve(true));

  const items: CompareItem[] = await withProgress(`Comparing src/Notebooks with ${workspaceLabel(workspace)}…`, async () => {
    const compared: CompareItem[] = [];
    for (const r of remote) {
      const comparison = await compareWithLocal(r, local, references);
      const { status } = comparison;
      const properties = status === 'Same' || status === 'Different' ? await comparePropertiesWithLocal(r, local) : undefined;
      compared.push({ label: '', name: r.notebook.displayName, status, note: comparisonNote(comparison), remote: r, properties });
      logComparisonNote(r.notebook.displayName, comparison);
    }
    return compared;
  });
  const remoteNames = new Set(remote.map((r) => r.notebook.displayName.toLowerCase()));
  for (const name of local.names.filter((n) => !remoteNames.has(n.toLowerCase()))) {
    items.push({ label: '', name, status: ONLY_LOCAL });
  }
  items.sort((a, b) => STATUS_ORDER.indexOf(a.status!) - STATUS_ORDER.indexOf(b.status!) || a.name!.localeCompare(b.name!));
  const counts = STATUS_ORDER.map((s) => [s, items.filter((i) => i.status === s).length] as const).filter(([, n]) => n);
  const cancelled = remote.filter((r) => r.cancelled).length;
  const propertiesDiffer = items.filter((i) => describePropertyDifferences(i.properties ?? { differences: [] })).length;
  const summary =
    counts.map(([s, n]) => `${n} ${s}`).join(', ') +
    (propertiesDiffer ? `; ${propertiesDiffer} with a different description or folder` : '') +
    (cancelled ? ` (cancelled: ${cancelled} not fetched)` : '');
  const asOf = cache.asOf ? ` (cached from Fabric as of ${new Date(cache.asOf).toLocaleString()})` : '';
  getLogger().info(`Compared src/Notebooks with ${workspaceLabel(workspace)}${cache.asOf ? ` as cached ${cache.asOf}` : ''}: ${summary}`);

  const picker = vscode.window.createQuickPick<CompareItem>();
  picker.title = `Fabric: Compare All Notebooks with ${workspaceLabel(workspace)}${asOf}`;
  picker.placeholder = `${summary}. Pick one to open it (diffs: Fabric on the left).`;
  picker.ignoreFocusOut = true;
  picker.matchOnDescription = true;
  const refreshButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon('refresh'),
    tooltip: 'Refresh Workspace Information, then compare again',
  };
  picker.buttons = [refreshButton];
  picker.items = items.map((i) => {
    const properties = i.properties && describePropertyDifferences(i.properties);
    return {
      ...i,
      label: `${STATUS_ICONS[i.status!]} ${i.name}`,
      description: i.remote?.cancelled
        ? 'Not Fetched (cancelled)'
        : i.status === 'Not Fetched' && i.remote?.error
          ? `Not Fetched: ${i.remote.error}`
          : `${i.status}${i.status === 'Same' && i.note ? ` · ${i.note}` : ''}${properties ? ` · ${properties}` : ''}`,
      // How its lakehouses and environment differ, on a line of its own.
      ...(i.status === 'Different' && i.note ? { detail: i.note } : {}),
      buttons: i.properties?.differences.length ? [PROPERTIES_BUTTON] : [],
    };
  });
  picker.onDidAccept(() => void openComparison(picker.selectedItems[0], root, workspace, remoteDocs));
  picker.onDidTriggerItemButton(({ item }) => void openPropertiesComparison(root, workspace, remoteDocs, item.name!, item.remote));
  picker.onDidTriggerButton((button) => {
    if (button === refreshButton) {
      picker.hide();
      void run('Compare All Notebooks with Workspace', async () => {
        await refresh({ ask: false, open: false });
        await compareAll(selected, itemsCache, itemSettings, remoteDocs, refresh);
      });
    }
  });
  picker.onDidHide(() => picker.dispose());
  picker.show();
}

/**
 * Compares the open notebook with its current version in Fabric (one request, so it is up
 * to date), and opens a diff if they differ. Updates the notebook cache and the sync state
 * with what it found.
 */
async function compareOne(
  fabric: FabricClient,
  selected: WorkspaceService,
  itemsCache: ItemsCache,
  itemSettings: ItemSettings,
  remoteDocs: RemoteDocuments,
  uri: vscode.Uri | undefined,
): Promise<CompareStatus | undefined> {
  const root = requireProjectRoot('compare notebooks in');
  const files = uri && notebookForUri(root, uri);
  if (!files) {
    throw new ActionNeededError('Open a notebook from src/Notebooks or .fabric-supersat/Notebooks first.');
  }
  const workspace = await selected.resolve();
  if (!workspace) {
    return undefined;
  }
  const local = oneLocalNotebook(files);
  const source = await withProgress(`Comparing "${files.name}" with ${workspaceLabel(workspace)}…`, async () => {
    const notebook = findByName(await fabric.listNotebooks(workspace.id), files.name);
    const sources = notebook ? await fetchNotebookSources(fabric, workspace.id, [notebook]) : [];
    const folders = new WorkspaceFolders(fabric, workspace.id);
    await addFolderPaths(sources, (folderId) => folders.pathOf(folderId));
    return sources[0];
  });
  if (!source) {
    await updateCachedNotebook(root, workspace.name, files.name, undefined);
    await recordComparison(root, workspace.name, local, files.name, ONLY_LOCAL);
    notify('info', `"${files.name}" is ${ONLY_LOCAL}: there is no notebook with that name in ${workspaceLabel(workspace)}.`);
    return ONLY_LOCAL;
  }
  await updateCachedNotebook(root, workspace.name, source.notebook.displayName, cacheEntry(source));
  const references = await comparerFor(itemsCache, itemSettings, workspace);
  const comparison = await withProgress(`Comparing "${files.name}" with ${workspaceLabel(workspace)}…`, async () => compareWithLocal(source, local, references));
  const { status } = comparison;
  const note = comparisonNote(comparison);
  logComparisonNote(files.name, comparison);
  await recordComparison(root, workspace.name, local, files.name, status, !!comparison.idsToChange?.length);
  const detail =
    status === 'Not Fetched'
      ? `: ${source.error ?? 'Fabric returned no notebook content.'}`
      : status === 'Not Supported'
        ? `: ${source.unsupported ?? `Fabric stores it as ${source.gitPath}.`}`
        : note
          ? ` (${note}).`
          : '.';
  const properties = status === 'Same' || status === 'Different' ? await comparePropertiesWithLocal(source, local) : undefined;
  const propertiesNote = properties && describePropertyDifferences(properties);
  const message = `"${files.name}" compared with ${workspaceLabel(workspace)}: ${status}${detail}${propertiesNote ? ` Its ${propertiesNote}${properties.error ? `: ${properties.error}` : ''}.` : ''}`;
  const item: CompareItem = { label: '', name: files.name, status, note, remote: source, properties };
  // The same because an upload points its IDs at the workspace's items.
  const idsNote = !(status === 'Same' && note)
    ? ''
    : comparison.idsToChange?.length
      ? ` But uploading it would change its lakehouse and environment IDs (see the log), so Upload Changed uploads it.`
      : ` Its lakehouse and environment IDs differ only as uploading it would change them (see the log).`;
  if (status === 'Same' && !propertiesNote) {
    notify('info', `"${files.name}" is the same in src/Notebooks and ${workspaceLabel(workspace)}, description and folder included.${idsNote}`);
  } else if (status === 'Same' && properties?.error) {
    notify('warning', message);
  } else if (status === 'Same') {
    notify('info', `"${files.name}" has the same content in src/Notebooks and ${workspaceLabel(workspace)}, but its ${propertiesNote}.${idsNote}`);
    await openComparison(item, root, workspace, remoteDocs);
  } else if (status === 'Not Fetched' || status === 'Not Supported') {
    notify('warning', message);
  } else {
    await openComparison(item, root, workspace, remoteDocs);
    const references = status === 'Different' && note ? `"${files.name}" differs from ${workspaceLabel(workspace)}'s in its lakehouses and environment: ${note}.` : '';
    if (properties?.differences.length) {
      const button = `Compare ${files.name}.yaml`;
      notify('info', `${references ? `${references} ` : ''}"${files.name}": its ${propertiesNote} too.`, [button], () =>
        openPropertiesComparison(root, workspace, remoteDocs, files.name, source),
      );
    } else if (references) {
      // notify logs it.
      notify('info', references);
    } else {
      getLogger().info(message);
    }
  }
  return status;
}

/** One local notebook, for comparing just it. */
function oneLocalNotebook(files: NotebookFiles): LocalNotebooks {
  return {
    names: [files.name],
    readContent: () => readLocalContent(files),
    readProperties: () => readNotebookProperties(files),
    readNames: () => readReferenceNames(files),
  };
}

/** Logs why a notebook is `Same` though its files differ (the IDs an upload changes), or how its references differ. */
export function logComparisonNote(name: string, comparison: NotebookComparison): void {
  if (comparison.idsMatched?.length) {
    getLogger().info(`"${name}" is the same: its IDs differ only as uploading it would change them: ${comparison.idsMatched.join('; ')}`);
  } else if (comparison.references?.length) {
    getLogger().info(`"${name}" differs in its lakehouses and environment: ${comparison.references.join('; ')}`);
  } else if (comparison.idsToChange?.length) {
    getLogger().info(`"${name}" is the same as Fabric's file, but uploading it would change its IDs: ${comparison.idsToChange.join('; ')}`);
  }
}

export async function openComparison(
  item: CompareItem | undefined,
  root: vscode.Uri,
  workspace: ResolvedWorkspace,
  remoteDocs: RemoteDocuments,
): Promise<void> {
  if (!item?.name) {
    return;
  }
  const files = notebookFiles(root, item.name);
  // Its content file (.py, or source-only); the .py if it has none.
  const localPy = (await findNotebookContent(files))?.uri ?? files.py;
  const options: vscode.TextDocumentShowOptions = { preview: true, preserveFocus: true };
  // The content is the same, so the differences worth showing are the properties.
  if (item.status === 'Same' && item.properties?.differences.length) {
    await openPropertiesComparison(root, workspace, remoteDocs, item.name, item.remote);
    return;
  }
  try {
    const source = item.remote;
    if (source?.gitText === undefined || !source.gitPath) {
      await vscode.commands.executeCommand('vscode.open', localPy, options);
      return;
    }
    const remoteUri = remoteDocs.set(workspace, item.name, source.gitPath, source.gitText);
    if (item.status === 'Different' || item.status === 'Same') {
      // Asked for as text (`override: 'default'`, VS Code's text editor), not the notebook editor, so the diff shows every line.
      await vscode.commands.executeCommand(
        'vscode.diff',
        remoteUri,
        localPy,
        `${item.name}: ${workspaceLabel(workspace)} ↔ src/Notebooks`,
        { ...options, override: 'default' },
      );
    } else {
      await vscode.commands.executeCommand('vscode.open', remoteUri, options);
    }
  } catch (err) {
    await reportError(`Open "${item.name}"`, err);
  }
}

/**
 * Opens a diff of a notebook's `<Name>.yaml`: on the left as downloading it would write it
 * (Fabric's description and folder in your file), on the right your file (empty if it has none).
 */
export async function openPropertiesComparison(
  root: vscode.Uri,
  workspace: ResolvedWorkspace,
  remoteDocs: RemoteDocuments,
  name: string,
  source: RemoteNotebook | undefined,
): Promise<void> {
  try {
    if (!source?.properties) {
      throw new ActionNeededError(`"${name}"'s description and folder in ${workspaceLabel(workspace)} aren't known yet. Run Refresh Workspace Information.`);
    }
    const files = notebookFiles(root, name);
    const existing = await readTextIfExists(files.properties);
    const fabricText = notebookPropertiesText(files.properties, existing, source.properties) ?? '';
    const left = remoteDocs.set(workspace, `${name} notebook`, `${name}.yaml`, fabricText);
    const right = existing === undefined ? remoteDocs.set(workspace, `${name} (no local notebook)`, `${name}.yaml`, '') : files.properties;
    await vscode.commands.executeCommand('vscode.diff', left, right, `${name}/${name}.yaml: ${workspaceLabel(workspace)} ↔ src/Notebooks`, {
      preview: true,
      preserveFocus: true,
    });
  } catch (err) {
    await reportError(`Compare "${name}" ${name}.yaml`, err);
  }
}
