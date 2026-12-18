/**
 * "Refresh Workspace Information": everything the extension can read about a Fabric
 * workspace, saved as `<Workspace Name>.json` (data, for copying and comparing) and
 * `<Workspace Name>.md` (the same, easy to read) in `.fabric-supersat/workspaces/<Workspace Name>/`
 * (a name that can't be a file name is encoded, see `workspaceFolderName`).
 *
 * Each section is fetched separately; one Fabric refuses (e.g. member roles without a
 * role that can see them) is listed under "Not available" instead of failing the rest.
 * The files are outputs only: no command acts on an ID read from them.
 *
 * No `vscode` dependency (local files come in through `LocalNotebooks` and
 * `LocalEnvironments`), so it can be unit-tested offline.
 */
import type { FabricClient, Item, JsonRecord, Notebook } from '../fabric/client';
import { mapLimit } from '../util/concurrency';
import {
  addFolderPaths,
  type FabricProperties,
  fetchNotebookSources,
  isOwnWorkspace,
  type NotebookSummary,
  type RemoteNotebook,
  summarizeNotebook,
} from '../notebooks/remote';
import { fence, mdText } from '../util/markdown';
import { toLf } from '../util/text';
import { stagingReport, type StagingSetReport } from '../dataflows/staging';
import { folderPathsOf, sameFolderPath } from '../notebooks/folders';
import type { ReferenceMapper } from '../notebooks/references';
import { type NameLookup, referenceDifferences, type YamlNames } from '../notebooks/referenceNames';
import type { CachedWorkspace } from '../items/cache';
import { readEnvironment } from '../notebooks/environment';
import {
  describeUses,
  ENVIRONMENT_RECOMMENDATION,
  type EnvironmentEntry,
  environmentUses,
  type LocalEnvironmentRef,
  type NotebookEnvironmentRef,
  UNKNOWN_USES_NOTE,
} from '../environments/uses';
import type { LocalEnvironments } from '../environments/files';
import { addEnvironmentFolderPaths, compareEnvironment, fetchEnvironmentSources, type RemoteEnvironment } from '../environments/remote';
import { DATAFLOW_PARTS } from '../dataflows/definition';
import { ITEM_KINDS } from '../items/kinds';
import type { PartsSpec } from '../items/parts/definition';
import type { LocalPartsItems } from '../items/parts/files';
import { addPartsFolderPaths, comparePartsItem, fetchPartsSources, type RemotePartsItem } from '../items/parts/remote';
import { compareSent } from '../items/parts/compare';
import type { UploadTransform } from '../items/parts/transfer';

export const METADATA_FORMAT_VERSION = 1;

/** How a notebook in Fabric compares with its local content file (`<Name>.py`, or source-only). */
export type LocalStatus = 'Same' | 'Different' | 'Only in Fabric' | 'Not Supported' | 'Not Fetched';
/** A local notebook with no notebook of the same name in the workspace. */
export const ONLY_LOCAL = 'Only Local';
/** How a notebook compares, local-only notebooks included. */
export type CompareStatus = LocalStatus | typeof ONLY_LOCAL;

export interface NotebookMetadata {
  id: string;
  name: string;
  folder?: string;
  description?: string;
  language?: string;
  kernel?: string;
  cells?: number;
  defaultLakehouse?: { id: string; name?: string; workspace: string };
  otherLakehouses?: { id: string; name?: string }[];
  environment?: { id: string; name?: string; workspace: string };
  warehouses?: { id: string; name?: string; type?: string }[];
  local?: LocalStatus;
  /** Why `local` is `Same` though the files differ, or how its lakehouses and environment differ (see `comparisonNote`). */
  localNote?: string;
  error?: string;
}

/** An environment in the workspace: Fabric's properties of it (e.g. `publishDetails`), and how it compares with `src/Environments`. */
export type EnvironmentMetadata = {
  id: string;
  name: string;
  folder?: string;
  description?: string;
  /** With environment details: how its content files compare with its local copy. */
  local?: LocalStatus;
  /** How its description and folder differ from `<Name>.yaml` (see `describePropertyDifferences`). */
  localNote?: string;
  /** Why it couldn't be fetched. */
  error?: string;
} & JsonRecord;

/** A dataflow in the workspace, and how it compares with `src/Dataflows`. */
export interface DataflowMetadata {
  id: string;
  name: string;
  folder?: string;
  description?: string;
  /** With dataflow details: how its content files compare with its local copy. */
  local?: LocalStatus;
  /** How its description and folder differ from `<Name>.yaml` (see `describePropertyDifferences`). */
  localNote?: string;
  /** Why it couldn't be fetched. */
  error?: string;
}

/** A local item (environment, dataflow) with no item of the same name in the workspace: folder and description from its `<Name>.yaml`. */
export interface OnlyLocalItem {
  name: string;
  folder?: string;
  description?: string;
  error?: string;
}

/** A local environment with no environment of the same name in the workspace. */
export type OnlyLocalEnvironment = OnlyLocalItem;

/**
 * A local notebook with no notebook of the same name in the workspace, as its local files
 * describe it: folder and description from `<Name>.yaml`, the rest from its content file (`<Name>.py`, or source-only `<Name>.sql`, `.scala`, `.r`).
 * `error` says which file couldn't be read.
 */
export type OnlyLocalNotebook = Omit<NotebookMetadata, 'id' | 'local' | 'localNote'>;

export interface WorkspaceMetadata {
  format: number;
  capturedAt: string;
  account?: string;
  workspace: { id: string; name: string } & JsonRecord;
  summary: {
    itemTypes: { type: string; count: number }[];
    notebookLanguages?: { language: string; count: number }[];
    /** Notebooks whose details weren't fetched because the download was cancelled. */
    notebooksCancelled?: number;
    local?: Record<CompareStatus, number>;
    /** Environments whose details weren't fetched because the download was cancelled. */
    environmentsCancelled?: number;
    /** With environment details: how the environments compare with `src/Environments`. */
    localEnvironments?: Record<CompareStatus, number>;
    /** Dataflows whose details weren't fetched because the download was cancelled. */
    dataflowsCancelled?: number;
    /** With dataflow details: how the dataflows compare with `src/Dataflows`. */
    localDataflows?: Record<CompareStatus, number>;
  };
  folders: { id: string; name: string; path: string }[];
  items: { id: string; name: string; type: string; description?: string; folder?: string }[];
  lakehouses: ({ id: string; name: string } & JsonRecord)[];
  warehouses: ({ id: string; name: string } & JsonRecord)[];
  environments: EnvironmentMetadata[];
  /** Local environments with no environment of the same name in the workspace. */
  onlyLocalEnvironments?: OnlyLocalEnvironment[];
  /** Every environment in the workspace, in `src/Environments` or used by a notebook, with its known uses and checks (see `environmentUses`). */
  environmentUses?: EnvironmentEntry[];
  /** The workspace's dataflows (missing in a report from before dataflows were kept). */
  dataflows?: DataflowMetadata[];
  /** Local dataflows with no dataflow of the same name in the workspace. */
  onlyLocalDataflows?: OnlyLocalItem[];
  /** The staging sets Fabric made for the workspace's dataflows, newest first (see `dataflows/staging.ts`); missing if the items couldn't be listed. */
  dataflowStaging?: StagingSetReport[];
  notebooks: NotebookMetadata[];
  /** Local notebooks with no notebook of the same name in the workspace. */
  onlyLocal?: OnlyLocalNotebook[];
  git?: JsonRecord;
  spark?: JsonRecord;
  roles?: { principal: string; type?: string; email?: string; role?: string }[];
  unavailable: { section: string; reason: string }[];
}

