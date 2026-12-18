/**
 * Dataflow staging sets, for "Delete Old Dataflow Staging Items" (issue #21).
 *
 * The first time a Dataflow Gen2 is made in a workspace, Fabric makes a staging set there: a
 * lakehouse (with its SQL analytics endpoint) and a warehouse, named with the UTC time,
 * `StagingLakehouseForDataflows_20261217204133` and `StagingWarehouseForDataflows_…`. What the
 * issue's spikes saw (2026-12-17):
 * - One set serves every dataflow in the workspace, and Fabric hides it while they use it.
 * - Once the workspace's dataflows are all deleted, Fabric shows the set and leaves it there;
 *   the next dataflow gets a new set, so the old one stays, next to the new dataflows.
 * - Several dataflows made at once can make more than one set, seconds apart.
 * - A set's items can be named a second apart (lakehouse `…022156`, warehouse `…022157`, seen
 *   2026-12-18), so items made within `SET_SPREAD_MS` of each other are one set.
 * - A set's refreshes write Delta tables named `<32 hex digits>_<GUID>` (the GUID's hyphens
 *   written as `_002D`) in its lakehouse.
 * - No GA API tells a set in use from an old one: list and get answer the same for both. The
 *   beta Item Relations API links a set to the dataflows that use it, a minute or two late;
 *   a beta API isn't relied on to delete, so it's only shown.
 *
 * So while the workspace has dataflows, the newest set, and any made within `NEWEST_WINDOW_MS` of
 * it, is kept; the user picks which older sets to delete. With no dataflows, no set is in use (and
 * Fabric shows them all), so none is kept. Nothing here imports `vscode`.
 */

/** A staging item's name: its kind and its UTC timestamp, `yyyyMMddHHmmss`. */
export const DATAFLOW_STAGING = /^Staging(Lakehouse|Warehouse)ForDataflows_(\d{14})$/;

/** Staging items whose names' times are this close (to the next one) are one set. */
export const SET_SPREAD_MS = 60_000;

/** Sets made this close to the newest count as the newest (several dataflows made at once). */
export const NEWEST_WINDOW_MS = 3 * 60_000;

/** The item types a staging set is made of. */
const STAGING_TYPES = new Set(['Lakehouse', 'SQLEndpoint', 'Warehouse']);

export interface StagingItem {
  readonly id: string;
  readonly displayName: string;
  /** Fabric's item type: `Lakehouse`, `SQLEndpoint` or `Warehouse`. */
  readonly type: string;
}

/** The staging items made at one time (within `SET_SPREAD_MS` of each other). */
export interface StagingSet {
  /** The newest item's timestamp, `yyyyMMddHHmmss` (UTC). */
  readonly stamp: string;
  /** That timestamp, in milliseconds since 1970. */
  readonly time: number;
  /** Its items: lakehouse, SQL analytics endpoint, warehouse (each may be missing). */
  readonly items: readonly StagingItem[];
}

/** Whether a name is a staging item's (whatever its type). */
export function isStagingName(name: string): boolean {
  return DATAFLOW_STAGING.test(name);
}

/** The timestamp in a staging name as milliseconds, or undefined if it isn't one or isn't a real time. */
export function stagingTime(stamp: string): number | undefined {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (!m) {
    return undefined;
  }
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  const back = new Date(time);
  // Date.UTC rolls 2026-02-30 over to March: such a name isn't a time Fabric wrote.
  return back.getUTCMonth() === month - 1 && back.getUTCDate() === day && back.getUTCHours() === hour && back.getUTCMinutes() === minute && back.getUTCSeconds() === second
    ? time
    : undefined;
}

/**
 * The workspace's staging sets, newest first: its lakehouses, SQL analytics endpoints and
 * warehouses with staging names, grouped by their names' times (an item within `SET_SPREAD_MS`
 * of the next newer one is in its set). Items of other types, or whose timestamp isn't a real
 * time, aren't Fabric's staging items and are left out.
 */
