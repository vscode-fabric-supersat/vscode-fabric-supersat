/**
 * The environments a workspace's notebooks and the project's notebooks are known to use, with
 * checks, for the Workspace Information report and for Delete Environment when Fabric refuses
 * (it won't delete an environment in use, and doesn't say by what). No `vscode` dependency.
 *
 * Only these uses can be found: the workspace's notebooks (their headers, as fetched), the
 * project's notebooks in `src/Notebooks` (their `.py` headers, named from the items cache or
 * their `<Name>.yaml`), and the workspace's default environment (its Spark settings, which name
 * it). Notebooks in other workspaces, and other item types, may use an environment too; Fabric's
 * public API doesn't say, but the environment's Lineage and Impact analysis view in the Fabric
 * portal lists the notebooks and other items that use it, in other workspaces too (user-checked
 * with three workspaces, 2026-12-05).
 */
import { type CachedWorkspace, findItemById, sameId, workspaceLabels } from '../items/cache';
import type { ReferenceName } from '../notebooks/referenceNames';
import { isOwnWorkspace } from '../notebooks/remote';

/** A notebook's environment, as its header gives it. */
export interface NotebookEnvironmentRef {
  notebook: string;
  id: string;
  /** As the header gives it: none or all zeros is the notebook's own workspace. */
  workspaceId?: string;
}

/** A project notebook's environment (`src/Notebooks`). */
export interface LocalEnvironmentRef extends NotebookEnvironmentRef {
  /** Its name in `<Name>.yaml`, for an ID the items cache can't name. */
  name?: ReferenceName;
  /**
   * Uploaded to the workspace, it would still use an environment in another workspace (the
   * upload settings keep it, or the workspace has none of its name). Without it, the header's
   * workspace decides.
   */
  elsewhereWhenUploaded?: boolean;
}

export interface EnvironmentUsesInput {
  /** The workspace reported on. */
  workspace: { id: string; name: string };
  /** Its environments, or `undefined` if its items couldn't be listed. */
  environments?: readonly { id: string; name: string }[];
  /** The environments in `src/Environments`, by name. */
  localEnvironments: readonly string[];
  /** The workspace's notebooks' environments, or `undefined` if their headers weren't read. */
  notebooks?: readonly NotebookEnvironmentRef[];
  /** The project's notebooks' environments. */
  localNotebooks: readonly LocalEnvironmentRef[];
  /** The workspace's default environment (its Spark settings name it), if it has one. */
  defaultEnvironment?: string;
  /** The items cache, to name environments in other workspaces. */
  cache: readonly CachedWorkspace[];
}

/** Something that uses an environment. */
export interface EnvironmentUse {
  by: 'notebook' | 'localNotebook' | 'workspaceDefault';
  /** The notebook's name. */
  notebook?: string;
  /** The environment isn't in the notebook's workspace (for a project notebook: the workspace reported on, once uploaded there). */
  otherWorkspace?: boolean;
}

export interface EnvironmentNote {
  level: 'warning' | 'info';
  text: string;
}

/** An environment: in the workspace, in `src/Environments`, or used by a notebook. */
export interface EnvironmentEntry {
  /** Unknown for one only in `src/Environments`, or a default environment the workspace doesn't list. */
  id?: string;
  /** Unknown for an ID neither the items cache nor `<Name>.yaml` names. */
  name?: string;
  workspaceId?: string;
  /** Its workspace's label (`workspaceLabels`), or the name `<Name>.yaml` gives it. */
  workspace?: string;
  /** In the workspace reported on. */
  inWorkspace: boolean;
  /** `src/Environments` has one of its name. */
  local: boolean;
  uses: EnvironmentUse[];
  notes: EnvironmentNote[];
}

/** The recommendation shown in the report and the user guide (docs/user-guide/workspace.md). */
export const ENVIRONMENT_RECOMMENDATION =
  "Use only environments in the notebook's own workspace, and keep them in src/Environments, so each workspace (Dev, Test, Prod) has its own copy, matched by name on upload.";

