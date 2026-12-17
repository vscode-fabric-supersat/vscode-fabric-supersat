/**
 * Parts-as-files items (environments, dataflows) as they are in Fabric, fetched without writing
 * anything, and how each compares with its local copy. Fetched by "Refresh Workspace
 * Information" (with the kind's details), the compare one commands and "Sync Workspace", which
 * keep the kind's compare cache (`cache.ts`) that the compare all commands use. No `vscode`
 * dependency.
 */
import type { FabricClient, Item } from '../../fabric/client';
import type { FabricProperties } from '../../notebooks/remote';
import { mapLimit } from '../../util/concurrency';
import { compareContent, type LocalStatus } from '../../workspace/metadata';
import { changedFiles, contentFiles, filesFromDefinition, type ItemFile, type PartsSpec } from './definition';

/** An item in Fabric, as fetched. */
export interface RemotePartsItem {
  item: Pick<Item, 'id' | 'displayName' | 'description' | 'folderId'>;
  /** Its content files (see `contentFiles`), if fetched. */
  files?: ItemFile[];
  /** Why it couldn't be fetched. */
  error?: string;
  /** Not fetched: cancelled before it was reached. */
  cancelled?: true;
  /** Its description and folder path, once known (see `addPartsFolderPaths`). */
  properties?: FabricProperties;
}

export const CANCELLED_PARTS_ITEM = 'Not fetched: cancelled before it was reached.';

/** Fetches items' definitions, `concurrency` at a time; one failure doesn't stop the rest. */
export async function fetchPartsSources(
  spec: PartsSpec,
  client: FabricClient,
  workspaceId: string,
  items: readonly RemotePartsItem['item'][],
  options: { concurrency?: number; isCancelled?: () => boolean; onProgress?: (name: string, done: number, total: number) => void } = {},
): Promise<RemotePartsItem[]> {
  let done = 0;
  const results = await mapLimit(
    items,
    options.concurrency ?? 1,
    async (item): Promise<RemotePartsItem> => {
      let result: RemotePartsItem;
      try {
        const definition = await client.getItemDefinition(workspaceId, spec.kind, item.id);
        result = { item, files: contentFiles(spec, filesFromDefinition(spec, item.displayName, definition)) };
      } catch (err) {
        result = { item, error: err instanceof Error ? err.message : String(err) };
      }
      options.onProgress?.(item.displayName, ++done, items.length);
      return result;
    },
    () => options.isCancelled?.() ?? false,
  );
  return results.map((r, i) => r ?? { item: items[i], error: CANCELLED_PARTS_ITEM, cancelled: true });
}

/** Adds each fetched item's description and folder path (left out where the folders can't be read). */
export async function addPartsFolderPaths(sources: readonly RemotePartsItem[], pathOf: (folderId: string | undefined) => Promise<string>): Promise<void> {
  for (const source of sources) {
    let folder: string | undefined;
    try {
      folder = await pathOf(source.item.folderId);
    } catch {
      folder = undefined;
    }
    source.properties = { description: source.item.description ?? '', ...(folder !== undefined ? { folder } : {}) };
  }
}

/** How a fetched item compares with its local content files (`undefined`: not local), as the kind's spec compares them. */
export function comparePartsItem(spec: PartsSpec, source: RemotePartsItem | undefined, local: ItemFile[] | undefined): LocalStatus {
  return compareContent(source && { error: source.error }, source?.files, local, (a, b) => changedFiles(spec, a, b).length === 0);
}
