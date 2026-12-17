import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { FabricClient } from '../fabric/client';
import { BULK_CONCURRENCY } from '../fabric/requestLimiter';
import { listLocalNotebooks, notebookContentUris, type NotebookFiles, notebookFiles } from '../notebooks/files';
import { WorkspaceFolders } from '../notebooks/folders';
import type { ItemSettings } from '../items/itemSettings';
import { type ReferenceMapper, type ReferenceSettings, uploadChangesReferences } from '../notebooks/references';
import { addFolderPaths, fetchNotebookSources, type RemoteNotebook } from '../notebooks/remote';
import { type BulkOptions, type BulkResult, deleteNotebooks, downloadNotebooks, planUploads, previewIdChanges, readNotebookContent, runUploads } from '../notebooks/transfer';
import { registerCommand } from '../util/commands';
import { isWarning } from '../util/errorFix';
import { reportError } from '../util/errors';
import { ask, notify } from '../util/notify';
import { isInFolder } from '../util/uris';
import { ensureLocalStateDir, localStateDir, requireProjectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { withProgress } from '../util/progress';
import {
  comparePropertiesWithLocal,
  compareWithLocal,
  comparisonNote,
  describePropertyDifferences,
  ONLY_LOCAL,
  type ReferenceComparer,
} from '../workspace/metadata';
import { writeNotebookCache } from '../workspace/notebookCache';
import type { ItemsCache } from '../items/itemsCache';
import type { NameLookup } from '../notebooks/referenceNames';
import { type ResolvedWorkspace, type WorkspaceService, workspaceLabel } from '../workspace/service';
import {
  type ItemComparison,
  type PlannedSyncChange,
  orderSyncSteps,
  planSync,
  SYNC_ACTION_LABELS,
  SYNC_ACTION_ORDER,
  type SyncAction,
  type SyncDirection,
  type SyncPlan,
} from '../workspace/sync';
import type { Feature } from './feature';
import { ENVIRONMENT_KIND } from '../environments/transfer';
import { DATAFLOW_KIND } from '../dataflows/transfer';
import { ITEM_KINDS, type ItemKind, type ItemKindInfo, KINDS_BY_RANK, KINDS_LISTED } from '../items/kinds';
import { comparePartsItems, type PartsComparison, planPartsSync } from '../items/parts/compare';
import { listLocalPartsItems, type PartsItemFiles, partsItemFiles } from '../items/parts/files';
import { deletePartsItems, downloadPartsItems, type PartsKind, planPartsUploads, type UploadTransform, uploadPartsItems } from '../items/parts/transfer';
import { dataflowReferenceMapper, dataflowUploadTransform, reportKeptDataflowReferences } from './dataflowReferences';
import { offerToPublish } from './environments';
import { savePartsItemFiles } from './partsItems';
import { deleteLocalPartsItem, openPartsComparison, openPartsPropertiesComparison } from './partsTools';
import {
  askWriteReferences,
  closeNotebookEditors,
  deleteNotebook,
  nameList,
  REFERENCES_NOTE,
  referenceComparer,
  referenceMapper,
  reportKeptReferences,
} from './notebooks';
import { resolveNameMismatches } from './notebookNames';
import { resolveDataflowNameMismatches } from './dataflowNames';
import { openDocument, saveNotebook } from './notebookSync';
import {
  localNotebooks,
  logComparisonNote,
  openComparison,
  openPropertiesComparison,
  PROPERTIES_BUTTON,
  recordComparison,
  remoteDocuments,
  withCancellableProgress,
} from './workspaceTools';

/**
 * "Sync Workspace": brings the selected workspace and `src/` (every item kind: notebooks and
 * environments) into line, in the direction chosen. It fetches every item from Fabric (so it
 * never acts on an out-of-date cache), compares each with its local files as the compare
 * commands do, and lists what would change, each with its diff a click away. Nothing changes
 * until you confirm; then it uploads, downloads and deletes with the same code as the other
 * commands. Each kind is compared, planned and run on its own (names are unique per kind), by
 * its `SyncParticipant`; the flow here is the same for every kind.
 */
export const workspaceSync: Feature = {
  name: 'workspaceSync',
  activate(context, { fabric, workspace: selected, itemSettings, items }) {
    context.subscriptions.push(
      registerCommand(Commands.syncWorkspace, 'Sync Workspace', async (direction?: unknown) => {
        try {
          return await syncWorkspace(fabric, selected, itemSettings, items, isDirection(direction) ? direction : undefined);
        } catch (err) {
          await reportError('Sync Workspace', err);
          return undefined;
        }
      }),
    );
  },
};

function isDirection(value: unknown): value is SyncDirection {
  return value === 'toWorkspace' || value === 'toLocal';
}

/** Past-tense verbs for the summary, by direction and action. */
const DONE_VERBS: Readonly<Record<SyncDirection, Readonly<Record<SyncAction, string>>>> = {
  toWorkspace: { overwrite: 'uploaded', create: 'created', properties: 'description/folder updated', delete: 'deleted' },
  toLocal: { overwrite: 'replaced', create: 'downloaded', properties: '.yaml properties updated', delete: 'deleted locally' },
};

const ACTION_ICONS: Readonly<Record<SyncAction, string>> = {
  overwrite: '$(diff)',
  create: '$(add)',
  properties: '$(symbol-property)',
  delete: '$(trash)',
};

// ---------------------------------------------------------------------------------------
// The kinds' part in a sync

/** What one sync run knows, shared by every kind's participant. */
interface SyncContext {
  readonly fabric: FabricClient;
  readonly root: vscode.Uri;
  readonly workspace: ResolvedWorkspace;
  readonly direction: SyncDirection;
  readonly items: ItemsCache;
  readonly itemSettings: ItemSettings;
  readonly settings: ReferenceSettings;
  /** The items cache's refresh, started as the sync began. */
  readonly refreshed: Promise<boolean>;
}

/** The changes picked, by kind. */
type PickedChanges = Record<ItemKind, PlannedSyncChange[]>;

/**
 * One kind's part in a sync run (made fresh for each run, so it can keep what it fetched).
 * The flow calls these in this order: `save` (uploading only), `beforeCompare`, `compare`,
 * then for the changes picked `confirmNotes`, `prepareRun`, `run` (once or twice, see
 * `orderSyncSteps`), `afterStep` for every other kind's step, and `finish`.
 */
interface SyncParticipant {
  readonly info: ItemKindInfo;
  /** Before each of its changes in the list of changes (e.g. `Environment: `); notebooks have none. */
  readonly listPrefix: string;
  /** Its local folders, for the confirmation of local deletes (e.g. `src/Environments/<Name>/`). */
  readonly localFolders: string;
  /** Saves its open files with unsaved changes, so what's uploaded is what's on screen. */
  save(): Promise<void>;
  /** Why a change can't be made safely now (unsaved changes), or `undefined`. */
  unsavedReason(change: PlannedSyncChange): string | undefined;
  /** Runs before anything is compared; `false` cancels the sync. */
  beforeCompare?(): Promise<boolean>;
  /** Fetches its items from Fabric and plans its changes; `cancelled` if stopped before every item was fetched. */
  compare(options: { isCancelled: () => boolean; onProgress: (name: string, done: number, total: number) => void }): Promise<{ plan: SyncPlan; cancelled: boolean }>;
  /** Opens a change's content diff, or (`properties`) its `<Name>.yaml` diff. */
  openComparison(change: PlannedSyncChange, properties: boolean): Promise<void>;
  /** Lines it adds to the confirmation. */
  confirmNotes?(picked: PickedChanges): string[];
  /** Runs once confirmed, before any change is made; `false` cancels the sync. */
  prepareRun?(picked: PickedChanges): Promise<boolean>;
  /** Makes some of its changes (see `runSync`). */
  run(changes: readonly PlannedSyncChange[], options: BulkOptions): Promise<SyncResult>;
  /** After another kind's step has run. */
  afterStep?(kind: ItemKind, changes: readonly PlannedSyncChange[]): void;
  /** Once the sync is done (or there was nothing to change), after its summary. */
  finish?(): Promise<void> | void;
}

/**
 * Each kind's participant: a kind can't be added without saying whether it has one. `undefined`
 * leaves a kind out of Sync Workspace while it's being built.
 */
const PARTICIPANTS: Readonly<Record<ItemKind, ((context: SyncContext) => SyncParticipant) | undefined>> = {
  notebook: notebookParticipant,
  environment: environmentParticipant,
  dataflow: (context) =>
    partsParticipant(DATAFLOW_KIND, context, {
      prepare: async ({ items, workspace, itemSettings, direction, refreshed }) => {
        // Only an upload changes references; downloads compare the files as they are.
        const mapper = direction === 'toWorkspace' ? dataflowReferenceMapper(items, workspace, await itemSettings.readDataflows(), refreshed) : undefined;
        return mapper && { preview: dataflowUploadTransform(mapper, true), transform: dataflowUploadTransform(mapper), finish: () => reportKeptDataflowReferences(mapper, workspace) };
      },
      checkNames: ({ items, workspace }, dataflows, when) => resolveDataflowNameMismatches(dataflows, { cache: items, ownWorkspaceId: () => workspace.id }, when),
    }),
};

/** The kinds Sync Workspace syncs, in `KINDS_LISTED` order. */
const SYNCED_LISTED = KINDS_LISTED.filter((k) => PARTICIPANTS[k.kind]);
/** The kinds Sync Workspace syncs, by rank (see `KINDS_BY_RANK`). */
const SYNCED_BY_RANK = KINDS_BY_RANK.filter((k) => PARTICIPANTS[k.kind]);

async function syncWorkspace(
  fabric: FabricClient,
  selected: WorkspaceService,
  itemSettings: ItemSettings,
  items: ItemsCache,
  direction: SyncDirection | undefined,
): Promise<Partial<Record<ItemKind, SyncResult>> | undefined> {
  const root = requireProjectRoot(`sync ${listOf(SYNCED_LISTED.map((k) => k.plural))} in`);
  const workspace = await selected.resolve();
  if (!workspace) {
    return undefined;
  }
  const refreshed = items.refreshInBackground('Sync Workspace');
  direction ??= await pickDirection(workspaceLabel(workspace));
  if (!direction) {
    return undefined;
  }
  // Before saving or fetching, so creating .fabric-supersat is asked about once.
  await ensureLocalStateDir(localStateDir(root));
  await itemSettings.createFile();
  const settings = await itemSettings.readNotebooks();
  const context: SyncContext = { fabric, root, workspace, direction, items, itemSettings, settings, refreshed };
  const participants = SYNCED_LISTED.map((k) => PARTICIPANTS[k.kind]!(context));
  const of = (kind: ItemKind) => participants.find((p) => p.info.kind === kind)!;

  // Uploading sends what's on screen, as Upload All does: open files are saved first.
  if (direction === 'toWorkspace') {
    for (const participant of participants) {
      await participant.save();
    }
  }
  for (const participant of participants) {
    if (participant.beforeCompare && !(await participant.beforeCompare())) {
      notify('info', 'Sync Workspace cancelled. Nothing was changed.');
      return undefined;
    }
  }

  const plans = new Map<ItemKind, SyncPlan>();
  for (const participant of participants) {
    const { info } = participant;
    const compared = await withCancellableProgress(`Comparing src/${info.sourceDir} with ${workspaceLabel(workspace)}`, (report, isCancelled) =>
      participant.compare({ isCancelled, onProgress: (name, done, total) => report(`${done}/${total} fetched (${name})`) }),
    );
    if (compared.cancelled) {
      notify('info', `Sync Workspace cancelled before every ${info.label} in ${workspaceLabel(workspace)} was fetched. Nothing was changed.`);
      return undefined;
    }
    const plan = holdBackUnsaved(compared.plan, participant);
    logPlan(workspace, plan, info);
    plans.set(info.kind, plan);
  }
  const planOf = (kind: ItemKind) => plans.get(kind)!;

  if (participants.every((p) => !planOf(p.info.kind).changes.length)) {
    const skipped = participants.flatMap((p) => planOf(p.info.kind).skipped);
    const message =
      `src/ and ${workspaceLabel(workspace)} are already in sync: ${listOf(participants.map((p) => countOf(planOf(p.info.kind).same.length, p.info)))} the same.` +
      (skipped.length ? ` ${skipped.length} left alone: ${nameList(skipped.map((s) => s.name))} (see the log).` : '');
    notify('info', message);
    for (const participant of participants) {
      await participant.finish?.();
    }
    return undefined;
  }
  const picked = await pickChanges(workspace, direction, participants, plans);
  if (!picked || participants.every((p) => !picked[p.info.kind].length) || !(await confirmSync(workspace, direction, participants, plans, picked))) {
    return undefined;
  }
  for (const participant of participants) {
    if (participant.prepareRun && !(await participant.prepareRun(picked))) {
      return undefined;
    }
  }

  const results = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fabric: Syncing ${syncTitle(direction, workspaceLabel(workspace))}`, cancellable: true },
    async (progress, token) => {
      const total = participants.reduce((n, p) => n + picked[p.info.kind].length, 0);
      let offset = 0;
      const options = (): BulkOptions => {
        const base = offset;
        return {
          isCancelled: () => token.isCancellationRequested,
          onProgress: (name: string, done: number) => progress.report({ message: `${base + done}/${total} done (${name})`, increment: 100 / total }),
        };
      };
      // Uploads and downloads with the kinds others refer to first, then deletes in reverse (see
      // orderSyncSteps): a notebook is pointed at an environment this sync creates, and an
      // environment is deleted only once no notebook this sync changes uses it.
      const results = Object.fromEntries(SYNCED_LISTED.map((k) => [k.kind, emptySyncResult()])) as Record<ItemKind, SyncResult>;
      const steps = orderSyncSteps<ItemKind>(SYNCED_BY_RANK.map((k) => [k.kind, picked[k.kind]] as const));
      for (const [index, step] of steps.entries()) {
        if (token.isCancellationRequested) {
          // The steps not started are counted as cancelled.
          steps.slice(index).forEach((s) => (results[s.kind].cancelled = true));
          break;
        }
        mergeSyncResult(results[step.kind], await of(step.kind).run(step.changes, options()));
        participants.filter((p) => p.info.kind !== step.kind).forEach((p) => p.afterStep?.(step.kind, step.changes));
        offset += step.changes.length;
      }
      return results;
    },
  );
  for (const participant of participants) {
    results[participant.info.kind].skipped.push(...planOf(participant.info.kind).skipped);
  }
  reportSync(workspace, direction, participants.map((p) => [p.info, results[p.info.kind]] as const));
  for (const participant of participants) {
    await participant.finish?.();
  }
  return results;
}

function emptySyncResult(): SyncResult {
  return { done: [], skipped: [], failed: [], cancelled: false, actions: {} };
}

/** Adds one step's result to its kind's. */
function mergeSyncResult(into: SyncResult, step: SyncResult): void {
  into.done.push(...step.done);
  into.skipped.push(...step.skipped);
  into.failed.push(...step.failed);
  into.cancelled ||= step.cancelled;
  Object.assign(into.actions, step.actions);
}

/** E.g. `1 notebook`, `2 environments`. */
function countOf(count: number, info: ItemKindInfo): string {
  return `${count} ${count === 1 ? info.label : info.plural}`;
}

/** `a`, `a and b`, `a, b and c`. */
function listOf(parts: readonly string[]): string {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** `notebook` → `Notebook`. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function syncTitle(direction: SyncDirection, workspaceName: string): string {
  return direction === 'toWorkspace' ? `src → ${workspaceName}` : `${workspaceName} → src`;
}

async function pickDirection(workspaceName: string): Promise<SyncDirection | undefined> {
  const folders = listOf(SYNCED_LISTED.map((k) => `src/${k.sourceDir}`));
  const kinds = listOf(SYNCED_LISTED.map((k) => k.plural));
  const picked = await vscode.window.showQuickPick(
    [
      {
        label: `$(cloud-upload) Make ${workspaceName} match ${folders}`,
        detail: `Uploads ${kinds} that differ or are only local, and deletes those only in ${workspaceName}.`,
        direction: 'toWorkspace' as const,
      },
      {
        label: `$(cloud-download) Make ${folders} match ${workspaceName}`,
        detail: `Downloads ${kinds} that differ or are only in ${workspaceName}, and deletes local ones that aren't in it.`,
        direction: 'toLocal' as const,
      },
    ],
    {
      title: `Fabric: Sync Workspace (${workspaceName})`,
      placeHolder: 'Which side should change? You see the list of changes before anything is changed.',
    },
  );
  return picked?.direction;
}

