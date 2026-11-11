/**
 * The names of a notebook's lakehouses and environment, as its `<Name>.yaml` keeps them: an
 * easier-to-read view of the IDs in its `.py` header, which stay what Fabric and the kernel use.
 * No `vscode` dependency.
 *
 *     defaultLakehouse: { name: "Bronze", workspace: "Sales (dev)" }
 *     otherLakehouses:
 *       - { name: "Silver", workspace: "Sales (dev)" }
 *     environment: { name: "Shared", workspace: "Platform" }
 *
 * Each is named by the items cache (see `items/itemsCache.ts`), looking for its ID in every
 * cached workspace: a header names no workspace for other lakehouses, and an all-zeros one names
 * none. A workspace is written by its name, with the start of its ID only when another workspace
 * has the same name (`workspaceLabels`), e.g. `Finance (3f2a9c1e)`.
 *
 * An attachment the cache can't name (no access to it, deleted, or not listed yet) keeps what the
 * `.yaml` says for it, as far as that can be told (see `mergeNames`); it is never named from
 * anything else. Names are never sent to Fabric.
 *
 * The other way, saving `<Name>.yaml` applies the names the save changed to the header
 * (`diffNames`, `findByName`, `namesToHeader`): only those, so names someone else changed in
 * the file (e.g. a pull) and a description or folder edit change no IDs.
 */
import { type CachedWorkspace, findItemById, type FoundItem, isFabricId, workspaceLabels } from '../items/cache';
import { readEnvironment, removeEnvironment, setEnvironment } from './environment';
import { addOtherLakehouses, readLakehouses, removeDefaultLakehouse, removeOtherLakehouses, setDefaultLakehouse } from './lakehouses';

/** One attachment, by name: the item's name and its workspace's (see the module comment). */
export interface ReferenceName {
  name: string;
  workspace: string;
}

/** The `<Name>.yaml` keys that hold names. */
export type NameSection = 'defaultLakehouse' | 'otherLakehouses' | 'environment';

export const NAME_SECTIONS: readonly NameSection[] = ['defaultLakehouse', 'otherLakehouses', 'environment'];

/** A section's attachments in header order: each named, or `undefined` where the cache can't name it. */
export type HeaderNames = Record<NameSection, { id: string; name?: ReferenceName }[]>;

/** What naming needs from the items cache (`ItemsCache` has it). */
export interface NameLookup {
  /** Finds an item in any cached workspace; on a miss, refreshes `workspaceId` (if a real ID) and looks again. */
  findById(id: string, options: { workspaceId?: string; type?: string }): Promise<FoundItem | undefined>;
  workspaces(): Promise<CachedWorkspace[]>;
}

/**
 * The names of the attachments in a notebook's `.py` header, from the items cache.
 * `ownWorkspaceId` is the workspace an all-zeros workspace ID stands for (the notebook's own),
 * refreshed if an item isn't found.
 */
export async function namesFromHeader(py: string, lookup: NameLookup, ownWorkspaceId?: string): Promise<HeaderNames> {
  const lakehouses = readLakehouses(py);
  const environment = readEnvironment(py);
  const workspaceOf = (id: string | undefined) => (isFabricId(id) ? id : ownWorkspaceId);
  const defaultWorkspace = workspaceOf(lakehouses.default?.workspaceId);

  const found = await Promise.all([
    lakehouses.default ? lookup.findById(lakehouses.default.id, { workspaceId: defaultWorkspace, type: 'Lakehouse' }) : undefined,
    environment ? lookup.findById(environment.id, { workspaceId: workspaceOf(environment.workspaceId), type: 'Environment' }) : undefined,
  ]);
  // One at a time: the first miss refreshes the workspace, which the rest then find.
  const others: (FoundItem | undefined)[] = [];
  for (const id of lakehouses.others) {
    others.push(await lookup.findById(id, { workspaceId: defaultWorkspace, type: 'Lakehouse' }));
  }
  // After the lookups, which may have refreshed workspaces.
  const labels = workspaceLabels((await lookup.workspaces()).map((w) => w.workspace));
  const named = (item: FoundItem | undefined): ReferenceName | undefined =>
    item && { name: item.item.displayName, workspace: labels.get(item.workspace.id.toLowerCase()) ?? item.workspace.displayName };

  return {
    defaultLakehouse: lakehouses.default ? [{ id: lakehouses.default.id, name: named(found[0]) }] : [],
    otherLakehouses: lakehouses.others.map((id, i) => ({ id, name: named(others[i]) })),
    environment: environment ? [{ id: environment.id, name: named(found[1]) }] : [],
  };
}