/** What the report says can't be known. */
export const UNKNOWN_USES_NOTE =
  'Only known uses are listed: the notebooks in this workspace and src/Notebooks, and the workspace\'s default environment. Notebooks in other workspaces, and other items, may use an environment too: Fabric\'s API doesn\'t say, but the environment\'s Lineage and Impact analysis view in the Fabric portal lists the notebooks and other items that use it, in any workspace.';

/**
 * Every environment that is in the workspace, in `src/Environments`, or used by a notebook,
 * with its known uses and checks: used from another workspace than the notebook's own
 * (warning; Fabric starts the session only when both workspaces have the same capacity and
 * network security settings, and uses the notebook's workspace's pool and compute settings
 * anyway: another capacity, which the items cache shows, is said), used but not in
 * `src/Environments` (warning), and
 * no known use (info). Sorted by workspace (the reported one first, those only in
 * `src/Environments` last), then name.
 */
export function environmentUses(input: EnvironmentUsesInput): EnvironmentEntry[] {
  const { workspace, cache } = input;
  const labels = workspaceLabels(cache.map((w) => w.workspace));
  const capacityOf = (id: string | undefined) => (id ? cache.find((w) => sameId(w.workspace.id, id))?.workspace.capacityId : undefined);
  const localNames = new Set(input.localEnvironments.map((n) => n.toLowerCase()));
  const entries: EnvironmentEntry[] = [];
  const entry = (fields: Omit<EnvironmentEntry, 'local' | 'uses' | 'notes' | 'inWorkspace'>): EnvironmentEntry => {
    const found = fields.id ? entries.find((e) => e.id && sameId(e.id, fields.id!)) : undefined;
    if (found) {
      return found;
    }
    const inWorkspace = !!fields.workspaceId && sameId(fields.workspaceId, workspace.id);
    const added: EnvironmentEntry = { ...fields, inWorkspace, local: false, uses: [], notes: [] };
    entries.push(added);
    return added;
  };
  const own = { workspaceId: workspace.id, workspace: labels.get(workspace.id.toLowerCase()) ?? workspace.name };
  for (const e of input.environments ?? []) {
    entry({ id: e.id, name: e.name, ...own });
  }
  /** The entry for a header's environment: named from the workspace's list or the cache, else by `name`. */
  const forReference = (ref: NotebookEnvironmentRef, name?: ReferenceName): EnvironmentEntry => {
    const workspaceId = isOwnWorkspace(ref.workspaceId, workspace.id) ? workspace.id : ref.workspaceId;
    const listed = (input.environments ?? []).find((e) => sameId(e.id, ref.id));
    if (listed) {
      return entry({ id: listed.id, name: listed.name, ...own });
    }
    const found = findItemById(cache, ref.id, 'Environment');
    if (found) {
      return entry({ id: ref.id, name: found.item.displayName, workspaceId: found.workspace.id, workspace: labels.get(found.workspace.id.toLowerCase()) ?? found.workspace.displayName });
    }
    return entry({ id: ref.id, name: name?.name, workspaceId, workspace: name?.workspace ?? (workspaceId && labels.get(workspaceId.toLowerCase())) });
  };
  for (const ref of input.notebooks ?? []) {
    const target = forReference(ref);
    target.uses.push({ by: 'notebook', notebook: ref.notebook, ...(isOwnWorkspace(ref.workspaceId, workspace.id) ? {} : { otherWorkspace: true }) });
  }
  for (const ref of input.localNotebooks) {
    const target = forReference(ref, ref.name);
    const elsewhere = ref.elsewhereWhenUploaded ?? !isOwnWorkspace(ref.workspaceId, workspace.id);
    target.uses.push({ by: 'localNotebook', notebook: ref.notebook, ...(elsewhere ? { otherWorkspace: true } : {}) });
  }
  if (input.defaultEnvironment) {
    const name = input.defaultEnvironment.toLowerCase();
    const target =
      entries.find((e) => e.inWorkspace && e.name?.toLowerCase() === name) ??
      entry({ name: input.defaultEnvironment, ...own });
    target.uses.push({ by: 'workspaceDefault' });
  }
  for (const name of input.localEnvironments) {
    if (!entries.some((e) => e.name?.toLowerCase() === name.toLowerCase())) {
      entries.push({ name, inWorkspace: false, local: true, uses: [], notes: [] });
    }
  }

  const capacity = capacityOf(workspace.id);
  for (const e of entries) {
    e.local ||= !!e.name && localNames.has(e.name.toLowerCase());
    const elsewhere = e.uses.filter((u) => u.otherWorkspace);
    if (elsewhere.length) {
      const otherCapacity = capacity && capacityOf(e.workspaceId) && capacityOf(e.workspaceId) !== capacity;
      e.notes.push({
        level: 'warning',
        text:
          `used from another workspace by ${describeUses(elsewhere)}` +
          (otherCapacity ? `, and its workspace is on another capacity than ${own.workspace}, so their sessions won't start` : ''),
      });
    }
    if (e.uses.length && !e.local) {
      e.notes.push({ level: 'warning', text: 'not in src/Environments' });
    }
    if (!e.uses.length) {
      e.notes.push({ level: 'info', text: 'no known use' });
    }
    if (e.id && !e.name) {
      e.notes.push({ level: 'info', text: 'not in the items cache, so its name is unknown' });
    }
  }
  return entries.sort(
    (a, b) =>
      Number(b.inWorkspace) - Number(a.inWorkspace) ||
      Number(!a.workspace) - Number(!b.workspace) ||
      (a.workspace ?? '').localeCompare(b.workspace ?? '') ||
      (a.name ?? a.id ?? '').localeCompare(b.name ?? b.id ?? ''),
  );
}