/**
 * Changes that can't be made safely right now, moved from `changes` to `skipped`: when
 * uploading, items whose unsaved changes couldn't be saved; when changing local files, items
 * with unsaved changes in an editor (they would be overwritten or deleted underneath it).
 */
function holdBackUnsaved(plan: SyncPlan, participant: SyncParticipant): SyncPlan {
  const changes: PlannedSyncChange[] = [];
  const skipped = [...plan.skipped];
  for (const change of plan.changes) {
    const reason = participant.unsavedReason(change);
    if (reason) {
      skipped.push({ name: change.name, reason });
    } else {
      changes.push(change);
    }
  }
  return { ...plan, changes, skipped };
}

const UNSAVED = 'it has unsaved changes. Save or revert them first';

/** Saves each item's open files with `save`, remembering (by lowercase name) why any couldn't be. */
async function saveEach<T extends { name: string }>(items: readonly T[], save: (item: T) => Promise<void>): Promise<Map<string, string>> {
  const notSaved = new Map<string, string>();
  for (const item of items) {
    try {
      await save(item);
    } catch (err) {
      notSaved.set(item.name.toLowerCase(), err instanceof Error ? err.message : String(err));
    }
  }
  return notSaved;
}

/** `unsavedReason` from the items not saved before uploading, or (changing local files) whether one has unsaved changes. */
function unsavedReason(direction: SyncDirection, notSaved: ReadonlyMap<string, string>, change: PlannedSyncChange, isDirty: () => boolean): string | undefined {
  if (direction === 'toWorkspace') {
    return notSaved.get(change.name.toLowerCase());
  }
  return change.action !== 'create' && isDirty() ? UNSAVED : undefined;
}

