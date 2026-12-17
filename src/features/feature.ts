import type * as vscode from 'vscode';
import type { FabricAuth } from '../auth/service';
import type { FabricClient } from '../fabric/client';
import type { ItemsCache } from '../items/itemsCache';
import type { ItemSettings } from '../items/itemSettings';
import type { WorkspaceService } from '../workspace/service';

/** Shared services created once at activation and handed to every feature. */
export interface Services {
  /** Fabric tokens, using the sign-in method chosen with "Configure Sign-In". */
  readonly auth: FabricAuth;
  /** Fabric REST API client, signed in through `auth`. */
  readonly fabric: FabricClient;
  /**
   * The selected Fabric workspace (saved by name only). Features that work in a workspace
   * call `workspace.resolve()` for its ID, which is looked up in Fabric by name (once per
   * session), and asks the user to pick a workspace only if none is saved.
   */
  readonly workspace: WorkspaceService;
  /**
   * The project's committed `src/fabric-supersat.yaml`: `itemSettings.readNotebooks()` gives the
   * notebook reference settings in effect (the file's values over the VS Code settings),
   * `itemSettings.readDataflows()` the dataflow ones, and
   * `itemSettings.readPythonVersion()` the Python version for new Python notebooks.
   * Commands that write or upload notebooks or dataflows call `itemSettings.createFile()` first.
   */
  readonly itemSettings: ItemSettings;
  /**
   * Every workspace's items and folders, as last listed from Fabric (see `items/itemsCache.ts`):
   * for pickers and for naming the IDs in notebook headers. `items.workspaces()` gives it,
   * refreshed silently on the session's first use.
   */
  readonly items: ItemsCache;
}

/**
 * A self-contained unit of functionality. Add new features by implementing this
 * interface and listing the feature in `features/index.ts`.
 *
 * Code here runs in both the Node.js (desktop) and web-worker (browser) extension
 * hosts, so stick to the `vscode` API and web-compatible code. Use
 * `vscode.workspace.fs` instead of Node's `fs`, and `fetch` instead of `http`.
 * Desktop-only code goes in `src/node/` and is wired in by `src/node/extension.ts`.
 */
export interface Feature {
  readonly name: string;
  activate(context: vscode.ExtensionContext, services: Services): void | Promise<void>;
}
