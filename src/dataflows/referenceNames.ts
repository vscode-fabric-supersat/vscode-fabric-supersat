/**
 * The names of a dataflow's lakehouses and warehouses, as its `<Name>.yaml` keeps them: an
 * easier-to-read view of the IDs in its `mashup.pq` (see `references.ts`), which stay what
 * Fabric uses. As notebooks keep theirs (`notebooks/referenceNames.ts`). No `vscode` dependency.
 *
 *     lakehouses:
 *       - { query: "Orders_DataDestination", name: "Bronze", workspace: "Sales (dev)" }
 *     warehouses:
 *       - { query: "Sales", name: "Reporting", workspace: "Sales (dev)" }
 *
 * Each entry names the item a query refers to by ID, the query given by its name; a query
 * that refers to two lakehouses has two entries for it, in the order the IDs appear. A
 * reference by name (a destination in "current workspace" mode: `workspaceId = "."`, then
 * `lakehouseName` or `displayName`) has no ID, so no entry: it already says its name.
 *
 * Each is named by the items cache, looking for its ID in the workspace navigated to before it.
 * One the cache can't name keeps what the `.yaml` says for it, unless that is another item.
 * Names are never sent to Fabric. Saving `<Name>.yaml` applies the names the save changed to
 * the `mashup.pq` (`diffDataflowNames`, `namesToMashup`): the item's ID and its workspace's,
 * only those IDs' text, so the rest of the file is kept byte for byte.
 *
 * `toCurrentWorkspace` turns destinations by ID into destinations by name in the dataflow's
 * own workspace, as the portal writes them when "current workspace" is picked.
 */
import { type CachedWorkspace, type FoundItem, workspaceLabels } from '../items/cache';
import { findByName, type Lookup, type NameLookup, nameKey, type ReferenceName, type Refresh, type ResolvedItem, sameName } from '../notebooks/referenceNames';
import { applyEdits, type DataflowReference, findDataflowReferences } from './references';

/** The `<Name>.yaml` keys that hold a dataflow's names. */
export type DataflowNameSection = 'lakehouses' | 'warehouses';

export const DATAFLOW_NAME_SECTIONS: readonly DataflowNameSection[] = ['lakehouses', 'warehouses'];

/** The Fabric item type each section names. */
export const DATAFLOW_SECTION_TYPES: Readonly<Record<DataflowNameSection, 'Lakehouse' | 'Warehouse'>> = { lakehouses: 'Lakehouse', warehouses: 'Warehouse' };

const sectionOf = (type: 'Lakehouse' | 'Warehouse'): DataflowNameSection => (type === 'Lakehouse' ? 'lakehouses' : 'warehouses');

/** One reference, by name: its query, and the item's name and its workspace's. */
export interface DataflowName extends ReferenceName {
  query: string;
}

/** The names in each section of a dataflow's `<Name>.yaml`. */
export type DataflowYamlNames = Record<DataflowNameSection, DataflowName[]>;

/** One reference by ID in `mashup.pq`, keyed by its query and its place among the query's references of its type. */
export interface DataflowSlot {
  key: string;
  query: string;
  id: string;
  workspaceId?: string;
  reference: DataflowReference;
  /** Its name from the items cache, or (aligned) the `.yaml`'s; `undefined` if neither. */
  name?: ReferenceName;
}

export type DataflowSlots = Record<DataflowNameSection, DataflowSlot[]>;

/** The key of the `n`th (from 0) entry or reference of a query, in a section. */
const slotKey = (query: string, n: number) => `${query.toLowerCase()}\n${n}`;

/** Each entry with its key: its query and its place among the section's entries for that query. */
function keyed<T extends { query: string }>(entries: readonly T[]): { key: string; entry: T }[] {
  const counts = new Map<string, number>();
  return entries.map((entry) => {
    const query = entry.query.toLowerCase();
    const n = counts.get(query) ?? 0;
    counts.set(query, n + 1);
    return { key: slotKey(entry.query, n), entry };
  });
}