/** Notebooks: their names checked against their headers, references pointed at the workspace's items on upload. */
function notebookParticipant(context: SyncContext): SyncParticipant {
  const { fabric, root, workspace, direction, items, itemSettings, settings, refreshed } = context;
  let notSaved = new Map<string, string>();
  let sources: RemoteNotebook[] = [];
  let references: ReferenceMapper | undefined;
  let writeReferences = false;
  // Names that don't match their header: uploading, fixed (if you say so) before comparing, so
  // the comparison and the upload see the fix; downloading, checked once the sync is done, since
  // downloads write the names from Fabric's headers anyway.
  const names = { cache: items, itemSettings, ownWorkspaceId: () => workspace.id };
  const checkNames = async (when: 'sync' | 'synced') =>
    resolveNameMismatches((await listLocalNotebooks(root)).filter((f) => !notSaved.has(f.name.toLowerCase()) && !hasUnsavedChanges(f)), names, when);
  return {
    info: ITEM_KINDS.notebook,
    listPrefix: '',
    localFolders: 'src/Notebooks/<Name>/, .fabric-supersat/Notebooks/<Name>/',
    save: async () => {
      notSaved = await saveEach(await listLocalNotebooks(root), saveNotebook);
    },
    unsavedReason: (change) => unsavedReason(direction, notSaved, change, () => hasUnsavedChanges(notebookFiles(root, change.name))),
    beforeCompare: async () => direction !== 'toWorkspace' || (await checkNames('sync')),
    compare: async ({ isCancelled, onProgress }) => {
      const compared = await compareForSync(fabric, root, workspace, direction, {
        references: referenceComparer(items, workspace, settings, refreshed),
        isCancelled,
        onProgress,
      });
      sources = compared.sources;
      return compared;
    },
    openComparison: async (change, properties) => {
      const remote = sources.find((s) => s.notebook.displayName.toLowerCase() === change.name.toLowerCase());
      await (properties
        ? openPropertiesComparison(root, workspace, remoteDocuments, change.name, remote)
        : // The content diff, even for a notebook whose content is the same (the other button shows its properties).
          openComparison({ label: '', name: change.name, status: change.status, remote }, root, workspace, remoteDocuments));
    },
    confirmNotes: (picked) => (direction === 'toWorkspace' && uploadChangesReferences(settings) && picked.notebook.length ? [REFERENCES_NOTE] : []),
    prepareRun: async (picked) => {
      if (direction !== 'toWorkspace' || !picked.notebook.length) {
        return true;
      }
      const mapper = referenceMapper(items, workspace, settings, refreshed);
      references = mapper;
      // Environments are uploaded first, so notebooks can be pointed at the ones this sync creates.
      mapper?.expect(
        'Environment',
        picked.environment.filter((c) => c.action === 'create').map((c) => c.name),
      );
      const write = mapper
        ? await askWriteReferences(workspaceLabel(workspace), await withProgress('Checking lakehouse and environment IDs…', () => idChangingNotebooks(root, picked.notebook, mapper)))
        : false;
      if (write === undefined) {
        return false;
      }
      writeReferences = write;
      return true;
    },
    run: (changes, options) => runSync(fabric, root, workspace, direction, changes, sources, { references, writeReferences, names: items, ...options }),
    afterStep: (_kind, changes) => {
      // Items it refers to were created or changed: look them up again.
      if (changes.some((c) => c.action !== 'delete')) {
        references?.refresh();
      }
    },
    finish: async () => {
      reportKeptReferences(references, workspace);
      if (direction === 'toLocal') {
        await checkNames('synced');
      }
    },
  };
}