/**
 * What to write for a section: the header's attachments in order, each by its name; one the
 * cache can't name takes the next of the `.yaml`'s `existing` entries that names none of the
 * header's attachments, if there is one left (otherwise it is left out). So a name already in
 * the file is kept while its item can't be looked up, e.g. offline or without access. With
 * `find`, an entry found as another item (one the header doesn't have) is never kept that way.
 */
export function mergeNames(
  header: HeaderNames[NameSection],
  existing: readonly ReferenceName[],
  find?: (ref: ReferenceName) => Lookup,
): { names: ReferenceName[]; unnamed: string[] } {
  const aligned = alignNames(header, existing, find);
  return {
    names: aligned.flatMap((a) => (a.name ? [a.name] : [])),
    unnamed: aligned.filter((a) => !a.name).map((a) => a.id),
  };
}

/** A section's header attachments, each with its name from the cache or (as `mergeNames` takes it) the `.yaml`'s `existing`. */
export function alignNames(
  header: HeaderNames[NameSection],
  existing: readonly ReferenceName[],
  find?: (ref: ReferenceName) => Lookup,
): HeaderNames[NameSection] {
  return matchNames(header, existing, find).aligned;
}

/**
 * Matches a section's header attachments with the `.yaml`'s entries for it. An entry matches
 * an attachment with its name (from the cache), or, with `find`, one whose ID it is found as.
 * An attachment the cache can't name then takes the next unmatched entry that `find` doesn't
 * find as an item (any, without `find`): the name kept for it. `extra` are the entries left.
 */
function matchNames(
  header: HeaderNames[NameSection],
  existing: readonly ReferenceName[],
  find?: (ref: ReferenceName) => Lookup,
): { aligned: HeaderNames[NameSection]; matched: boolean[]; extra: { ref: ReferenceName; lookup?: Lookup }[] } {
  const lookups = existing.map((ref) => find?.(ref));
  const foundId = (j: number) => {
    const lookup = lookups[j];
    return lookup && 'item' in lookup ? lookup.item.id : undefined;
  };
  const used = new Set<number>();
  const take = (accept: (ref: ReferenceName, j: number) => boolean) => {
    const i = existing.findIndex((ref, j) => !used.has(j) && accept(ref, j));
    if (i >= 0) {
      used.add(i);
    }
    return i;
  };
  const matches = header.map((h) => take((ref, j) => (!!h.name && sameName(h.name, ref)) || sameId(foundId(j) ?? '', h.id)));
  const aligned = header.map((h, k) => {
    if (h.name) {
      return { id: h.id, name: h.name };
    }
    const i = matches[k] >= 0 ? matches[k] : take((_, j) => foundId(j) === undefined);
    return { id: h.id, name: i >= 0 ? existing[i] : undefined };
  });
  return {
    aligned,
    matched: matches.map((i) => i >= 0),
    extra: existing.flatMap((ref, j) => (used.has(j) ? [] : [{ ref, lookup: lookups[j] }])),
  };
}

