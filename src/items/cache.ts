/**
 * The items cache's data: every workspace the user can see, with all its items and folders,
 * as last listed from Fabric, in one file (see `itemsCache.ts` for where it is kept and when it
 * is refreshed): its format, lookups, grouping for pickers, renames (`findRenames`) and
 * workspace labels (`workspaceLabels`). Used to show names for the IDs in notebook headers, and
 * for pickers, which list it at once instead of asking Fabric each time. No `vscode`
 * dependency.
 */
import type { Folder, Item, JsonRecord, Workspace } from '../fabric/client';

/** A cached workspace's own properties. */
export interface CachedWorkspaceInfo {
  id: string;
  displayName: string;
  /** `Personal`, `Workspace` or `AdminWorkspace` (see `Workspace.type`). */
  type: string;
  capacityId?: string;
}

/** A cached item: any type (notebook, lakehouse, environment…). */
export interface CachedItem {
  id: string;
  displayName: string;
  type: string;
  folderId?: string;
}

/** One workspace as listed from Fabric: its properties, every item and every folder. */
export interface CachedWorkspace {
  workspace: CachedWorkspaceInfo;
  /** Sorted by type, then name. */
  items: CachedItem[];
  /** Sorted by name. */
  folders: Folder[];
  /** When it was listed with these contents (a refresh that finds nothing changed keeps the time). */
  listedAt: string;
}

/** The whole cache, as its file holds it. */
export interface Cache {
  /** When every workspace was last listed (a full refresh), if ever. */
  lastFullRefreshAt?: string;
  /** By lowercase workspace ID. */
  workspaces: Map<string, CachedWorkspace>;
}

/** An item found in the cache, with the workspace it is in. */
export interface FoundItem {
  item: CachedItem;
  workspace: CachedWorkspaceInfo;
}

/** The items of one type in one workspace, for a picker grouped by workspace. */
export interface WorkspaceItems {
  workspace: CachedWorkspaceInfo;
  /** Sorted by name. */
  items: CachedItem[];
}

/** The selected workspace, listed first: matched by ID when it's known, else by name. */
export interface SelectedWorkspace {
  id?: string;
  name?: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The workspace ID Fabric's samples use for "the notebook's own workspace", which names none. */
export const ALL_ZEROS_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Whether `id` is a real Fabric workspace or item ID: a GUID, not all zeros. Only such IDs
 * name a cache file, so a strange ID can't make a path.
 */
export function isFabricId(id: string | undefined): id is string {
  return !!id && GUID.test(id) && id !== ALL_ZEROS_ID;
}

export function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** The workspace properties kept in the cache, from a listed workspace or `getWorkspace`'s response. */
export function workspaceInfo(workspace: Workspace | JsonRecord): CachedWorkspaceInfo | undefined {
  const { id, displayName, type, capacityId } = workspace as Record<string, unknown>;
  if (typeof id !== 'string' || typeof displayName !== 'string') {
    return undefined;
  }
  return {
    id,
    displayName,
    type: typeof type === 'string' ? type : '',
    ...(typeof capacityId === 'string' && capacityId ? { capacityId } : {}),
  };
}

/** A workspace's cache entry from what Fabric listed, sorted so equal contents give equal text. */
export function cachedWorkspace(workspace: CachedWorkspaceInfo, items: readonly Item[], folders: readonly Folder[], listedAt: string): CachedWorkspace {
  return {
    workspace: { ...workspace },
    items: items
      .map((i) => ({ id: i.id, displayName: i.displayName, type: i.type, ...(i.folderId ? { folderId: i.folderId } : {}) }))
      .sort((a, b) => compareText(a.type, b.type) || compareText(a.displayName, b.displayName) || compareText(a.id, b.id)),
    folders: folders
      .map((f) => ({ id: f.id, displayName: f.displayName, ...(f.parentFolderId ? { parentFolderId: f.parentFolderId } : {}) }))
      .sort((a, b) => compareText(a.displayName, b.displayName) || compareText(a.id, b.id)),
    listedAt,
  };
}

/** Whether two entries have the same contents, whenever they were listed. */
export function sameContents(a: CachedWorkspace, b: CachedWorkspace): boolean {
  return JSON.stringify({ ...a, listedAt: '' }) === JSON.stringify({ ...b, listedAt: '' });
}

/** The cache file's text: when everything was last listed, then every workspace, by name then ID, so equal caches give equal text. */
export function serializeCache({ lastFullRefreshAt, workspaces }: Cache): string {
  const sorted = [...workspaces.values()].sort(
    (a, b) => compareText(a.workspace.displayName.toLowerCase(), b.workspace.displayName.toLowerCase()) || compareText(a.workspace.id, b.workspace.id),
  );
  return `${JSON.stringify({ ...(lastFullRefreshAt ? { lastFullRefreshAt } : {}), workspaces: sorted }, undefined, 2)}\n`;
}

/**
 * The cache from its file's text, or `undefined` if it isn't a cache file. Workspaces and
 * items with missing or odd fields are dropped, as is a second entry for the same workspace,
 * and a `lastFullRefreshAt` that isn't a date.
 */
export function parseCache(text: string): Cache | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const record = asRecord(data);
  const workspaces = record?.workspaces;
  if (!Array.isArray(workspaces)) {
    return undefined;
  }
  const cache = new Map<string, CachedWorkspace>();
  for (const value of workspaces) {
    const entry = parseCachedWorkspace(value);
    if (entry && !cache.has(entry.workspace.id.toLowerCase())) {
      cache.set(entry.workspace.id.toLowerCase(), entry);
    }
  }
  return { ...(isDate(record?.lastFullRefreshAt) ? { lastFullRefreshAt: record.lastFullRefreshAt } : {}), workspaces: cache };
}

