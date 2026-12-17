/**
 * Environment commands: "Download Environment" and "Download All Environments" write each
 * environment's definition into `src/Environments/<Name>/` (shared with dataflows, as are
 * the upload commands, see `partsItems.ts`); "Upload Environment" and
 * "Upload All Environments" send it back (to Fabric's saved state); "Publish Environment"
 * publishes the saved state, and watches it (see `src/environments/`).
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import type { EnvironmentFiles } from '../environments/files';
import { publishEnvironment } from '../environments/publish';
import {
  ENVIRONMENT_KIND,
  type EnvironmentInfo,
} from '../environments/transfer';
import type { FabricClient } from '../fabric/client';
import { registerCommand, runAsCommand } from '../util/commands';
import { recordHistory } from '../util/diagnostics';
import { reportError } from '../util/errors';
import type { AutosaveOptions } from '../util/autosave';
import { projectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { type ResolvedWorkspace, workspaceLabel } from '../workspace/service';
import type { Feature } from './feature';
import { ITEM_KINDS } from '../items/kinds';
import { pickPartsItem, registerPartsDownloads, registerPartsUploads, savePartsItemFiles, watchPropertiesFileSaves } from './partsItems';

/** Tidies environments' `<Name>.yaml` files once saved (see `watchPropertiesFileSaves`). */
export function watchEnvironmentFileSaves(root: () => vscode.Uri | undefined, options: AutosaveOptions = {}): vscode.Disposable {
  return watchPropertiesFileSaves(ENVIRONMENT_KIND, root, options);
}

export const environments: Feature = {
  name: 'environments',
  activate(context, { fabric, workspace: selected, items: itemsCache }) {
    context.subscriptions.push(
      watchEnvironmentFileSaves(projectRoot),
      ...registerPartsDownloads(ENVIRONMENT_KIND, fabric, selected, itemsCache),

      ...registerPartsUploads(ENVIRONMENT_KIND, fabric, selected, itemsCache, {
        replaces: 'settings and libraries',
        note: SAVED_NOT_PUBLISHED,
        afterUpload: (workspace, uploaded, message) => offerToPublish(fabric, workspace, uploaded, message),
      }),

      registerCommand(Commands.publishEnvironment, 'Publish Environment', async () => {
        try {
          const workspace = await selected.resolve();
          if (!workspace) {
            return undefined;
          }
          const items = await withProgress('Loading environments…', () => fabric.listEnvironments(workspace.id));
          const picked = await pickEnvironment(items, workspaceLabel(workspace), 'Publish');
          if (!picked) {
            return undefined;
          }
          const choice = await ask('warning',
            `Publish environment "${picked.displayName}" in ${workspaceLabel(workspace)}?`,
            {
              modal: true,
              detail:
                'Its saved changes take effect for every notebook that uses it, for everyone using the workspace. ' +
                'Publishing can take many minutes; you can stop watching it, and it goes on in Fabric.',
            },
            'Publish',
          );
          if (choice !== 'Publish') {
            return undefined;
          }
          return await publishAndReport(fabric, workspace, [{ id: picked.id, name: picked.displayName }]);
        } catch (err) {
          await reportError('Publish Environment', err);
          return undefined;
        }
      }),
    );
  },
};

const SAVED_NOT_PUBLISHED =
  'Uploading saves the changes in Fabric, as editing an environment there does: they take effect for notebooks once the environment is published (offered after uploading).';

/** Saves open files with unsaved changes in these environments' folders, so what's uploaded is what's on screen. */
export function saveEnvironmentFiles(environments: readonly EnvironmentFiles[]): Promise<void> {
  return savePartsItemFiles(environments);
}

/** After an upload: says so, and offers to publish what was uploaded. */
export function offerToPublish(fabric: FabricClient, workspace: ResolvedWorkspace, uploaded: readonly { id: string; name: string }[], message: string): void {
  if (!uploaded.length) {
    notify('info', `${message} Publish it in Fabric for notebooks to use the changes.`);
    return;
  }
  const publish = uploaded.length === 1 ? 'Publish' : `Publish ${uploaded.length}`;
  // Its command has finished by the time the button is clicked: the publish logs as a command of its own.
  notify('info', `${message} The changes are saved in Fabric, not yet published.`, [publish], () =>
    runAsCommand('Publish Environment', async () => {
      try {
        await publishAndReport(fabric, workspace, uploaded);
      } catch (err) {
        await reportError('Publish Environment', err);
      }
    }),
  );
}

/**
 * Publishes environments (at once) and watches them in a progress notification, which can be
 * cancelled to stop watching (the publishes go on in Fabric). Reports how each ended.
 */
async function publishAndReport(fabric: FabricClient, workspace: ResolvedWorkspace, environments: readonly { id: string; name: string }[]) {
  const log = getLogger();
  const outcomes = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Fabric: Publishing in ${workspaceLabel(workspace)}`, cancellable: true },
    (progress, token) =>
      Promise.all(
        environments.map(async ({ id, name }) => {
          try {
            return {
              name,
              outcome: await publishEnvironment(fabric, workspace.id, id, name, {
                isCancelled: () => token.isCancellationRequested,
                onState: (details) => {
                  log.debug(`Publishing environment "${name}": ${details.state ?? 'unknown'} ${JSON.stringify(details.components)}`);
                  progress.report({ message: `"${name}": ${details.state ?? '…'}` });
                },
              }),
            };
          } catch (err) {
            return { name, error: err };
          }
        }),
      ),
  );
  const lines: string[] = [];
  let problem = false;
  for (const result of outcomes) {
    const history = { action: 'publish', kind: 'environment', item: result.name, workspace: workspace.name } as const;
    if ('error' in result) {
      problem = true;
      const message = result.error instanceof Error ? result.error.message : String(result.error);
      log.warn(`Environment "${result.name}" wasn't published: ${message}`);
      recordHistory({ ...history, result: 'failed', error: message });
      lines.push(`"${result.name}" wasn't published: ${message}`);
      continue;
    }
    const { state, stoppedWatching } = result.outcome;
    recordHistory(
      stoppedWatching
        ? { ...history, result: 'publishing' }
        : state === 'Success'
          ? { ...history, result: 'published' }
          : { ...history, result: 'failed', error: `Fabric's publish state: ${state ?? 'unknown'}` },
    );
    log.info(`Publishing environment "${result.name}" in ${workspaceLabel(workspace)}: ${state ?? 'started'}${stoppedWatching ? ` (stopped watching: ${stoppedWatching})` : ''}`);
    if (stoppedWatching) {
      lines.push(`"${result.name}" is still publishing in Fabric${state ? ` (${state})` : ''}; check it there.`);
    } else if (state === 'Success') {
      lines.push(`"${result.name}" is published.`);
    } else {
      problem = true;
      lines.push(
        state === 'Failed'
          ? `Publishing "${result.name}" failed in Fabric. Fabric's API doesn't say why: open the environment in Fabric to see.`
          : `Publishing "${result.name}" ended as ${state ?? 'unknown'}.`,
      );
    }
  }
  if (problem) {
    notify('warning', lines.join(' '), ['Show Log'], () => log.show());
  } else {
    notify('info', lines.join(' '));
  }
  return outcomes;
}

function pickEnvironment(items: EnvironmentInfo[], workspaceName: string, verb = 'Download'): Promise<EnvironmentInfo | undefined> {
  return pickPartsItem(ITEM_KINDS.environment, items, workspaceName, verb);
}

