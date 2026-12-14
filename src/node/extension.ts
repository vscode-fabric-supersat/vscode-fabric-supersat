// Desktop entry point (package.json "main"). May use Node.js APIs.
import { appendFile } from 'fs/promises';
import * as vscode from 'vscode';
import { createExtension } from '../extension';
import { getAuthSettings } from '../auth/settings';
import { AzureCliTokenProvider } from './azureCli';
import { BACKSTOP_PLATFORMS, watchFolderTree } from './folderTreeWatcher';

export const { activate, deactivate } = createExtension({
  name: 'desktop',
  appendFile: (file, bytes) => appendFile(file.fsPath, bytes),
  // Linux and macOS: VS Code's watcher there misses new folders (issues #17, #15).
  watchFolderTree: BACKSTOP_PLATFORMS.includes(process.platform) ? watchFolderTree : undefined,
  platformTokenProviders: () => [
    new AzureCliTokenProvider({
      getTenant: () => getAuthSettings().tenant,
      preferDeviceCode: cannotOpenLocalBrowser(),
    }),
  ],
});

/**
 * Whether `az login`'s browser sign-in would fail here: its redirect goes to localhost
 * on the machine running this extension host, which the user's browser can't reach in a
 * remote window (SSH, WSL, containers, tunnels), in browser-based VS Code (Codespaces,
 * Coder, `code serve-web`), or on Linux without a display.
 */
function cannotOpenLocalBrowser(): boolean {
  const headlessLinux =
    process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  return vscode.env.remoteName !== undefined || vscode.env.uiKind === vscode.UIKind.Web || headlessLinux;
}
