import * as vscode from 'vscode';
import { isCommandRunning, withActivity } from './diagnostics';
import { getLogger } from './logger';

/**
 * Registers a command that logs two lines: "Starting <title>…" when it starts and
 * "Finished <title>: …" when it ends, with its Fabric requests and how long it took (see
 * `withActivity`). Every command goes through here, so the log shows where each one begins
 * and ends, and `requests.jsonl` and `history.jsonl` name the command each line was for.
 */
export function registerCommand<A extends unknown[], R>(
  id: string,
  title: string,
  handler: (...args: A) => R | Thenable<R>,
): vscode.Disposable {
  return vscode.commands.registerCommand(id, (...args: A) => runAsCommand(title, async () => handler(...args)));
}

/**
 * Runs work the user started some other way than a command (e.g. a notification's button,
 * after its command has finished) as if it were the command `title`: with its own Starting and
 * Finished lines, and its requests and history named after it.
 */
export function runAsCommand<R>(title: string, run: () => Promise<R>): Promise<R> {
  return withActivity(
    title,
    run,
    (_summary, line) => getLogger().info(line),
    (line) => getLogger().info(line),
  ).finally(runAfterCommands);
}

/** Waiting for the commands running to end (`afterCommands`). */
let waiting: (() => void)[] = [];

/**
 * Runs `callback` once no command is running: soon, if none is, otherwise when the last one
 * running ends. For a question a command shouldn't stop to ask, asked once for all it did.
 */
export function afterCommands(callback: () => void): void {
  waiting.push(callback);
  if (!isCommandRunning()) {
    setTimeout(runAfterCommands, 0);
  }
}

function runAfterCommands(): void {
  if (isCommandRunning() || !waiting.length) {
    return;
  }
  const callbacks = waiting;
  waiting = [];
  for (const callback of callbacks) {
    try {
      callback();
    } catch (err) {
      getLogger().error('Running after a command failed', err);
    }
  }
}
