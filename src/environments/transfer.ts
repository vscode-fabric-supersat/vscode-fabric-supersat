/**
 * Downloading environments (by name) from the Fabric API into `src/Environments/<Name>/`,
 * and uploading them back (to Fabric's saved state; publishing is separate, see `publish.ts`),
 * with the shared parts-as-files code (`src/items/parts/transfer.ts`).
 */
import type * as vscode from 'vscode';
import type { FabricClient } from '../fabric/client';
import type { BulkOptions, BulkResult } from '../items/bulk';
import {
  deletePartsItems,
  downloadPartsItem,
  downloadPartsItems,
  type PartsDownloadOptions,
  type PartsItemInfo,
  type PartsKind,
  type PartsUploadPlan,
  type PartsUploadResult,
  planPartsUploads,
  type PlannedPartsUpload,
  uploadPartsItem,
  uploadPartsItems,
} from '../items/parts/transfer';
import { getLogger } from '../util/logger';
import { ENVIRONMENT_PARTS, instancePoolId } from './definition';
import { ENVIRONMENT_CACHE } from '../workspace/environmentCache';
import { type EnvironmentFiles, NEW_ENVIRONMENT_PROPERTIES_FILE } from './files';

/** An environment item as listed in a workspace. */
export type EnvironmentInfo = PartsItemInfo;

export type EnvironmentDownloadOptions = PartsDownloadOptions;

/** Environments as a parts-as-files kind, for the shared download (`src/items/parts/transfer.ts`). */
export const ENVIRONMENT_KIND: PartsKind = {
  spec: ENVIRONMENT_PARTS,
  newPropertiesFile: NEW_ENVIRONMENT_PROPERTIES_FILE,
  contentFilesLabel: 'files under Libraries/ and Setting/',
  uploadProblem: (name, files) =>
    files.length
      ? undefined
      : `has nothing to upload: no files under ${name}/Setting/ or ${name}/Libraries/. Download it from Fabric first, or add its Setting/Sparkcompute.yml.`,
  uploadChecks: async (client, workspaceId) => {
    const pools = await client.listWorkspacePools(workspaceId).catch((err: unknown) => {
      getLogger().warn('Couldn\'t list the workspace\'s Spark pools, so environments\' pools weren\'t checked', err);
      return undefined;
    });
    return (files) => {
      const poolId = instancePoolId(files);
      const known = pools?.some((p) => typeof p.id === 'string' && p.id.toLowerCase() === poolId?.toLowerCase());
      return poolId && pools && !known
        ? `its Spark pool (instance_pool_id ${poolId}) isn't one of the workspace's custom pools: it may be a capacity pool, or another workspace's. It's uploaded as it is.`
        : undefined;
    };
  },
  cache: ENVIRONMENT_CACHE,
};

/**
 * Downloads an environment into `src/Environments/<Name>/` (see `downloadPartsItem`). Returns
 * the files, or `undefined` if the user chose not to replace a local copy.
 */
export function downloadEnvironment(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  environment: EnvironmentInfo,
  confirmReplace: (files: EnvironmentFiles) => Promise<boolean>,
  options: EnvironmentDownloadOptions = {},
): Promise<EnvironmentFiles | undefined> {
  return downloadPartsItem(ENVIRONMENT_KIND, client, root, workspaceId, environment, confirmReplace, options);
}

/** Downloads environments, `options.concurrency` at a time (see `downloadPartsItems`). */
export function downloadEnvironments(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  environments: readonly EnvironmentInfo[],
  replaceExisting: boolean,
  options: BulkOptions & EnvironmentDownloadOptions = {},
): Promise<BulkResult> {
  return downloadPartsItems(ENVIRONMENT_KIND, client, root, workspaceId, environments, replaceExisting, options);
}

/** One environment ready to upload (see `PlannedPartsUpload`). */
export type PlannedEnvironmentUpload = PlannedPartsUpload;
export type EnvironmentUploadPlan = PartsUploadPlan;
/** What uploading one environment did, and its ID (for publishing it). */
export type EnvironmentUploadResult = PartsUploadResult;

/**
 * Reads each environment to upload and finds the one it replaces in the workspace (by name),
 * without changing anything (see `planPartsUploads`). An environment with no files under
 * `Setting/` or `Libraries/` is skipped, saying why; one whose Spark pool isn't a custom pool
 * of the workspace gets a warning.
 */
export function planEnvironmentUploads(client: FabricClient, workspaceId: string, environments: readonly EnvironmentFiles[]): Promise<EnvironmentUploadPlan> {
  return planPartsUploads(ENVIRONMENT_KIND, client, workspaceId, environments);
}

/**
 * Uploads a planned environment (see `uploadPartsItem`). The upload is Fabric's saved state of
 * the environment: it takes effect once published (see `publishEnvironment` in the client).
 */
export function uploadEnvironment(
  client: FabricClient,
  workspaceId: string,
  upload: PlannedEnvironmentUpload,
  options: EnvironmentDownloadOptions = {},
): Promise<EnvironmentUploadResult> {
  return uploadPartsItem(ENVIRONMENT_KIND, client, workspaceId, upload, options);
}

/** Uploads planned environments, `options.concurrency` at a time; one failure doesn't stop the rest. Returns the IDs of those uploaded, by name. */
export function uploadEnvironments(
  client: FabricClient,
  workspaceId: string,
  uploads: readonly PlannedEnvironmentUpload[],
  options: BulkOptions & EnvironmentDownloadOptions = {},
): Promise<BulkResult & { ids: Map<string, string> }> {
  return uploadPartsItems(ENVIRONMENT_KIND, client, workspaceId, uploads, options);
}

/**
 * Deletes environments from the workspace (see `deleteItems`), and, with `root` and
 * `workspaceName`, removes each one deleted from the workspace's environment cache too.
 */
export function deleteEnvironments(
  client: FabricClient,
  workspaceId: string,
  environments: readonly { id: string; displayName: string }[],
  options: BulkOptions & { root?: vscode.Uri; workspaceName?: string } = {},
): Promise<BulkResult> {
  return deletePartsItems(ENVIRONMENT_KIND, client, workspaceId, environments, options);
}