/** The references by ID in `pq`, by section, unnamed. */
export function dataflowSlots(pq: string): DataflowSlots {
  const slots: DataflowSlots = { lakehouses: [], warehouses: [] };
  for (const section of DATAFLOW_NAME_SECTIONS) {
    const references = findDataflowReferences(pq).filter((r) => sectionOf(r.type) === section);
    slots[section] = keyed(references.map((r) => ({ query: r.queryName, r }))).map(({ key, entry }) => ({
      key,
      query: entry.query,
      id: entry.r.id,
      ...(entry.r.workspaceId ? { workspaceId: entry.r.workspaceId } : {}),
      reference: entry.r,
    }));
  }
  return slots;
}

/** The IDs `pq` refers to, by section (for renames). */
export function dataflowIds(pq: string): Record<DataflowNameSection, string[]> {
  const slots = dataflowSlots(pq);
  return { lakehouses: slots.lakehouses.map((s) => s.id), warehouses: slots.warehouses.map((s) => s.id) };
}

/**
 * The references by ID in `pq`, each named by the items cache in the workspace navigated to
 * before it (`ownWorkspaceId` if none: the dataflow's own), refreshed if it isn't found.
 */
export async function namesFromMashup(pq: string, lookup: NameLookup, ownWorkspaceId?: string): Promise<DataflowSlots> {
  const slots = dataflowSlots(pq);
  const found = new Map<string, FoundItem | undefined>();
  // One at a time: the first miss refreshes the workspace, which the rest then find.
  for (const slot of [...slots.lakehouses, ...slots.warehouses]) {
    const key = `${slot.reference.type}/${slot.id.toLowerCase()}`;
    if (!found.has(key)) {
      found.set(key, await lookup.findById(slot.id, { workspaceId: slot.workspaceId ?? ownWorkspaceId, type: slot.reference.type }));
    }
  }
  const labels = workspaceLabels((await lookup.workspaces()).map((w) => w.workspace));
  const named = (slot: DataflowSlot): DataflowSlot => {
    const item = found.get(`${slot.reference.type}/${slot.id.toLowerCase()}`);
    return item ? { ...slot, name: { name: item.item.displayName, workspace: labels.get(item.workspace.id.toLowerCase()) ?? item.workspace.displayName } } : slot;
  };
  return { lakehouses: slots.lakehouses.map(named), warehouses: slots.warehouses.map(named) };
}

/** Finds a `.yaml` name as an item of a type: `findByName` over the cached workspaces. */
export type FindDataflowName = (ref: ReferenceName, type: string) => Lookup;

export function dataflowNameFinder(workspaces: readonly CachedWorkspace[]): FindDataflowName {
  return (ref, type) => findByName(workspaces, ref, type);
}

/**
 * The slots of a section, each with its name from the cache or, where the cache can't name it,
 * the `.yaml` entry for the same query and place, unless `find` finds that entry as another
 * item (then it's left unnamed).
 */
function alignSection(slots: readonly DataflowSlot[], existing: readonly DataflowName[], type: string, find?: FindDataflowName): DataflowSlot[] {
  const byKey = new Map(keyed(existing).map(({ key, entry }) => [key, entry]));
  return slots.map((slot) => {
    if (slot.name) {
      return slot;
    }
    const entry = byKey.get(slot.key);
    const lookup = entry && find?.(entry, type);
    const other = lookup && 'item' in lookup && lookup.item.id.toLowerCase() !== slot.id.toLowerCase();
    return entry && !other ? { ...slot, name: { name: entry.name, workspace: entry.workspace } } : slot;
  });
}

/** Every section aligned as `alignSection` does (with `existing` the `.yaml`'s names). */
export function alignDataflowNames(slots: DataflowSlots, existing: DataflowYamlNames, find?: FindDataflowName): DataflowSlots {
  return {
    lakehouses: alignSection(slots.lakehouses, existing.lakehouses, 'Lakehouse', find),
    warehouses: alignSection(slots.warehouses, existing.warehouses, 'Warehouse', find),
  };
}

