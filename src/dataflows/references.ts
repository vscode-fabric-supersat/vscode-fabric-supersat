/**
 * The lakehouses and warehouses a dataflow's M code (`mashup.pq`) refers to, and pointing them
 * at another workspace's items on upload. No `vscode` dependency.
 *
 * Fabric writes each reference as navigation steps by ID, in the query that reads from the item
 * (a source) or in its hidden `<Query>_DataDestination` query (a destination): first the
 * workspace, then the item (fixture `DATAFLOW_API_REFERENCES`; Microsoft's Data destinations
 * page shows the same for destinations):
 *
 * ```
 * Source = Lakehouse.Contents([]),
 * #"Navigation 1" = Source{[workspaceId = "<workspace>"]}[Data],
 * #"Navigation 2" = #"Navigation 1"{[lakehouseId = "<lakehouse>"]}[Data],
 * ```
 *
 * (`warehouseId` for a warehouse, from `Fabric.Warehouse`.) Each item ID is paired with the
 * `workspaceId` before it in the same query. On upload (`DataflowReferenceMapper`) each is
 * pointed at the target workspace's item of the same name, as for notebooks (see
 * `notebooks/references.ts`), and its workspace ID at the target workspace; only those IDs'
 * text changes, so the rest of the file is sent byte for byte. As Microsoft's fabric-cicd does
 * with its find-and-replace parameters.
 */
import { type ItemReference, ItemResolver, type ListItems, type NamedItem, type ResolveProgress, sameId } from '../notebooks/references';

/** The references a dataflow has, each with its own setting. */
export type DataflowReferenceKind = 'lakehouses' | 'warehouses';

export interface DataflowReferenceSettings {
  /** On upload: `replace` points the reference at the target workspace's item; `keep` leaves it. */
  upload: Record<DataflowReferenceKind, 'replace' | 'keep'>;
}

export const DEFAULT_DATAFLOW_REFERENCE_SETTINGS: DataflowReferenceSettings = { upload: { lakehouses: 'replace', warehouses: 'replace' } };

/** A span of the M code: the text of a quoted ID, without its quotes. */
interface Span {
  start: number;
  end: number;
}

/** One lakehouse or warehouse reference in a dataflow's M code. */
export interface DataflowReference {
  /** The query it's in (as `mashup.pq` names it, e.g. `Sales` or `#"Orders_DataDestination"`). */
  query: string;
  /** The query's name as text: `Orders_DataDestination` for `#"Orders_DataDestination"`. */
  queryName: string;
  /** Whether the query is a data destination (a `DataDestinations` attribute refers to it). */
  destination: boolean;
  type: 'Lakehouse' | 'Warehouse';
  id: string;
  /** The workspace navigated to before it, if any. */
  workspaceId?: string;
  /** Where the item ID's text is. */
  idSpan: Span;
  /** Where the whole `lakehouseId = "…"` (or `warehouseId`) is. */
  keySpan: Span;
  /** Where the workspace ID's text is. */
  workspaceSpan?: Span;
  /** Where the whole `workspaceId = "…"` is. */
  workspaceKeySpan?: Span;
}

/** A query's name as text: `#"…"` unquoted (`""` is a quote), a plain name as it is. */
export function unquoteQueryName(query: string): string {
  return query.startsWith('#"') && query.endsWith('"') ? query.slice(2, -1).replace(/""/g, '"') : query;
}

/** The queries `DataDestinations` attributes refer to (`QueryName = "…"`), by name as text. */
const DESTINATION_NAME = /\bQueryName\s*=\s*"((?:[^"]|"")*)"/g;

const GUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/** A top-level query: `shared <name> =`, at the start of a line. */
const SHARED = /^shared\s+(#"(?:[^"]|"")*"|[A-Za-z_][\w.]*)\s*=/gm;
/** A navigation step's key: `workspaceId = "…"`, `lakehouseId = "…"` or `warehouseId = "…"`. */
const KEY = new RegExp(`\\b(workspaceId|lakehouseId|warehouseId)\\s*=\\s*"(${GUID})"`, 'g');

/** The lakehouse and warehouse references in `pq`, in the order they appear. */
export function findDataflowReferences(pq: string): DataflowReference[] {
  const starts = [...pq.matchAll(SHARED)].map((m) => ({ query: m[1], start: m.index }));
  const destinations = new Set([...pq.matchAll(DESTINATION_NAME)].map((m) => m[1].replace(/""/g, '"')));
  const references: DataflowReference[] = [];
  starts.forEach(({ query, start }, i) => {
    const end = starts[i + 1]?.start ?? pq.length;
    const queryName = unquoteQueryName(query);
    let workspace: { id: string; span: Span; keySpan: Span } | undefined;
    for (const m of pq.slice(start, end).matchAll(KEY)) {
      const keyStart = start + m.index;
      const keySpan = { start: keyStart, end: keyStart + m[0].length };
      const valueStart = keySpan.end - 1 - m[2].length;
      const span = { start: valueStart, end: valueStart + m[2].length };
      if (m[1] === 'workspaceId') {
        workspace = { id: m[2], span, keySpan };
        continue;
      }
      references.push({
        query,
        queryName,
        destination: destinations.has(queryName),
        type: m[1] === 'lakehouseId' ? 'Lakehouse' : 'Warehouse',
        id: m[2],
        ...(workspace ? { workspaceId: workspace.id, workspaceSpan: workspace.span, workspaceKeySpan: workspace.keySpan } : {}),
        idSpan: span,
        keySpan,
      });
    }
  });
  return references;
}

/** `pq` with each span in `edits` (by start) replaced by its text; spans don't overlap. */
export function applyEdits(pq: string, edits: ReadonlyMap<number, { end: number; text: string }>): string {
  if (!edits.size) {
    return pq;
  }
  let out = '';
  let at = 0;
  for (const start of [...edits.keys()].sort((a, b) => a - b)) {
    const edit = edits.get(start)!;
    out += pq.slice(at, start) + edit.text;
    at = edit.end;
  }
  return out + pq.slice(at);
}

export interface RetargetedDataflow {
  /** The M code with the references changed: the input itself when nothing changed. */
  pq: string;
  /** IDs changed, for the log. */
  replaced: string[];
  /** References kept that may not work in the target workspace: warned about. */
  kept: string[];
}

/** What a `DataflowReferenceMapper` can use besides its listings. */
export interface DataflowReferenceMapperOptions {
  /** Names for the references' IDs (by lowercase ID), e.g. from the items cache, for items the target workspace doesn't have. */
  names?: (references: readonly DataflowReference[]) => Promise<ReadonlyMap<string, string>>;
  /** Called by `refresh`, e.g. to list the target workspace again. */
  onRefresh?: () => void;
}

/**
 * Points a dataflow's references at one target workspace's items. Workspace listings are
 * cached, so create one per upload command and use it for every dataflow in it.
 */
export class DataflowReferenceMapper {
  private readonly resolver: ItemResolver;
  /** Every reference warned about by `retarget` so far. */
  readonly kept: string[] = [];

  constructor(
    list: ListItems,
    readonly targetWorkspaceId: string,
    private readonly settings: DataflowReferenceSettings = DEFAULT_DATAFLOW_REFERENCE_SETTINGS,
    private readonly options: DataflowReferenceMapperOptions = {},
  ) {
    this.resolver = new ItemResolver(list, targetWorkspaceId);
  }

  /** The M code with its references pointed at the target workspace, as the settings say. */
  async retarget(pq: string): Promise<RetargetedDataflow> {
    const result = await this.run(pq, false);
    this.kept.push(...result.kept);
    return result;
  }

  /** What `retarget` would return, without adding to `kept`. */
  preview(pq: string): Promise<RetargetedDataflow> {
    return this.run(pq, true);
  }

  /** Items that will be in the target workspace before the upload, though they aren't yet (see `ItemResolver.expect`). */
  expect(type: 'Lakehouse' | 'Warehouse', names: readonly string[]): void {
    this.resolver.expect(type, names);
  }

  /** Forgets the workspace listings, so the next lookup lists them again. */
  refresh(): void {
    this.resolver.refresh();
    this.options.onRefresh?.();
  }

  private async run(pq: string, withExpected: boolean): Promise<RetargetedDataflow> {
    const references = findDataflowReferences(pq).filter((r) => this.settings.upload[r.type === 'Lakehouse' ? 'lakehouses' : 'warehouses'] === 'replace');
    const progress: ResolveProgress = { replaced: [], kept: [], changed: false };
    if (!references.length) {
      return { pq, replaced: [], kept: [] };
    }
    const names = (await this.options.names?.(references)) ?? new Map<string, string>();
    /** Replacements by span start: the new text for each ID that changes. */
    const edits = new Map<number, { end: number; text: string }>();
    const resolved = new Map<string, Promise<NamedItem | undefined>>();
    /** Workspace steps (by start) that lead to an item kept as it is: their other items are warned about. */
    const keptSteps = new Set<number>();
    const pointed: DataflowReference[] = [];
    for (const reference of references) {
      const key = `${reference.type}/${reference.id.toLowerCase()}`;
      let found = resolved.get(key);
      if (!found) {
        const ref: ItemReference = { type: reference.type, id: reference.id, ...(reference.workspaceId ? { workspaceId: reference.workspaceId } : {}) };
        found = this.resolver.resolve(ref, names, progress, withExpected);
        resolved.set(key, found);
      }
      const item = await found;
      if (!item) {
        if (reference.workspaceSpan) {
          keptSteps.add(reference.workspaceSpan.start);
        }
        continue;
      }
      pointed.push(reference);
      if (!sameId(item.id, reference.id)) {
        edits.set(reference.idSpan.start, { end: reference.idSpan.end, text: item.id });
      }
      if (reference.workspaceSpan && reference.workspaceId && !sameId(reference.workspaceId, this.targetWorkspaceId)) {
        edits.set(reference.workspaceSpan.start, { end: reference.workspaceSpan.end, text: this.targetWorkspaceId });
      }
    }
    // Two items through one workspace step (written by hand: Fabric writes a step per item) can't
    // both be right once one is pointed at the target and the other kept: say so.
    for (const r of pointed) {
      if (r.workspaceSpan && keptSteps.has(r.workspaceSpan.start)) {
        progress.kept.push(`Check query "${r.queryName}": its ${r.type.toLowerCase()} ${r.id} was pointed at the target workspace, but another item through the same workspace step was kept.`);
      }
    }
    // Repeated IDs were resolved once: a log line each.
    const unique = (lines: string[]) => [...new Set(lines)];
    if (!edits.size) {
      return { pq, replaced: unique(progress.replaced), kept: unique(progress.kept) };
    }
    return { pq: applyEdits(pq, edits), replaced: unique(progress.replaced), kept: unique(progress.kept) };
  }
}
