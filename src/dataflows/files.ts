/**
 * Where a dataflow lives locally: `src/Dataflows/<Name>/`, its definition's parts as files
 * (see `definition.ts`) and its properties in `<Name>.yaml`. Identified by name, as notebooks
 * and environments are (no Fabric ID is stored).
 */
import * as vscode from 'vscode';
import type { CachedWorkspace } from '../items/cache';
import { listLocalPartsItems, type PartsItemFiles, partsItemFiles, partsItemFilesFor } from '../items/parts/files';
import { readTextIfExists, writeItemYaml } from '../notebooks/files';
import { type NameLookup, type ReferenceName, renamedName } from '../notebooks/referenceNames';
import { parseYamlText, updatedYamlText, type YamlValue } from '../util/yamlFile';
import { MASHUP_PART } from './definition';
import {
  alignDataflowNames,
  DATAFLOW_NAME_SECTIONS,
  DATAFLOW_SECTION_TYPES,
  dataflowIds,
  dataflowNameFinder,
  dataflowYamlNames,
  namesFromMashup,
  sectionValue,
  slotYamlNames,
} from './referenceNames';

/** Contents of a new `<Name>.yaml` for a dataflow; the placeholder keeps the comment next to its value. */
export const NEW_DATAFLOW_PROPERTIES_FILE = `# Fabric dataflow properties. The dataflow's name is its folder name.
# Upload makes the dataflow in Fabric match this file (the source of truth).
# description: the dataflow's description; without it (or ""), it has none.
# folder: "Shared" puts the dataflow in that workspace folder (created if
# missing); without it (or ""), the dataflow is in the workspace root.
# lakehouses, warehouses: the names of the lakehouses and warehouses its queries
# refer to by ID in mashup.pq, by query, with their workspaces. Fabric Supersat
# writes them when it changes mashup.pq; they are never sent to Fabric.
description: ""
`;

/** Where a dataflow lives locally (see `PartsItemFiles`). */
export type DataflowFiles = PartsItemFiles;

export const dataflowFiles = (root: vscode.Uri, name: string): DataflowFiles => partsItemFiles('dataflow', root, name);

/** The dataflows in a project: every folder in `src/Dataflows`, by name, sorted. */
export const listLocalDataflows = (root: vscode.Uri): Promise<DataflowFiles[]> => listLocalPartsItems('dataflow', root);

/** If `uri` is in a dataflow's folder (`src/Dataflows/<Name>/…`) in `root`, that dataflow's files. */
export const dataflowFilesFor = (root: vscode.Uri, uri: vscode.Uri): DataflowFiles | undefined => partsItemFilesFor('dataflow', root, uri);

/** A dataflow's `mashup.pq`. */
export const mashupOf = (files: DataflowFiles): vscode.Uri => vscode.Uri.joinPath(files.folder, MASHUP_PART);

/**
 * Writes the names of the lakehouses and warehouses `pq` (the dataflow's `mashup.pq`) refers to
 * by ID to its `<Name>.yaml`, from the items cache (see `dataflows/referenceNames.ts`), keeping
 * the file's comments and anything else in it. A section with no references loses its key; no
 * file is created for a dataflow with none. Returns the IDs left without a name (not in the
 * cache, and no name kept for them in the file), and whether the file changed. Throws
 * `YamlFileError` if the file isn't valid YAML.
 */
export async function writeDataflowNames(files: DataflowFiles, pq: string, lookup: NameLookup, ownWorkspaceId?: string): Promise<{ unnamed: string[]; changed: boolean }> {
  const existing = await readTextIfExists(files.properties);
  const file = existing === undefined ? undefined : parseYamlText(files.properties, existing);
  const aligned = alignDataflowNames(await namesFromMashup(pq, lookup, ownWorkspaceId), dataflowYamlNames(file?.document.toJS()), dataflowNameFinder(await lookup.workspaces()));
  const { names, unnamed } = slotYamlNames(aligned);
  const values: [readonly string[], YamlValue][] = DATAFLOW_NAME_SECTIONS.map((section) => [[section], sectionValue(names[section])]);
  if (!file && values.every(([, v]) => v === undefined)) {
    return { unnamed, changed: false };
  }
  // A new file has no placeholder description: names are all it's created for.
  const text = updatedYamlText(files.properties, existing ?? NEW_DATAFLOW_PROPERTIES_FILE, file ? values : [...values, [['description'], undefined]]);
  if (text === existing) {
    return { unnamed, changed: false };
  }
  await writeItemYaml(files.root, files.properties, text, NEW_DATAFLOW_PROPERTIES_FILE);
  return { unnamed, changed: true };
}

/**
 * Updates the names in a dataflow's `<Name>.yaml` that changed in the items cache between
 * `before` and `after` (see `renamedName`): only those entries, for items its `mashup.pq`
 * (`pq`) refers to; the rest of the file is kept. Returns what changed (none: nothing written).
 * Throws `YamlFileError` if the file has a YAML error.
 */
export async function renameDataflowNames(
  files: DataflowFiles,
  pq: string,
  before: readonly CachedWorkspace[],
  after: readonly CachedWorkspace[],
): Promise<{ from: ReferenceName; to: ReferenceName }[]> {
  const existing = await readTextIfExists(files.properties);
  if (existing === undefined) {
    return [];
  }
  const content: unknown = parseYamlText(files.properties, existing).document.toJS();
  const sections = content && typeof content === 'object' ? (content as Record<string, unknown>) : {};
  const ids = dataflowIds(pq);
  const changes: { from: ReferenceName; to: ReferenceName }[] = [];
  const values: [readonly string[], YamlValue][] = [];
  for (const section of DATAFLOW_NAME_SECTIONS) {
    const value = sections[section];
    if (!Array.isArray(value)) {
      continue;
    }
    const entries = value.map((entry: unknown): YamlValue => {
      const [from] = dataflowYamlNames({ [section]: [entry] })[section];
      const to = from && renamedName(from, DATAFLOW_SECTION_TYPES[section], ids[section], before, after);
      if (!to) {
        return entry as YamlValue;
      }
      changes.push({ from, to });
      return { query: from.query, name: to.name, workspace: to.workspace };
    });
    if (entries.some((entry, i) => entry !== value[i])) {
      values.push([[section], entries]);
    }
  }
  if (!values.length) {
    return [];
  }
  await writeItemYaml(files.root, files.properties, updatedYamlText(files.properties, existing, values), NEW_DATAFLOW_PROPERTIES_FILE);
  return changes;
}
