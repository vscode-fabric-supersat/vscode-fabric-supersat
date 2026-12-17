/**
 * Dataflow references on upload, from the items cache: a `DataflowReferenceMapper` for the
 * target workspace (see `dataflows/references.ts`), and the upload transform that applies it to
 * each dataflow's `mashup.pq`.
 */
import { MASHUP_PART } from '../dataflows/definition';
import { DataflowReferenceMapper, type DataflowReferenceSettings } from '../dataflows/references';
import type { ItemsCache } from '../items/itemsCache';
import type { ItemFile } from '../items/parts/definition';
import type { UploadTransform } from '../items/parts/transfer';
import { getLogger } from '../util/logger';
import { notify } from '../util/notify';
import { type ResolvedWorkspace, workspaceLabel } from '../workspace/service';
import { targetListing } from './notebooks';

/**
 * Points dataflows' references at the workspace's items on upload, as the `dataflows.upload.*`
 * settings say, from the items cache; `undefined` when every kind is kept.
 */
export function dataflowReferenceMapper(
  cache: ItemsCache,
  workspace: ResolvedWorkspace,
  settings: DataflowReferenceSettings,
  refreshed?: Promise<boolean>,
): DataflowReferenceMapper | undefined {
  if (!Object.values(settings.upload).includes('replace')) {
    return undefined;
  }
  const { list, refresh } = targetListing(cache, workspace, refreshed);
  return new DataflowReferenceMapper(list, workspace.id, settings, {
    // Each ID's name from the items cache, in the workspace it's navigated to, so the target's item of that name can be found.
    names: async (references) => {
      const names = new Map<string, string>();
      for (const r of references) {
        if (!names.has(r.id.toLowerCase())) {
          const found = await cache.findById(r.id, { type: r.type, ...(r.workspaceId ? { workspaceId: r.workspaceId } : {}) });
          if (found) {
            names.set(r.id.toLowerCase(), found.item.displayName);
          }
        }
      }
      return names;
    },
    onRefresh: refresh,
  });
}

/** The content a dataflow's upload sends: its `mashup.pq` with its references pointed by `mapper` (see `retarget`), logged. */
export function dataflowUploadTransform(mapper: DataflowReferenceMapper, preview = false): UploadTransform {
  return async (name, files) => {
    const log = getLogger();
    return Promise.all(
      files.map(async (file): Promise<ItemFile> => {
        if (file.path !== MASHUP_PART) {
          return file;
        }
        const pq = new TextDecoder().decode(file.bytes);
        const result = preview ? await mapper.preview(pq) : await mapper.retarget(pq);
        if (!preview) {
          result.replaced.forEach((line) => log.info(`Dataflow "${name}": ${line}`));
          result.kept.forEach((line) => log.warn(`Dataflow "${name}": ${line}`));
        }
        return result.pq === pq ? file : { path: file.path, bytes: new TextEncoder().encode(result.pq) };
      }),
    );
  };
}

/** Warns when uploaded dataflows still point at lakehouses or warehouses outside the workspace. */
export function reportKeptDataflowReferences(mapper: DataflowReferenceMapper | undefined, workspace: ResolvedWorkspace): void {
  const count = mapper?.kept.length ?? 0;
  if (!count) {
    return;
  }
  notify(
    'warning',
    `${count} lakehouse or warehouse reference${count === 1 ? '' : 's'} in dataflows couldn't be matched to an item in ` +
      `${workspaceLabel(workspace)} and ${count === 1 ? 'was' : 'were'} uploaded unchanged.`,
    ['Show Log'],
    () => getLogger().show(),
  );
}