/** What the `.yaml` would say if it matched the aligned slots, and the IDs left without a name. */
export function slotYamlNames(aligned: DataflowSlots): { names: DataflowYamlNames; unnamed: string[] } {
  const names = (section: DataflowNameSection) => aligned[section].flatMap((s) => (s.name ? [{ query: s.query, ...s.name }] : []));
  const unnamed = [...aligned.lakehouses, ...aligned.warehouses].filter((s) => !s.name).map((s) => s.id);
  return { names: { lakehouses: names('lakehouses'), warehouses: names('warehouses') }, unnamed: [...new Set(unnamed)] };
}

/** Where a dataflow's `.yaml` names and its `mashup.pq` disagree (`compareDataflowNames`). */
export interface DataflowNamesComparison {
  differences: string[];
  /** Names not found (and what to refresh before looking again): they may only be missing from the cache. */
  refresh: Refresh[];
}

const label = (ref: ReferenceName) => `"${ref.name}" (${ref.workspace})`;
const typeLabel = (section: DataflowNameSection) => (section === 'lakehouses' ? 'lakehouse' : 'warehouse');

/**
 * Whether a dataflow's `.yaml` names (`yaml`) say what its `mashup.pq` does (`slots`, named by
 * the cache): each reference the cache names must have an entry for its query and place with
 * that name (or one `find` finds as its item), and each entry must be for a reference. A
 * reference the cache can't name agrees with an entry `find` doesn't find as another item, or
 * with none, as `writeDataflowNames` leaves it.
 */
export function compareDataflowNames(slots: DataflowSlots, yaml: DataflowYamlNames, find: FindDataflowName): DataflowNamesComparison {
  const differences: string[] = [];
  const refresh: Refresh[] = [];
  for (const section of DATAFLOW_NAME_SECTIONS) {
    const type = DATAFLOW_SECTION_TYPES[section];
    const what = typeLabel(section);
    const entries = new Map(keyed(yaml[section]).map(({ key, entry }) => [key, entry]));
    const lookups = new Map([...entries].map(([key, entry]) => [key, find(entry, type)]));
    for (const slot of slots[section]) {
      const entry = entries.get(slot.key);
      const lookup = lookups.get(slot.key);
      entries.delete(slot.key);
      const foundId = lookup && 'item' in lookup ? lookup.item.id : undefined;
      const same = entry && ((slot.name && sameName(slot.name, entry)) || (foundId && foundId.toLowerCase() === slot.id.toLowerCase()));
      if (same) {
        continue;
      }
      if (!slot.name) {
        // Unnamed: an entry that isn't another item is the name kept for it.
        if (entry && foundId) {
          differences.push(`Query "${slot.query}": mashup.pq has ${what} ID ${slot.id}, which the items cache can't name, the names have ${label(entry)}`);
        }
        continue;
      }
      if (lookup && 'refresh' in lookup && lookup.refresh) {
        refresh.push(lookup.refresh);
      }
      const why = lookup && 'reason' in lookup ? ` (${lookup.reason})` : '';
      differences.push(`Query "${slot.query}": mashup.pq has ${what} ${label(slot.name)}, the names have ${entry ? `${label(entry)}${why}` : 'none'}`);
    }
    for (const entry of entries.values()) {
      differences.push(`Query "${entry.query}": the names have ${what} ${label(entry)}, but mashup.pq has no ${what} by ID there`);
    }
  }
  return { differences, refresh: [...new Set(refresh)] };
}

/** One name a save changed: the reference at `key` (its query and place) is to be this item. */
export interface DataflowNameChange {
  section: DataflowNameSection;
  key: string;
  to: DataflowName;
}

/**
 * What changed between the names `before` and `after` a save: each entry that is new or names
 * another item than the entry for the same query and place before. Entries removed change
 * nothing (a reference can't be removed by its name). `undefined` if nothing changed.
 */