/** Every section aligned as `alignNames` does, with `existing` the `.yaml`'s names (and `find`, as there). */
export function alignHeaderNames(header: HeaderNames, existing: YamlNames, find?: FindName): HeaderNames {
  const finder = (section: NameSection) => find && ((ref: ReferenceName) => find(ref, SECTION_TYPES[section]));
  return {
    defaultLakehouse: alignNames(header.defaultLakehouse, existing.defaultLakehouse, finder('defaultLakehouse')),
    otherLakehouses: alignNames(header.otherLakehouses, existing.otherLakehouses, finder('otherLakehouses')),
    environment: alignNames(header.environment, existing.environment, finder('environment')),
  };
}

/** The names the header's attachments have, aligned (`alignHeaderNames`): what the `.yaml` would say if it matched. */
export function headerYamlNames(aligned: HeaderNames): YamlNames {
  const names = (section: NameSection) => aligned[section].flatMap((a) => (a.name ? [a.name] : []));
  return { defaultLakehouse: names('defaultLakehouse'), otherLakehouses: names('otherLakehouses'), environment: names('environment') };
}

/** Finds a `.yaml` name as an item of `type`: `findByName` over the cached workspaces (`nameFinder`). */
export type FindName = (ref: ReferenceName, type: string) => Lookup;

/** `findByName` over `workspaces`. */
export function nameFinder(workspaces: readonly CachedWorkspace[]): FindName {
  return (ref, type) => findByName(workspaces, ref, type);
}

/** The Fabric item type each section names. */
export const SECTION_TYPES: Readonly<Record<NameSection, string>> = {
  defaultLakehouse: 'Lakehouse',
  otherLakehouses: 'Lakehouse',
  environment: 'Environment',
};

const SECTION_LABELS: Readonly<Record<NameSection, string>> = {
  defaultLakehouse: 'default lakehouse',
  otherLakehouses: 'other lakehouse',
  environment: 'environment',
};

/** Where a notebook's `.yaml` names and its header disagree (`compareNames`). */
export interface NamesComparison {
  /** Each disagreement, for a message; none if they agree. */
  differences: string[];
  /** Names not found (and what to refresh before looking again): they may only be missing from the cache. */
  refresh: Refresh[];
}

/**
 * Whether a notebook's `.yaml` names (`yaml`) say what its header's IDs do (`header`, named by
 * the cache): each attachment the cache names must be in the `.yaml`, and each `.yaml` name
 * must be one of the header's attachments (found by `find`). An attachment the cache can't
 * name agrees with a `.yaml` name the cache can't find (the one kept for it) or with none, as
 * `writeReferenceNames` leaves it; order doesn't count.
 */
export function compareNames(header: HeaderNames, yaml: YamlNames, find: FindName): NamesComparison {
  const differences: string[] = [];
  const refresh: Refresh[] = [];
  const label = (ref: ReferenceName) => `"${ref.name}" (${ref.workspace})`;
  for (const section of NAME_SECTIONS) {
    const what = SECTION_LABELS[section];
    const { matched, extra } = matchNames(header[section], yaml[section], (ref) => find(ref, SECTION_TYPES[section]));
    const why = (e: (typeof extra)[number]) => (e.lookup && 'reason' in e.lookup ? ` (${e.lookup.reason})` : '');
    extra.forEach((e) => e.lookup && 'refresh' in e.lookup && e.lookup.refresh && refresh.push(e.lookup.refresh));
    // An attachment the cache can't name agrees with the .yaml leaving it out.
    const missing = header[section].filter((h, k) => h.name && !matched[k]);
    if (section !== 'otherLakehouses' && extra.length) {
      // One attachment at most: say what each side has.
      const has = header[section][0];
      const headerSide = !has ? 'none' : has.name ? label(has.name) : `ID ${has.id}, which the items cache can't name`;
      differences.push(`${capitalize(what)}: the header has ${headerSide}, the names have ${label(extra[0].ref)}${why(extra[0])}`);
      continue;
    }
    missing.forEach((m) => differences.push(`${capitalize(what)} ${label(m.name!)} is in the header but not in the names`));
    extra.forEach((e) => differences.push(`${capitalize(what)} ${label(e.ref)} is in the names but not in the header${why(e)}`));
  }
  return { differences, refresh: [...new Set(refresh)] };
}

