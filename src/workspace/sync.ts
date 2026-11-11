/**
 * "Sync Workspace": what bringing the selected workspace and `src/` into line takes, in either
 * direction, from how each item compares (see `compareWithLocal` and `compareContent` in
 * `metadata.ts`). The same for every kind of item: callers plan each kind's items.
 *
 * No `vscode` dependency, so it can be unit-tested offline.
 */
import { type CompareStatus, ONLY_LOCAL, type PropertyDifference } from './metadata';

/** Which side is made to match the other. */
export type SyncDirection = 'toWorkspace' | 'toLocal';

/**
 * What syncing does to one notebook, on the side being changed:
 * - `overwrite`: replace it with the other side's version (upload, or download).
 * - `create`: it's only on the other side, so create it here.
 * - `properties`: its content is the same, but its description or folder differs (see `compareProperties`):
 *   upload sets Fabric's to `<Name>.yaml`'s, download writes Fabric's into `<Name>.yaml`.
 * - `delete`: it's only on the side being changed, so delete it there.
 */
export type SyncAction = 'overwrite' | 'create' | 'properties' | 'delete';

/** How one item (of any kind) compares, for planning a sync. */
export interface ItemComparison {
  name: string;
  status: CompareStatus;
  /** How its description and folder differ from `<Name>.yaml`'s (see `compareProperties`). */
  properties?: readonly PropertyDifference[];
  /** Why it couldn't be fetched, or isn't supported (for `Not Fetched` and `Not Supported`). */
  reason?: string;
  /** Why it's `Same` though its files differ, or how they differ (see `comparisonNote`). */
  note?: string;
}

export interface PlannedSyncChange {
  name: string;
  status: CompareStatus;
  action: SyncAction;
  /** The property differences this change brings into line. */
  properties?: PropertyDifference[];
  /** As its `ItemComparison`'s. */
  note?: string;
}

export interface SyncPlan {
  direction: SyncDirection;
  /** What would change, in the order of `SYNC_ACTION_ORDER`, then by name. */
  changes: PlannedSyncChange[];
  /** The same on both sides (description and folder included): nothing to do. */
  same: string[];
  /** Left alone: not supported, or not fetched. */
  skipped: { name: string; reason: string }[];
  /** Notebooks whose description and folder couldn't be compared (e.g. a `<Name>.yaml` with a YAML error). */
  propertyErrors?: { name: string; reason: string }[];
}

/** The order changes are listed in. */
export const SYNC_ACTION_ORDER: readonly SyncAction[] = ['overwrite', 'create', 'properties', 'delete'];

/** Each action as the user sees it, by direction. */
export const SYNC_ACTION_LABELS: Readonly<Record<SyncDirection, Readonly<Record<SyncAction, string>>>> = {
  toWorkspace: {
    overwrite: 'Overwrite in Fabric',
    create: 'Create in Fabric',
    properties: 'Update description/folder in Fabric',
    delete: 'Delete in Fabric',
  },
  toLocal: {
    overwrite: 'Replace local files',
    create: 'Download',
    properties: 'Update the .yaml properties file',
    delete: 'Delete local files',
  },
};

/**
 * Plans a sync: which notebooks change, and how, so that the side `direction` points at ends
 * up matching the other. A notebook whose content is the same changes only for property
 * differences (either direction brings them into line: `<Name>.yaml` is the source of
 * truth, a value it doesn't set meaning none). Notebooks that aren't supported or couldn't
 * be fetched are left alone on both sides (a local notebook whose Fabric version wasn't
 * fetched is never treated as local-only).
 */
export function planSync(direction: SyncDirection, comparisons: readonly ItemComparison[]): SyncPlan {
  const plan: SyncPlan = { direction, changes: [], same: [], skipped: [] };
  for (const c of comparisons) {
    const properties = [...(c.properties ?? [])];
    const action = syncAction(direction, c.status, properties.length > 0);
    if (action) {
      plan.changes.push({
        name: c.name,
        status: c.status,
        action,
        ...(properties.length ? { properties } : {}),
        ...(c.note ? { note: c.note } : {}),
      });
    } else if (c.status === 'Same') {
      plan.same.push(c.name);
    } else {
      plan.skipped.push({ name: c.name, reason: skipReason(c) });
    }
  }
  plan.changes.sort((a, b) => SYNC_ACTION_ORDER.indexOf(a.action) - SYNC_ACTION_ORDER.indexOf(b.action) || a.name.localeCompare(b.name));
  plan.same.sort((a, b) => a.localeCompare(b));
  plan.skipped.sort((a, b) => a.name.localeCompare(b.name));
  return plan;
}

function syncAction(direction: SyncDirection, status: CompareStatus, propertiesDiffer: boolean): SyncAction | undefined {
  switch (status) {
    case 'Different':
      return 'overwrite';
    case 'Same':
      return propertiesDiffer ? 'properties' : undefined;
    case 'Only in Fabric':
      return direction === 'toLocal' ? 'create' : 'delete';
    case ONLY_LOCAL:
      return direction === 'toWorkspace' ? 'create' : 'delete';
    default:
      return undefined;
  }
}

function skipReason({ status, reason }: ItemComparison): string {
  if (status === 'Not Supported') {
    return `not supported${reason ? `: ${reason}` : ''}`;
  }
  return `couldn't be fetched from Fabric${reason ? `: ${reason}` : ''}`;
}

/** One step of running a sync: some of one kind's changes. */
export interface SyncStep<K extends string> {
  kind: K;
  changes: PlannedSyncChange[];
}

/**
 * The order to make each kind's changes in, so no change trips over another kind's. `kinds`
 * lists every kind's changes with the kinds others refer to first (environments before the
 * notebooks that use them). Uploads and downloads (every action but `delete`) run in that
 * order, so a notebook uploaded to the workspace can be pointed at an environment this sync
 * creates. Deletes run in reverse order, after every upload and download, since Fabric won't
 * delete an environment a notebook still uses: by then each notebook that used it has been
 * deleted, or uploaded pointing at another one (or none). Each kind's changes form at most two
 * steps, its uploads and downloads then (later) its deletes; a step with no changes is left
 * out. A kind's two steps are adjacent when no later kind has changes in between, and are then
 * kept as one step (its runner deletes after transferring). Local files have no such ties,
 * but syncing to `src/` uses the same order, so both directions read the same in the log.
 */
export function orderSyncSteps<K extends string>(kinds: readonly (readonly [K, readonly PlannedSyncChange[]])[]): SyncStep<K>[] {
  const steps: SyncStep<K>[] = [];
  for (const [kind, changes] of kinds) {
    const transfers = changes.filter((c) => c.action !== 'delete');
    if (transfers.length) {
      steps.push({ kind, changes: transfers });
    }
  }
  for (const [kind, changes] of [...kinds].reverse()) {
    const deletes = changes.filter((c) => c.action === 'delete');
    if (!deletes.length) {
      continue;
    }
    const last = steps[steps.length - 1];
    if (last?.kind === kind) {
      last.changes = [...last.changes, ...deletes];
    } else {
      steps.push({ kind, changes: deletes });
    }
  }
  return steps;
}