/** The uses as one phrase, e.g. `notebooks "Load", "Clean"; "Daily" in src/Notebooks; the workspace's default environment`. */
export function describeUses(uses: readonly EnvironmentUse[]): string {
  const list = (names: string[]) => names.map((n) => `"${n}"`).join(', ');
  const notebooks = uses.filter((u) => u.by === 'notebook').map((u) => u.notebook!);
  const local = uses.filter((u) => u.by === 'localNotebook').map((u) => u.notebook!);
  const parts: string[] = [];
  if (notebooks.length) {
    parts.push(`${notebooks.length === 1 ? 'notebook' : 'notebooks'} ${list(notebooks)}`);
  }
  if (local.length) {
    parts.push(`${list(local)} in src/Notebooks`);
  }
  if (uses.some((u) => u.by === 'workspaceDefault')) {
    parts.push("the workspace's default environment");
  }
  return parts.join('; ');
}

/** What's known about the environment Fabric refused to delete, for the warning. */
export interface RefusalUses {
  /** Its entry (`environmentUses`), if it has one. */
  entry?: EnvironmentEntry;
  workspace: string;
  /** The workspace's notebooks were cached by Refresh Workspace Information (else they aren't known). */
  notebooksCached: boolean;
  /** When the oldest cached notebook was fetched. */
  notebooksAsOf?: string;
  /** Its Spark settings couldn't be read, so its default environment isn't known. */
  defaultUnknown?: boolean;
}

/**
 * The known uses of an environment Fabric refused to delete as in use, as sentences for the
 * warning: its notebooks as last cached, the project's, and the workspace's default
 * environment; and where to find the others (the Fabric portal's Lineage and Impact analysis view).
 */
export function refusalUsesText({ entry, workspace, notebooksCached, notebooksAsOf, defaultUnknown }: RefusalUses): string {
  const uses = entry?.uses ?? [];
  const parts = [uses.length ? `Known uses: ${describeUses(uses)}.` : 'No known uses.'];
  parts.push(
    notebooksCached
      ? `The notebooks in ${workspace} are as Refresh Workspace Information last cached them${notebooksAsOf ? ` (${notebooksAsOf})` : ''}.`
      : `The notebooks in ${workspace} aren't known: Refresh Workspace Information lists them.`,
  );
  if (defaultUnknown) {
    parts.push(`The default environment of ${workspace} couldn't be read.`);
  }
  parts.push("Notebooks in other workspaces, and other items, may use it too: the environment's Lineage and Impact analysis view in the Fabric portal lists the notebooks and other items that use it, in any workspace.");
  return parts.join(' ');
}
