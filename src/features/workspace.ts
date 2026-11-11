import * as vscode from 'vscode';
import { Commands, ID_PREFIX } from '../constants';
import { reportError } from '../util/errors';
import { ActionNeededError } from '../util/errorFix';
import { getAuthSettings } from '../auth/settings';
import type { ItemsCache } from '../items/itemsCache';
import { getLogger } from '../util/logger';
import { type SavedWorkspace, type SettingsFileEdit, SETTINGS_FILE_NAME, type WorkspaceService, workspacePortalUrl, workspacesNamed } from '../workspace/service';
import type { Feature } from './feature';
import { registerCommand } from '../util/commands';
import { notify } from '../util/notify';

/**
 * VS Code's own command that opens a URL in its integrated browser. It exists only in desktop
 * VS Code builds that have the integrated browser (not on the web), so check before calling it.
 */
export const INTEGRATED_BROWSER_OPEN = 'workbench.action.browser.open';

/** Context key that shows "Open Workspace in Integrated Browser" in the Command Palette. */
export const INTEGRATED_BROWSER_CONTEXT = `${ID_PREFIX}.integratedBrowserAvailable`;

export async function integratedBrowserAvailable(): Promise<boolean> {
  return (await vscode.commands.getCommands(true)).includes(INTEGRATED_BROWSER_OPEN);
}

/** The selected workspace's Fabric portal URL, asking for a workspace if none is saved. */
async function selectedWorkspaceUrl(workspace: WorkspaceService): Promise<string | undefined> {
  const resolved = await workspace.resolve();
  return resolved && workspacePortalUrl(resolved.id, getAuthSettings().tenant);
}

/**
 * Checks a workspace name the user wrote in `settings.yaml` (`WorkspaceService.onDidEditFile`),
 * so a mistake shows when it's made rather than at the next command: found in the items cache
 * (refreshed silently if it isn't there, unless listed less than a minute ago), its ID is noted
 * at once, so the status bar and commands use it without asking Fabric; otherwise a warning says
 * why (not found, several workspaces have it, or the cache is empty, e.g. not signed in). A file
 * that can't be read is a warning too: no workspace is selected until it's fixed.
 */
export async function checkEditedWorkspace(
  edit: SettingsFileEdit,
  workspace: Pick<WorkspaceService, 'noteFound' | 'localFile'>,
  items: Pick<ItemsCache, 'workspaces' | 'refreshInBackground'>,
  show: typeof notify = notify,
): Promise<void> {
  const open = workspace.localFile;
  const openButton = open ? [`Open ${SETTINGS_FILE_NAME}`] : [];
  const onChoice = async (choice: string) => {
    if (choice === 'Select Workspace') {
      await vscode.commands.executeCommand(Commands.selectWorkspace);
    } else if (open) {
      await vscode.window.showTextDocument(open);
    }
  };
  if (edit.error !== undefined) {
    show('warning', `${SETTINGS_FILE_NAME} can't be read, so no Fabric workspace is selected until it's fixed: ${edit.error}`, openButton, onChoice);
    return;
  }
  const name = edit.name;
  if (!name) {
    return;
  }
  const named = async () =>
    workspacesNamed(
      (await items.workspaces()).map((w) => ({ id: w.workspace.id, displayName: w.workspace.displayName, type: w.workspace.type })),
      name,
    );
  let matches = await named();
  if (!matches.length) {
    await items.refreshInBackground(`checking "${name}" in ${SETTINGS_FILE_NAME}`);
    matches = await named();
  }
  if (matches.length === 1) {
    workspace.noteFound(name, { id: matches[0].id, name: matches[0].displayName });
    getLogger().info(`Fabric workspace "${matches[0].displayName}" is ${matches[0].id} (from the items cache)`);
    return;
  }
  if (matches.length > 1) {
    show(
      'warning',
      `${matches.length} of your Fabric workspaces are named "${name}" (from ${SETTINGS_FILE_NAME}): the next command asks which one, for this session. Renaming them in Fabric avoids this.`,
      ['Select Workspace'],
      onChoice,
    );
    return;
  }
  const cached = await items.workspaces();
  show(
    'warning',
    cached.length
      ? `No Fabric workspace you can access is named "${name}" (from ${SETTINGS_FILE_NAME}, looked up in the items cache). Check the name, or pick one with Select Workspace.`
      : `Fabric workspace "${name}" (from ${SETTINGS_FILE_NAME}) couldn't be checked: the items cache is empty (signed in to Fabric?). Commands look it up when they need it.`,
    ['Select Workspace', ...openButton],
    onChoice,
  );
}

