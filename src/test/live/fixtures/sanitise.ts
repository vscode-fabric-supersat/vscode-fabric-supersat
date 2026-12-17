// Shared by the fixture runners (no `vscode`, no Node): sanitising what Fabric exports before it
// becomes a fixture. Every ID is replaced by a placeholder named for its role, the runner's
// item names lose the live tests' prefix, and times are fixed. IDs that are new each time a
// sample is made (the portal's cell IDs, a run's session and user IDs) are numbered in the
// order they appear (`volatileIds`), so making the sample again gives the same text. Then the text is checked: a
// workspace name, the account, the tenant ID, the prefix or an ID with no role left in it
// fails the sample, so nothing identifying reaches the repo.

const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Fabric's ID for "this notebook's workspace": kept, since the extension reads it as that. */
export const ALL_ZEROS_ID = '00000000-0000-0000-0000-000000000000';
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?\b/g;
export const TIME_PLACEHOLDER = '2000-01-01T00:00:00Z';

/**
 * A valid GUID that names its role: the role's digit (or hex letter) repeated, version 4, variant 8, then a
 * number. Never all zeros. E.g. role 2, number 1: `22222222-2222-4222-8222-000000000001`.
 */
const placeholder = (role: number | string, n: number): string => {
  const d = String(role);
  return `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${String(n).padStart(12, '0')}`;
};

/**
 * The placeholder for each item the runner makes, the same in every fixture (written to the
 * fixtures as `IDS`, so tests can name them).
 */
export const PLACEHOLDER_IDS = {
  /** The workspace the samples are made in. */
  workspace: placeholder(1, 1),
  /** Another workspace, which has `otherWorkspaceLakehouse`. */
  otherWorkspace: placeholder(1, 2),
  lakehouse: placeholder(2, 1),
  otherLakehouse: placeholder(2, 2),
  otherWorkspaceLakehouse: placeholder(2, 3),
  /** The environment notebooks attach. */
  environment: placeholder(3, 1),
  /** The SQL analytics endpoint of `lakehouse`. */
  endpoint: placeholder(4, 1),
  /** The sample's own item (the notebook, environment or dataflow). */
  item: placeholder(5, 1),
  /** The warehouse dataflows refer to. */
  warehouse: placeholder(8, 1),
} as const;
export type IdRole = keyof typeof PLACEHOLDER_IDS;

/** Roles of IDs that are new each time a sample is made, numbered in order: their placeholder's digit. */
const NUMBERED_ROLES = {
  /** A cell's ID in a portal-made `.ipynb`. */
  cell: 6,
  /** Any ID in a run's outputs and cell status (session, message, user, tenant, instance). */
  run: 7,
  /** A dataflow's query and query group IDs (`queryMetadata.json`): an API recipe writes them as these placeholders. */
  query: 9,
  /** Any ID in a dataflow's `connections` (`queryMetadata.json`): the data source's cluster and its own ID. */
  connection: 'a',
} as const;
export type NumberedRole = keyof typeof NUMBERED_ROLES;

/** The placeholder of a numbered role's `n`th ID (from 1). */
export const numberedPlaceholder = (role: NumberedRole, n: number): string => placeholder(NUMBERED_ROLES[role], n);

const NUMBERED = new RegExp(`^([${Object.values(NUMBERED_ROLES).join('')}])\\1{7}-\\1{4}-4\\1{3}-8\\1{3}-\\d{12}$`);

/**
 * The IDs in an `.ipynb` that are new each time its sample is made, each with the placeholder
 * it gets, numbered in the order they appear: every cell's `id`, and every ID in a cell's
 * outputs and `cellStatus` (a JSON string, read as JSON), which a portal run writes. Not
 * JSON: none.
 */
