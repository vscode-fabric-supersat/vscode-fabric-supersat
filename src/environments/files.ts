/**
 * Where an environment lives locally: `src/Environments/<Name>/`, its definition's parts as
 * files (see `definition.ts`) and its properties in `<Name>.yaml`. Identified by name, as
 * notebooks are (no Fabric ID is stored).
 */
import type * as vscode from 'vscode';
import { ITEM_KINDS } from '../items/kinds';
import { ENVIRONMENT_PARTS, type EnvironmentFile } from './definition';
import {
  checkPartsItemName,
  listLocalPartsItems,
  type LocalPartsItems,
  localPartsItems,
  type PartsItemFiles,
  partsItemFiles,
  partsItemFilesFor,
  readItemFiles,
  writeItemFiles,
} from '../items/parts/files';

export const ENVIRONMENTS_DIR = ITEM_KINDS.environment.sourceDir;

/** Contents of a new `<Name>.yaml` for an environment; the placeholder keeps the comment next to its value. */
export const NEW_ENVIRONMENT_PROPERTIES_FILE = `# Fabric environment properties. The environment's name is its folder name.
# Upload makes the environment in Fabric match this file (the source of truth).
# description: the environment's description; without it (or ""), it has none.
# folder: "Shared" puts the environment in that workspace folder (created if
# missing); without it (or ""), the environment is in the workspace root.
description: ""
`;

/** Where an environment lives locally (see `PartsItemFiles`). */
export type EnvironmentFiles = PartsItemFiles;

export const environmentFiles = (root: vscode.Uri, name: string): EnvironmentFiles => partsItemFiles('environment', root, name);

/** Throws if an environment name can't be used as a folder name on every OS (it's never changed to fit). */
export const checkEnvironmentName = (name: string): void => checkPartsItemName('environment', name);

/** The environments in a project: every folder in `src/Environments`, by name, sorted. */
export const listLocalEnvironments = (root: vscode.Uri): Promise<EnvironmentFiles[]> => listLocalPartsItems('environment', root);

/** An environment's files: every file below its folder except its `<Name>.yaml`, by path (see `readItemFiles`). */
export const readEnvironmentFiles: (files: EnvironmentFiles) => Promise<EnvironmentFile[]> = readItemFiles;

/**
 * Writes an environment's files (its definition's parts), and deletes files in its part
 * folders (`Libraries/`, `Setting/`) that aren't among them (see `writeItemFiles`). Returns the
 * paths deleted.
 */
export function writeEnvironmentFiles(files: EnvironmentFiles, parts: readonly EnvironmentFile[]): Promise<string[]> {
  return writeItemFiles(ENVIRONMENT_PARTS, files, parts);
}

/** The project's local environments, for comparing with the workspace. */
export type LocalEnvironments = LocalPartsItems;

/** The project's environments in `src/Environments`, for comparing with the workspace (as `localNotebooks` does for notebooks). */
export const localEnvironments = (root: vscode.Uri): Promise<LocalEnvironments> => localPartsItems(ENVIRONMENT_PARTS, root);

/** If `uri` is in an environment's folder (`src/Environments/<Name>/…`) in `root`, that environment's files. */
export const environmentFilesFor = (root: vscode.Uri, uri: vscode.Uri): EnvironmentFiles | undefined => partsItemFilesFor('environment', root, uri);