/**
 * "Select Workspace", "Open Workspace in Browser" and "Open Workspace in Integrated Browser"
 * commands, and a status bar item showing the selected Fabric workspace (its tooltip links to
 * the open commands; the integrated browser one only where VS Code has it).
 */
export const workspace: Feature = {
  name: 'workspace',
  activate(context, { workspace, items }) {
    const item = vscode.window.createStatusBarItem('fabric-supersat.workspace', vscode.StatusBarAlignment.Left);
    item.name = 'Fabric Workspace';
    item.command = Commands.selectWorkspace;
    let hasIntegratedBrowser = false;
    const render = (ws: SavedWorkspace | undefined) => {
      // Other workspaces may share its name: then the one picked this session shows the start of its ID.
      const label = ws && (workspace.selectedLabel ?? ws.name);
      item.text = `$(folder-library) ${label ?? 'Select Fabric Workspace'}`;
      if (!ws) {
        item.tooltip = 'Select a Fabric workspace';
        return;
      }
      const tooltip = new vscode.MarkdownString(undefined, true);
      tooltip.isTrusted = {
        enabledCommands: [Commands.openWorkspaceInBrowser, Commands.openWorkspaceInIntegratedBrowser],
      };
      tooltip.appendText(`Selected Fabric workspace: ${label}`);
      tooltip.appendMarkdown(`\n\n[$(link-external) Open in Browser](command:${Commands.openWorkspaceInBrowser})`);
      if (hasIntegratedBrowser) {
        tooltip.appendMarkdown(
          ` | [$(globe) Open in Integrated Browser](command:${Commands.openWorkspaceInIntegratedBrowser})`,
        );
      }
      item.tooltip = tooltip;
    };
    render(workspace.selected);
    item.show();

    const updateIntegratedBrowser = async () => {
      hasIntegratedBrowser = await integratedBrowserAvailable();
      await vscode.commands.executeCommand('setContext', INTEGRATED_BROWSER_CONTEXT, hasIntegratedBrowser);
      render(workspace.selected);
    };
    void updateIntegratedBrowser();

    context.subscriptions.push(
      item,
      workspace.onDidChange(render),
      workspace.onDidEditFile((edit) => void checkEditedWorkspace(edit, workspace, items).catch((err: unknown) => getLogger().warn('Checking the workspace in settings.yaml failed', err))),
      workspace.onDidResolve(() => render(workspace.selected)),
      registerCommand(Commands.selectWorkspace, 'Select Workspace', async () => {
        try {
          const selected = await workspace.select();
          if (selected?.nameShared) {
            notify('warning',
              `Fabric workspace set to "${selected.name}" (ID ${selected.id}). Other workspaces have the same name, ` +
                'so this ID is used until VS Code restarts; then you will be asked to pick again. ' +
                'Renaming the workspaces in Fabric avoids this.',
            );
          } else if (selected) {
            notify('info', `Fabric workspace set to "${selected.name}".`);
          }
          return selected;
        } catch (err) {
          await reportError('Select Workspace', err);
          return undefined;
        }
      }),
      registerCommand(Commands.openWorkspaceInBrowser, 'Open Workspace in Browser', async () => {
        try {
          const url = await selectedWorkspaceUrl(workspace);
          if (url) {
            await vscode.env.openExternal(vscode.Uri.parse(url));
          }
        } catch (err) {
          await reportError('Open Workspace in Browser', err);
        }
      }),
      registerCommand(Commands.openWorkspaceInIntegratedBrowser, 'Open Workspace in Integrated Browser', async () => {
        try {
          // Checked again here: it can still be run from a keybinding or another extension.
          if (!(await integratedBrowserAvailable())) {
            void updateIntegratedBrowser();
            throw new ActionNeededError(
              'This VS Code has no integrated browser (it needs a recent desktop VS Code). ' +
                'Use Open Workspace in Browser instead.',
            );
          }
          const url = await selectedWorkspaceUrl(workspace);
          if (url) {
            await vscode.commands.executeCommand(INTEGRATED_BROWSER_OPEN, url);
          }
        } catch (err) {
          await reportError('Open Workspace in Integrated Browser', err);
        }
      }),
    );
  },
};