/** One workspace's entry, as read from the cache file, or `undefined` if it isn't one. */
function parseCachedWorkspace(value: unknown): CachedWorkspace | undefined {
  const record = asRecord(value);
  const workspace = record && workspaceInfo(asRecord(record.workspace) ?? {});
  if (!record || !workspace || !isFabricId(workspace.id) || !isDate(record.listedAt) || !Array.isArray(record.items) || !Array.isArray(record.folders)) {
    return undefined;
  }
  const items = record.items.flatMap((v): Item[] => {
    const i = asRecord(v);
    return i && isString(i.id) && isString(i.displayName) && isString(i.type)
      ? [{ id: i.id, displayName: i.displayName, type: i.type, workspaceId: workspace.id, ...(isString(i.folderId) ? { folderId: i.folderId } : {}) }]
      : [];
  });
  const folders = record.folders.flatMap((v): Folder[] => {
    const f = asRecord(v);
    return f && isString(f.id) && isString(f.displayName)
      ? [{ id: f.id, displayName: f.displayName, ...(isString(f.parentFolderId) ? { parentFolderId: f.parentFolderId } : {}) }]
      : [];
  });
  return cachedWorkspace(workspace, items, folders, record.listedAt);
}

/**
 * Whether a cache listed at `listedAt` is recent enough (listed less than `maxAgeMs` ago) to
 * skip refreshing it. A time in the future isn't trusted: the clock or the file is wrong.
 */
export function isRecent(listedAt: string | undefined, now: number, maxAgeMs: number): boolean {
  const time = listedAt ? Date.parse(listedAt) : NaN;
  return !Number.isNaN(time) && time <= now && now - time < maxAgeMs;
}

/** The item with ID `id` (of `type`, if given) in any of the workspaces, with its workspace. */
export function findItemById(workspaces: Iterable<CachedWorkspace>, id: string, type?: string): FoundItem | undefined {
  for (const entry of workspaces) {
    const item = entry.items.find((i) => sameId(i.id, id) && (!type || i.type === type));
    if (item) {
      return { item, workspace: entry.workspace };
    }
  }
  return undefined;
}