export function stagingSets(items: readonly StagingItem[]): StagingSet[] {
  const timed = items.flatMap((item) => {
    const stamp = DATAFLOW_STAGING.exec(item.displayName)?.[2];
    const time = stamp === undefined ? undefined : stagingTime(stamp);
    return stamp === undefined || time === undefined || !STAGING_TYPES.has(item.type) ? [] : [{ item, stamp, time }];
  });
  timed.sort((a, b) => b.time - a.time);
  const sets: { stamp: string; time: number; items: StagingItem[]; last: number }[] = [];
  for (const t of timed) {
    const current = sets[sets.length - 1];
    if (current && current.last - t.time <= SET_SPREAD_MS) {
      current.items.push(t.item);
      current.last = t.time;
    } else {
      sets.push({ stamp: t.stamp, time: t.time, items: [t.item], last: t.time });
    }
  }
  const order = (t: string) => ['Lakehouse', 'SQLEndpoint', 'Warehouse'].indexOf(t);
  return sets.map(({ stamp, time, items: found }) => ({ stamp, time, items: [...found].sort((a, b) => order(a.type) - order(b.type) || a.displayName.localeCompare(b.displayName)) }));
}

/** Whether a workspace's items include a dataflow. */
export function hasDataflows(items: readonly { type: string }[]): boolean {
  return items.some((i) => i.type === 'Dataflow');
}

/**
 * Splits sets (newest first, as `stagingSets` gives them) into those kept and those that may be
 * deleted. While the workspace has dataflows, the newest set and any made within `windowMs` of it
 * are kept (one of them is in use); with none, no set is in use, so none is kept.
 */
export function splitStagingSets(
  sets: readonly StagingSet[],
  { dataflows, windowMs = NEWEST_WINDOW_MS }: { dataflows: boolean; windowMs?: number },
): { kept: StagingSet[]; deletable: StagingSet[] } {
  const newestTime = sets[0]?.time;
  if (newestTime === undefined || !dataflows) {
    return { kept: [], deletable: [...sets] };
  }
  return {
    kept: sets.filter((s) => newestTime - s.time <= windowMs),
    deletable: sets.filter((s) => newestTime - s.time > windowMs),
  };
}

/**
 * The items to delete for a set: its lakehouse and warehouse. The SQL analytics endpoint isn't
 * deleted on its own: Fabric deletes it with its lakehouse.
 */
export function deletableItems(set: StagingSet): StagingItem[] {
  return set.items.filter((i) => i.type !== 'SQLEndpoint');
}

/** A table name the way staging names its tables: `<32 hex digits>_<GUID, hyphens as _002D>`. */
export function isStagingTableName(name: string): boolean {
  return /^[0-9a-f]{32}_[0-9a-f]{8}(?:_002D[0-9a-f]{4}){3}_002D[0-9a-f]{12}$/i.test(name);
}

/** A set's time for people: `2026-12-17 21:55:43 UTC`. */
export function stagingSetTime(set: Pick<StagingSet, 'time'>): string {
  return `${new Date(set.time).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** What a set holds, for a list: "lakehouse, SQL analytics endpoint, warehouse". */
export function stagingSetParts(set: StagingSet): string {
  const names: Record<string, string> = { Lakehouse: 'lakehouse', SQLEndpoint: 'SQL analytics endpoint', Warehouse: 'warehouse' };
  return set.items.map((i) => names[i.type] ?? i.type).join(', ');
}

/** What's known about an old set before deleting it. */
export interface StagingSetInfo {
  readonly set: StagingSet;
  /** Its lakehouse's tables (Fabric API), or why they couldn't be listed; undefined without a lakehouse. */
  readonly tables?: { readonly names: readonly string[] } | { readonly error: string };
  /** Beta Item Relations: the dataflows it is linked to, or why it couldn't be asked. */
  readonly relations?: { readonly dataflows: readonly string[] } | { readonly error: string };
}

/** The tables of a set's lakehouse that aren't named the way staging names its tables. */
export function otherTables(info: StagingSetInfo): string[] {
  return info.tables && 'names' in info.tables ? info.tables.names.filter((n) => !isStagingTableName(n)) : [];
}

const quoted = (names: readonly string[], max = 5) =>
  names.slice(0, max).map((n) => `"${n}"`).join(', ') + (names.length > max ? ` and ${names.length - max} more` : '');

/** The tables line for a set: how many, and any not named as staging names them. */
export function describeTables(info: StagingSetInfo): string {
  const tables = info.tables;
  if (!tables) {
    return 'No lakehouse.';
  }
  if ('error' in tables) {
    return `Tables: couldn't be listed (${tables.error}).`;
  }
  if (!tables.names.length) {
    return 'Tables: none.';
  }
  const other = otherTables(info);
  const count = `${tables.names.length} table${tables.names.length === 1 ? '' : 's'}`;
  return other.length
    ? `⚠ Tables: ${count}, ${other.length} not named as staging names its tables: ${quoted(other)}.`
    : `Tables: ${count}, all named as staging names its tables.`;
}