/** Environments: uploaded to their saved state in Fabric, offered for publishing afterwards. */
/** What a parts-as-files kind adds to its Sync Workspace participant. */
interface PartsSyncOptions {
  /** A line for the confirmation when it uploads (e.g. that the upload still needs publishing). */
  uploadNote?: string;
  /** Once the sync is done, with the items it uploaded (those Fabric gave an ID for). */
  finish?(uploaded: readonly { id: string; name: string }[]): void;
  /**
   * What uploads to the workspace send (e.g. dataflows' references pointed at its items): items
   * are compared by `preview` and uploaded with `transform`; `finish` runs after the sync.
   */
  prepare?(context: SyncContext): Promise<{ preview: UploadTransform; transform: UploadTransform; finish(): void } | undefined>;
  /**
   * Checks the names in the items' `<Name>.yaml` against their content (see `namesSync.ts`):
   * before comparing when uploading (`'sync'`, whether to go on), and once the sync is done when
   * downloading (`'synced'`). Downloads also write the names (`PartsKind.writeNames`).
   */
  checkNames?(context: SyncContext, items: readonly PartsItemFiles[], when: 'sync' | 'synced'): Promise<boolean>;
}

/** A parts-as-files kind's participant (environments, dataflows): the same for every such kind, but for `options`. */
function partsParticipant(kind: PartsKind, context: SyncContext, options: PartsSyncOptions = {}): SyncParticipant {
  const { fabric, root, workspace, direction } = context;
  const info = ITEM_KINDS[kind.spec.kind];
  let notSaved = new Map<string, string>();
  let comparisons: PartsComparison[] = [];
  const uploaded: { id: string; name: string }[] = [];
  let prepared: Awaited<ReturnType<NonNullable<PartsSyncOptions['prepare']>>>;
  const isDirty = (name: string) => {
    const folder = partsItemFiles(info.kind, root, name).folder;
    return vscode.workspace.textDocuments.some((d) => d.isDirty && isInFolder(folder, d.uri));
  };
  const checkNames = async (when: 'sync' | 'synced') =>
    !options.checkNames ||
    options.checkNames(
      context,
      (await listLocalPartsItems(info.kind, root)).filter((f) => !notSaved.has(f.name.toLowerCase()) && !isDirty(f.name)),
      when,
    );
  return {
    info,
    listPrefix: `${capitalized(info.label)}: `,
    localFolders: `src/${info.sourceDir}/<Name>/`,
    save: async () => {
      notSaved = await saveEach(await listLocalPartsItems(info.kind, root), (files) => savePartsItemFiles([files]));
    },
    unsavedReason: (change) => unsavedReason(direction, notSaved, change, () => isDirty(change.name)),
    beforeCompare: async () => direction !== 'toWorkspace' || (await checkNames('sync')),
    compare: async ({ isCancelled, onProgress }) => {
      prepared = await options.prepare?.(context);
      const compared = await comparePartsItems(kind, fabric, root, workspace, { concurrency: BULK_CONCURRENCY, isCancelled, onProgress, sent: prepared?.preview });
      comparisons = compared.comparisons;
      return { plan: planPartsSync(direction, compared.comparisons), cancelled: compared.cancelled };
    },
    openComparison: async (change, properties) => {
      const comparison = comparisons.find((c) => c.name.toLowerCase() === change.name.toLowerCase()) ?? { name: change.name, status: change.status };
      // The content comparison even for an item whose content is the same: its properties have their own button.
      await (properties
        ? openPartsPropertiesComparison(kind, root, workspace, comparison)
        : openPartsComparison(kind, root, workspace, comparison.status === 'Same' ? { ...comparison, status: 'Different' } : comparison));
    },
    confirmNotes: (picked) => (options.uploadNote && direction === 'toWorkspace' && picked[info.kind].some((c) => c.action !== 'delete') ? [options.uploadNote] : []),
    run: async (changes, bulk) => {
      const done = await runPartsSync(kind, fabric, root, workspace, direction, changes, comparisons, bulk, prepared?.transform, context.items);
      uploaded.push(...done.uploaded);
      return done;
    },
    finish: async () => {
      prepared?.finish();
      options.finish?.(uploaded);
      if (direction === 'toLocal') {
        await checkNames('synced');
      }
    },
  };
}