/** A project's local items of one kind, as far as comparing their properties needs. */
export interface LocalItems {
  names: readonly string[];
  /** A local item's properties from its `<Name>.yaml`; throws if the file is invalid. Without it, properties aren't compared. */
  readProperties?(name: string): Promise<LocalProperties>;
}

/** A local notebook's content file: `<Name>.py`, or a source-only `<Name>.sql`, `.scala` or `.r`. */
export interface LocalNotebookContent {
  /** Its file name, e.g. `Load.py`: its extension says which kind of file it is. */
  file: string;
  text: string;
}

/** The project's local notebooks, for comparing with the workspace. */
export interface LocalNotebooks extends LocalItems {
  /** A local notebook's content file and text, or `undefined` if it has none. */
  readContent(name: string): Promise<LocalNotebookContent | undefined>;
  /** A local notebook's lakehouse and environment names in its `<Name>.yaml`; throws if the file is invalid. */
  readNames?(name: string): Promise<YamlNames>;
}

/**
 * What comparing notebooks by what an upload would send needs (see `compareWithLocal`): the
 * upload's `ReferenceMapper` for the workspace (none when every setting keeps IDs), and the items
 * cache, to name the references that differ. Pass one wherever notebooks are compared (the
 * compare commands, `compareForSync`, Refresh Workspace Information's `CollectOptions.references`),
 * so they all agree on what is `Same`, which the sync state records.
 */
export interface ReferenceComparer {
  mapper?: Pick<ReferenceMapper, 'preview'>;
  lookup: NameLookup;
  /** The workspace compared with. */
  workspaceId: string;
}

/** How a notebook in Fabric compares with its local content file (see `compareWithLocal`). */
export interface NotebookComparison {
  status: LocalStatus;
  /**
   * `Same` only because uploading the local file would point its lakehouse and environment IDs
   * at the workspace's items, as Fabric's copy has them: the IDs it changes.
   */
  idsMatched?: string[];
  /** `Different`: how the lakehouses and environment it would upload differ from Fabric's, by name. */
  references?: string[];
  /**
   * `Same` as Fabric's file, but uploading it would change its lakehouse and environment IDs (e.g.
   * it was uploaded with a setting that keeps them, which now replaces them): the IDs it changes.
   */
  idsToChange?: string[];
}

/** A comparison's note for a list or message: why it's `Same` though the files differ, or how its references differ. */
export function comparisonNote(comparison: Pick<NotebookComparison, 'idsMatched' | 'references' | 'idsToChange'>): string | undefined {
  if (comparison.idsMatched?.length) {
    return SAME_IDS_NOTE;
  }
  if (comparison.idsToChange?.length) {
    return UPLOAD_CHANGES_IDS_NOTE;
  }
  return comparison.references?.length ? comparison.references.join('; ') : undefined;
}

/** The note on a notebook that is `Same` because its IDs differ only as an upload changes them. */
export const SAME_IDS_NOTE = 'IDs differ only as upload changes them';

/** The note on a notebook that is `Same` as Fabric's file, but whose IDs an upload would change. */
export const UPLOAD_CHANGES_IDS_NOTE = 'upload would change its IDs';

/** What's known about an item fetched from Fabric, for comparing: why it couldn't be fetched, or why it isn't supported. */
export interface FetchState {
  error?: string;
  unsupported?: string;
}

/** An item's properties as its `<Name>.yaml`, the source of truth, sets them: `''` where it doesn't (no description; the workspace root). */
export interface LocalProperties {
  description: string;
  folder: string;
}

/** A property (description or folder) that differs between Fabric and `<Name>.yaml`. */
export interface PropertyDifference {
  property: 'description' | 'folder';
  /** `<Name>.yaml`'s value (`''` if it doesn't set it). */
  local: string;
  fabric: string;
}

/** How a notebook's properties compare: the differences, or why they couldn't be compared. */
export interface PropertyComparison {
  differences: PropertyDifference[];
  /** `<Name>.yaml` couldn't be read (e.g. a YAML error). */
  error?: string;
}

export interface CollectOptions {
  /** Fetch each notebook's content: language, references, and comparison with `local`. */
  notebookDetails: boolean;
  memberRoles: boolean;
  concurrency: number;
  account?: string;
  local?: LocalNotebooks;
  /** Compares notebooks with `local` by what an upload would send too (see `compareWithLocal`). */
  references?: ReferenceComparer;
  /** Lists the environments' known uses (`environmentUses`): the project's environments, by name, and the items cache as it is. */
  environments?: { local: readonly string[]; cache: () => Promise<readonly CachedWorkspace[]> };
  /** Fetch each environment's definition, and compare it with `localEnvironments`. */
  environmentDetails?: boolean;
  /** The project's environments (`src/Environments`): compared with environment details, and listed if only local. */
  localEnvironments?: LocalEnvironments;
  /** Fetch each dataflow's definition, and compare it with `localDataflows`. */
  dataflowDetails?: boolean;
  /** The project's dataflows (`src/Dataflows`): compared with dataflow details, and listed if only local. */
  localDataflows?: LocalPartsItems;
  /** What uploading a dataflow would send (its references pointed at the workspace's items): compared instead of its files (see `compareSent`). */
  dataflowSent?: UploadTransform;
  onProgress?: (message: string) => void;
  isCancelled?: () => boolean;
}

/** What "Refresh Workspace Information" collected. */
export interface CollectedWorkspace {
  metadata: WorkspaceMetadata;
  /**
   * Every notebook in the workspace as fetched (with `notebookDetails`; cancelled ones
   * marked), or `undefined` if not fetched or the item list wasn't available, so it may
   * not be the whole workspace.
   */
  notebooks?: RemoteNotebook[];
  /** Every environment in the workspace as fetched (with `environmentDetails`), as `notebooks` is. */
  environments?: RemoteEnvironment[];
  /** Every dataflow in the workspace as fetched (with `dataflowDetails`), as `notebooks` is. */
  dataflows?: RemotePartsItem[];
}

