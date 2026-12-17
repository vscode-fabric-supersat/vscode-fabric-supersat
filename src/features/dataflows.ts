/**
 * Dataflow Gen2 commands, all shared with environments: "Download Dataflow", "Download All
 * Dataflows", "Upload Dataflow" and "Upload All Dataflows" (an upload takes effect at once;
 * see `partsItems.ts`), "Compare Dataflow with Workspace", "Compare All Dataflows with
 * Workspace", "Create New Dataflow", "Delete Dataflow" and "Delete All Dataflows in Workspace"
 * (see `partsTools.ts`).
 */
import { NEW_DATAFLOW_PARTS } from '../dataflows/definition';
import { DATAFLOW_KIND } from '../dataflows/transfer';
import { projectRoot } from '../util/localState';
import type { Feature } from './feature';
import { registerPartsDownloads, registerPartsUploads, watchPropertiesFileSaves } from './partsItems';
import { type PartsToolsOptions, registerPartsTools } from './partsTools';
import { refreshInformation, type RefreshOptions } from './workspaceTools';
import { dataflowReferenceMapper, dataflowUploadTransform, reportKeptDataflowReferences } from './dataflowReferences';
import type { ItemsCache } from '../items/itemsCache';
import type { ItemSettings } from '../items/itemSettings';
import type { ResolvedWorkspace } from '../workspace/service';
import type { PreparedUpload } from './partsItems';
import { resolveDataflowNameMismatches } from './dataflowNames';

/** What dataflows add to the shared compare, create and delete commands. */
export const DATAFLOW_TOOLS: PartsToolsOptions = {
  newFiles: () => [...NEW_DATAFLOW_PARTS],
  deletedWith: 'queries and query settings',
};

export const dataflows: Feature = {
  name: 'dataflows',
  activate(context, { auth, fabric, workspace, items, itemSettings }) {
    const refresh = (options: RefreshOptions) => refreshInformation(auth, fabric, workspace, items, itemSettings, options);
    context.subscriptions.push(
      watchPropertiesFileSaves(DATAFLOW_KIND, projectRoot),
      ...registerPartsDownloads(DATAFLOW_KIND, fabric, workspace, items, { beforeDownload: () => itemSettings.createFile() }),
      ...registerPartsUploads(DATAFLOW_KIND, fabric, workspace, items, {
        replaces: 'queries and query settings',
        prepareUpload: (target, refreshed) => prepareDataflowUpload(items, itemSettings, target, refreshed),
        checkNames: (dataflows, target) => resolveDataflowNameMismatches(dataflows, { cache: items, ownWorkspaceId: () => target.id }, 'upload'),
      }),
      ...registerPartsTools(DATAFLOW_KIND, fabric, workspace, refresh, {
        ...DATAFLOW_TOOLS,
        compareTransform: async (target, refreshed) => {
          const mapper = dataflowReferenceMapper(items, target, await itemSettings.readDataflows(), refreshed);
          return mapper && dataflowUploadTransform(mapper, true);
        },
      }),
    );
  },
};

/**
 * What dataflow uploads to `workspace` send: each `mashup.pq` with its lakehouses and warehouses
 * pointed at the workspace's items, as `src/fabric-supersat.yaml` (created first) and the
 * `dataflows.upload.*` settings say; then a warning for any left as they are.
 */
async function prepareDataflowUpload(items: ItemsCache, settings: ItemSettings, workspace: ResolvedWorkspace, refreshed?: Promise<boolean>): Promise<PreparedUpload | undefined> {
  await settings.createFile();
  const mapper = dataflowReferenceMapper(items, workspace, await settings.readDataflows(), refreshed);
  return mapper && { transform: dataflowUploadTransform(mapper), finish: () => reportKeptDataflowReferences(mapper, workspace) };
}
