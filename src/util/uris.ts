// Paths of URIs compared as VS Code means them. Shared code: desktop and web.
import * as vscode from 'vscode';

/**
 * `uri.path`, with a Windows drive letter in lower case (`/D:/a` → `/d:/a`). VS Code gives one
 * drive in either case: on Windows the project folder opened from the command line has `D:`, and
 * the documents saved and file changes seen in it have `d:` (`Uri.toString()` already writes it in
 * lower case, `Uri.path` keeps it as given).
 */
function comparablePath(uri: vscode.Uri): string {
  return uri.scheme === 'file' ? uri.path.replace(/^\/([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}:`) : uri.path;
}

/**
 * `uri`'s path below `folder`, without a leading `/` (`''` for `folder` itself), or `undefined` if
 * it isn't in it (another scheme or authority, or outside). Compare paths with this, never with
 * `uri.path.startsWith(folder.path)`, which misses files on Windows (see `comparablePath`).
 */
export function pathBelow(folder: vscode.Uri, uri: vscode.Uri): string | undefined {
  if (uri.scheme !== folder.scheme || uri.authority !== folder.authority) {
    return undefined;
  }
  const base = comparablePath(folder).replace(/\/$/, '');
  const path = comparablePath(uri);
  if (path === base) {
    return '';
  }
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : undefined;
}

/** Whether `uri` is inside `folder` (below it, not the folder itself): `pathBelow`, for filtering open documents and tabs. */
export function isInFolder(folder: vscode.Uri, uri: vscode.Uri | undefined): boolean {
  return !!uri && !!pathBelow(folder, uri);
}
