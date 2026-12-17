/** Deleting items of any kind from a workspace (in Fabric), with their history and sync state. */
import type * as vscode from 'vscode';
import { FabricApiError, type FabricClient } from '../fabric/client';
import { recordHistory } from '../util/diagnostics';
import { ActionNeededError } from '../util/errorFix';
import { getLogger } from '../util/logger';
import { forgetItemSync } from '../workspace/state';
import { type BulkOptions, type BulkResult, runBulk } from './bulk';
import { ITEM_KINDS, type ItemKind } from './kinds';

export interface DeleteItemsOptions extends BulkOptions {
  /** The project folder: given with `workspaceName`, each deleted item is forgotten in the sync state. */
  root?: vscode.Uri;
  /** The workspace's name: given, each deletion is recorded in the history. */
  workspaceName?: string;
  /** Runs after each item is deleted (e.g. removing it from the notebook cache); a failure is only logged. */
  afterDelete?: (name: string) => Promise<void>;
}

/**
 * Deletes items of one kind from the workspace, `options.concurrency` at a time; one failure
 * doesn't stop the rest. Local files aren't touched. With `workspaceName`, each deletion is
 * recorded in the history, and (with `root`) the item is forgotten in the workspace's sync
 * state, so "Upload Changed" uploads it again.
 */
export function deleteItems(
  client: FabricClient,
  workspaceId: string,
  kind: ItemKind,
  items: readonly { id: string; displayName: string }[],
  options: DeleteItemsOptions = {},
): Promise<BulkResult> {
  const { root, workspaceName, afterDelete } = options;
  return runBulk(items, (i) => i.displayName, options, async (item) => {
    try {
      await client.deleteItem(workspaceId, kind, item.id);
    } catch (caught) {
      const err = DELETE_REFUSALS[kind]?.(caught) ?? caught;
      if (workspaceName) {
        recordHistory({ action: 'delete', kind, item: item.displayName, workspace: workspaceName, result: 'failed', error: message(err) });
      }
      throw err;
    }
    if (workspaceName) {
      recordHistory({ action: 'delete', kind, item: item.displayName, workspace: workspaceName, result: 'deleted' });
      if (root) {
        await afterDelete?.(item.displayName).catch((err) =>
          getLogger().warn(`Deleted ${ITEM_KINDS[kind].label} "${item.displayName}", but couldn't finish tidying up after it`, err),
        );
        try {
          await forgetItemSync(root, workspaceName, kind, item.displayName);
        } catch (err) {
          // It is deleted; only "Upload Changed" may skip it as unchanged.
          getLogger().warn(`Deleted ${ITEM_KINDS[kind].label} "${item.displayName}", but couldn't update the sync state`, err);
        }
      }
    }
    return { kind: 'done' };
  });
}

/**
 * Fabric won't delete an environment that is in use (a notebook's environment, or the
 * workspace's default). It answers 400 with "An unexpected error occurred while processing
 * the request" (seen 2026-12-02), which doesn't say so; 409 (Conflict) is taken the same way.
 * Such a refusal is explained, and is a warning (the user sees to it), so it isn't reported as
 * an unexpected failure. Anything else is returned unchanged.
 */
/** Starts the explanation of a refusal (`explainEnvironmentRefusal`): a reason with it is that Fabric took it to be in use. */
export const ENVIRONMENT_IN_USE = "Fabric doesn't delete an environment that is in use";

export function explainEnvironmentRefusal(err: unknown): unknown {
  if (!(err instanceof FabricApiError) || (err.status !== 400 && err.status !== 409)) {
    return err;
  }
  const said = err.message.trim().replace(/[.\s]*$/, '');
  return new ActionNeededError(
    `Fabric refused (${said}, ${err.errorCode ?? 'no error code'}). ${ENVIRONMENT_IN_USE}: ` +
      'attach the notebooks that use it to another environment (or none), and change the workspace\'s default environment if it is this one, then delete it again.',
  );
}

/**
 * Per kind, how to explain Fabric refusing to delete one of its items (e.g. an environment in
 * use), or the error unchanged. Kinds without an entry report Fabric's error as it is.
 */
const DELETE_REFUSALS: Partial<Record<ItemKind, (err: unknown) => unknown>> = {
  environment: explainEnvironmentRefusal,
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
