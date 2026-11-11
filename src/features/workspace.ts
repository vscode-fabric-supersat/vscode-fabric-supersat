import * as vscode from 'vscode';
import { Commands, ID_PREFIX } from '../constants';
import { reportError } from '../util/errors';
import { ActionNeededError } from '../util/errorFix';
import { getAuthSettings } from '../auth/settings';
import { type SavedWorkspace, type WorkspaceService, workspacePortalUrl } from '../workspace/service';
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
 * "Select Workspace", "Open Workspace in Browser" and "Open Workspace in Integrated Browser"
 * commands, and a status bar item showing the selected Fabric workspace (its tooltip links to
 * the open commands; the integrated browser one only where VS Code has it).
 */
export const workspace: Feature = {
  name: 'workspace',
  activate(context, { workspace }) {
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
