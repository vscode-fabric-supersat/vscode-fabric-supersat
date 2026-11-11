/**
 * Reading and changing the environment in a notebook's header (`dependencies.environment` in
 * the `# META` block of its `.py`), for "Add/Remove Notebook Environment". No `vscode`
 * dependency.
 *
 * The block is `{ "environmentId": …, "workspaceId": … }`, as in Microsoft's fabric-cicd samples
 * and a real PySpark export (2026-11-18). Where Fabric puts it next to a `lakehouse` block, and
 * what it leaves when an environment is detached in the portal, no real `.py` sample has shown
 * yet: it's written after `lakehouse`, and removed with nothing left in its place.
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

/** The `.py` with no environment. */
export function removeEnvironment(py: string): string {
  return edit(py, (dependencies) => {
    const next = { ...dependencies };
    delete next.environment;
    return next;
  });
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