export function volatileIds(ipynb: string): Map<string, string> {
  const found = new Map<string, string>();
  const counts: Record<NumberedRole, number> = { cell: 0, run: 0, query: 0, connection: 0 };
  const add = (id: string, role: NumberedRole) => {
    const key = id.toLowerCase();
    if (!found.has(key) && key !== ALL_ZEROS_ID) {
      found.set(key, numberedPlaceholder(role, ++counts[role]));
    }
  };
  const ids = (text: string, role: NumberedRole) => (text.match(GUID) ?? []).forEach((id) => add(id, role));
  let notebook: { cells?: { id?: unknown; outputs?: unknown; metadata?: { cellStatus?: unknown } }[] };
  try {
    notebook = JSON.parse(ipynb) as typeof notebook;
  } catch {
    return found;
  }
  for (const cell of notebook.cells ?? []) {
    if (typeof cell.id === 'string') {
      ids(cell.id, 'cell');
    }
  }
  for (const cell of notebook.cells ?? []) {
    ids(JSON.stringify(cell.outputs ?? []), 'run');
    ids(typeof cell.metadata?.cellStatus === 'string' ? cell.metadata.cellStatus : '', 'run');
  }
  return found;
}

/**
 * The IDs in a dataflow's `queryMetadata.json` that are new each time its sample is made, each
 * with the placeholder it gets, numbered in the order they appear: every query's and query
 * group's ID, and every ID in its `connections`. Not JSON: none.
 */
export function dataflowVolatileIds(queryMetadata: string): Map<string, string> {
  const found = new Map<string, string>();
  const counts = { query: 0, connection: 0 };
  const add = (text: string, role: 'query' | 'connection') => {
    for (const id of text.match(GUID) ?? []) {
      const key = id.toLowerCase();
      if (!found.has(key) && key !== ALL_ZEROS_ID) {
        found.set(key, numberedPlaceholder(role, ++counts[role]));
      }
    }
  };
  let metadata: { queriesMetadata?: Record<string, { queryId?: unknown }>; queryGroups?: { id?: unknown }[]; connections?: unknown };
  try {
    metadata = JSON.parse(queryMetadata) as typeof metadata;
  } catch {
    return found;
  }
  for (const query of Object.values(metadata.queriesMetadata ?? {})) {
    add(typeof query.queryId === 'string' ? query.queryId : '', 'query');
  }
  for (const group of metadata.queryGroups ?? []) {
    add(typeof group.id === 'string' ? group.id : '', 'query');
  }
  add(JSON.stringify(metadata.connections ?? []), 'connection');
  return found;
}

export interface SanitiseOptions {
  /** Real IDs and the role each has. */
  ids: ReadonlyMap<string, IdRole>;
  /** Real IDs that are new each time and the placeholder each gets (`volatileIds`). */
  numbered?: ReadonlyMap<string, string>;
  /** Real names and the neutral name each gets. */
  names: ReadonlyMap<string, string>;
  /** Text that must not be left in a fixture (workspace names, account, tenant ID, the prefix). */
  forbidden: readonly string[];
}

export class Sanitiser {
  private readonly ids: Map<string, string>;
  private readonly names: [string, string][];

  constructor(private readonly options: SanitiseOptions) {
    this.ids = new Map([
      ...[...(options.numbered ?? [])].map(([id, placeholder]): [string, string] => [id.toLowerCase(), placeholder]),
      ...[...options.ids].map(([id, role]): [string, string] => [id.toLowerCase(), PLACEHOLDER_IDS[role]]),
    ]);
    // Longest first, so a name that contains another is replaced whole.
    this.names = [...options.names].sort(([a], [b]) => b.length - a.length);
  }

  /** The text with known IDs, names and times replaced. Unknown IDs are left, for `problems` to find. */
  sanitise(text: string): string {
    let out = text.replace(GUID, (id) => this.ids.get(id.toLowerCase()) ?? id);
    for (const [real, neutral] of this.names) {
      out = out.split(real).join(neutral);
    }
    return out.replace(ISO_TIME, TIME_PLACEHOLDER);
  }

  /** What in a sanitised text would identify the account or its workspaces; empty if nothing. */
  problems(text: string): string[] {
    const placeholders = new Set<string>([...Object.values(PLACEHOLDER_IDS), ALL_ZEROS_ID]);
    const found = new Set<string>();
    for (const id of text.match(GUID) ?? []) {
      if (!placeholders.has(id.toLowerCase()) && !NUMBERED.test(id)) {
        found.add(`an ID with no role: ${id}`);
      }
    }
    const lower = text.toLowerCase();
    for (const value of this.options.forbidden) {
      if (value && lower.includes(value.toLowerCase())) {
        found.add(`"${value}"`);
      }
    }
    return [...found];
  }
}
