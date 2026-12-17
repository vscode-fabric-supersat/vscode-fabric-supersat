/**
 * What the lakehouse, warehouse and workspace IDs in a dataflow's `mashup.pq` stand for, for the
 * hover over them (`features/headerHover.ts`): the item's name, type and workspace, or the
 * workspace's name, and which queries use it, from the items cache as it is. Only IDs in the
 * navigation steps `findDataflowReferences` reads are described. No `vscode` dependency.
 */
import { type CachedWorkspace, findItemById, sameId, workspaceLabels } from '../items/cache';
import type { HeaderIdInfo } from '../notebooks/headerHover';
import { type DataflowReference, findDataflowReferences } from './references';

const NOT_CACHED_REASON = "It may be one you can't access, deleted, or not listed since it was made.";

/** How a query uses a reference: `of data destination "Orders_DataDestination"`, `read by query "Sales"`. */
function use(r: DataflowReference): string {
  return r.destination ? `of data destination ${quoted(r.queryName)}` : `read by query ${quoted(r.queryName)}`;
}

/**
 * What the ID whose text is at `offset` in `pq` stands for, from the cached `workspaces`, and
 * where that ID's text is (to highlight). `undefined` if `offset` isn't on an item or workspace
 * ID of a reference.
 */
export function describeMashupId(pq: string, offset: number, workspaces: readonly CachedWorkspace[]): { info: HeaderIdInfo; start: number; end: number } | undefined {
  const references = findDataflowReferences(pq);
  const on = (span: { start: number; end: number } | undefined) => !!span && offset >= span.start && offset <= span.end;
  const asItem = references.find((r) => on(r.idSpan));
  const asWorkspace = asItem ? undefined : references.find((r) => on(r.workspaceSpan));
  if (!asItem && !asWorkspace) {
    return undefined;
  }
  const labels = workspaceLabels(workspaces.map((w) => w.workspace));
  const workspaceName = (id: string) => labels.get(id.toLowerCase());
  if (asItem) {
    const uses = references.filter((r) => sameId(r.id, asItem.id) && r.type === asItem.type);
    return { info: describeItem(asItem, uses, workspaces, workspaceName), ...asItem.idSpan };
  }
  const reference = asWorkspace!;
  const id = reference.workspaceId!;
  // Every reference navigated through this workspace step: those in its query after it.
  const through = references.filter((r) => r.workspaceSpan?.start === reference.workspaceSpan!.start);
  const lines = [`Workspace of ${joinAnd(through.map((r) => `the ${r.type.toLowerCase()} ${use(r)}`))}.`];
  const workspace = workspaces.find((w) => sameId(w.workspace.id, id));
  const info: HeaderIdInfo = workspace
    ? { title: workspaceName(id) ?? workspace.workspace.displayName, kind: 'workspace', lines, notCached: false, listedAt: workspace.listedAt }
    : { title: 'Not in the items cache', lines: [...lines, NOT_CACHED_REASON], notCached: true };
  return { info, ...reference.workspaceSpan! };
}

function describeItem(reference: DataflowReference, uses: readonly DataflowReference[], workspaces: readonly CachedWorkspace[], workspaceName: (id: string) => string | undefined): HeaderIdInfo {
  const what = `The ${reference.type.toLowerCase()} ${joinAnd([...new Set(uses.map(use))])}`;
  const found = findItemById(workspaces, reference.id);
  if (!found) {
    const lines = [`${what}.`];
    if (reference.workspaceId) {
      lines.push(`mashup.pq gives its workspace as ${quoted(workspaceName(reference.workspaceId)) ?? reference.workspaceId}.`);
    }
    lines.push(NOT_CACHED_REASON);
    return { title: 'Not in the items cache', lines, notCached: true };
  }
  const lines = [`${what}, in workspace ${quoted(workspaceName(found.workspace.id) ?? found.workspace.displayName)}.`];
  if (found.item.type !== reference.type) {
    lines.push(`Not ${article(reference.type)}: the items cache has ${article(found.item.type)} with this ID.`);
  }
  if (reference.workspaceId && !sameId(reference.workspaceId, found.workspace.id)) {
    lines.push(`mashup.pq gives another workspace: ${quoted(workspaceName(reference.workspaceId)) ?? reference.workspaceId}.`);
  }
  const listedAt = workspaces.find((w) => sameId(w.workspace.id, found.workspace.id))?.listedAt;
  return { title: found.item.displayName, kind: found.item.type, lines, notCached: false, listedAt };
}

function joinAnd(parts: readonly string[]): string {
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
}

function quoted(name: string | undefined): string | undefined {
  return name === undefined ? undefined : `"${name}"`;
}

function article(type: string): string {
  return `${/^[aeiou]/i.test(type) ? 'an' : 'a'} ${type}`;
}
