/**
 * The lakehouses and environment a notebook refers to, and the workspace they are in.
 *
 * A notebook's header names its default lakehouse, other known lakehouses and its
 * environment by ID. The default lakehouse and the environment also name their workspace
 * by ID. Fabric writes the real workspace ID; all zeros (`CURRENT_WORKSPACE_ID`, seen in
 * Microsoft's fabric-cicd samples but not documented) is read as the notebook's own
 * workspace, and Fabric replaces it with the real ID after upload.
 *
 * On upload (`ReferenceMapper`), each reference is pointed at the target workspace's item
 * of the same name (and type), as Microsoft's fabric-cicd does, so the same files deploy
 * to Dev, Test and Prod. Each kind of reference can be set to keep its IDs instead. An item
 * already in the target is kept. Otherwise its name is, in order: the items cache's for its ID
 * (in any workspace), the notebook's `<Name>.yaml`'s for it (see `notebooks/referenceNames.ts`),
 * the header's own (the default lakehouse only), or its workspace's listing.
 *
 * Only the header metadata changes; code cells are left alone. No `vscode` dependency, so
 * it can be unit-tested offline.
 */
import { asObject, type JsonObject, nonEmptyString as str } from '../util/json';
import { findByName } from '../util/names';
import { formatFabricPy, parseFabricPy } from './format';
import { alignHeaderNames, type NameLookup, namesFromHeader, type YamlNames } from './referenceNames';

/** Fabric item types a notebook or dataflow refers to. */
export type ReferencedItemType = 'Lakehouse' | 'Environment' | 'Warehouse';

/** The references a notebook has, each with its own settings. */
export type ReferenceKind = 'defaultLakehouse' | 'otherLakehouses' | 'environment';

export interface ReferenceSettings {
  /** On upload: `replace` points the reference at the target workspace's item; `keep` leaves it. */
  upload: Record<ReferenceKind, 'replace' | 'keep'>;
}

export const DEFAULT_REFERENCE_SETTINGS: ReferenceSettings = {
  upload: { defaultLakehouse: 'replace', otherLakehouses: 'replace', environment: 'replace' },
};

export interface NamedItem {
  id: string;
  displayName: string;
}

/** Lists the items of one type in a workspace. */
export type ListItems = (workspaceId: string, type: ReferencedItemType) => Promise<NamedItem[]>;

/** All zeros: read as the notebook's own workspace (in fabric-cicd's samples; Fabric replaces it with the real ID). */
export const CURRENT_WORKSPACE_ID = '00000000-0000-0000-0000-000000000000';

export interface Retargeted {
  /** The `.py` with the references changed: the input itself when nothing changed. */
  py: string;
  /** IDs changed, for the log. */
  replaced: string[];
  /** References kept that may not work in the target workspace: warned about. */
  kept: string[];
}

interface Progress extends Retargeted {
  changed: boolean;
  /** Counts items `expect`ed in the target workspace as found (`preview` only). */
  withExpected: boolean;
  /** Names for the header's IDs (by lowercase ID): the items cache's, else the `.yaml`'s. */
  names: Map<string, string>;
}

/** What a `ReferenceMapper` can use besides its listings. */
export interface ReferenceMapperOptions {
  /** Names IDs from the items cache, in any workspace (see `NameLookup`). */
  lookup?: NameLookup;
  /** Called by `refresh`, e.g. to list the target workspace again. */
  onRefresh?: () => void;
}

/** A lookup that finds nothing: the header's IDs are then named only by the `.yaml`. */
const NO_LOOKUP: NameLookup = { findById: async () => undefined, workspaces: async () => [] };


/** Whether any `upload` setting replaces IDs, so uploads may change references. */
export function uploadChangesReferences(settings: ReferenceSettings): boolean {
  return Object.values(settings.upload).includes('replace');
}

/**
 * A `ReferenceMapper` for uploads to `targetWorkspaceId` as `settings` say, or `undefined`
 * when every kind of reference is kept (so nothing is listed or changed).
 */
export function referenceMapperFor(
  list: ListItems,
  targetWorkspaceId: string,
  settings: ReferenceSettings,
  options: ReferenceMapperOptions = {},
): ReferenceMapper | undefined {
  return uploadChangesReferences(settings) ? new ReferenceMapper(list, targetWorkspaceId, settings, options) : undefined;
}

/** What resolving references found: IDs changed and references kept, for the log, and whether anything changed. */
export interface ResolveProgress {
  replaced: string[];
  kept: string[];
  changed: boolean;
}

/** A reference to an item, as resolved against a target workspace. */
export interface ItemReference {
  type: ReferencedItemType;
  id: string;
  /** The item's workspace: an ID, `CURRENT_WORKSPACE_ID`, or `undefined` if not given. */
  workspaceId?: string;
  /** The item's name, when the file stores it. */
  name?: string;
}

/**
 * Finds a target workspace's item for a reference by name, as uploads point references at it
 * (notebooks' headers, dataflows' M code). Workspace listings are cached, so create one per
 * upload command and use it for every item in it.
 */