export function diffDataflowNames(before: DataflowYamlNames, after: DataflowYamlNames): DataflowNameChange[] | undefined {
  const changes: DataflowNameChange[] = [];
  for (const section of DATAFLOW_NAME_SECTIONS) {
    const old = new Map(keyed(before[section]).map(({ key, entry }) => [key, entry]));
    for (const { key, entry } of keyed(after[section])) {
      const was = old.get(key);
      if (!was || !sameName(was, entry)) {
        changes.push({ section, key, to: entry });
      }
    }
  }
  return changes.length ? changes : undefined;
}

/** The names `namesToMashup` needs found, with their types. */
export function dataflowNamesToFind(changes: readonly DataflowNameChange[]): { ref: ReferenceName; type: string }[] {
  return changes.map((c) => ({ ref: c.to, type: DATAFLOW_SECTION_TYPES[c.section] }));
}

/**
 * The `mashup.pq` with the changed names applied: each changed reference's item ID set to the
 * item found (`resolved`, by `nameKey`) and the workspace navigated to before it set to the
 * item's workspace. Only those IDs' text changes. `problems`: changes for a query and place
 * that has no reference by ID (nothing applied for those).
 */
export function namesToMashup(
  pq: string,
  changes: readonly DataflowNameChange[],
  resolved: ReadonlyMap<string, ResolvedItem>,
): { pq: string; changes: string[]; problems: string[] } {
  const slots = dataflowSlots(pq);
  const edits = new Map<number, { end: number; text: string }>();
  const described: string[] = [];
  const problems: string[] = [];
  for (const change of changes) {
    const what = typeLabel(change.section);
    const slot = slots[change.section].find((s) => s.key === change.key);
    if (!slot) {
      problems.push(`query "${change.to.query}" has no ${what} by ID in mashup.pq to point at ${label(change.to)}`);
      continue;
    }
    const item = resolved.get(nameKey(change.to, DATAFLOW_SECTION_TYPES[change.section]));
    if (!item) {
      continue;
    }
    const { reference } = slot;
    let changed = false;
    if (item.id.toLowerCase() !== reference.id.toLowerCase()) {
      edits.set(reference.idSpan.start, { end: reference.idSpan.end, text: item.id });
      changed = true;
    }
    if (reference.workspaceSpan && reference.workspaceId && item.workspaceId.toLowerCase() !== reference.workspaceId.toLowerCase()) {
      edits.set(reference.workspaceSpan.start, { end: reference.workspaceSpan.end, text: item.workspaceId });
      changed = true;
    }
    if (changed) {
      described.push(`pointed query "${change.to.query}" at ${what} ${label(change.to)}`);
    }
  }
  return { pq: applyEdits(pq, edits), changes: described, problems };
}

/** The names in a `<Name>.yaml` (its parsed content), leaving out entries that aren't `{ query, name, workspace }`. */
export function dataflowYamlNames(content: unknown): DataflowYamlNames {
  return readDataflowYamlNames(content).names;
}

/**
 * The names in a `<Name>.yaml` (its parsed content), for applying them: an entry that isn't
 * `{ query, name, workspace }`, or a section that isn't a list, is a problem.
 */
export function readDataflowYamlNames(content: unknown): { names: DataflowYamlNames; problems: string[] } {
  const map = content && typeof content === 'object' && !Array.isArray(content) ? (content as Record<string, unknown>) : undefined;
  const problems: string[] = [];
  const names: DataflowYamlNames = { lakehouses: [], warehouses: [] };
  for (const section of DATAFLOW_NAME_SECTIONS) {
    const list = map?.[section];
    if (list === undefined || list === null) {
      continue;
    }
    if (!Array.isArray(list)) {
      problems.push(`"${section}" should be a list`);
      continue;
    }
    list.forEach((value: unknown, i) => {
      const e = value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
      const [query, name, workspace] = [text(e?.query), text(e?.name), text(e?.workspace)];
      if (query && name && workspace) {
        names[section].push({ query, name, workspace });
      } else {
        problems.push(`"${section}" entry ${i + 1} should have a query, a name and a workspace, e.g. { query: "Sales", name: "Bronze", workspace: "Sales" }`);
      }
    });
  }
  return { names, problems };
}

