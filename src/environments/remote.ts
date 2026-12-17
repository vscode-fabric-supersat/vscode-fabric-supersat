/**
 * Environments as they are in Fabric, fetched without writing anything, and how each compares
 * with its local copy (see the shared `src/items/parts/remote.ts`). No `vscode` dependency.
 */
import type { FabricClient } from '../fabric/client';
import type { LocalStatus } from '../workspace/metadata';
import { addPartsFolderPaths, CANCELLED_PARTS_ITEM, comparePartsItem, fetchPartsSources, type RemotePartsItem } from '../items/parts/remote';
import { ENVIRONMENT_PARTS, type EnvironmentFile } from './definition';

/** An environment in Fabric, as fetched. */
export type RemoteEnvironment = RemotePartsItem;

export const CANCELLED_ENVIRONMENT = CANCELLED_PARTS_ITEM;

/** Fetches environments' definitions, `concurrency` at a time; one failure doesn't stop the rest. */
export function fetchEnvironmentSources(
  client: FabricClient,
  workspaceId: string,
  environments: readonly RemoteEnvironment['item'][],
  options: { concurrency?: number; isCancelled?: () => boolean; onProgress?: (name: string, done: number, total: number) => void } = {},
): Promise<RemoteEnvironment[]> {
  return fetchPartsSources(ENVIRONMENT_PARTS, client, workspaceId, environments, options);
}

/** Adds each fetched environment's description and folder path (left out where the folders can't be read). */
export const addEnvironmentFolderPaths = addPartsFolderPaths;

/** How a fetched environment compares with its local content files (`undefined`: not local). Text line endings don't count. */
export function compareEnvironment(source: RemoteEnvironment | undefined, local: EnvironmentFile[] | undefined): LocalStatus {
  return comparePartsItem(ENVIRONMENT_PARTS, source, local);
}