function environmentParticipant(context: SyncContext): SyncParticipant {
  const { fabric, workspace } = context;
  return partsParticipant(ENVIRONMENT_KIND, context, {
    uploadNote: 'Environments are uploaded to their saved state in Fabric: they take effect once published (offered afterwards).',
    finish: (uploaded) => {
      if (uploaded.length) {
        offerToPublish(fabric, workspace, uploaded, `Uploaded ${countOf(uploaded.length, ITEM_KINDS.environment)} to ${workspaceLabel(workspace)}.`);
      }
    },
  });
}

function hasUnsavedChanges(files: NotebookFiles): boolean {
  return [...notebookContentUris(files), files.ipynb, files.localIpynb, files.properties].some((uri) => openDocument(uri)?.isDirty);
}

function logPlan(workspace: ResolvedWorkspace, plan: SyncPlan, info: ItemKindInfo): void {
  const log = getLogger();
  const labels = SYNC_ACTION_LABELS[plan.direction];
  log.info(
    `Sync Workspace (${syncTitle(plan.direction, workspaceLabel(workspace))}), ${info.plural}: ${plan.changes.length} to change, ${plan.same.length} the same, ${plan.skipped.length} left alone`,
  );
  plan.changes.forEach((c) =>
    log.info(`  ${c.name}: ${c.status}${c.properties ? ` (${propertyNote(c)})` : ''}${c.note ? ` [${c.note}]` : ''} → ${labels[c.action]}`),
  );
  plan.propertyErrors?.forEach((e) => log.warn(`  ${e.name}: description and folder not compared: ${e.reason}`));
  plan.skipped.forEach((s) => log.warn(`  ${s.name}: left alone, ${s.reason}`));
}

// ---------------------------------------------------------------------------------------
// Comparing

export interface SyncComparison {
  plan: SyncPlan;
  /** Every notebook in the workspace, as just fetched. */
  sources: RemoteNotebook[];
  /** Cancelled before every notebook was fetched: `plan` is empty. */
  cancelled: boolean;
}

/**
 * Fetches every notebook in the workspace and compares it with `src/Notebooks`, as "Compare
 * All Notebooks with Workspace" does, then plans the sync. Like a refresh with notebook
 * details, it replaces the notebook cache and records notebooks found the same in the sync
 * state. Descriptions and folders are compared too (see `compareProperties`).
 */
export async function compareForSync(
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  direction: SyncDirection,
  options: {
    /** Compares by what an upload would send too (see `compareWithLocal`). */
    references?: ReferenceComparer;
    isCancelled?: () => boolean;
    onProgress?: (name: string, done: number, total: number) => void;
  } = {},
): Promise<SyncComparison> {
  const [notebooks, local] = await Promise.all([fabric.listNotebooks(workspace.id), localNotebooks(root)]);
  notebooks.sort((a, b) => a.displayName.localeCompare(b.displayName));
  const sources = await fetchNotebookSources(fabric, workspace.id, notebooks, {
    concurrency: BULK_CONCURRENCY,
    isCancelled: options.isCancelled,
    onProgress: options.onProgress,
  });
  const folders = new WorkspaceFolders(fabric, workspace.id);
  await addFolderPaths(sources, (folderId) => folders.pathOf(folderId));
  await writeNotebookCache(root, workspace.name, sources);
  const cancelled = sources.some((s) => s.cancelled);
  if (cancelled) {
    return { plan: planSync(direction, []), sources, cancelled };
  }

  const comparisons: ItemComparison[] = [];
  const propertyErrors: { name: string; reason: string }[] = [];
  for (const source of sources) {
    const name = source.notebook.displayName;
    const comparison = await compareWithLocal(source, local, options.references);
    const { status } = comparison;
    logComparisonNote(name, comparison);
    await recordComparison(root, workspace.name, local, name, status, !!comparison.idsToChange?.length);
    const localName = local.names.find((n) => n.toLowerCase() === name.toLowerCase());
    const properties = status === 'Same' || status === 'Different' ? await comparePropertiesWithLocal(source, local) : undefined;
    if (properties?.error) {
      propertyErrors.push({ name: localName ?? name, reason: properties.error });
    }
    // Making src/ match the workspace includes its IDs: a notebook the same only because an
    // upload points its IDs at the workspace's items is downloaded.
    const idsOnly = direction === 'toLocal' && !!comparison.idsMatched?.length;
    // Making the workspace match src/: a notebook whose IDs an upload would change is uploaded.
    const idsToChange = !!comparison.idsToChange?.length;
    comparisons.push({
      name: localName ?? name,
      status: idsOnly || (idsToChange && direction === 'toWorkspace') ? 'Different' : status,
      properties: properties?.differences,
      reason: status === 'Not Supported' ? (source.unsupported ?? `Fabric stores it as ${source.gitPath}.`) : source.error,
      note: idsOnly ? IDS_ONLY_NOTE : idsToChange && direction === 'toLocal' ? undefined : comparisonNote(comparison),
    });
  }
  const remoteNames = new Set(notebooks.map((n) => n.displayName.toLowerCase()));
  for (const name of local.names.filter((n) => !remoteNames.has(n.toLowerCase()))) {
    await recordComparison(root, workspace.name, local, name, ONLY_LOCAL);
    comparisons.push({ name, status: ONLY_LOCAL });
  }
  return { plan: { ...planSync(direction, comparisons), propertyErrors }, sources, cancelled };
}