/** The beta Item Relations line for a set. */
export function describeRelations(info: StagingSetInfo): string {
  const relations = info.relations;
  if (!relations) {
    return 'Item Relations (beta): not asked.';
  }
  if ('error' in relations) {
    return `Item Relations (beta): not available (${relations.error}).`;
  }
  return relations.dataflows.length
    ? `⚠ Item Relations (beta): linked to ${relations.dataflows.length === 1 ? 'dataflow' : 'dataflows'} ${quoted(relations.dataflows)}.`
    : 'Item Relations (beta): linked to no dataflow.';
}

/**
 * The text of the confirmation for deleting `picked`, and the sets kept (none without dataflows): each
 * item, the warning that anything in them is deleted, what wasn't checked, and the notes on
 * tables and beta links that call for a second look.
 */
export function deleteConfirmationDetail(picked: readonly StagingSetInfo[], kept: readonly StagingSet[]): string {
  const items = picked.flatMap((p) => deletableItems(p.set).map((i) => `"${i.displayName}" (${i.type === 'Lakehouse' ? 'lakehouse, with its SQL analytics endpoint' : 'warehouse'})`));
  const withOther = picked.filter((p) => otherTables(p).length).length;
  const linked = picked.filter((p) => p.relations && 'dataflows' in p.relations && p.relations.dataflows.length).length;
  const notes = [
    withOther ? `⚠ ${withOther} of them ${withOther === 1 ? 'has' : 'have'} tables not named as staging names its tables: someone may have put data there.` : '',
    linked ? `⚠ The beta Item Relations API links ${linked} of them to a dataflow.` : '',
  ].filter(Boolean);
  return [
    `${items.join(', ')}.`,
    'They are deleted in Fabric, for everyone using the workspace, with everything in them, including any data someone put there. ' +
      "Only the lakehouses' tables were checked: their files and the warehouses' contents weren't. " +
      "Fabric keeps them in the workspace's recycle bin only if it has one turned on.",
    ...notes,
    kept.length
      ? `Kept: the newest staging set${kept.length === 1 ? '' : 's'} (${kept.map(stagingSetTime).join(', ')}).`
      : 'No set is kept: the workspace has no dataflows. Fabric makes a new set for the next one.',
  ].join('\n\n');
}

/** A staging set as the workspace report gives it (Refresh Workspace Information). */
export interface StagingSetReport {
  /** When it was made, `2026-12-17 21:55:43 UTC`. */
  made: string;
  /** Kept as the newest while the workspace has dataflows (see `splitStagingSets`); otherwise the command can delete it. */
  kept: boolean;
  items: { id: string; name: string; type: string }[];
  /** Its lakehouse's table count, and those not named as staging names its tables; or why they couldn't be listed. */
  tables?: { count: number; other: string[] } | { unavailable: string };
}

/**
 * The workspace's staging sets for its report, newest first, from all its items (dataflows
 * included, to know whether any set is kept) and the tables already listed for its lakehouses
 * (`tablesOf`, by lakehouse ID): no requests of its own.
 */
export function stagingReport(
  items: readonly StagingItem[],
  tablesOf: (lakehouseId: string) => { names: readonly string[] } | { unavailable: string } | undefined,
): StagingSetReport[] {
  const sets = stagingSets(items);
  const { kept } = splitStagingSets(sets, { dataflows: hasDataflows(items) });
  return sets.map((set) => {
    const lakehouse = set.items.find((i) => i.type === 'Lakehouse');
    const found = lakehouse && tablesOf(lakehouse.id);
    const tables = !found ? undefined : 'unavailable' in found ? found : { count: found.names.length, other: found.names.filter((n) => !isStagingTableName(n)) };
    return {
      made: stagingSetTime(set),
      kept: kept.includes(set),
      items: set.items.map((i) => ({ id: i.id, name: i.displayName, type: i.type })),
      ...(tables ? { tables } : {}),
    };
  });
}
