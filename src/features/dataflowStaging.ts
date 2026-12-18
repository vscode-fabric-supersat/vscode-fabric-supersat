/**
 * "Delete Old Dataflow Staging Items" (issue #21): lists the selected workspace's old dataflow
 * staging sets (every set but the newest, or every set when it has no dataflows; see
 * `dataflows/staging.ts`), with what can be found out about each, and deletes the ones the user
 * picks, after a warning and the workspace's name typed. A kept set is listed but can't be
 * picked, and nothing starts ticked.
 *
 * What is shown about a set, labelled by where it comes from: its lakehouse's tables (Fabric
 * API, GA), and under a beta label the dataflows the Item Relations API links it to. The beta
 * answer is information only: it never decides what is listed, protected or deleted. The
 * lakehouse's files and the warehouse's contents aren't read (files need a OneLake token, which a
 * pasted token can't give; a warehouse's tables need SQL): the warning says so.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import {
  deletableItems,
  deleteConfirmationDetail,
  describeRelations,
  describeTables,
  hasDataflows,
  splitStagingSets,
  stagingSetParts,
  stagingSets,
  stagingSetTime,
  type StagingSet,
  type StagingSetInfo,
} from '../dataflows/staging';
import type { FabricClient } from '../fabric/client';
import type { ItemsCache } from '../items/itemsCache';
import { registerCommand } from '../util/commands';
import { noteOutcome, recordHistory } from '../util/diagnostics';
import { reportError } from '../util/errors';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { type ResolvedWorkspace, type WorkspaceService, workspaceLabel } from '../workspace/service';
import type { Feature } from './feature';
import { typeWorkspaceName } from './notebooks';

export const DELETE_OLD_STAGING_TITLE = 'Delete Old Dataflow Staging Items';

/**
 * The beta Item Relations API allows 50 calls a minute, and each set takes two: sets past this
 * many aren't asked (their line says so).
 */
const RELATIONS_MAX_SETS = 20;

/** What the command did: the items deleted, and those that failed (name and reason). */
export interface StagingDeleteResult {
  deleted: string[];
  failed: { name: string; error: string }[];
}

export const dataflowStaging: Feature = {
  name: 'dataflowStaging',
  activate(context, { fabric, workspace, items }) {
    context.subscriptions.push(
      registerCommand(Commands.deleteOldDataflowStagingItems, DELETE_OLD_STAGING_TITLE, () => deleteOldStagingItems(fabric, workspace, items)),
    );
  },
};

/** The command: returns what it deleted, or undefined if nothing was (none, cancelled or failed). */
export async function deleteOldStagingItems(fabric: FabricClient, selected: WorkspaceService, items?: ItemsCache): Promise<StagingDeleteResult | undefined> {
  try {
    const workspace = await selected.resolve();
    if (!workspace) {
      return undefined;
    }
    const label = workspaceLabel(workspace);
    // Listed afresh, not from the items cache: this decides what may be deleted.
    const listed = await withProgress(`Looking for dataflow staging items in ${label}…`, () => fabric.listItems(workspace.id));
    const sets = stagingSets(listed);
    if (!sets.length) {
      notify('info', `No dataflow staging items in ${label}.`);
      return undefined;
    }
    const { kept, deletable: old } = splitStagingSets(sets, { dataflows: hasDataflows(listed) });
    if (!old.length) {
      notify('info', `${label} has only its newest dataflow staging set (${kept.map(stagingSetTime).join(', ')}), which is kept while it has dataflows: nothing to delete.`);
      return undefined;
    }
    const infos = await withProgress(`Checking ${old.length} old dataflow staging set${old.length === 1 ? '' : 's'}…`, () =>
      Promise.all(old.map((set, i) => setInfo(fabric, workspace, set, i < RELATIONS_MAX_SETS))),
    );
    const picked = await pickSets(workspace, kept, infos);
    if (!picked?.length) {
      return undefined;
    }
    const count = `${picked.length} old staging set${picked.length === 1 ? '' : 's'}`;
    const button = `Delete ${count}`;
    const choice = await ask('warning', `Delete ${count} in ${label}?`, { modal: true, detail: deleteConfirmationDetail(picked, kept) }, button);
    if (choice !== button || !(await typeWorkspaceName(workspace, DELETE_OLD_STAGING_TITLE, `delete its ${count}`))) {
      return undefined;
    }
    const result = await withProgress(`Deleting ${count} from ${label}…`, () => deleteSets(fabric, workspace, picked.map((p) => p.set)));
    void items?.refreshWorkspace(workspace.id).catch((err) => getLogger().warn(`Couldn't refresh the items cache for ${label}`, err));
    report(workspace, result);
    return result;
  } catch (err) {
    await reportError(DELETE_OLD_STAGING_TITLE, err);
    return undefined;
  }
}

