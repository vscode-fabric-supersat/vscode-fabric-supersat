/** Editor tabs: which file a tab shows, and opening one file in place of another. */

import * as vscode from 'vscode';

/** The file a tab shows, for text and notebook editors. */
export function tabUri(tab: vscode.Tab): vscode.Uri | undefined {
  const input = tab.input;
  return input instanceof vscode.TabInputText || input instanceof vscode.TabInputNotebook || input instanceof vscode.TabInputCustom ? input.uri : undefined;
}

/**
 * Opens `other` where `current` is open (its tab in the active group, else the active
 * column), then closes `current`'s tab unless it has unsaved changes. Returns whether
 * `current` was left open because of them.
 */
export async function openInPlaceOf(current: vscode.Uri, other: vscode.Uri): Promise<boolean> {
  const key = current.toString();
  const find = (group: vscode.TabGroup | undefined) => group?.tabs.find((t) => tabUri(t)?.toString() === key);
  const tab = find(vscode.window.tabGroups.activeTabGroup);
  const viewColumn = tab?.group.viewColumn ?? vscode.ViewColumn.Active;
  await vscode.commands.executeCommand('vscode.open', other, { viewColumn, preview: false });
  const dirty = !!(
    vscode.workspace.notebookDocuments.find((d) => d.uri.toString() === key)?.isDirty ??
    vscode.workspace.textDocuments.find((d) => d.uri.toString() === key)?.isDirty
  );
  // Found again: opening `other` replaces the group's Tab objects, and VS Code 1.100 refuses to
  // close a stale one ("Invalid tab not found").
  const open = tab && find(vscode.window.tabGroups.all.find((g) => g.viewColumn === viewColumn));
  if (!dirty && open) {
    await vscode.window.tabGroups.close(open, true);
  }
  return dirty;
}
