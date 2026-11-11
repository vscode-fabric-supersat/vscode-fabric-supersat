/**
 * Reading and changing the environment in a notebook's header (`dependencies.environment` in
 * the `# META` block of its `.py`), for "Add/Remove Notebook Environment". No `vscode`
 * dependency.
 *
 * The block is `{ "environmentId": …, "workspaceId": … }`, as in Microsoft's fabric-cicd samples
 * and a real PySpark export (2026-11-18). A new block is written after `lakehouse` (user-tested
 * 2026-12-06). Detaching in the portal leaves `"environment": {}` (real `.py`, 2026-12-06), so
 * removing does the same, and an empty block reads as no environment.
 */
import { asObject, type JsonObject, nonEmptyString as str } from '../util/json';
import { formatFabricPy, parseFabricPy } from './format';

export interface NotebookEnvironment {
  id: string;
  /** The environment's workspace ID, as the header stores it. */
  workspaceId?: string;
}

/** The environment a notebook's `.py` header names, if any. */
export function readEnvironment(py: string): NotebookEnvironment | undefined {
  return environmentIn(parseFabricPy(py).meta?.dependencies);
}

/** The environment a header's `dependencies` names (a `.py`'s, or an `.ipynb`'s notebook metadata), if any. */
export function environmentIn(dependencies: unknown): NotebookEnvironment | undefined {
  const environment = asObject(asObject(dependencies)?.environment);
  const id = str(environment?.environmentId);
  return id ? { id, workspaceId: str(environment?.workspaceId) } : undefined;
}

/** The `.py` with `environment` attached, replacing any other. Other keys in the block are kept. */
export function setEnvironment(py: string, environment: Required<NotebookEnvironment>): string {
  return edit(py, (dependencies) => {
    const current = asObject(dependencies.environment);
    const rest: JsonObject = { ...current };
    delete rest.environmentId;
    delete rest.workspaceId;
    const block = { environmentId: environment.id, workspaceId: environment.workspaceId, ...rest };
    if (current) {
      return { ...dependencies, environment: block };
    }
    // A new block goes after the lakehouse, before keys Fabric doesn't write.
    const { lakehouse, ...others } = dependencies;
    return { ...(lakehouse !== undefined ? { lakehouse } : {}), environment: block, ...others };
  });
}

/**
 * The `.py` with no environment: an existing block is emptied (`"environment": {}`, in its place),
 * as Fabric leaves it when detached in the portal. A header without one is left as it is.
 */
export function removeEnvironment(py: string): string {
  return edit(py, (dependencies) =>
    dependencies.environment === undefined ? dependencies : { ...dependencies, environment: {} },
  );
}

/** Rewrites the header's `dependencies` as `change` makes them. Returns `py` itself when nothing changed. */
function edit(py: string, change: (dependencies: JsonObject) => JsonObject): string {
  const notebook = parseFabricPy(py);
  const meta: JsonObject = notebook.meta ?? {};
  const dependencies: JsonObject = asObject(meta.dependencies) ?? {};
  const next = change(dependencies);
  if (JSON.stringify(next) === JSON.stringify(dependencies)) {
    return py;
  }
  return formatFabricPy({ ...notebook, meta: { ...meta, dependencies: next } });
}