/** The note on a notebook that syncing to `src/` downloads though it's the same for an upload: only its IDs differ. */
export const IDS_ONLY_NOTE = 'only its lakehouse and environment IDs differ';

/** A change's property differences for a list: e.g. `description and folder differ`. */
function propertyNote(change: PlannedSyncChange): string {
  return describePropertyDifferences({ differences: change.properties ?? [] });
}

// ---------------------------------------------------------------------------------------
// Picking and confirming

interface SyncItem extends vscode.QuickPickItem {
  participant: SyncParticipant;
  change: PlannedSyncChange;
}

/**
 * Lists the changes (each kind's, in `SYNCED_LISTED` order; none for other kinds), all ticked, for the user to untick
 * any to leave alone. Each has a button that opens its comparison (Fabric on the left), as in
 * the compare commands.
 */
function pickChanges(
  workspace: ResolvedWorkspace,
  direction: SyncDirection,
  participants: readonly SyncParticipant[],
  plans: ReadonlyMap<ItemKind, SyncPlan>,
): Promise<PickedChanges | undefined> {
  const labels = SYNC_ACTION_LABELS[direction];
  const compareButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('git-compare'), tooltip: 'Open the comparison' };
  const toItem = (participant: SyncParticipant) => (change: PlannedSyncChange): SyncItem => ({
    label: `${ACTION_ICONS[change.action]} ${change.name}`,
    description: `${participant.listPrefix}${labels[change.action]} (${change.status}${change.status === 'Same' && change.note ? ` · ${change.note}` : ''}${change.properties ? `; ${propertyNote(change)}` : ''})`,
    // How its lakehouses and environment differ, on a line of its own.
    ...(change.status === 'Different' && change.note ? { detail: change.note } : {}),
    buttons: change.properties ? [compareButton, PROPERTIES_BUTTON] : [compareButton],
    participant,
    change,
  });
  const planOf = (p: SyncParticipant) => plans.get(p.info.kind)!;
  const items: SyncItem[] = participants.flatMap((p) => planOf(p).changes.map(toItem(p)));
  const same = participants.reduce((n, p) => n + planOf(p).same.length, 0);
  const skipped = participants.reduce((n, p) => n + planOf(p).skipped.length, 0);
  const picker = vscode.window.createQuickPick<SyncItem>();
  picker.title = `Fabric: Sync Workspace (${syncTitle(direction, workspaceLabel(workspace))})`;
  picker.placeholder =
    [
      `${items.length} to change`,
      same ? `${same} the same` : '',
      skipped ? `${skipped} left alone (not supported, not fetched or unsaved)` : '',
    ]
      .filter(Boolean)
      .join(', ') + '. Untick any to leave alone, then press Enter. The compare button shows the differences (Fabric on the left).';
  picker.canSelectMany = true;
  picker.ignoreFocusOut = true;
  picker.matchOnDescription = true;
  picker.items = items;
  picker.selectedItems = items;
  return new Promise((resolve) => {
    let accepted = false;
    picker.onDidTriggerItemButton(({ item, button }) => {
      void item.participant.openComparison(item.change, button === PROPERTIES_BUTTON);
    });
    picker.onDidAccept(() => {
      accepted = true;
      resolve(
        Object.fromEntries(
          KINDS_LISTED.map((k) => [k.kind, picker.selectedItems.filter((i) => i.participant.info.kind === k.kind).map((i) => i.change)]),
        ) as PickedChanges,
      );
      picker.hide();
    });
    picker.onDidHide(() => {
      if (!accepted) {
        resolve(undefined);
      }
      picker.dispose();
    });
    picker.show();
  });
}