/** What a refresh saw renamed: items and workspaces listed before and after with the same ID. */
export interface CacheRenames {
  /** Items whose name changed (any type). */
  items: { id: string; type: string; workspaceId: string; from: string; to: string }[];
  /** Workspaces whose label (`workspaceLabels`) changed: renamed, or another with the same name came or went. */
  workspaces: { id: string; from: string; to: string }[];
}

/** What changed name between two listings of the cache (`before`, `after`); not what was added or removed. */
export function findRenames(before: readonly CachedWorkspace[], after: readonly CachedWorkspace[]): CacheRenames {
  const renames: CacheRenames = { items: [], workspaces: [] };
  const oldLabels = workspaceLabels(before.map((w) => w.workspace));
  const newLabels = workspaceLabels(after.map((w) => w.workspace));
  for (const next of after) {
    const key = next.workspace.id.toLowerCase();
    const previous = before.find((w) => w.workspace.id.toLowerCase() === key);
    if (!previous) {
      continue;
    }
    const [from, to] = [oldLabels.get(key), newLabels.get(key)];
    if (from !== undefined && to !== undefined && from !== to) {
      renames.workspaces.push({ id: next.workspace.id, from, to });
    }
    for (const item of next.items) {
      const old = previous.items.find((i) => sameId(i.id, item.id) && i.type === item.type);
      if (old && old.displayName !== item.displayName) {
        renames.items.push({ id: item.id, type: item.type, workspaceId: next.workspace.id, from: old.displayName, to: item.displayName });
      }
    }
  }
  return renames;
}

/** The workspaces named `name` (ignoring case, as Fabric compares workspace names). */
export function workspacesNamed(workspaces: Iterable<CachedWorkspace>, name: string): CachedWorkspace[] {
  const key = name.toLowerCase();
  return [...workspaces].filter((w) => w.workspace.displayName.toLowerCase() === key);
}

/**
 * The items of `type` in each workspace, for a picker: workspaces with at least one, the
 * selected workspace first, then by name; each workspace's items sorted by name.
 */
export function groupItemsByWorkspace(workspaces: Iterable<CachedWorkspace>, type: string, selected?: SelectedWorkspace): WorkspaceItems[] {
  const isSelected = (w: CachedWorkspaceInfo) =>
    selected?.id ? sameId(w.id, selected.id) : !!selected?.name && w.displayName.toLowerCase() === selected.name.toLowerCase();
  return [...workspaces]
    .map((entry) => ({
      workspace: entry.workspace,
      items: entry.items.filter((i) => i.type === type).sort((a, b) => a.displayName.localeCompare(b.displayName)),
    }))
    .filter((g) => g.items.length)
    .sort((a, b) => Number(isSelected(b.workspace)) - Number(isSelected(a.workspace)) || a.workspace.displayName.localeCompare(b.workspace.displayName));
}

/**
 * How to show each workspace (by lowercase ID) where workspaces are told apart by name: its
 * name, with the start of its ID added only when another workspace has the same name
 * (ignoring case, as Fabric compares them), e.g. `Finance (3f2a9c1e)`. If that isn't enough
 * to tell them apart, the whole ID is added.
 */
export function workspaceLabels(workspaces: Iterable<{ id: string; displayName: string }>): Map<string, string> {
  const all = [...workspaces];
  const byName = new Map<string, { id: string; displayName: string }[]>();
  for (const w of all) {
    const key = w.displayName.toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), w]);
  }
  const labels = new Map<string, string>();
  for (const group of byName.values()) {
    const short = new Set(group.map((w) => shortId(w.id)));
    for (const w of group) {
      labels.set(
        w.id.toLowerCase(),
        group.length === 1 ? w.displayName : `${w.displayName} (${short.size === group.length ? shortId(w.id) : w.id.toLowerCase()})`,
      );
    }
  }
  return labels;
}

/** The start of an ID, enough to tell workspaces with the same name apart. */
export function shortId(id: string): string {
  return id.slice(0, 8).toLowerCase();
}

/** Ordinal comparison, so the order (and the file's text) is the same on every machine. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}