export class ItemResolver {
  private readonly cache = new Map<string, Promise<NamedItem[] | undefined>>();
  /** Names of items not in the target workspace yet that will be by the time of upload (`expect`). */
  private readonly expected = new Map<ReferencedItemType, string[]>();

  constructor(
    private readonly list: ListItems,
    readonly targetWorkspaceId: string,
  ) {}

  /** Items of `type`, by name, that will be in the target workspace before the upload (see `ReferenceMapper.expect`). */
  expect(type: ReferencedItemType, names: readonly string[]): void {
    this.expected.set(type, [...(this.expected.get(type) ?? []), ...names]);
  }

  /** Forgets the workspace listings and `expect`ed items. */
  refresh(): void {
    this.cache.clear();
    this.expected.clear();
  }

  /**
   * The target workspace's item for `ref` (`ref`'s own item, if it is already there), or
   * `undefined` if there is none, recorded in `result.kept`. Its name is, in order: `names`'
   * for its ID, the reference's own, or its workspace's listing. With `withExpected`, an item
   * `expect`ed by name counts as changing (`undefined`, with `changed` set).
   */
  async resolve(ref: ItemReference, names: ReadonlyMap<string, string>, result: ResolveProgress, withExpected: boolean): Promise<NamedItem | undefined> {
    const label = ref.type.toLowerCase();
    const keep = (message: string) => {
      result.kept.push(message);
      return undefined;
    };

    const target = await this.items(this.targetWorkspaceId, ref.type);
    if (!target) {
      return keep(`Kept ${label} ${ref.id}: couldn't list the target workspace's ${label}s.`);
    }
    const own = target.find((i) => sameId(i.id, ref.id));
    if (own) {
      return own;
    }
    // All zeros names no workspace to look the item's name up in.
    const source = ref.workspaceId && !sameId(ref.workspaceId, CURRENT_WORKSPACE_ID) ? ref.workspaceId : undefined;
    let name = names.get(ref.id.toLowerCase()) ?? ref.name;
    if (!name && source && !sameId(source, this.targetWorkspaceId)) {
      name = (await this.items(source, ref.type))?.find((i) => sameId(i.id, ref.id))?.displayName;
    }
    const where = source ? ` (in workspace ${source})` : '';
    if (!name) {
      return keep(`Kept ${label} ${ref.id}${where}: it isn't in the target workspace, and its name is unknown.`);
    }
    const match = findByName(target, name);
    const expected = !match && withExpected ? findByName((this.expected.get(ref.type) ?? []).map((n) => ({ displayName: n })), name) : undefined;
    if (expected) {
      result.replaced.push(`${ref.type} "${expected.displayName}": ${ref.id} → the one this command creates`);
      result.changed = true;
      return undefined;
    }
    if (!match) {
      return keep(`Kept ${label} "${name}"${where}: the target workspace has no ${label} with that name.`);
    }
    result.replaced.push(`${ref.type} "${match.displayName}": ${ref.id} → ${match.id}`);
    result.changed = true;
    return match;
  }

  /** A workspace's items of one type, or `undefined` if they can't be listed (e.g. no access). */
  private items(workspaceId: string, type: ReferencedItemType): Promise<NamedItem[] | undefined> {
    const key = `${workspaceId.toLowerCase()}/${type}`;
    let items = this.cache.get(key);
    if (!items) {
      items = this.list(workspaceId, type).catch(() => undefined);
      this.cache.set(key, items);
    }
    return items;
  }
}

/**
 * Points references at one target workspace's items. Workspace listings are cached, so
 * create one per upload command and use it for every notebook in it.
 */
export class ReferenceMapper {
  private readonly resolver: ItemResolver;
  /** Every reference warned about by `retarget` so far. */
  readonly kept: string[] = [];

  constructor(
    list: ListItems,
    readonly targetWorkspaceId: string,
    private readonly settings: ReferenceSettings = DEFAULT_REFERENCE_SETTINGS,
    private readonly options: ReferenceMapperOptions = {},
  ) {
    this.resolver = new ItemResolver(list, targetWorkspaceId);
  }

  /**
   * The `.py` with its references pointed at the target workspace, as the settings say.
   * `names` are the notebook's `<Name>.yaml`'s, for IDs the items cache can't name.
   */
  async retarget(py: string, names?: YamlNames): Promise<Retargeted> {
    const result = await this.run(py, false, names);
    this.kept.push(...result.kept);
    return result;
  }

  /**
   * What `retarget` would return, without adding to `kept`: for asking before an upload
   * (e.g. whether to write the changed IDs to the local files) without warning twice.
   */
  async preview(py: string, names?: YamlNames): Promise<Retargeted> {
    return this.run(py, true, names);
  }

  /**
   * Items of `type`, by name, that will be in the target workspace before the notebooks are
   * uploaded, though they aren't yet: for example, environments a sync creates first. `preview`
   * counts a reference matched to one by name as changing (its new ID isn't known yet);
   * `retarget` never uses them. Call `refresh` once they exist.
   */
  expect(type: ReferencedItemType, names: readonly string[]): void {
    this.resolver.expect(type, names);
  }

