/**
 * Downloading dataflows (by name) from the Fabric API into `src/Dataflows/<Name>/`, and
 * uploading them back, with the shared parts-as-files code (`src/items/parts/transfer.ts`). An
 * upload takes effect at once: no publish or apply step (seen 2026-12-17, issue #2 Phase 3).
 */
import type * as vscode from 'vscode';
import type { FabricClient } from '../fabric/client';
import type { BulkOptions, BulkResult } from '../items/bulk';
import {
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
import { partsCache } from '../items/parts/cache';
import { DATAFLOW_PARTS, dataflowUploadProblem, noDataflowDefinitionReason } from './definition';
import { type DataflowFiles, mashupOf, NEW_DATAFLOW_PROPERTIES_FILE, writeDataflowNames } from './files';
import { readTextIfExists } from '../notebooks/files';
import { getLogger } from '../util/logger';

/** A dataflow item as listed in a workspace. */
export type DataflowInfo = PartsItemInfo;

/** The dataflows' compare cache (see `partsCache`). */
export const DATAFLOW_CACHE = partsCache(DATAFLOW_PARTS, 4);

/** Dataflows as a parts-as-files kind. */
export const DATAFLOW_KIND: PartsKind = {
  spec: DATAFLOW_PARTS,
  cache: DATAFLOW_CACHE,
  newPropertiesFile: NEW_DATAFLOW_PROPERTIES_FILE,
  contentFilesLabel: 'queryMetadata.json, mashup.pq and .mdf files',
  noDefinitionReason: noDataflowDefinitionReason,
  uploadProblem: dataflowUploadProblem,
  // The names of the lakehouses and warehouses its mashup.pq refers to by ID (see `referenceNames.ts`).
  writeNames: async (files, lookup, workspaceId) => {
    const pq = await readTextIfExists(mashupOf(files));
    if (pq === undefined) {
      return;
    }
    const { unnamed } = await writeDataflowNames(files, pq, lookup, workspaceId);
    if (unnamed.length) {
      getLogger().warn(`Dataflow "${files.name}": ${files.name}.yaml doesn't name ${unnamed.join(', ')}: not in the items cache (no access, deleted, or created since it was listed)`);
    }
  },
};

/**
 * Downloads a dataflow into `src/Dataflows/<Name>/` (see `downloadPartsItem`). Returns the
 * files, or `undefined` if the user chose not to replace a local copy. A dataflow without
 * CI/CD support throws an `ActionNeededError` saying so.
 */
export function downloadDataflow(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  dataflow: DataflowInfo,
  confirmReplace: (files: DataflowFiles) => Promise<boolean>,
  options: PartsDownloadOptions = {},
): Promise<DataflowFiles | undefined> {
  return downloadPartsItem(DATAFLOW_KIND, client, root, workspaceId, dataflow, confirmReplace, options);
}

/** Downloads dataflows, `options.concurrency` at a time (see `downloadPartsItems`); those without CI/CD support are skipped, saying why. */
export function downloadDataflows(
  client: FabricClient,
  root: vscode.Uri,
  workspaceId: string,
  dataflows: readonly DataflowInfo[],
  replaceExisting: boolean,
  options: BulkOptions & PartsDownloadOptions = {},
): Promise<BulkResult> {
  return downloadPartsItems(DATAFLOW_KIND, client, root, workspaceId, dataflows, replaceExisting, options);
}

/** Reads each dataflow to upload and finds the one it replaces in the workspace (see `planPartsUploads`). */
export function planDataflowUploads(client: FabricClient, workspaceId: string, dataflows: readonly DataflowFiles[]): Promise<PartsUploadPlan> {
  return planPartsUploads(DATAFLOW_KIND, client, workspaceId, dataflows);
}

/** Uploads a planned dataflow (see `uploadPartsItem`). */
export function uploadDataflow(client: FabricClient, workspaceId: string, upload: PlannedPartsUpload, options: PartsDownloadOptions = {}): Promise<PartsUploadResult> {
  return uploadPartsItem(DATAFLOW_KIND, client, workspaceId, upload, options);
}

/** Uploads planned dataflows, `options.concurrency` at a time; one failure doesn't stop the rest. */
export function uploadDataflows(
  client: FabricClient,
  workspaceId: string,
  uploads: readonly PlannedPartsUpload[],
  options: BulkOptions & PartsDownloadOptions = {},
): Promise<BulkResult & { ids: Map<string, string> }> {
  return uploadPartsItems(DATAFLOW_KIND, client, workspaceId, uploads, options);
}
