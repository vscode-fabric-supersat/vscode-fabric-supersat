/**
 * The kinds of Fabric item this extension keeps as files, and what differs between them:
 * Fabric's item type, its REST API path, the folder under `src/`, its key in each
 * workspace's sync state, its compare cache folder, and its rank among the kinds. No
 * `vscode` dependency.
 *
 * Every kind is identified by name (no Fabric ID is stored), lives in `src/<Folder>/<Name>/`
 * with its properties in `<Name>.yaml`, and shares the sync state, comparison and Sync
 * Workspace planning code; what its content is, and how it's converted, is the kind's own.
 * Adding a kind starts here: see Adding an Item Kind in the development docs.
 */

const KINDS = {
  notebook: {
    kind: 'notebook',
    fabricType: 'Notebook',
    label: 'notebook',
    plural: 'notebooks',
    apiPath: 'notebooks',
    sourceDir: 'Notebooks',
    stateKey: 'notebooks',
    cacheDir: 'notebooks-cache',
    rank: 1,
  },
  environment: {
    kind: 'environment',
    fabricType: 'Environment',
    label: 'environment',
    plural: 'environments',
    apiPath: 'environments',
    sourceDir: 'Environments',
    stateKey: 'environments',
    cacheDir: 'environments-cache',
    rank: 0,
  },
  dataflow: {
    kind: 'dataflow',
    fabricType: 'Dataflow',
    label: 'dataflow',
    plural: 'dataflows',
    apiPath: 'dataflows',
    sourceDir: 'Dataflows',
    stateKey: 'dataflows',
    cacheDir: 'dataflows-cache',
    rank: 2,
  },
} as const;

export type ItemKind = keyof typeof KINDS;

/** A kind's key in `sync-state.json`. */
export type ItemStateKey = (typeof KINDS)[ItemKind]['stateKey'];

export interface ItemKindInfo {
  readonly kind: ItemKind;
  /** Fabric's item type, as item lists report it. */
  readonly fabricType: string;
  /** The kind in a sentence, e.g. "notebook". */
  readonly label: string;
  /** The plural, e.g. "notebooks". */
  readonly plural: string;
  /** The Fabric REST API's path segment for items of this kind, below a workspace. */
  readonly apiPath: string;
  /** The folder under `src/` that holds one folder per item. */
  readonly sourceDir: string;
  /** The item kind's key in `sync-state.json`. */
  readonly stateKey: ItemStateKey;
  /** The folder in `.fabric-supersat/workspaces/<Workspace Name>/` that caches its items as last fetched, for the compare all commands. */
  readonly cacheDir: string;
  /**
   * Its place among the kinds: items other kinds refer to come first (an environment, before
   * the notebooks that use it). Sync Workspace uploads and downloads in this order and deletes
   * in reverse (`orderSyncSteps`), and the live tests delete in reverse too, so Fabric never
   * refuses to delete an item still in use.
   */
  readonly rank: number;
}

export const ITEM_KINDS: Readonly<Record<ItemKind, ItemKindInfo>> = KINDS;

/** Every kind, by rank: those others refer to first (see `ItemKindInfo.rank`). The order kinds are changed in. */
export const KINDS_BY_RANK: readonly ItemKindInfo[] = Object.values(ITEM_KINDS).sort((a, b) => a.rank - b.rank);

/** Every kind in the order they're shown in lists, messages and the log: as `ITEM_KINDS` declares them (notebooks first). */
export const KINDS_LISTED: readonly ItemKindInfo[] = Object.values(ITEM_KINDS);

/** The kind of a Fabric item type (as item lists report it), if this extension keeps it as files. */
export function kindOfType(fabricType: string): ItemKind | undefined {
  return KINDS_BY_RANK.find((k) => k.fabricType === fabricType)?.kind;
}
