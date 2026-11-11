/**
 * Reading and changing the lakehouses in a notebook's header (`dependencies.lakehouse` in the
 * `# META` block of its `.py`), for "Add/Remove Notebook Default Lakehouse" and "Add/Remove
 * Notebook Other Lakehouse". No `vscode` dependency.
 *
 * The header is written as Fabric writes it in a `.py` (see the test fixtures and
 * `FABRIC_PY_HEADER_ORDER` in `format.ts`):
 *
 * - With a default lakehouse: `default_lakehouse` (ID), `default_lakehouse_name`,
 *   `default_lakehouse_workspace_id`, then `known_lakehouses` (`[{ "id": … }]`), which lists the
 *   default lakehouse too.
 * - Lakehouses attached but no default: `default_lakehouse_name` and
 *   `default_lakehouse_workspace_id` are `""`, then `known_lakehouses`.
 * - No lakehouses: as the second form with `"known_lakehouses": []`, which is what Fabric writes
 *   when every lakehouse is removed in the portal (seen in a real export, 2026-12). A notebook
 *   that never had one (e.g. a new notebook) has no `lakehouse` key (`"dependencies": {}`), and
 *   that is left as it is.
 *
 * Other lakehouses are stored by ID only, with no name or workspace.
 */
import { asObject, type JsonObject, nonEmptyString as str } from '../util/json';
import { formatFabricPy, parseFabricPy } from './format';

export interface DefaultLakehouse {
  id: string;
  /** As the header stores it; may be missing in hand-written headers. */
  name?: string;
  /** The lakehouse's workspace ID, as the header stores it. */
  workspaceId?: string;
}

export interface NotebookLakehouses {
  default?: DefaultLakehouse;
  /** IDs of the other attached lakehouses (`known_lakehouses` without the default one), in order. */
  others: string[];
}

/** The lakehouses a notebook's `.py` header names. */
export function readLakehouses(py: string): NotebookLakehouses {
  return lakehousesIn(parseFabricPy(py).meta?.dependencies);
}

/** The lakehouses a header's `dependencies` names (a `.py`'s, or an `.ipynb`'s notebook metadata). */
export function lakehousesIn(dependencies: unknown): NotebookLakehouses {
  const lakehouse = asObject(asObject(dependencies)?.lakehouse);
  const id = str(lakehouse?.default_lakehouse);
  const known = knownIds(lakehouse);
  return {
    default: id
      ? { id, name: str(lakehouse?.default_lakehouse_name), workspaceId: str(lakehouse?.default_lakehouse_workspace_id) }
      : undefined,
    others: known.filter((k) => !id || !sameId(k, id)),
  };
}

/**
 * The `.py` with `lakehouse` as its default lakehouse, also added to the attached lakehouses if
 * it isn't one. A previous default is detached: the notebook's lakehouses are then the new
 * default and the other lakehouses it had, as its `<Name>.yaml` names them. (To keep the old
 * one attached, `removeDefaultLakehouse(py, true)` first.) An ID listed twice is listed once.
 */
export function setDefaultLakehouse(py: string, lakehouse: Required<DefaultLakehouse>): string {
  return edit(py, (current) => {
    const previous = str(current?.default_lakehouse);
    const known: JsonObject[] = [];
    for (const entry of knownEntries(current)) {
      const id = str(entry.id);
      if (id && previous && sameId(id, previous) && !sameId(id, lakehouse.id)) {
        continue;
      }
      if (!id || !known.some((k) => sameId(str(k.id) ?? '', id))) {
        known.push(entry);
      }
    }
    if (!known.some((e) => sameId(str(e.id) ?? '', lakehouse.id))) {
      known.push({ id: lakehouse.id });
    }
    return { default: lakehouse, known };
  });
}

/**
 * The `.py` with its default lakehouse's `default_lakehouse_name` set to `name`, e.g. after it
 * was renamed in Fabric; `py` itself if it has no default lakehouse, or the header says so already.
 */
export function setDefaultLakehouseName(py: string, name: string): string {
  if (!readLakehouses(py).default) {
    return py;
  }
  return edit(py, (current) => ({ default: { ...currentDefault(current)!, name }, known: knownEntries(current) }));
}

