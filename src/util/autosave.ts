/**
 * Telling an autosave while the user is still typing from a save they meant, for save handlers
 * that do more than save (look names up and change a notebook's header, delete a file left
 * setting nothing, change the selected workspace). Used for every file people edit by hand: a
 * notebook's and an environment's `<Name>.yaml`, and `settings.yaml`.
 *
 * An autosave of the file in the active editor (VS Code's `files.autoSave` after a delay) is
 * one while typing: the handler does nothing for it, and logs nothing. The file counts as
 * finished, and the handler acts as for a save, once the user:
 *
 * - stops typing in it for `SETTLE_MS` (VS Code doesn't tell extensions when focus moves from
 *   an editor to the Explorer, a terminal or a panel, so a pause is the only sign of that),
 * - switches to another editor tab or closes it, or VS Code's window loses focus, or
 * - saves it otherwise (Ctrl+S, autosave on focus change, or an autosave once they've left it):
 *   that save is handled at once, and the wait ends (`done`).
 *
 * A file with unsaved changes when it would count as finished waits for its save instead.
 */
import * as vscode from 'vscode';

/** How long after the last change to a file autosaved while being edited it counts as finished. */
export const SETTLE_MS = 3000;

/** Whether a save is an autosave of the file being edited: VS Code's `files.autoSave` after a delay, in the active editor. */
export function isAutosaveWhileEditing(event: vscode.TextDocumentWillSaveEvent): boolean {
  return (
    event.reason === vscode.TextDocumentSaveReason.AfterDelay && vscode.window.activeTextEditor?.document.uri.toString() === event.document.uri.toString()
  );
}

/**
 * Calls `listener` with a text editor's file when the user leaves it: another editor becomes
 * active (or none, e.g. it was closed), or VS Code's window loses focus.
 */
export function onDidLeaveEditor(listener: (uri: vscode.Uri) => unknown): vscode.Disposable {
  let current = vscode.window.activeTextEditor?.document.uri;
  const subscriptions = [
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const left = current;
      current = editor?.document.uri;
      if (left && left.toString() !== current?.toString()) {
        listener(left);
      }
    }),
    vscode.window.onDidChangeWindowState((state) => {
      if (!state.focused && current) {
        listener(current);
      }
    }),
  ];
  return { dispose: () => subscriptions.forEach((s) => s.dispose()) };
}

/** What a save handler that waits on autosaves takes; tests pass their own. */
export interface AutosaveOptions {
  /** Whether a save is an autosave while the file is being edited; defaults to `isAutosaveWhileEditing`. */
  quietSave?: (event: vscode.TextDocumentWillSaveEvent) => boolean;
  /** Calls the listener with a file the user left; defaults to `onDidLeaveEditor`. */
  onDidLeave?: (listener: (uri: vscode.Uri) => unknown) => vscode.Disposable;
  /** How long after the last change a waiting file counts as finished; defaults to `SETTLE_MS`. */
  settleMs?: number;
}

/** The files autosaved while being edited that a save handler waits on (`trackEditing`). */
export interface EditingTracker extends vscode.Disposable {
  /** `uri` was autosaved while being edited: the tracker's `finished` is called once the user is done with it. */
  wait(uri: vscode.Uri): void;
  /** `uri` was handled as a save the user meant: there's nothing left to wait for. */
  done(uri: vscode.Uri): void;
}

/** Waits on files autosaved while being edited, calling `finished` with each once the user is done with it (see the top of this file). */
export function trackEditing(finished: (uri: vscode.Uri) => void, options: AutosaveOptions = {}): EditingTracker {
  const settleMs = options.settleMs ?? SETTLE_MS;
  const waiting = new Map<string, { uri: vscode.Uri; timer?: ReturnType<typeof setTimeout> }>();
  const arm = (key: string) => {
    const entry = waiting.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => finish(entry.uri), settleMs);
    }
  };
  const finish = (uri: vscode.Uri) => {
    const key = uri.toString();
    const entry = waiting.get(key);
    if (!entry) {
      return;
    }
    if (vscode.workspace.textDocuments.find((d) => d.uri.toString() === key)?.isDirty) {
      arm(key); // Its save comes first: handled at once if it's no longer being edited, else waited on again.
      return;
    }
    clearTimeout(entry.timer);
    waiting.delete(key);
    finished(uri);
  };
  const subscriptions = [
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length && waiting.has(event.document.uri.toString())) {
        arm(event.document.uri.toString());
      }
    }),
    (options.onDidLeave ?? onDidLeaveEditor)(finish),
  ];
  return {
    wait: (uri) => {
      const key = uri.toString();
      if (!waiting.has(key)) {
        waiting.set(key, { uri });
      }
      arm(key);
    },
    done: (uri) => {
      clearTimeout(waiting.get(uri.toString())?.timer);
      waiting.delete(uri.toString());
    },
    dispose: () => {
      waiting.forEach((entry) => clearTimeout(entry.timer));
      waiting.clear();
      subscriptions.forEach((s) => s.dispose());
    },
  };
}
