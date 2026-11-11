/**
 * What the lakehouse, environment and workspace IDs in a notebook's header stand for, for the
 * hover over them in its `.py` or `.ipynb` opened as text (`features/headerHover.ts`): the
 * item's name, type and workspace, or the workspace's name, from the items cache as it is.
 * No `vscode` dependency.
 */
import { ALL_ZEROS_ID, type CachedWorkspace, findItemById, sameId, workspaceLabels } from '../items/cache';
import { asObject } from '../util/json';
import { environmentIn } from './environment';
import { parseFabricPy } from './format';
import { lakehousesIn } from './lakehouses';

/** An ID the header has, wherever in the file it is: a GUID, all zeros included. */
export const ID_PATTERN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/** What an ID in the header is. */
export type HeaderRole = 'defaultLakehouse' | 'otherLakehouse' | 'environment' | 'defaultLakehouseWorkspace' | 'environmentWorkspace';

/** An ID the header refers to, and as what. */
export interface HeaderReference {
  id: string;
  role: HeaderRole;
  /** For an item: the workspace ID the header gives it (none for other lakehouses). */
  workspaceId?: string;
}

const ITEM_TYPES: Partial<Record<HeaderRole, string>> = {
  defaultLakehouse: 'Lakehouse',
  otherLakehouse: 'Lakehouse',
  environment: 'Environment',
};

const ROLE_NAMES: Record<HeaderRole, string> = {
  defaultLakehouse: 'the default lakehouse',
  otherLakehouse: 'another lakehouse',
  environment: 'the environment',
  defaultLakehouseWorkspace: 'the default lakehouse',
  environmentWorkspace: 'the environment',
};

/**
 * The header's `dependencies` in a notebook's file as it is now (unsaved edits included):
 * the `# META` block of a `.py`, or the notebook metadata of an `.ipynb`. `undefined` if the
 * file can't be read as one (e.g. half-typed JSON).
 */
export function headerDependencies(text: string, kind: 'py' | 'ipynb'): unknown {
  try {
    return kind === 'py' ? parseFabricPy(text).meta?.dependencies : asObject(asObject(JSON.parse(text))?.metadata)?.dependencies;
  } catch {
    return undefined;
  }
}

/** Every ID the header's `dependencies` refers to, items first, then their workspaces. */
export function headerReferences(dependencies: unknown): HeaderReference[] {
  const lakehouses = lakehousesIn(dependencies);
  const environment = environmentIn(dependencies);
  const references: HeaderReference[] = [];
  if (lakehouses.default) {
    references.push({ id: lakehouses.default.id, role: 'defaultLakehouse', workspaceId: lakehouses.default.workspaceId });
  }
  references.push(...lakehouses.others.map((id): HeaderReference => ({ id, role: 'otherLakehouse' })));
  if (environment) {
    references.push({ id: environment.id, role: 'environment', workspaceId: environment.workspaceId });
  }
  if (lakehouses.default?.workspaceId) {
    references.push({ id: lakehouses.default.workspaceId, role: 'defaultLakehouseWorkspace' });
  }
  if (environment?.workspaceId) {
    references.push({ id: environment.workspaceId, role: 'environmentWorkspace' });
  }
  return references;
}

/** What to show for one ID. All text is plain (not Markdown). */
export interface HeaderIdInfo {
  /** Shown in bold: the item's or workspace's name, or what the ID stands for. */
  title: string;
  /** After the title: the item's type, or "workspace". */
  kind?: string;
  lines: string[];
  /** Not in the items cache: offer to refresh it. */
  notCached: boolean;
  /** The workspace it was found in was listed then (ISO time). */
  listedAt?: string;
}

/**
 * What `id` stands for, if the header refers to it (as one of `references`), from the cached
 * `workspaces`. `undefined` for an ID the header doesn't have.
 */
export function describeHeaderId(id: string, references: readonly HeaderReference[], workspaces: readonly CachedWorkspace[]): HeaderIdInfo | undefined {
  const matches = references.filter((r) => sameId(r.id, id));
  if (!matches.length) {
    return undefined;
  }
  const labels = workspaceLabels(workspaces.map((w) => w.workspace));
  const workspaceName = (workspaceId: string) => labels.get(workspaceId.toLowerCase());
  const items = matches.filter((r) => ITEM_TYPES[r.role]);
  if (items.length) {
    return describeItem(id, items, workspaces, workspaceName);
  }
  const uses = `Workspace of ${joinRoles(matches.map((r) => ROLE_NAMES[r.role]))}.`;
  if (id === ALL_ZEROS_ID) {
    return {
      title: "The notebook's own workspace",
      kind: 'all zeros',
      lines: [uses, 'Upload writes the ID of the workspace it uploads to instead.'],
      notCached: false,
    };
  }
  const workspace = workspaces.find((w) => sameId(w.workspace.id, id));
  return workspace
    ? { title: workspaceName(id) ?? workspace.workspace.displayName, kind: 'workspace', lines: [uses], notCached: false, listedAt: workspace.listedAt }
    : { title: 'Not in the items cache', lines: [uses, NOT_CACHED_REASON], notCached: true };
}

const NOT_CACHED_REASON = "It may be one you can't access, deleted, or not listed since it was made.";

function describeItem(
  id: string,
  references: readonly HeaderReference[],
  workspaces: readonly CachedWorkspace[],
  workspaceName: (id: string) => string | undefined,
): HeaderIdInfo {
  const roles = joinRoles(references.map((r) => ROLE_NAMES[r.role]));
  const expected = ITEM_TYPES[references[0].role]!;
  // The workspace the header gives it (the default lakehouse's and the environment's only).
  const headerWorkspace = references.map((r) => r.workspaceId).find((w) => w && w !== ALL_ZEROS_ID);
  const found = findItemById(workspaces, id);
  if (!found) {
    const lines = [`${capitalize(roles)}.`];
    if (headerWorkspace) {
      lines.push(`The header gives its workspace as ${quoted(workspaceName(headerWorkspace)) ?? headerWorkspace}.`);
    }
    lines.push(NOT_CACHED_REASON);
    return { title: 'Not in the items cache', lines, notCached: true };
  }
  const lines = [`${capitalize(roles)}, in workspace ${quoted(workspaceName(found.workspace.id) ?? found.workspace.displayName)}.`];
  if (found.item.type !== expected) {
    lines.push(`Not ${article(expected)}: the items cache has ${article(found.item.type)} with this ID.`);
  }
  if (headerWorkspace && !sameId(headerWorkspace, found.workspace.id)) {
    lines.push(`The header gives another workspace: ${quoted(workspaceName(headerWorkspace)) ?? headerWorkspace}.`);
  }
  const listedAt = workspaces.find((w) => sameId(w.workspace.id, found.workspace.id))?.listedAt;
  return { title: found.item.displayName, kind: found.item.type, lines, notCached: false, listedAt };
}

function joinRoles(roles: string[]): string {
  const unique = [...new Set(roles)];
  return unique.length > 1 ? `${unique.slice(0, -1).join(', ')} and ${unique[unique.length - 1]}` : unique[0];
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function quoted(name: string | undefined): string | undefined {
  return name === undefined ? undefined : `"${name}"`;
}

function article(type: string): string {
  return `${/^[AEIOU]/i.test(type) ? 'an' : 'a'} ${type}`;
}