  /**
   * Forgets the workspace listings (and `expect`ed items), so the next lookup lists them again:
   * after items were created in or deleted from the target workspace during this command.
   */
  refresh(): void {
    this.resolver.refresh();
    this.options.onRefresh?.();
  }

  private async run(py: string, withExpected: boolean, yaml?: YamlNames): Promise<Retargeted> {
    const notebook = parseFabricPy(py);
    const dependencies = asObject(notebook.meta?.dependencies);
    const result: Progress = { py, replaced: [], kept: [], changed: false, withExpected, names: await this.namesOf(py, yaml) };
    const lakehouse = asObject(dependencies?.lakehouse);
    if (lakehouse) {
      await this.retargetLakehouses(lakehouse, result);
    }
    const environment = asObject(dependencies?.environment);
    if (environment && this.settings.upload.environment === 'replace') {
      await this.retargetEnvironment(environment, result);
    }
    return {
      py: result.changed ? formatFabricPy(notebook) : py,
      replaced: result.replaced,
      kept: result.kept,
    };
  }

  private async retargetLakehouses(lakehouse: JsonObject, result: Progress): Promise<void> {
    const { upload } = this.settings;
    // Other lakehouses have no workspace field: they are taken to be in the default lakehouse's.
    const workspaceId = str(lakehouse.default_lakehouse_workspace_id);
    /** Lakehouse IDs already handled: the ID to use instead, or `undefined` to keep it. */
    const handled = new Map<string, string | undefined>();

    const defaultId = str(lakehouse.default_lakehouse);
    if (defaultId && upload.defaultLakehouse === 'keep') {
      // Kept: so is its own entry in known_lakehouses, whatever otherLakehouses says.
      handled.set(defaultId.toLowerCase(), undefined);
    } else if (defaultId) {
      const name = str(lakehouse.default_lakehouse_name);
      const found = await this.resolve({ type: 'Lakehouse', id: defaultId, workspaceId, name }, result);
      handled.set(defaultId.toLowerCase(), found && !sameId(found.id, defaultId) ? found.id : undefined);
      if (found) {
        if (!sameId(found.id, defaultId)) {
          lakehouse.default_lakehouse = found.id;
          // Kept in step with the ID, as Fabric writes it (even if the header had no name).
          lakehouse.default_lakehouse_name = found.displayName;
        }
        this.setWorkspaceId(lakehouse, 'default_lakehouse_workspace_id', result);
      }
    }

    if (!Array.isArray(lakehouse.known_lakehouses)) {
      return;
    }
    // The default lakehouse's own entry follows it; the others follow their own setting.
    for (const entry of lakehouse.known_lakehouses) {
      const item = asObject(entry);
      const id = str(item?.id);
      if (!item || !id) {
        continue;
      }
      const key = id.toLowerCase();
      if (!handled.has(key)) {
        if (upload.otherLakehouses !== 'replace') {
          continue;
        }
        const found = await this.resolve({ type: 'Lakehouse', id, workspaceId }, result);
        handled.set(key, found && !sameId(found.id, id) ? found.id : undefined);
      }
      const swapped = handled.get(key);
      if (swapped) {
        item.id = swapped;
      }
    }
  }

  private async retargetEnvironment(environment: JsonObject, result: Progress): Promise<void> {
    const id = str(environment.environmentId);
    if (!id) {
      return;
    }
    const found = await this.resolve({ type: 'Environment', id, workspaceId: str(environment.workspaceId) }, result);
    if (found) {
      if (!sameId(found.id, id)) {
        environment.environmentId = found.id;
      }
      this.setWorkspaceId(environment, 'workspaceId', result);
    }
  }

  /**
   * Names for the IDs in `py`'s header, by lowercase ID: the items cache's (in any workspace),
   * else the `.yaml`'s for it (`alignHeaderNames`). Empty if neither was given.
   */
  private async namesOf(py: string, yaml: YamlNames | undefined): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (!this.options.lookup && !yaml) {
      return names;
    }
    const header = await namesFromHeader(py, this.options.lookup ?? NO_LOOKUP);
    const aligned = alignHeaderNames(header, yaml ?? { defaultLakehouse: [], otherLakehouses: [], environment: [] });
    for (const entry of [...aligned.defaultLakehouse, ...aligned.otherLakehouses, ...aligned.environment]) {
      if (entry.name) {
        names.set(entry.id.toLowerCase(), entry.name.name);
      }
    }
    return names;
  }

  private resolve(ref: ItemReference, result: Progress): Promise<NamedItem | undefined> {
    return this.resolver.resolve(ref, result.names, result, result.withExpected);
  }

  /** Points a reference's workspace at the target (all zeros too, as Fabric would replace it). */
  private setWorkspaceId(owner: JsonObject, key: string, result: Progress): void {
    const value = str(owner[key]);
    if (value && !sameId(value, this.targetWorkspaceId)) {
      owner[key] = this.targetWorkspaceId;
      result.changed = true;
    }
  }
}

export function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