/** What can be found out about a set: its lakehouse's tables, and (if `askRelations`) its beta Item Relations. */
async function setInfo(fabric: FabricClient, workspace: ResolvedWorkspace, set: StagingSet, askRelations: boolean): Promise<StagingSetInfo> {
  const lakehouse = set.items.find((i) => i.type === 'Lakehouse');
  const tables = lakehouse
    ? await fabric.listLakehouseTables(workspace.id, lakehouse.id).then(
        (found) => ({ names: found.map((t) => String(t.name)) }),
        (err: unknown) => ({ error: errorText(err) }),
      )
    : undefined;
  const relations = askRelations ? await linkedDataflows(fabric, workspace, set) : { error: `asked for the first ${RELATIONS_MAX_SETS} sets only` };
  return { set, tables, relations };
}

/** The dataflows the beta Item Relations API says the set's lakehouse or warehouse depends on, or why it couldn't say. */
async function linkedDataflows(fabric: FabricClient, workspace: ResolvedWorkspace, set: StagingSet): Promise<StagingSetInfo['relations']> {
  try {
    const names = new Set<string>();
    for (const item of deletableItems(set)) {
      const answer = await fabric.listItemRelations(workspace.id, item.id, 'upstream');
      const byId = new Map((answer.items ?? []).map((i) => [i.id, i]));
      for (const r of answer.relations ?? []) {
        const on = byId.get(r.dependentOnItemId);
        if (r.itemId === item.id && on?.type === 'Dataflow') {
          names.add(on.displayName);
        }
      }
    }
    return { dataflows: [...names].sort() };
  } catch (err) {
    return { error: errorText(err) };
  }
}

interface SetItem extends vscode.QuickPickItem {
  info?: StagingSetInfo;
}

/** Lets the user tick sets to delete: none ticked; those kept are shown as separators, so they can't be picked. */
function pickSets(workspace: ResolvedWorkspace, kept: readonly StagingSet[], infos: readonly StagingSetInfo[]): Promise<StagingSetInfo[] | undefined> {
  const keptItems: SetItem[] = kept.map((set) => ({
    label: `Newest, kept: ${stagingSetTime(set)} (${stagingSetParts(set)})`,
    kind: vscode.QuickPickItemKind.Separator,
  }));
  const old: SetItem[] = infos.map((info) => ({
    label: `Staging set of ${stagingSetTime(info.set)}`,
    description: stagingSetParts(info.set),
    detail: `${describeTables(info)} ${describeRelations(info)}`,
    info,
  }));
  const picker = vscode.window.createQuickPick<SetItem>();
  picker.title = `Fabric: ${DELETE_OLD_STAGING_TITLE} (${workspaceLabel(workspace)})`;
  const sets = `${infos.length} ${kept.length ? 'old ' : ''}set${infos.length === 1 ? '' : 's'}`;
  picker.placeholder = `${sets}. Tick those to delete, then press Enter. ${kept.length ? 'The newest set is kept.' : 'None is kept: the workspace has no dataflows.'}`;
  picker.canSelectMany = true;
  picker.ignoreFocusOut = true;
  picker.items = [...keptItems, { label: kept.length ? 'Old sets' : 'Sets (no dataflows, so none is kept)', kind: vscode.QuickPickItemKind.Separator }, ...old];
  picker.selectedItems = [];
  return new Promise((resolve) => {
    let accepted = false;
    picker.onDidAccept(() => {
      accepted = true;
      resolve(picker.selectedItems.flatMap((i) => (i.info ? [i.info] : [])));
      picker.hide();
    });
    picker.onDidHide(() => {
      if (!accepted) {
        resolve(undefined);
      }
      picker.dispose();
    });
    picker.show();
  });
}

/** Deletes each set's lakehouse (its SQL analytics endpoint goes with it) and warehouse; one failure doesn't stop the rest. */
async function deleteSets(fabric: FabricClient, workspace: ResolvedWorkspace, sets: readonly StagingSet[]): Promise<StagingDeleteResult> {
  const result: StagingDeleteResult = { deleted: [], failed: [] };
  for (const item of sets.flatMap(deletableItems)) {
    const kind = item.type === 'Lakehouse' ? 'lakehouse' : 'warehouse';
    try {
      await fabric.deleteWorkspaceItem(workspace.id, item.id);
      recordHistory({ action: 'delete', kind, item: item.displayName, workspace: workspace.name, result: 'deleted' });
      result.deleted.push(item.displayName);
    } catch (err) {
      const error = errorText(err);
      recordHistory({ action: 'delete', kind, item: item.displayName, workspace: workspace.name, result: 'failed', error });
      getLogger().warn(`Couldn't delete "${item.displayName}"`, err);
      result.failed.push({ name: item.displayName, error });
    }
  }
  return result;
}

function report(workspace: ResolvedWorkspace, { deleted, failed }: StagingDeleteResult): void {
  const label = workspaceLabel(workspace);
  if (!failed.length) {
    notify('info', `Deleted ${deleted.length} dataflow staging item${deleted.length === 1 ? '' : 's'} from ${label}: ${deleted.map((n) => `"${n}"`).join(', ')}.`);
    return;
  }
  noteOutcome(DELETE_OLD_STAGING_TITLE, 'failed');
  const done = deleted.length ? `Deleted ${deleted.map((n) => `"${n}"`).join(', ')}. ` : '';
  notify('warning', `${done}Couldn't delete ${failed.map((f) => `"${f.name}" (${f.error})`).join(', ')} in ${label}.`);
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).trim().replace(/[.\s]*$/, '');
}