export async function collectWorkspaceMetadata(
  client: FabricClient,
  workspace: { id: string; name: string },
  options: CollectOptions,
): Promise<CollectedWorkspace> {
  // Listed in the order sections are asked for, not the order they fail in (requests run at once).
  const failed: { order: number; section: string; reason: string }[] = [];
  let asked = 0;
  const attempt = async <T>(section: string, run: () => Promise<T>): Promise<T | undefined> => {
    const order = asked++;
    try {
      return await run();
    } catch (err) {
      failed.push({ order, section, reason: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  };
  const progress = options.onProgress ?? (() => undefined);

  progress('workspace and items');
  const [details, listedItems, folders = []] = await Promise.all([
    attempt('Workspace details', () => client.getWorkspace(workspace.id)),
    attempt('Items', () => client.listItems(workspace.id)),
    attempt('Folders', () => client.listFolders(workspace.id)),
  ]);
  const itemsListed = listedItems !== undefined;
  const items = listedItems ?? [];
  const folderPaths = folderPathsOf(folders);
  const itemsById = new Map(items.map((i) => [i.id.toLowerCase(), i]));
  const folderOf = (item: { folderId?: string }) => (item.folderId ? folderPaths.get(item.folderId) : undefined);

  // Everything else depends only on the items, so it is fetched at once; the client's limiter
  // decides how many requests actually run together.
  progress('lakehouses, warehouses, environments, settings and notebooks');
  const lakehouseItems = items.filter((i) => i.type === 'Lakehouse');
  const notebookItems = items.filter((i) => i.type === 'Notebook') as Item[];
  const environmentItems = items.filter((i) => i.type === 'Environment');
  const dataflowItems = items.filter((i) => i.type === ITEM_KINDS.dataflow.fabricType);
  const [lakehouseResults, warehouseList, environmentResults, git, spark, roleAssignments, remote = [], remoteEnvironments = [], remoteDataflows = []] = await Promise.all([
    mapLimit(lakehouseItems, options.concurrency, async (item) => {
      const [lakehouse, tables] = await Promise.all([
        attempt(`Lakehouse "${item.displayName}"`, () => client.getLakehouse(workspace.id, item.id)),
        client.listLakehouseTables(workspace.id, item.id).then(
          (value) => ({ value }),
          (err: unknown) => ({ unavailable: err instanceof Error ? err.message : String(err) }),
        ),
      ]);
      return {
        id: item.id,
        name: item.displayName,
        ...(lakehouse?.properties && typeof lakehouse.properties === 'object' ? (lakehouse.properties as JsonRecord) : {}),
        ...('value' in tables ? { tables: tables.value } : { tablesUnavailable: tables.unavailable }),
      };
    }),
    attempt('Warehouses', () => client.listWarehouses(workspace.id)),
    mapLimit(
      environmentItems,
      options.concurrency,
      async (item) => {
        const environment = await attempt(`Environment "${item.displayName}"`, () => client.getEnvironment(workspace.id, item.id));
        return {
          id: item.id,
          name: item.displayName,
          ...(environment?.properties && typeof environment.properties === 'object' ? (environment.properties as JsonRecord) : {}),
        };
      },
    ),
    attempt('Git connection', () => client.getGitConnection(workspace.id)),
    attempt('Spark settings', () => client.getSparkSettings(workspace.id)),
    options.memberRoles ? attempt('Member roles', () => client.listRoleAssignments(workspace.id)) : undefined,
    options.notebookDetails && notebookItems.length
      ? fetchNotebookSources(client, workspace.id, notebookItems as unknown as Notebook[], {
          concurrency: options.concurrency,
          isCancelled: options.isCancelled,
          onProgress: (name, done, total) => progress(`notebook ${done}/${total} (${name})`),
        })
      : undefined,
    options.environmentDetails && environmentItems.length
      ? fetchEnvironmentSources(client, workspace.id, environmentItems, {
          concurrency: options.concurrency,
          isCancelled: options.isCancelled,
          onProgress: (name, done, total) => progress(`environment ${done}/${total} (${name})`),
        })
      : undefined,
    options.dataflowDetails && dataflowItems.length
      ? fetchPartsSources(DATAFLOW_PARTS, client, workspace.id, dataflowItems, {
          concurrency: options.concurrency,
          isCancelled: options.isCancelled,
          onProgress: (name, done, total) => progress(`dataflow ${done}/${total} (${name})`),
        })
      : undefined,
  ]);
  const lakehouses = lakehouseResults.filter((l): l is NonNullable<typeof l> => !!l);
  const warehouses = (warehouseList ?? []).map((w) => ({
    id: String(w.id),
    name: String(w.displayName),
    ...(w.properties && typeof w.properties === 'object' ? (w.properties as JsonRecord) : {}),
  }));
  // Folder paths for comparing properties: an item in a folder that wasn't listed has no known folder.
  const pathOf = async (folderId: string | undefined) => {
    const path = folderId ? folderPaths.get(folderId) : '';
    if (path === undefined) {
      throw new Error(`Folder ${folderId} not listed.`);
    }
    return path;
  };
  await addFolderPaths(remote, pathOf);
  await addEnvironmentFolderPaths(remoteEnvironments, pathOf);
  await addPartsFolderPaths(remoteDataflows, pathOf);
  const dataflows = await describePartsItems(DATAFLOW_PARTS, dataflowItems, remoteDataflows, folderOf, !!options.dataflowDetails, options.localDataflows, options.dataflowSent);
  const environments = await describeEnvironments(
    environmentResults.filter((e): e is NonNullable<typeof e> => !!e),
    environmentItems, remoteEnvironments, folderOf, options);
  const remoteById = new Map(remote.map((r) => [r.notebook.id, r]));
  const nameOf = (id: string) => itemsById.get(id.toLowerCase())?.displayName;
  const workspaceLabel = (id?: string) => (isOwnWorkspace(id, workspace.id) ? 'this workspace' : id!);
  const own = (id?: string) => isOwnWorkspace(id, workspace.id);
  /** What a notebook's header says, with the names of the items it refers to (those in this workspace). */
  const describe = (summary: NotebookSummary): Partial<NotebookMetadata> => ({
    language: summary.language,
    kernel: summary.kernel,
    cells: summary.cells,
    defaultLakehouse: summary.defaultLakehouse && {
      id: summary.defaultLakehouse.id,
      name: summary.defaultLakehouse.name ?? (own(summary.defaultLakehouse.workspaceId) ? nameOf(summary.defaultLakehouse.id) : undefined),
      workspace: workspaceLabel(summary.defaultLakehouse.workspaceId),
    },
    otherLakehouses: summary.otherLakehouses.length ? summary.otherLakehouses.map((id) => ({ id, name: nameOf(id) })) : undefined,
    environment: summary.environment && {
      id: summary.environment.id,
      name: own(summary.environment.workspaceId) ? nameOf(summary.environment.id) : undefined,
      workspace: workspaceLabel(summary.environment.workspaceId),
    },
    warehouses: summary.warehouses.length ? summary.warehouses.map((w) => ({ ...w, name: nameOf(w.id) })) : undefined,
  });

  const notebooks: NotebookMetadata[] = [];
  const notebookEnvironments: NotebookEnvironmentRef[] = [];
  for (const item of notebookItems) {
    const entry: NotebookMetadata = {
      id: item.id,
      name: item.displayName,
      folder: folderOf(item),
      description: item.description || undefined,
    };
    const source = remoteById.get(item.id);
    if (source?.error) {
      entry.error = source.error;
    }
    if (source?.language) {
      entry.language = source.language;
    }
    if (source?.gitPath && source.gitText !== undefined) {
      const summary = summarizeNotebook(source.gitPath, source.gitText);
      Object.assign(entry, describe(summary), { language: source.language ?? summary.language });
      if (summary.environment) {
        notebookEnvironments.push({ notebook: item.displayName, ...summary.environment });
      }
    }
    if (options.notebookDetails && options.local) {
      const compared = await compareWithLocal(source, options.local, options.references);
      entry.local = compared.status;
      const note = comparisonNote(compared);
      if (note) {
        entry.localNote = note;
      }
    }
    notebooks.push(entry);
  }
  notebooks.sort((a, b) => a.name.localeCompare(b.name));

  const fabricNames = new Set(notebookItems.map((n) => n.displayName.toLowerCase()));
  // Without the item list, every local notebook would look local-only.
  const local = options.local;
  const onlyLocal =
    itemsListed && local
      ? await Promise.all(
          local.names
            .filter((n) => !fabricNames.has(n.toLowerCase()))
            .sort((a, b) => a.localeCompare(b))
            .map((name) => describeLocalNotebook(name, local, describe)),
        )
      : undefined;

  const onlyLocalEnvironments =
    itemsListed && options.localEnvironments ? await describeLocalOnly(environmentItems, options.localEnvironments) : undefined;
  const onlyLocalDataflows = itemsListed && options.localDataflows ? await describeLocalOnly(dataflowItems, options.localDataflows) : undefined;

  const uses =
    options.environments &&
    environmentUses({
      workspace,
      environments: itemsListed ? items.filter((i) => i.type === 'Environment').map((i) => ({ id: i.id, name: i.displayName })) : undefined,
      localEnvironments: options.environments.local,
      notebooks: options.notebookDetails && itemsListed ? notebookEnvironments : undefined,
      localNotebooks: local ? await localEnvironmentRefs(local, workspace.id, options.references) : [],
      defaultEnvironment: defaultEnvironmentOf(spark),
      cache: await options.environments.cache(),
    });

  const metadata: WorkspaceMetadata = {
    format: METADATA_FORMAT_VERSION,
    capturedAt: new Date().toISOString(),
    ...(options.account ? { account: options.account } : {}),
    workspace: { ...(details ?? {}), id: workspace.id, name: workspace.name },
    summary: { itemTypes: countBy(items.map((i) => i.type)).map(([type, count]) => ({ type, count })) },
    folders: [...folders]
      .map((f) => ({ id: f.id, name: f.displayName, path: folderPaths.get(f.id) ?? f.displayName }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    items: items
      .map((i) => ({ id: i.id, name: i.displayName, type: i.type, description: i.description || undefined, folder: folderOf(i) }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)),
    lakehouses: lakehouses.sort((a, b) => a.name.localeCompare(b.name)),
    warehouses: warehouses.sort((a, b) => a.name.localeCompare(b.name)),
    environments: environments.sort((a, b) => a.name.localeCompare(b.name)),
    ...(onlyLocalEnvironments ? { onlyLocalEnvironments } : {}),
    ...(uses ? { environmentUses: uses } : {}),
    dataflows: dataflows.sort((a, b) => a.name.localeCompare(b.name)),
    ...(onlyLocalDataflows ? { onlyLocalDataflows } : {}),
    ...(itemsListed
      ? {
          dataflowStaging: stagingReport(items, (id) => {
            const found = lakehouses.find((l) => l.id === id);
            return !found ? undefined : 'tables' in found ? { names: found.tables.map((t) => String(t.name)) } : { unavailable: found.tablesUnavailable };
          }),
        }
      : {}),
    notebooks,
    ...(onlyLocal ? { onlyLocal } : {}),
    ...(git ? { git } : {}),
    ...(spark ? { spark } : {}),
    ...(roleAssignments ? { roles: roleAssignments.map(describeRole) } : {}),
    unavailable: failed.sort((a, b) => a.order - b.order).map(({ section, reason }) => ({ section, reason })),
  };
  const cancelled = remote.filter((r) => r.cancelled).length;
  if (cancelled) {
    metadata.summary.notebooksCancelled = cancelled;
  }
  const environmentsCancelled = remoteEnvironments.filter((r) => r.cancelled).length;
  if (environmentsCancelled) {
    metadata.summary.environmentsCancelled = environmentsCancelled;
  }
  if (options.environmentDetails && options.localEnvironments) {
    metadata.summary.localEnvironments = countStatuses(
      environments.map((e) => e.local),
      onlyLocalEnvironments?.length ?? 0,
    );
  }
  const dataflowsCancelled = remoteDataflows.filter((r) => r.cancelled).length;
  if (dataflowsCancelled) {
    metadata.summary.dataflowsCancelled = dataflowsCancelled;
  }
  if (options.dataflowDetails && options.localDataflows) {
    metadata.summary.localDataflows = countStatuses(
      dataflows.map((d) => d.local),
      onlyLocalDataflows?.length ?? 0,
    );
  }
  if (options.notebookDetails) {
    metadata.summary.notebookLanguages = countBy(notebooks.map((n) => n.language ?? 'not fetched')).map(([language, count]) => ({
      language,
      count,
    }));
  }
  if (options.notebookDetails && options.local) {
    metadata.summary.local = countStatuses(
      notebooks.map((n) => n.local),
      onlyLocal?.length ?? 0,
    );
  }
  return {
    metadata,
    notebooks: options.notebookDetails && itemsListed ? remote : undefined,
    ...(options.environmentDetails && itemsListed ? { environments: remoteEnvironments } : {}),
    ...(options.dataflowDetails && itemsListed ? { dataflows: remoteDataflows } : {}),
  };
}

/** How many items have each status (`Not Fetched` for none), with `onlyLocal` local-only ones. */
function countStatuses(statuses: readonly (LocalStatus | undefined)[], onlyLocal: number): Record<CompareStatus, number> {
  const counts: Record<CompareStatus, number> = {
    Same: 0,
    Different: 0,
    'Only in Fabric': 0,
    'Not Supported': 0,
    'Not Fetched': 0,
    [ONLY_LOCAL]: onlyLocal,
  };
  for (const status of statuses) {
    counts[status ?? 'Not Fetched']++;
  }
  return counts;
}

/**
 * The workspace's environments: Fabric's properties of each (`getEnvironment`; if it refused,
 * that's listed as not available), its folder and description, and with environment
 * details, how it compares with `src/Environments`: its content files (`compareEnvironment`),
 * then its description and folder against `<Name>.yaml`.
 */
async function describeEnvironments(
  results: readonly ({ id: string; name: string } & JsonRecord)[],
  items: readonly Item[],
  sources: readonly RemoteEnvironment[],
  folderOf: (item: { folderId?: string }) => string | undefined,
  options: Pick<CollectOptions, 'environmentDetails' | 'localEnvironments'>,
): Promise<EnvironmentMetadata[]> {
  const local = options.localEnvironments;
  const environments: EnvironmentMetadata[] = [];
  for (const result of results) {
    const item = items.find((i) => i.id === result.id);
    const entry: EnvironmentMetadata = {
      ...result,
      id: result.id,
      name: result.name,
      ...(item && folderOf(item) ? { folder: folderOf(item) } : {}),
      ...(item?.description ? { description: item.description } : {}),
    };
    if (options.environmentDetails && local) {
      const source = sources.find((s) => s.item.id === result.id);
      const found = localName(local, result.name);
      const files = source && !source.error && found !== undefined ? await local.readFiles(found) : undefined;
      entry.local = compareEnvironment(source, files);
      if (source?.error) {
        entry.error = source.error;
      }
      if (entry.local === 'Same' || entry.local === 'Different') {
        const note = describePropertyDifferences(await compareItemProperties(result.name, source?.properties, local));
        if (note) {
          entry.localNote = note;
        }
      }
    }
    environments.push(entry);
  }
  return environments;
}

/**
 * A workspace's items of a parts-as-files kind (here, dataflows): each one's folder and
 * description, and with `details`, how it compares with `local`: its content files, then its
 * description and folder against `<Name>.yaml`.
 */
async function describePartsItems(
  spec: PartsSpec,
  items: readonly Item[],
  sources: readonly RemotePartsItem[],
  folderOf: (item: { folderId?: string }) => string | undefined,
  details: boolean,
  local: LocalPartsItems | undefined,
  sent?: UploadTransform,
): Promise<DataflowMetadata[]> {
  const entries: DataflowMetadata[] = [];
  for (const item of items) {
    const folder = folderOf(item);
    const entry: DataflowMetadata = { id: item.id, name: item.displayName, ...(folder ? { folder } : {}), ...(item.description ? { description: item.description } : {}) };
    if (details && local) {
      const source = sources.find((s) => s.item.id === item.id);
      const found = localName(local, item.displayName);
      const files = source && !source.error && found !== undefined ? await local.readFiles(found) : undefined;
      const compared = await compareSent(spec, found ?? item.displayName, comparePartsItem(spec, source, files), source?.files, files, sent);
      entry.local = compared.status;
      if (source?.error) {
        entry.error = source.error;
      }
      if (entry.local === 'Same' || entry.local === 'Different') {
        const note = [compared.note, describePropertyDifferences(await compareItemProperties(item.displayName, source?.properties, local))].filter(Boolean).join('; ');
        if (note) {
          entry.localNote = note;
        }
      }
    }
    entries.push(entry);
  }
  return entries;
}

/** The local items with no item of the same name in the workspace, as their `<Name>.yaml` describes them. */
async function describeLocalOnly(items: readonly Item[], local: LocalItems): Promise<OnlyLocalItem[]> {
  const fabricNames = new Set(items.map((i) => i.displayName.toLowerCase()));
  const entries: OnlyLocalItem[] = [];
  for (const name of local.names.filter((n) => !fabricNames.has(n.toLowerCase())).sort((a, b) => a.localeCompare(b))) {
    const entry: OnlyLocalItem = { name };
    try {
      const properties = await local.readProperties?.(name);
      if (properties?.folder) {
        entry.folder = properties.folder;
      }
      if (properties?.description) {
        entry.description = properties.description;
      }
    } catch (err) {
      entry.error = `${name}.yaml: ${err instanceof Error ? err.message : String(err)}`;
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * How a notebook in Fabric compares with its local content file: the same as what downloading
 * it would write (Fabric's Git-format file, `.py` or source-only), or not. A local file of
 * another kind than Fabric's (e.g. a `.py` where Fabric has a `.sql`) is different.
 *
 * With `references`, a `.py` that differs is also the same if uploading it would send exactly
 * Fabric's file: its lakehouse and environment IDs pointed at the workspace's items as the
 * upload settings say (`idsMatched`). Otherwise the attachments it would upload that differ
 * from Fabric's are named (`references`).
 */
export async function compareWithLocal(
  source: RemoteNotebook | undefined,
  local: LocalNotebooks,
  references?: ReferenceComparer,
): Promise<NotebookComparison> {
  const fetched = source && { error: source.error, unsupported: source.unsupported };
  const name = source && localName(local, source.notebook.displayName);
  const needsLocal = !!fetched && !fetched.error && !fetched.unsupported && source.gitText !== undefined;
  const content = needsLocal && name !== undefined ? await local.readContent(name) : undefined;
  const fabric = source?.gitText === undefined ? undefined : { file: source.gitPath ?? '', text: source.gitText };
  // Line endings don't count: a local file may have CRLF (e.g. git on Windows).
  const status = compareContent(fetched, fabric, content, (a, b) => extensionOf(a.file) === extensionOf(b.file) && toLf(a.text) === toLf(b.text));
  // Only a .py's references are pointed at the workspace's on upload (source-only files are sent as they are).
  const compared = status === 'Different' || (status === 'Same' && !!references?.mapper);
  if (!compared || !references || !fabric || !content || extensionOf(fabric.file) !== 'py' || extensionOf(content.file) !== 'py') {
    return { status };
  }
  try {
    const names = await readNamesIfValid(local, name!);
    const sent = references.mapper ? await references.mapper.preview(content.text, names) : undefined;
    const ours = sent?.py ?? content.text;
    const sendsFabrics = toLf(ours) === toLf(fabric.text);
    if (status === 'Same') {
      return sent?.replaced.length && !sendsFabrics ? { status, idsToChange: sent.replaced } : { status };
    }
    if (sent?.replaced.length && sendsFabrics) {
      return { status: 'Same', idsMatched: sent.replaced };
    }
    const differences = await referenceDifferences(toLf(ours), toLf(fabric.text), references.lookup, references.workspaceId, names);
    return { status, ...(differences.length ? { references: differences } : {}) };
  } catch {
    // A header that can't be read: compared as text only.
    return { status };
  }
}

/** A local notebook's `.yaml` names, or `undefined` if it can't be read (e.g. a YAML error): the IDs are then named by the cache only. */
async function readNamesIfValid(local: LocalNotebooks, name: string): Promise<YamlNames | undefined> {
  try {
    return await local.readNames?.(name);
  } catch {
    return undefined;
  }
}

/** A file name's extension, lower case (`py` for `notebook-content.py`). */
function extensionOf(file: string): string {
  return file.includes('.') ? file.split('.').pop()!.toLowerCase() : '';
}

/**
 * How an item in Fabric compares with its local copy, for any kind of item: `Not Fetched`
 * if it wasn't (or `fabric` is missing), `Not Supported` if it isn't, `Only in Fabric` if
 * there's no local content, else `Same` or `Different` as `same` decides.
 */
export function compareContent<T>(
  fetched: FetchState | undefined,
  fabric: T | undefined,
  local: T | undefined,
  same: (fabric: T, local: T) => boolean,
): LocalStatus {
  if (!fetched || fetched.error) {
    return 'Not Fetched';
  }
  if (fetched.unsupported) {
    return 'Not Supported';
  }
  if (fabric === undefined) {
    return 'Not Fetched';
  }
  if (local === undefined) {
    return 'Only in Fabric';
  }
  return same(fabric, local) ? 'Same' : 'Different';
}

/** The local item with Fabric's name `name` (exactly, else ignoring case, as Fabric matches names), if any. */
export function localName(local: Pick<LocalItems, 'names'>, name: string): string | undefined {
  return local.names.find((n) => n === name) ?? local.names.find((n) => n.toLowerCase() === name.toLowerCase());
}

/**
 * How an item's description and folder in Fabric compare with its `<Name>.yaml`, the source of
 * truth (a value it doesn't set is `''`: no description, the workspace root): they differ if
 * Fabric's isn't the same (folders as paths, ignoring case). Properties not known (`fabric`
 * undefined, or its folder undefined) aren't compared.
 */
export function compareProperties(fabric: FabricProperties | undefined, local: LocalProperties): PropertyDifference[] {
  if (!fabric) {
    return [];
  }
  const differences: PropertyDifference[] = [];
  if (local.description !== fabric.description) {
    differences.push({ property: 'description', local: local.description, fabric: fabric.description });
  }
  if (fabric.folder !== undefined && !sameFolderPath(local.folder, fabric.folder)) {
    differences.push({ property: 'folder', local: local.folder, fabric: fabric.folder });
  }
  return differences;
}

/**
 * Compares the properties of a notebook that is in both places (see `compareProperties`).
 * Nothing to compare if it isn't local, wasn't fetched, or `local` can't read properties.
 */
export function comparePropertiesWithLocal(source: RemoteNotebook | undefined, local: LocalNotebooks): Promise<PropertyComparison> {
  return compareItemProperties(source?.notebook.displayName, source?.properties, local);
}

/**
 * Compares the properties of an item of any kind that is in both places (see
 * `compareProperties`): `name` is its name in Fabric, `fabric` its properties there.
 * Nothing to compare if it isn't local, its properties weren't fetched, or `local` can't read properties.
 */
export async function compareItemProperties(
  name: string | undefined,
  fabric: FabricProperties | undefined,
  local: LocalItems,
): Promise<PropertyComparison> {
  const found = name === undefined ? undefined : localName(local, name);
  if (!fabric || found === undefined || !local.readProperties) {
    return { differences: [] };
  }
  try {
    return { differences: compareProperties(fabric, await local.readProperties(found)) };
  } catch (err) {
    return { differences: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/** Property differences for a message or list: e.g. `description and folder differ`. */
export function describePropertyDifferences({ differences, error }: PropertyComparison): string {
  if (error) {
    return 'its .yaml properties file can\'t be read';
  }
  const names = differences.map((d) => d.property);
  return names.length ? `${names.join(' and ')} differ${names.length === 1 ? 's' : ''}` : '';
}

/**
 * The project's notebooks' environments, as their headers give them, named by their
 * `<Name>.yaml` for an ID the items cache can't name. With `references`, whether uploading a
 * `.py` to the workspace would still leave its environment in another workspace (`preview`);
 * a source-only notebook is uploaded as it is. A notebook whose files can't be read is left out.
 */
export async function localEnvironmentRefs(local: LocalNotebooks, workspaceId: string, references?: ReferenceComparer): Promise<LocalEnvironmentRef[]> {
  const refs: LocalEnvironmentRef[] = [];
  for (const name of local.names) {
    try {
      const content = await local.readContent(name);
      const environment = content && summarizeNotebook(content.file, content.text).environment;
      if (!content || !environment) {
        continue;
      }
      const names = await readNamesIfValid(local, name);
      const ref: LocalEnvironmentRef = { notebook: name, ...environment, ...(names?.environment[0] ? { name: names.environment[0] } : {}) };
      if (references?.mapper && content.file.endsWith('.py')) {
        const uploaded = readEnvironment((await references.mapper.preview(content.text, names)).py);
        ref.elsewhereWhenUploaded = !!uploaded && !isOwnWorkspace(uploaded.workspaceId, workspaceId);
      }
      refs.push(ref);
    } catch {
      // Unreadable: its comparison says why.
    }
  }
  return refs;
}

/** The workspace's default environment, by name, from its Spark settings. */
export function defaultEnvironmentOf(spark: JsonRecord | undefined): string | undefined {
  const environment = spark?.environment;
  const name = environment && typeof environment === 'object' ? (environment as JsonRecord).name : undefined;
  return typeof name === 'string' && name ? name : undefined;
}

/** A local-only notebook as its `<Name>.yaml` and content file (`<Name>.py`, or source-only) describe it (see `OnlyLocalNotebook`). */
async function describeLocalNotebook(
  name: string,
  local: LocalNotebooks,
  describe: (summary: NotebookSummary) => Partial<NotebookMetadata>,
): Promise<OnlyLocalNotebook> {
  const entry: OnlyLocalNotebook = { name };
  const errors: string[] = [];
  const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
  if (local.readProperties) {
    try {
      const properties = await local.readProperties(name);
      entry.folder = properties.folder || undefined;
      entry.description = properties.description || undefined;
    } catch (err) {
      errors.push(`${name}.yaml: ${reason(err)}`);
    }
  }
  try {
    const content = await local.readContent(name);
    if (content !== undefined) {
      Object.assign(entry, describe(summarizeNotebook(content.file, content.text)));
    }
  } catch (err) {
    errors.push(`${name}: ${reason(err)}`);
  }
  if (errors.length) {
    entry.error = errors.join('; ');
  }
  return entry;
}

function describeRole(r: JsonRecord): NonNullable<WorkspaceMetadata['roles']>[number] {
  const principal = (r.principal && typeof r.principal === 'object' ? r.principal : {}) as JsonRecord;
  const user = (principal.userDetails && typeof principal.userDetails === 'object' ? principal.userDetails : {}) as JsonRecord;
  return {
    principal: String(principal.displayName ?? principal.id ?? r.id ?? 'unknown'),
    type: typeof principal.type === 'string' ? principal.type : undefined,
    email: typeof user.userPrincipalName === 'string' ? user.userPrincipalName : undefined,
    role: typeof r.role === 'string' ? r.role : undefined,
  };
}

function countBy(values: readonly string[]): [string, number][] {
  const counts = new Map<string, number>();
  values.forEach((v) => counts.set(v, (counts.get(v) ?? 0) + 1));
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ---------------------------------------------------------------------------------------
// metadata.md

/** The metadata as an easy-to-read Markdown page: summaries first, then each item type, then copyable lists. */
export function renderMetadataMarkdown(m: WorkspaceMetadata, jsonFile = 'the .json file next to it'): string {
  const out: string[] = [];
  const line = (text = '') => out.push(text);
  const table = (headers: string[], rows: Cell[][]) => {
    if (!rows.length) {
      line('None.');
      line();
      return;
    }
    line(`| ${headers.join(' | ')} |`);
    line(`| ${headers.map(() => '---').join(' | ')} |`);
    rows.forEach((r) => line(`| ${r.map(cell).join(' | ')} |`));
    line();
  };
  const code = (text: string, language = '') => {
    fence(text, language).forEach((l) => line(l));
    line();
  };

  line(`# ${mdText(m.workspace.name)}`);
  line();
  line(`Fabric workspace information, refreshed ${mdText(m.capturedAt)}${m.account ? ` as ${mdText(m.account)}` : ''}.`);
  line(`Generated by Fabric Supersat: run "Refresh Workspace Information" again to refresh it. The same data is in ${mdText(jsonFile)}.`);
  line();

  line('## Summary');
  line();
  const notFetched = [
    m.summary.notebooksCancelled && `${m.summary.notebooksCancelled} notebook${m.summary.notebooksCancelled === 1 ? '' : 's'}`,
    m.summary.environmentsCancelled && `${m.summary.environmentsCancelled} environment${m.summary.environmentsCancelled === 1 ? '' : 's'}`,
  ].filter(Boolean);
  if (notFetched.length) {
    line(`**Cancelled**: details of ${notFetched.join(' and ')} weren't fetched. Run "Refresh Workspace Information" again for a complete page.`);
    line();
  }
  const total = m.summary.itemTypes.reduce((sum, t) => sum + t.count, 0);
  table(
    ['Item type', 'Count'],
    [...m.summary.itemTypes.map((t) => [t.type, t.count]), [{ md: '**Total**' }, { md: `**${total}**` }]],
  );
  if (m.summary.notebookLanguages) {
    line('Notebooks by language:');
    line();
    table(['Language', 'Count'], m.summary.notebookLanguages.map((l) => [l.language, l.count]));
  }
  if (m.summary.local) {
    line('Notebooks compared with `src/Notebooks` (the same if downloading would write the local file, or uploading it would send Fabric\'s):');
    line();
    table(
      ['Status', 'Count'],
      Object.entries(m.summary.local)
        .filter(([, count]) => count)
        .map(([status, count]) => [status, count]),
    );
  }
  if (m.summary.localEnvironments) {
    line('Environments compared with `src/Environments` (their files under `Setting/` and `Libraries/`, line endings aside):');
    line();
    table(
      ['Status', 'Count'],
      Object.entries(m.summary.localEnvironments)
        .filter(([, count]) => count)
        .map(([status, count]) => [status, count]),
    );
  }
  if (m.summary.localDataflows) {
    line('Dataflows compared with `src/Dataflows` (`mashup.pq`, `queryMetadata.json` by its settings, and `.mdf` files):');
    line();
    table(
      ['Status', 'Count'],
      Object.entries(m.summary.localDataflows)
        .filter(([, count]) => count)
        .map(([status, count]) => [status, count]),
    );
  }
  const workspaceRows: [string, unknown][] = [
    ['Name', m.workspace.name],
    ['ID', m.workspace.id],
    ['Type', m.workspace.type],
    ['Description', m.workspace.description],
    ['Capacity ID', m.workspace.capacityId],
    ['Capacity region', m.workspace.capacityRegion],
    ['Domain ID', m.workspace.domainId],
  ];
  if (m.git) {
    const details = (m.git.gitProviderDetails ?? {}) as JsonRecord;
    workspaceRows.push(
      ['Git connection', m.git.gitConnectionState],
      ['Git provider', details.gitProviderType],
      ['Git repository', [details.ownerName ?? details.organizationName, details.projectName, details.repositoryName].filter(Boolean).join('/')],
      ['Git branch', details.branchName],
      ['Git folder', details.directoryName],
    );
  }
  table(
    ['Workspace', ''],
    workspaceRows.filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]),
  );
  const environmentWarnings = (m.environmentUses ?? []).filter((e) => e.notes.some((n) => n.level === 'warning')).length;
  if (environmentWarnings) {
    line(`**${environmentWarnings} environment${environmentWarnings === 1 ? ' needs' : 's need'} a look** (see [Environment uses](#environment-uses)).`);
    line();
  }
  if (m.unavailable.length) {
    line(`**${m.unavailable.length} section${m.unavailable.length === 1 ? '' : 's'} not available** (see the end of this page).`);
    line();
  }

  if (m.folders.length) {
    line('## Folders');
    line();
    code(m.folders.map((f) => f.path).join('\n'));
  }

  line('## Notebooks');
  line();
  const onlyLocal = m.onlyLocal ?? [];
  const reference = (r: { id: string; name?: string; workspace: string } | undefined) =>
    r && `${r.name ?? r.id}${r.workspace === 'this workspace' ? '' : ` (workspace ${r.workspace})`}`;
  const details = (n: OnlyLocalNotebook): Cell[] => [
    n.name,
    n.folder,
    n.language ?? (n.error ? `error: ${n.error}` : undefined),
    reference(n.defaultLakehouse),
    reference(n.environment),
  ];
  // With no notebooks in the workspace, local-only ones still show their details.
  if (m.notebooks.some((n) => n.language) || (!m.notebooks.length && onlyLocal.some((n) => n.language))) {
    table(
      ['Name', 'Folder', 'Language', 'Default lakehouse', 'Environment', 'Local'],
      [...m.notebooks.map((n): Cell[] => [...details(n), n.local && (n.localNote ? `${n.local} (${n.localNote})` : n.local)]), ...onlyLocal.map((n): Cell[] => [...details(n), ONLY_LOCAL])],
    );
  } else if (onlyLocal.length) {
    // Not compared without notebook details, but local-only notebooks are still listed.
    table(
      ['Name', 'Folder', 'Description', 'Local'],
      [
        ...m.notebooks.map((n): Cell[] => [n.name, n.folder, n.description, undefined]),
        ...onlyLocal.map((n): Cell[] => [n.name, n.folder, n.description ?? (n.error ? `error: ${n.error}` : undefined), ONLY_LOCAL]),
      ],
    );
  } else {
    table(['Name', 'Folder', 'Description'], m.notebooks.map((n) => [n.name, n.folder, n.description]));
  }

  line('## Lakehouses');
  line();
  for (const l of m.lakehouses) {
    line(`### ${mdText(l.name)}`);
    line();
    const sql = (l.sqlEndpointProperties ?? {}) as JsonRecord;
    table(
      ['', ''],
      [
        ['ID', l.id],
        ['SQL analytics endpoint ID', sql.id as string],
        ['SQL endpoint status', sql.provisioningStatus as string],
        ['Default schema', l.defaultSchema as string],
      ].filter(([, v]) => v),
    );
    for (const [label, value] of [
      ['SQL connection string', sql.connectionString],
      ['OneLake tables path', l.oneLakeTablesPath],
      ['OneLake files path', l.oneLakeFilesPath],
    ] as const) {
      if (typeof value === 'string' && value) {
        line(`${label}:`);
        line();
        code(value);
      }
    }
    if (Array.isArray(l.tables)) {
      table(
        ['Table', 'Type', 'Format', 'Location'],
        (l.tables as JsonRecord[]).map((t) => [t.name as string, t.type as string, t.format as string, t.location as string]),
      );
    } else if (l.tablesUnavailable) {
      line(`Tables not available: ${cell(l.tablesUnavailable as string)}`);
      line();
    }
  }
  if (!m.lakehouses.length) {
    line('None.');
    line();
  }

  line('## Warehouses');
  line();
  table(
    ['Name', 'ID', 'Connection string'],
    m.warehouses.map((w) => [w.name, w.id, w.connectionString as string]),
  );

  line('## Environments');
  line();
  const publishState = (e: EnvironmentMetadata) => ((e.publishDetails ?? {}) as JsonRecord).state as string | undefined;
  const onlyLocalEnvironments = m.onlyLocalEnvironments ?? [];
  if (m.summary.localEnvironments || onlyLocalEnvironments.length) {
    // Compared (or local-only ones to list): a Local column, as for notebooks.
    const status = (e: EnvironmentMetadata): Cell =>
      e.local && `${e.local}${e.localNote ? ` (${e.localNote})` : ''}${e.error ? `: ${e.error}` : ''}`;
    table(
      ['Name', 'Folder', 'ID', 'Publish state', 'Local'],
      [
        ...m.environments.map((e): Cell[] => [e.name, e.folder, e.id, publishState(e), status(e)]),
        ...onlyLocalEnvironments.map((e): Cell[] => [e.name, e.folder ?? (e.error ? `error: ${e.error}` : undefined), undefined, undefined, ONLY_LOCAL]),
      ],
    );
  } else {
    table(['Name', 'Folder', 'ID', 'Publish state'], m.environments.map((e) => [e.name, e.folder, e.id, publishState(e)]));
  }

  if (m.environmentUses) {
    renderEnvironmentUses(m.environmentUses, line, table);
  }

  line('## Dataflows');
  line();
  const dataflows = m.dataflows ?? [];
  const onlyLocalDataflows = m.onlyLocalDataflows ?? [];
  if (m.summary.localDataflows || onlyLocalDataflows.length) {
    const status = (d: DataflowMetadata): Cell => d.local && `${d.local}${d.localNote ? ` (${d.localNote})` : ''}${d.error ? `: ${d.error}` : ''}`;
    table(
      ['Name', 'Folder', 'ID', 'Local'],
      [
        ...dataflows.map((d): Cell[] => [d.name, d.folder, d.id, status(d)]),
        ...onlyLocalDataflows.map((d): Cell[] => [d.name, d.folder ?? (d.error ? `error: ${d.error}` : undefined), undefined, ONLY_LOCAL]),
      ],
    );
  } else {
    table(['Name', 'Folder', 'ID'], dataflows.map((d) => [d.name, d.folder, d.id]));
  }
  if (m.dataflowStaging?.length) {
    renderDataflowStaging(m.dataflowStaging, line, table);
  }

  line('## All items');
  line();
  table(['Type', 'Name', 'Folder', 'Description', 'ID'], m.items.map((i) => [i.type, i.name, i.folder, i.description, i.id]));

  if (m.roles) {
    line('## Member roles');
    line();
    table(['Principal', 'Type', 'Email', 'Role'], m.roles.map((r) => [r.principal, r.type, r.email, r.role]));
  }

  if (m.spark) {
    line('## Spark settings');
    line();
    code(JSON.stringify(m.spark, undefined, 2), 'json');
  }

  line('## Copyable lists');
  line();
  for (const { type } of m.summary.itemTypes) {
    const names = m.items.filter((i) => i.type === type);
    line(`${mdText(type)} names:`);
    line();
    code(names.map((i) => i.name).join('\n'));
  }
  line('All items as CSV (type, name, ID):');
  line();
  code(['type,name,id', ...m.items.map((i) => [i.type, i.name, i.id].map(csv).join(','))].join('\n'), 'csv');

  if (m.unavailable.length) {
    line('## Not available');
    line();
    table(['Section', 'Reason'], m.unavailable.map((u) => [u.section, u.reason]));
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/** The staging sets Fabric made for the workspace's dataflows: the newest kept (while it has dataflows), the others for Delete Old Dataflow Staging Items. */
function renderDataflowStaging(sets: readonly StagingSetReport[], line: (text?: string) => void, table: (headers: string[], rows: Cell[][]) => void): void {
  line('### Staging items');
  line();
  line("The staging lakehouses and warehouses Fabric made for this workspace's dataflows, newest first. One set serves every dataflow; Fabric leaves the old ones behind.");
  line();
  const tables = (s: StagingSetReport): Cell =>
    !s.tables ? undefined
      : 'unavailable' in s.tables ? `not available: ${s.tables.unavailable}`
      : `${s.tables.count}${s.tables.other.length ? ` (⚠ not named as staging names its tables: ${s.tables.other.join(', ')})` : ''}`;
  table(
    ['Made', 'Items', 'Lakehouse tables', 'Set'],
    sets.map((s): Cell[] => [s.made, s.items.map((i) => `${i.name} (${i.type})`).join(', '), tables(s), s.kept ? 'Newest: kept' : 'Old']),
  );
  const old = sets.filter((s) => !s.kept).length;
  if (old) {
    const none = sets.every((s) => !s.kept) ? ' The workspace has no dataflows, so none is kept.' : '';
    line(`${old} old set${old === 1 ? '' : 's'}.${none} "Delete Old Dataflow Staging Items" lists the old sets, with what is known about each, and deletes those you pick.`);
    line();
  }
}

/** The "Environment uses" section: each environment's known uses and checks. */
function renderEnvironmentUses(entries: readonly EnvironmentEntry[], line: (text?: string) => void, table: (headers: string[], rows: Cell[][]) => void): void {
  line('### Environment uses');
  line();
  line(mdText(`Recommended: ${ENVIRONMENT_RECOMMENDATION}`));
  line();
  line(mdText(UNKNOWN_USES_NOTE));
  line();
  table(
    ['Environment', 'Workspace', 'src/Environments', 'Used by', 'Checks'],
    entries.map((e) => [
      e.name ?? e.id,
      e.inWorkspace ? 'this workspace' : e.workspace ?? e.workspaceId,
      e.local ? 'yes' : 'no',
      describeUses(e.uses),
      e.notes.map((n) => (n.level === 'warning' ? `⚠ ${n.text}` : n.text)).join('; '),
    ]),
  );
}

/** A table cell's value: text (shown as it is), a number, nothing, or Markdown written by this file (`md`). */
type Cell = string | number | undefined | { md: string };

/** A Markdown table cell: one line, shown exactly as it is (see `mdText`), unless it is the extension's own Markdown. */
function cell(value: Cell): string {
  if (value === undefined || value === '') {
    return '';
  }
  return typeof value === 'object' ? value.md : mdText(value);
}

function csv(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
