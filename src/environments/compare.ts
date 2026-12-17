/**
 * Comparing a workspace's environments with `src/Environments`, for the compare commands and
 * "Sync Workspace" (see the shared `src/items/parts/compare.ts`).
 */
import type * as vscode from 'vscode';
import type { FabricClient } from '../fabric/client';
import type { CompareStatus } from '../workspace/metadata';
import type { SyncDirection, SyncPlan } from '../workspace/sync';
import {
  compareCachedPartsItems,
  type CompareOptions,
  compareOnePartsItem,
  comparePartsItems,
  type PartsCompared,
  type PartsComparison,
  planPartsSync,
  recordPartsComparison,
} from '../items/parts/compare';
import type { LocalEnvironments } from './files';
import type { RemoteEnvironment } from './remote';
import { ENVIRONMENT_KIND } from './transfer';

/** One environment, compared. */
export type EnvironmentComparison = PartsComparison;
export type EnvironmentsCompared = PartsCompared;

/** Fetches every environment in the workspace and compares each with `src/Environments` (see `comparePartsItems`). */
export function compareEnvironments(client: FabricClient, root: vscode.Uri, workspace: { id: string; name: string }, options: CompareOptions = {}): Promise<EnvironmentsCompared> {
  return comparePartsItems(ENVIRONMENT_KIND, client, root, workspace, options);
}

/** Compares the environments in the workspace's cache with `src/Environments`, sending no requests (see `compareCachedPartsItems`). */
export function compareCachedEnvironments(root: vscode.Uri, workspaceName: string, sources: readonly RemoteEnvironment[], local: LocalEnvironments): Promise<EnvironmentComparison[]> {
  return compareCachedPartsItems(ENVIRONMENT_KIND, root, workspaceName, sources, local);
}

/** Records in the sync state what comparing an environment with Fabric's found (see `recordPartsComparison`). */
export function recordEnvironmentComparison(root: vscode.Uri, workspaceName: string, local: LocalEnvironments, name: string, status: CompareStatus, id?: string): Promise<void> {
  return recordPartsComparison(ENVIRONMENT_KIND, root, workspaceName, local, name, status, id);
}

/** Plans a sync of environments from their comparisons (see `planSync`, the same for every kind). */
export const planEnvironmentSync = (direction: SyncDirection, comparisons: readonly EnvironmentComparison[]): SyncPlan => planPartsSync(direction, comparisons);

/** Compares one environment (by local name) with the workspace's, fetching only it (see `compareOnePartsItem`). */
export function compareOneEnvironment(client: FabricClient, root: vscode.Uri, workspace: { id: string; name: string }, name: string): Promise<EnvironmentComparison> {
  return compareOnePartsItem(ENVIRONMENT_KIND, client, root, workspace, name);
}