/**
 * The `.py` with no default lakehouse. With `keepAttached`, the lakehouse that was the default
 * stays attached as another lakehouse; otherwise it's removed from the notebook.
 */
export function removeDefaultLakehouse(py: string, keepAttached: boolean): string {
  return edit(py, (current) => {
    const id = str(current?.default_lakehouse);
    const known = knownEntries(current).filter((e) => keepAttached || !id || !sameId(str(e.id) ?? '', id));
    return { default: undefined, known };
  });
}

/** The `.py` with the lakehouses `ids` attached (those not attached already, added at the end). */
export function addOtherLakehouses(py: string, ids: readonly string[]): string {
  return edit(py, (current) => {
    const known = knownEntries(current);
    for (const id of ids) {
      if (!known.some((e) => sameId(str(e.id) ?? '', id))) {
        known.push({ id });
      }
    }
    return { default: currentDefault(current), known };
  });
}

/** The `.py` without the other lakehouses `ids`. The default lakehouse is never removed here. */
export function removeOtherLakehouses(py: string, ids: readonly string[]): string {
  return edit(py, (current) => {
    const defaultLakehouse = currentDefault(current);
    const known = knownEntries(current).filter((e) => {
      const id = str(e.id);
      return !id || (defaultLakehouse && sameId(id, defaultLakehouse.id)) || !ids.some((r) => sameId(r, id));
    });
    return { default: defaultLakehouse, known };
  });
}

interface LakehouseState {
  default: DefaultLakehouse | undefined;
  /** `known_lakehouses` entries, as stored (other keys in an entry are kept). */
  known: JsonObject[];
}

/**
 * Rewrites the header's `lakehouse` block from what `change` makes of the current one, in
 * Fabric's `.py` form (see the module comment). Other keys in the block are kept, after
 * Fabric's. Returns `py` itself when nothing changed.
 */
function edit(py: string, change: (current: JsonObject | undefined) => LakehouseState): string {
  const notebook = parseFabricPy(py);
  const meta: JsonObject = notebook.meta ?? {};
  const dependencies: JsonObject = asObject(meta.dependencies) ?? {};
  const current = asObject(dependencies.lakehouse);
  const next = change(current);

  const rest: JsonObject = { ...current };
  for (const key of ['default_lakehouse', 'default_lakehouse_name', 'default_lakehouse_workspace_id', 'known_lakehouses']) {
    delete rest[key];
  }
  const nextDependencies: JsonObject = { ...dependencies };
  // No block and nothing to attach: left without one. A block is never removed: with no
  // lakehouses left it keeps Fabric's empty form, as the portal leaves it.
  if (!current && !next.default && !next.known.length) {
    delete nextDependencies.lakehouse;
  } else {
    nextDependencies.lakehouse = {
      ...(next.default ? { default_lakehouse: next.default.id } : {}),
      default_lakehouse_name: next.default?.name ?? '',
      default_lakehouse_workspace_id: next.default?.workspaceId ?? '',
      known_lakehouses: next.known,
      ...rest,
    };
  }
  if (JSON.stringify(nextDependencies) === JSON.stringify(dependencies)) {
    return py;
  }
  return formatFabricPy({ ...notebook, meta: { ...meta, dependencies: nextDependencies } });
}

function currentDefault(lakehouse: JsonObject | undefined): DefaultLakehouse | undefined {
  const id = str(lakehouse?.default_lakehouse);
  return id
    ? { id, name: str(lakehouse?.default_lakehouse_name) ?? '', workspaceId: str(lakehouse?.default_lakehouse_workspace_id) ?? '' }
    : undefined;
}

function knownEntries(lakehouse: JsonObject | undefined): JsonObject[] {
  const list = lakehouse?.known_lakehouses;
  return Array.isArray(list) ? list.map(asObject).filter((e): e is JsonObject => !!e).map((e) => ({ ...e })) : [];
}

function knownIds(lakehouse: JsonObject | undefined): string[] {
  return knownEntries(lakehouse)
    .map((e) => str(e.id))
    .filter((id): id is string => !!id);
}

function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