async function confirmSync(
  workspace: ResolvedWorkspace,
  direction: SyncDirection,
  participants: readonly SyncParticipant[],
  plans: ReadonlyMap<ItemKind, SyncPlan>,
  picked: PickedChanges,
): Promise<boolean> {
  const labels = SYNC_ACTION_LABELS[direction];
  const byAction = (changes: readonly PlannedSyncChange[], prefix: string) =>
    SYNC_ACTION_ORDER.map((action) => [action, changes.filter((c) => c.action === action).map((c) => c.name)] as const)
      .filter(([, names]) => names.length)
      .map(([action, names]) => `${prefix}${labels[action]} ${names.length}: ${nameList(names)}.`);
  // Each kind's changes, headed by the kind unless they're notebooks' alone (the kind without a list prefix).
  const othersPicked = (p: SyncParticipant) => participants.some((o) => o !== p && picked[o.info.kind].length);
  const all = participants.flatMap((p) => picked[p.info.kind]);
  const deletes = all.some((c) => c.action === 'delete');
  const toWorkspace = direction === 'toWorkspace';
  const skipped = participants.flatMap((p) => plans.get(p.info.kind)!.skipped);
  const button = 'Sync';
  const choice = await ask('warning',
    toWorkspace ? `Make ${workspaceLabel(workspace)} match src/?` : `Make src/ match ${workspaceLabel(workspace)}?`,
    {
      modal: true,
      detail: [
        ...participants.flatMap((p) => byAction(picked[p.info.kind], p.listPrefix || othersPicked(p) ? `${capitalized(p.info.plural)}: ` : '')),
        !all.some((c) => c.action === 'overwrite')
          ? ''
          : toWorkspace
            ? `Changes made in ${workspaceLabel(workspace)} to the ${listOf(participants.map((p) => p.info.plural))} overwritten are lost.`
            : "Replaced local files lose changes you haven't uploaded. Source control can restore committed files.",
        deletes
          ? toWorkspace
            ? `Deleted in ${workspaceLabel(workspace)} for everyone using it. Fabric keeps them in the workspace's recycle bin only if it has one turned on.`
            : `Deleted local files (${participants.map((p) => p.localFolders).join(', ')}) are moved to the trash where possible.`
          : '',
        ...participants.flatMap((p) => p.confirmNotes?.(picked) ?? []),
        skipped.length ? `Left alone: ${nameList(skipped.map((s) => s.name))} (see the log for why).` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
    button,
  );
  return choice === button;
}

// ---------------------------------------------------------------------------------------
// Running

export interface SyncResult extends BulkResult {
  /** What was done to each item in `done`. */
  actions: Record<string, SyncAction>;
}

export interface RunSyncOptions extends BulkOptions {
  /** Points uploaded notebooks' references at the workspace's items (upload only). */
  references?: ReferenceMapper;
  /** Also writes the changed IDs to the uploaded notebooks' local files (see `SendOptions`). Off by default. */
  writeReferences?: boolean;
  /** Names downloaded notebooks' (and written IDs') lakehouses and environment in `<Name>.yaml` (see `DownloadOptions.names`). */
  names?: NameLookup;
}

/**
 * The notebooks among `changes` that an upload would change lakehouse or environment IDs in.
 * One that can't be read is left out: its upload fails anyway, saying why.
 */
async function idChangingNotebooks(root: vscode.Uri, changes: readonly PlannedSyncChange[], references: ReferenceMapper): Promise<string[]> {
  const names: string[] = [];
  for (const change of changes.filter((c) => c.action !== 'delete')) {
    try {
      const files = notebookFiles(root, change.name);
      // A notebook kept for source control only is uploaded as it is.
      if ((await previewIdChanges(files, await readNotebookContent(files), references)).length) {
        names.push(change.name);
      }
    } catch {
      // Reported by the upload.
    }
  }
  return names;
}

/** How one kind makes each part of its planned changes; each gets the changes for it, and runs them all (one failure doesn't stop the rest). */
interface ChangeRunners {
  /** Uploads (overwrite, create, properties). */
  upload(changes: readonly PlannedSyncChange[], options: BulkOptions): Promise<BulkResult>;
  deleteInFabric(changes: readonly PlannedSyncChange[], options: BulkOptions): Promise<BulkResult>;
  /** Downloads (overwrite, create, properties). */
  download(changes: readonly PlannedSyncChange[], options: BulkOptions): Promise<BulkResult>;
  /** Deletes the items' local files. */
  deleteLocal(changes: readonly PlannedSyncChange[], options: BulkOptions): Promise<BulkResult>;
}

/**
 * Makes planned changes of one kind, the same way for every kind: uploads then deletes in
 * Fabric, or downloads then deletes local files; deletes only if the transfers weren't
 * cancelled. Both count toward one progress total. Properties are brought into line by
 * uploading (which sets `<Name>.yaml`'s description and folder in Fabric) or downloading
 * (which writes Fabric's into `<Name>.yaml`) the item.
 */
async function runChanges(direction: SyncDirection, changes: readonly PlannedSyncChange[], options: BulkOptions, runners: ChangeRunners): Promise<SyncResult> {
  const transfers = changes.filter((c) => c.action !== 'delete');
  const deletes = changes.filter((c) => c.action === 'delete');
  const step = (offset: number): BulkOptions => ({
    isCancelled: options.isCancelled,
    concurrency: options.concurrency ?? BULK_CONCURRENCY,
    onProgress: (name, done) => options.onProgress?.(name, offset + done, changes.length),
  });
  const results: BulkResult[] = [];
  const transferred = await (direction === 'toWorkspace' ? runners.upload : runners.download)(transfers, step(0));
  results.push(transferred);
  if (deletes.length && !transferred.cancelled) {
    results.push(await (direction === 'toWorkspace' ? runners.deleteInFabric : runners.deleteLocal)(deletes, step(transfers.length)));
  }
  const result: SyncResult = { done: [], skipped: [], failed: [], cancelled: false, actions: {} };
  for (const r of results) {
    result.done.push(...r.done);
    result.skipped.push(...r.skipped);
    result.failed.push(...r.failed);
    result.cancelled ||= r.cancelled;
  }
  // Deletes not started because the transfers were cancelled.
  result.cancelled ||= deletes.length > 0 && results.length === 1;
  for (const name of result.done) {
    const change = changes.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (change) {
      result.actions[name] = change.action;
    }
  }
  return result;
}

/** Deletes items' local files one at a time with `remove`; one failure doesn't stop the rest. */
async function deleteEachLocally(deletes: readonly PlannedSyncChange[], options: BulkOptions, remove: (name: string) => Promise<void>): Promise<BulkResult> {
  const result: BulkResult = { done: [], skipped: [], failed: [], cancelled: false };
  let done = 0;
  for (const { name } of deletes) {
    if (options.isCancelled?.()) {
      result.cancelled = true;
      break;
    }
    try {
      await remove(name);
      result.done.push(name);
    } catch (err) {
      result[isWarning(err) ? 'skipped' : 'failed'].push({ name, reason: err instanceof Error ? err.message : String(err) });
    }
    options.onProgress?.(name, ++done, deletes.length);
  }
  return result;
}

/**
 * Makes the planned notebook changes (see `runChanges`). Downloads and uploads are recorded in
 * the history, sync state and notebook cache as the other commands record them; local deletes
 * close the notebooks' editors first.
 */
export function runSync(
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  direction: SyncDirection,
  changes: readonly PlannedSyncChange[],
  sources: readonly RemoteNotebook[],
  options: RunSyncOptions = {},
): Promise<SyncResult> {
  const notebookOf = (name: string) => sources.find((s) => s.notebook.displayName.toLowerCase() === name.toLowerCase())?.notebook;
  const notebooksOf = (changes: readonly PlannedSyncChange[]) => changes.map((c) => notebookOf(c.name)).filter((n) => n !== undefined);
  return runChanges(direction, changes, options, {
    upload: async (transfers, step) => {
      const plan = await planUploads(fabric, workspace.id, transfers.map((c) => notebookFiles(root, c.name)));
      const uploaded = await runUploads(fabric, workspace.id, plan.uploads, {
        ...step,
        references: options.references,
        writeReferences: options.writeReferences,
        workspaceName: workspace.name,
        names: options.names,
      });
      uploaded.skipped.push(...plan.skipped);
      return uploaded;
    },
    deleteInFabric: (deletes, step) => deleteNotebooks(fabric, workspace.id, notebooksOf(deletes), { ...step, root, workspaceName: workspace.name }),
    download: (transfers, step) => downloadNotebooks(fabric, root, workspace.id, notebooksOf(transfers), true, { ...step, workspaceName: workspace.name, names: options.names }),
    deleteLocal: (deletes, step) =>
      deleteEachLocally(deletes, step, async (name) => {
        const files = notebookFiles(root, name);
        await closeNotebookEditors(files);
        await deleteNotebook(fabric, files, workspace, undefined, 'Local Only');
      }),
  });
}

/**
 * Makes some of a parts-as-files kind's planned changes (see `runChanges`): uploads (planned
 * again, from the files as they are now), downloads, and deletes in Fabric or locally. Returns
 * what was done, with the items uploaded.
 */
export async function runPartsSync(
  kind: PartsKind,
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  direction: SyncDirection,
  changes: readonly PlannedSyncChange[],
  comparisons: readonly PartsComparison[],
  options: BulkOptions = {},
  transform?: UploadTransform,
  names?: NameLookup,
): Promise<SyncResult & { uploaded: { id: string; name: string }[] }> {
  const filesOf = (name: string) => partsItemFiles(kind.spec.kind, root, name);
  const remoteOf = (changes: readonly PlannedSyncChange[]) =>
    changes.map((c) => comparisons.find((e) => e.name.toLowerCase() === c.name.toLowerCase())?.source?.item).filter((e) => e !== undefined);
  const uploaded: { id: string; name: string }[] = [];
  const result = await runChanges(direction, changes, options, {
    upload: async (transfers, step) => {
      const plan = await planPartsUploads(kind, fabric, workspace.id, transfers.map((c) => filesOf(c.name)), transform);
      const sent = await uploadPartsItems(kind, fabric, workspace.id, plan.uploads, { ...step, workspaceName: workspace.name });
      sent.skipped.push(...plan.skipped);
      sent.ids.forEach((id, name) => uploaded.push({ id, name }));
      return sent;
    },
    deleteInFabric: (deletes, step) => deletePartsItems(kind, fabric, workspace.id, remoteOf(deletes), { ...step, root, workspaceName: workspace.name }),
    download: (transfers, step) => downloadPartsItems(kind, fabric, root, workspace.id, remoteOf(transfers), true, { ...step, workspaceName: workspace.name, names }),
    deleteLocal: (deletes, step) => deleteEachLocally(deletes, step, async (name) => void (await deleteLocalPartsItem(root, filesOf(name)))),
  });
  return { ...result, uploaded };
}

/** `runPartsSync` for environments. */
export function runEnvironmentSync(
  fabric: FabricClient,
  root: vscode.Uri,
  workspace: { id: string; name: string },
  direction: SyncDirection,
  changes: readonly PlannedSyncChange[],
  comparisons: readonly PartsComparison[],
  options: BulkOptions = {},
): Promise<SyncResult & { uploaded: { id: string; name: string }[] }> {
  return runPartsSync(ENVIRONMENT_KIND, fabric, root, workspace, direction, changes, comparisons, options);
}

/** Logs what was done item by item (each kind's result) and shows one summary, with the log a click away if anything was left out. */
function reportSync(workspace: ResolvedWorkspace, direction: SyncDirection, results: readonly (readonly [ItemKindInfo, SyncResult])[]): void {
  const log = getLogger();
  const verbs = DONE_VERBS[direction];
  const counts: string[] = [];
  for (const [info, result] of results) {
    result.done.forEach((name) => log.info(`Sync Workspace: ${info.label} "${name}" ${verbs[result.actions[name]] ?? 'synced'}`));
    result.skipped.forEach(({ name, reason }) => log.warn(`Sync Workspace: skipped ${info.label} "${name}": ${reason}`));
    result.failed.forEach(({ name, reason }) => log.error(`Sync Workspace: ${info.label} "${name}" failed: ${reason}`));
    const done = SYNC_ACTION_ORDER.map((action) => [action, result.done.filter((n) => result.actions[n] === action).length] as const)
      .filter(([, n]) => n)
      .map(([action, n]) => `${n} ${verbs[action]}`);
    if (done.length) {
      counts.push(`${info.plural} ${done.join(', ')}`);
    }
  }
  const total = (key: 'skipped' | 'failed') => results.reduce((n, [, r]) => n + r[key].length, 0);
  const cancelled = results.some(([, r]) => r.cancelled);
  const parts = [
    `Synced ${syncTitle(direction, workspaceLabel(workspace))}: ${counts.length ? counts.join('; ') : 'nothing changed'}.`,
    total('skipped') ? `${total('skipped')} skipped.` : '',
    total('failed') ? `${total('failed')} failed.` : '',
    cancelled ? 'Cancelled before the rest.' : '',
  ].filter(Boolean);
  if (!total('skipped') && !total('failed') && !cancelled) {
    notify('info', parts.join(' '));
    return;
  }
  notify('warning', parts.join(' '), ['Show Log'], () => log.show());
}