/** The `<Name>.yaml` value of a section's names: a list of `{ query, name, workspace }`, or none. */
export function sectionValue(names: readonly DataflowName[]): { query: string; name: string; workspace: string }[] | undefined {
  return names.length ? names.map((n) => ({ query: n.query, name: n.name, workspace: n.workspace })) : undefined;
}

/** A dataflow's destinations by ID turned into destinations by name in its own workspace (`toCurrentWorkspace`). */
export interface CurrentWorkspaceResult {
  pq: string;
  /** What changed, for a message: `query "Orders_DataDestination": lakehouse "Bronze"`. */
  converted: string[];
  /** Destinations left by ID, and why. */
  skipped: string[];
}

/** An M text literal's content: a quote is written twice. */
const mText = (text: string) => text.replace(/"/g, '""');

/**
 * `pq` with its destinations by ID in `ownWorkspaceId` written by name in the current workspace,
 * as the portal writes them in "current workspace" mode: `workspaceId = "."`, then
 * `lakehouseName = "…"` for a lakehouse or `displayName = "…"` for a warehouse. `names` gives
 * each item's name (by lowercase ID). A destination in another workspace, or whose item has no
 * name, or with no workspace step before it, is skipped, saying why; sources are left as they are. The workspace step is changed
 * only when every reference after it in its query is.
 */
export function toCurrentWorkspace(pq: string, ownWorkspaceId: string, names: ReadonlyMap<string, string>, workspaceLabel?: (id: string) => string | undefined): CurrentWorkspaceResult {
  const references = findDataflowReferences(pq).filter((r) => r.destination);
  const converted: string[] = [];
  const skipped: string[] = [];
  const edits = new Map<number, { end: number; text: string }>();
  /** Workspace steps by start: whether every reference after them is converted. */
  const workspaceSteps = new Map<number, { end: number; all: boolean }>();
  for (const r of references) {
    const what = `query "${r.queryName}": ${r.type.toLowerCase()}`;
    const step = r.workspaceKeySpan && (workspaceSteps.get(r.workspaceKeySpan.start) ?? { end: r.workspaceKeySpan.end, all: true });
    if (r.workspaceKeySpan && step) {
      workspaceSteps.set(r.workspaceKeySpan.start, step);
    }
    const name = names.get(r.id.toLowerCase());
    let reason: string | undefined;
    if (!r.workspaceKeySpan) {
      reason = 'its query has no workspace step to write as the current workspace';
    } else if (r.workspaceId && r.workspaceId.toLowerCase() !== ownWorkspaceId.toLowerCase()) {
      reason = `it's in workspace "${workspaceLabel?.(r.workspaceId) ?? r.workspaceId}", not the dataflow's own`;
    } else if (!name) {
      reason = `ID ${r.id} isn't in the items cache, so its name isn't known`;
    }
    if (reason) {
      skipped.push(`${what} ID ${r.id}: ${reason}`);
      if (step) {
        step.all = false;
      }
      continue;
    }
    const key = r.type === 'Lakehouse' ? 'lakehouseName' : 'displayName';
    edits.set(r.keySpan.start, { end: r.keySpan.end, text: `${key} = "${mText(name!)}"` });
    converted.push(`${what} "${name}"`);
  }
  for (const [start, step] of workspaceSteps) {
    if (step.all) {
      edits.set(start, { end: step.end, text: 'workspaceId = "."' });
    }
  }
  return { pq: applyEdits(pq, edits), converted, skipped };
}

/** The destinations by ID in `pq`: what `toCurrentWorkspace` would look at. */
export function destinationsById(pq: string): DataflowReference[] {
  return findDataflowReferences(pq).filter((r) => r.destination);
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() || undefined : undefined;
}
