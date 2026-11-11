import * as vscode from 'vscode';
import { getLogger } from './logger';

export type NotifyLevel = 'info' | 'warning' | 'error';

/** The log level each notification level is logged at. */
const LOG_LEVEL = { info: 'info', warning: 'warn', error: 'error' } as const;

function show(level: NotifyLevel, message: string, options: vscode.MessageOptions, buttons: readonly string[]): Thenable<string | undefined> {
  switch (level) {
    case 'info':
      return vscode.window.showInformationMessage(message, options, ...buttons);
    case 'warning':
      return vscode.window.showWarningMessage(message, options, ...buttons);
    case 'error':
      return vscode.window.showErrorMessage(message, options, ...buttons);
  }
}

/** `notify` as a parameter, so tests can pass their own (which needn't take its options). */
export type Notify = (level: NotifyLevel, message: string, buttons: readonly string[], onChoice?: (choice: string) => unknown) => void;

export interface NotifyOptions {
  /** The caller has logged it already (as `reportError` does, with the error's stack trace). */
  logged?: boolean;
}

/**
 * Logs a message at its level and shows it as a non-modal notification, without waiting for
 * it. Every notification goes through here (or `ask`), so the log (and its copy,
 * `diagnostics/fabric-supersat.log`) has everything the user was told.
 *
 * A notification with buttons stays open until it's clicked or closed (and only hides into the
 * notification centre, still open), so a command that awaited it wouldn't finish until then,
 * and nor would anything waiting on the command. `onChoice` runs when a button is clicked; an
 * error it throws is logged.
 *
 * Use `ask` (awaited, usually modal) instead when the command needs the answer to go on.
 */
export function notify(
  level: NotifyLevel,
  message: string,
  buttons: readonly string[] = [],
  onChoice?: (choice: string) => unknown,
  options: NotifyOptions = {},
): void {
  if (!options.logged) {
    getLogger()[LOG_LEVEL[level]](message);
  }
  show(level, message, {}, buttons).then(
    async (choice) => {
      if (choice === undefined || !onChoice) {
        return;
      }
      try {
        await onChoice(choice);
      } catch (err) {
        getLogger().error(`"${choice}" failed`, err);
      }
    },
    (err: unknown) => getLogger().error('Showing a notification failed', err),
  );
}

/**
 * Asks the user and waits for the answer: a dialog (`{ modal: true }`) or, without `modal`, a
 * notification the command waits on. Logs the question and the answer (the button clicked, or
 * `dismissed`), so the log shows what each command was told to do. `detail` isn't logged.
 */
export async function ask<T extends string>(
  level: NotifyLevel,
  message: string,
  options: vscode.MessageOptions,
  ...buttons: T[]
): Promise<T | undefined> {
  const choice = (await show(level, message, options, buttons)) as T | undefined;
  getLogger().info(`Asked: ${message} → ${choice ?? 'dismissed'}`);
  return choice;
}