/**
 * How the attachments in two `.py` headers differ, by name, for a compare: `ours` (what an upload
 * would send: the local `.py`, retargeted) against `fabric` (the workspace's copy). Attachments
 * are matched by ID; each is named by the items cache, `ours` also by its `.yaml` (`yaml`) where
 * the cache can't name it (as `alignHeaderNames` does). `workspaceId` is the workspace both are
 * compared in: an all-zeros workspace ID stands for it. Empty if they attach the same items.
 */
export async function referenceDifferences(
  ours: string,
  fabric: string,
  lookup: NameLookup,
  workspaceId: string,
  yaml?: YamlNames,
): Promise<string[]> {
  const [oursHeader, fabricHeader] = [await namesFromHeader(ours, lookup, workspaceId), await namesFromHeader(fabric, lookup, workspaceId)];
  const oursNamed = yaml ? alignHeaderNames(oursHeader, yaml, nameFinder(await lookup.workspaces())) : oursHeader;
  const describe = (entry: { id: string; name?: ReferenceName } | undefined) =>
    !entry ? 'none' : entry.name ? `"${entry.name.name}" (${entry.name.workspace})` : `ID ${entry.id}, which the items cache can't name`;
  const differences: string[] = [];
  for (const section of NAME_SECTIONS) {
    const what = SECTION_LABELS[section];
    const [a, b] = [oursNamed[section], fabricHeader[section]];
    if (section !== 'otherLakehouses') {
      if (!sameId(a[0]?.id ?? '', b[0]?.id ?? '')) {
        differences.push(`${capitalize(what)}: Fabric's ${describe(b[0])}, yours ${describe(a[0])}`);
      }
      continue;
    }
    const has = (entries: typeof a, id: string) => entries.some((e) => sameId(e.id, id));
    a.filter((e) => !has(b, e.id)).forEach((e) => differences.push(`${capitalize(what)} ${describe(e)}: only in yours`));
    b.filter((e) => !has(a, e.id)).forEach((e) => differences.push(`${capitalize(what)} ${describe(e)}: only in Fabric's`));
  }
  return differences;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The names in each section of a `<Name>.yaml`. */
export type YamlNames = Record<NameSection, ReferenceName[]>;

/** The names in a `<Name>.yaml` (its parsed content), ignoring entries that aren't `{ name, workspace }` (see `namesInYaml`). */
export function yamlNames(content: unknown): YamlNames {
  const map = asMap(content);
  return {
    defaultLakehouse: namesInYaml(map?.defaultLakehouse).slice(0, 1),
    otherLakehouses: namesInYaml(map?.otherLakehouses),
    environment: namesInYaml(map?.environment).slice(0, 1),
  };
}

/**
 * The names in a `<Name>.yaml` (its parsed content), for applying them to the header: unlike
 * `yamlNames`, an entry that isn't `{ name, workspace }` is a problem, not left out, since
 * leaving it out would detach what it names.
 */
export function readYamlNames(content: unknown): { names: YamlNames; problems: string[] } {
  const map = asMap(content);
  const problems: string[] = [];
  const entry = (value: unknown, where: string): ReferenceName[] => {
    const e = asMap(value);
    const name = text(e?.name);
    const workspace = text(e?.workspace);
    if (name && workspace) {
      return [{ name, workspace }];
    }
    problems.push(`${where} should have a name and a workspace, e.g. { name: "Bronze", workspace: "Sales" }`);
    return [];
  };
  const single = (section: 'defaultLakehouse' | 'environment') => (map?.[section] === undefined || map[section] === null ? [] : entry(map[section], `"${section}"`));
  const list = map?.otherLakehouses;
  if (list !== undefined && list !== null && !Array.isArray(list)) {
    problems.push('"otherLakehouses" should be a list');
  }
  const others = Array.isArray(list) ? list.flatMap((e, i) => entry(e, `"otherLakehouses" entry ${i + 1}`)) : [];
  return { names: { defaultLakehouse: single('defaultLakehouse'), otherLakehouses: others, environment: single('environment') }, problems };
}

/** What a save changed in a `<Name>.yaml`'s names: only the changed sections are given. */
export interface NamesDiff {
  /** The default lakehouse changed: to this one, or (`undefined`) to none. */
  defaultLakehouse?: { to: ReferenceName | undefined };
  /** Other lakehouses added and removed (order isn't a change). */
  otherLakehouses?: { added: ReferenceName[]; removed: ReferenceName[] };
  environment?: { to: ReferenceName | undefined };
  /** The other lakehouses after the save (a changed default lakehouse listed here stays attached). */
  othersAfter: ReferenceName[];
}

/** What changed between the names `before` and `after` a save, or `undefined` if nothing did (e.g. only the description changed). */
export function diffNames(before: YamlNames, after: YamlNames): NamesDiff | undefined {
  const diff: NamesDiff = { othersAfter: after.otherLakehouses };
  const single = (a: ReferenceName[], b: ReferenceName[]) => a.length !== b.length || (a[0] && b[0] && !sameName(a[0], b[0]));
  if (single(before.defaultLakehouse, after.defaultLakehouse)) {
    diff.defaultLakehouse = { to: after.defaultLakehouse[0] };
  }
  if (single(before.environment, after.environment)) {
    diff.environment = { to: after.environment[0] };
  }
  const added = after.otherLakehouses.filter((a) => !before.otherLakehouses.some((b) => sameName(a, b)));
  const removed = before.otherLakehouses.filter((b) => !after.otherLakehouses.some((a) => sameName(a, b)));
  if (added.length || removed.length) {
    diff.otherLakehouses = { added, removed };
  }
  return diff.defaultLakehouse || diff.environment || diff.otherLakehouses ? diff : undefined;
}

/** An item a name was found as. */
export interface ResolvedItem {
  id: string;
  name: string;
  workspaceId: string;
}

/** Where to look for a name that wasn't found: refresh the workspace (by ID), or every workspace (`'all'`). */
export type Refresh = string | 'all';

/** A name looked up in the cache: the item, or why not (and what to refresh before looking again). */
export type Lookup = { item: ResolvedItem } | { problem: string; reason: string; refresh?: Refresh };

/**
 * Finds the item of `type` that `ref` names in the cached `workspaces`. The workspace is
 * matched by its name (ignoring case), or as `workspaceLabels` writes it (`Finance (3f2a9c1e)`);
 * a name that two workspaces have must be written that way. The item is matched by its exact
 * name, else ignoring case.
 */
export function findByName(workspaces: readonly CachedWorkspace[], ref: ReferenceName, type: string): Lookup {
  const what = `${type === 'Environment' ? 'environment' : 'lakehouse'} "${ref.name}" in workspace "${ref.workspace}"`;
  const wanted = ref.workspace.toLowerCase();
  const labels = workspaceLabels(workspaces.map((w) => w.workspace));
  const suffix = /^(.*) \(([0-9a-f-]{8,36})\)$/i.exec(ref.workspace);
  let matches = workspaces.filter((w) => labels.get(w.workspace.id.toLowerCase())?.toLowerCase() === wanted);
  if (!matches.length && suffix) {
    matches = workspaces.filter((w) => w.workspace.displayName.toLowerCase() === suffix[1].toLowerCase() && w.workspace.id.toLowerCase().startsWith(suffix[2].toLowerCase()));
  }
  if (!matches.length) {
    matches = workspaces.filter((w) => w.workspace.displayName.toLowerCase() === wanted);
  }
  const problem = (reason: string, refresh?: Refresh): Lookup => ({ problem: `${what}: ${reason}`, reason, ...(refresh ? { refresh } : {}) });
  if (matches.length > 1) {
    return problem(`${matches.length} of your workspaces are named "${ref.workspace}"; write it as one of ${matches.map((w) => `"${labels.get(w.workspace.id.toLowerCase())}"`).join(', ')}`);
  }
  const [workspace] = matches;
  if (!workspace) {
    return problem(`none of your workspaces (as last listed) is named "${ref.workspace}"`, 'all');
  }
  const ofType = workspace.items.filter((i) => i.type === type);
  const exact = ofType.filter((i) => i.displayName === ref.name);
  const named = exact.length ? exact : ofType.filter((i) => i.displayName.toLowerCase() === ref.name.toLowerCase());
  if (named.length > 1) {
    return problem(`the workspace has ${named.length} ${type === 'Environment' ? 'environments' : 'lakehouses'} with that name`);
  }
  if (!named.length) {
    return problem('not in that workspace (as last listed)', workspace.workspace.id);
  }
  return { item: { id: named[0].id, name: named[0].displayName, workspaceId: workspace.workspace.id } };
}

/** The key `resolved` (in `namesToHeader`) is looked up by. */
export function nameKey(ref: ReferenceName, type: string): string {
  return `${type}\n${ref.name.toLowerCase()}\n${ref.workspace.toLowerCase()}`;
}

/** The names `namesToHeader` needs found for `diff`, with their types; `optional` ones only help find what to detach. */
export function namesToFind(diff: NamesDiff): { ref: ReferenceName; type: string; optional?: boolean }[] {
  return [
    ...(diff.defaultLakehouse?.to ? [{ ref: diff.defaultLakehouse.to, type: 'Lakehouse' }] : []),
    ...(diff.otherLakehouses?.added ?? []).map((ref) => ({ ref, type: 'Lakehouse' })),
    ...(diff.otherLakehouses?.removed ?? []).map((ref) => ({ ref, type: 'Lakehouse', optional: true })),
    ...(diff.environment?.to ? [{ ref: diff.environment.to, type: 'Environment' }] : []),
  ];
}

/**
 * The `.py` with the changed names in `diff` applied to its header, and what changed (for a
 * message). `aligned` names the header's current attachments (`alignHeaderNames`, with the
 * names before the save), so a removed name finds its ID; `resolved` gives the items the
 * names in `namesToFind` were found as (by `nameKey`). Only changed sections change:
 *
 * - A changed default lakehouse replaces the old one, which is detached unless the saved file
 *   lists it among the other lakehouses.
 * - Other lakehouses added are attached; removed ones are detached (never the default).
 *   Attachments with no name (not in the cache, and none kept for them) stay.
 * - A changed environment replaces the old one, or is removed.
 */
export function namesToHeader(
  py: string,
  diff: NamesDiff,
  aligned: HeaderNames,
  resolved: ReadonlyMap<string, ResolvedItem>,
): { py: string; changes: string[] } {
  const changes: string[] = [];
  const found = (ref: ReferenceName, type: string) => resolved.get(nameKey(ref, type));
  const label = (ref: ReferenceName) => `"${ref.name}" (${ref.workspace})`;
  let next = py;

  if (diff.defaultLakehouse) {
    const old = aligned.defaultLakehouse[0];
    const to = diff.defaultLakehouse.to && found(diff.defaultLakehouse.to, 'Lakehouse');
    if (!to || !old || !sameId(old.id, to.id)) {
      if (old) {
        const keep = !!old.name && diff.othersAfter.some((o) => sameName(o, old.name!));
        next = removeDefaultLakehouse(next, keep);
      }
      if (to) {
        next = setDefaultLakehouse(next, { id: to.id, name: to.name, workspaceId: to.workspaceId });
        changes.push(`set the default lakehouse to ${label(diff.defaultLakehouse.to!)}`);
      } else {
        changes.push('removed the default lakehouse');
      }
    }
  }

  if (diff.otherLakehouses) {
    const remove = diff.otherLakehouses.removed.flatMap((ref) => {
      const byName = aligned.otherLakehouses.filter((a) => a.name && sameName(a.name, ref)).map((a) => a.id);
      const item = found(ref, 'Lakehouse');
      return byName.length ? byName : item ? [item.id] : [];
    });
    if (remove.length) {
      const before = next;
      next = removeOtherLakehouses(next, remove);
      if (next !== before) {
        changes.push(`detached ${diff.otherLakehouses.removed.map(label).join(', ')}`);
      }
    }
    const add = diff.otherLakehouses.added.flatMap((ref) => {
      const item = found(ref, 'Lakehouse');
      return item ? [item.id] : [];
    });
    if (add.length) {
      next = addOtherLakehouses(next, add);
      changes.push(`attached ${diff.otherLakehouses.added.map(label).join(', ')}`);
    }
  }

  if (diff.environment) {
    const to = diff.environment.to && found(diff.environment.to, 'Environment');
    if (to) {
      next = setEnvironment(next, { id: to.id, workspaceId: to.workspaceId });
      changes.push(`set the environment to ${label(diff.environment.to!)}`);
    } else {
      next = removeEnvironment(next);
      changes.push('removed the environment');
    }
  }
  return { py: next, changes: next === py ? [] : changes };
}

/**
 * What a `.yaml` entry should say after a refresh saw names change (the cache `before` and
 * `after` it), or `undefined` to leave it as it is. Only an entry that names, as the cache was
 * before, an item the header has (one of `headerIds`) changes: to the item's new name if it was
 * renamed, and its workspace's new label if that changed (renamed, or another workspace with
 * the same name came or went). Otherwise the entry is kept as written (e.g. its case).
 */
export function renamedName(
  ref: ReferenceName,
  type: string,
  headerIds: readonly string[],
  before: readonly CachedWorkspace[],
  after: readonly CachedWorkspace[],
): ReferenceName | undefined {
  const found = findByName(before, ref, type);
  if (!('item' in found) || !headerIds.some((id) => sameId(id, found.item.id))) {
    return undefined;
  }
  const now = findItemById(after, found.item.id, type);
  if (!now) {
    return undefined;
  }
  const oldLabel = workspaceLabels(before.map((w) => w.workspace)).get(found.item.workspaceId.toLowerCase());
  const newLabel = workspaceLabels(after.map((w) => w.workspace)).get(now.workspace.id.toLowerCase());
  const name = now.item.displayName !== found.item.name ? now.item.displayName : ref.name;
  const workspace = newLabel !== undefined && newLabel !== oldLabel ? newLabel : ref.workspace;
  return name === ref.name && workspace === ref.workspace ? undefined : { name, workspace };
}

/** The IDs a notebook's `.py` header attaches, by the `.yaml` section that names them. */
export function headerIds(py: string): Record<NameSection, string[]> {
  const lakehouses = readLakehouses(py);
  const environment = readEnvironment(py);
  return {
    defaultLakehouse: lakehouses.default ? [lakehouses.default.id] : [],
    otherLakehouses: lakehouses.others,
    environment: environment ? [environment.id] : [],
  };
}

export function namesInYaml(value: unknown): ReferenceName[] {
  const entries = Array.isArray(value) ? (value as unknown[]) : value === undefined || value === null ? [] : [value];
  return entries.flatMap((e) => {
    const entry = e && typeof e === 'object' ? (e as Record<string, unknown>) : undefined;
    const name = text(entry?.name);
    const workspace = text(entry?.workspace);
    return name && workspace ? [{ name, workspace }] : [];
  });
}

/** Whether two names are the same attachment (ignoring case, as Fabric compares names). */
export function sameName(a: ReferenceName, b: ReferenceName): boolean {
  return a.name.toLowerCase() === b.name.toLowerCase() && a.workspace.toLowerCase() === b.workspace.toLowerCase();
}

function asMap(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() || undefined : undefined;
}
