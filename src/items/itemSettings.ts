/**
 * The project's item settings file, `src/fabric-supersat.yaml`: per item kind, the settings
 * that override the VS Code settings of the same names (notebook and dataflow reference
 * settings, the Python version of new Python notebooks). It is committed with the items,
 * so everyone working on the project uploads with the same rules.
 *
 * Like the item files themselves, it is used in every mode, Restricted Mode included.
 * It is created (with the settings in effect) when a command first writes or uploads
 * notebooks or dataflows, and never changed by the extension after that.
 */
import * as vscode from 'vscode';
import { getConfig, PYTHON_VERSION_PATTERN } from '../util/config';
import { assertSafeWritePath, exists, projectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { readYamlFile, updateYamlFile, type YamlFile, YamlFileError, type YamlPath } from '../util/yamlFile';
import { SOURCE_DIR } from '../notebooks/files';
import type { ReferenceKind, ReferenceSettings } from '../notebooks/references';
import type { DataflowReferenceKind, DataflowReferenceSettings } from '../dataflows/references';

/** The item settings file's name, in `src`. */
export const ITEM_SETTINGS_FILE_NAME = 'fabric-supersat.yaml';

/** Contents of a new `src/fabric-supersat.yaml`; the placeholders keep each comment next to its value. */
export const NEW_ITEM_SETTINGS_FILE = `# Fabric Supersat item settings for this project.
# Commit this file with your notebooks and dataflows: everyone using the project
# uploads with these settings. Edit them here; your comments and layout are kept.

# Notebook settings. These override the VS Code settings of the same names
# (fabric-supersat.notebooks.*), which supplied the values below when this file was
# created. A setting removed from here uses the VS Code setting.
notebooks:
  # Python version of new Python (non-Spark) notebooks, e.g. "3.12", set when one is
  # created. Keep the quotes. PySpark notebooks use their Spark runtime's version.
  pythonVersion: "3.12"
  # Lakehouse and environment references.
  # On upload: "replace" points each reference at the item with the same name in the
  # workspace you upload to (in what is uploaded; local files only if you choose); "keep" leaves it.
  upload:
    defaultLakehouse: "replace"
    otherLakehouses: "replace"
    environment: "replace"

# Dataflow settings. These override the VS Code settings of the same names
# (fabric-supersat.dataflows.*). A setting removed from here uses the VS Code setting.
dataflows:
  # Lakehouse and warehouse references in each dataflow's mashup.pq (its sources and
  # data destinations). On upload: "replace" points each at the item with the same name
  # in the workspace you upload to (in what is uploaded); "keep" leaves it.
  upload:
    lakehouses: "replace"
    warehouses: "replace"
`;

const UPLOAD_KINDS: readonly ReferenceKind[] = ['defaultLakehouse', 'otherLakehouses', 'environment'];
const PYTHON_VERSION_PATH = ['notebooks', 'pythonVersion'] as const;
const uploadPath = (kind: ReferenceKind) => ['notebooks', 'upload', kind] as const;
const DATAFLOW_UPLOAD_KINDS: readonly DataflowReferenceKind[] = ['lakehouses', 'warehouses'];
const dataflowUploadPath = (kind: DataflowReferenceKind) => ['dataflows', 'upload', kind] as const;

export interface ItemSettingsOptions {
  /** The project folder, or `undefined` when there is none; defaults to `projectRoot()`. */
  root?: () => vscode.Uri | undefined;
}

/** `src/fabric-supersat.yaml` in the project. */
export class ItemSettings {
  private readonly root: () => vscode.Uri | undefined;

  constructor(options: ItemSettingsOptions = {}) {
    this.root = options.root ?? projectRoot;
  }

  /** The settings file, or `undefined` when no project folder (that can be written to) is open. */
  get file(): vscode.Uri | undefined {
    const root = this.root();
    return root && vscode.Uri.joinPath(root, SOURCE_DIR, ITEM_SETTINGS_FILE_NAME);
  }

  /**
   * The notebook reference settings in effect: the file's values, which override the VS
   * Code settings (`fabric-supersat.notebooks.*`); a value missing from the file comes
   * from the VS Code setting. Without the file, the VS Code settings. Throws
   * `YamlFileError` for an invalid file or value, rather than guessing. Never writes.
   */
  async readNotebooks(): Promise<ReferenceSettings> {
    const base = getConfig().notebooks.references;
    const file = this.file;
    return file ? readNotebookSettings(await readYamlFile(file), file, base) : base;
  }

  /**
   * The dataflow reference settings in effect: the file's `dataflows.upload.*` over the VS Code
   * settings (`fabric-supersat.dataflows.*`), as `readNotebooks` does for notebooks. Never writes.
   */
  async readDataflows(): Promise<DataflowReferenceSettings> {
    const base = getConfig().dataflows.references;
    const file = this.file;
    const yaml = file && (await readYamlFile(file));
    if (!file || !yaml) {
      return base;
    }
    const upload = { ...base.upload };
    for (const kind of DATAFLOW_UPLOAD_KINDS) {
      const path = dataflowUploadPath(kind);
      const value = yaml.getString(path);
      if (value === 'replace' || value === 'keep') {
        upload[kind] = value;
      } else if (value !== undefined) {
        throw new YamlFileError(file, `"${path.join('.')}" should be "replace" or "keep", not "${value}".`);
      }
    }
    return { upload };
  }

  /**
   * The Python version for new Python notebooks (e.g. `3.12`): the file's
   * `notebooks.pythonVersion`, else the VS Code setting (`fabric-supersat.notebooks.pythonVersion`).
   * Throws `YamlFileError` for an invalid file or value, including an unquoted number (YAML
   * reads `3.10` as 3.1). Never writes.
   */
  async readPythonVersion(): Promise<string> {
    const file = this.file;
    const yaml = file && (await readYamlFile(file));
    if (!file || !yaml) {
      return getConfig().notebooks.pythonVersion;
    }
    const name = PYTHON_VERSION_PATH.join('.');
    if (typeof yaml.document.getIn(PYTHON_VERSION_PATH) === 'number') {
      throw new YamlFileError(file, `"${name}" should be in quotes, e.g. "3.12" (unquoted, 3.10 would be read as 3.1).`);
    }
    const value = yaml.getString(PYTHON_VERSION_PATH);
    if (value === undefined) {
      return getConfig().notebooks.pythonVersion;
    }
    if (!PYTHON_VERSION_PATTERN.test(value)) {
      throw new YamlFileError(file, `"${name}" should be a Python version such as "3.12", not "${value}".`);
    }
    return value;
  }

  /**
   * Creates the file from the template, with the settings in effect (the current VS Code
   * settings, defaults included), unless it exists or there is no project folder. Called
   * by commands that write or upload notebooks or dataflows.
   */
  async createFile(): Promise<void> {
    const root = this.root();
    const file = this.file;
    if (!root || !file || (await exists(file))) {
      return;
    }
    await assertSafeWritePath(root, file);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(file, '..'));
    await updateYamlFile(file, currentValues(), NEW_ITEM_SETTINGS_FILE);
    getLogger().info(`Created ${vscode.workspace.asRelativePath(file)} with the item settings in effect`);
  }
}

/** The notebook settings in effect: the file's values over `base` (the VS Code settings). */
function readNotebookSettings(file: YamlFile | undefined, uri: vscode.Uri, base: ReferenceSettings): ReferenceSettings {
  const upload = { ...base.upload };
  for (const kind of UPLOAD_KINDS) {
    const path = uploadPath(kind);
    const value = file?.getString(path);
    if (value === 'replace' || value === 'keep') {
      upload[kind] = value;
    } else if (value !== undefined) {
      throw new YamlFileError(uri, `"${path.join('.')}" should be "replace" or "keep", not "${value}".`);
    }
  }
  return { upload };
}

/** The current VS Code notebook and dataflow settings, as values for a new settings file. */
function currentValues(): [YamlPath, string][] {
  const config = getConfig();
  const { references, pythonVersion } = config.notebooks;
  const { upload } = references;
  return [
    [PYTHON_VERSION_PATH, pythonVersion],
    ...UPLOAD_KINDS.map((kind): [YamlPath, string] => [uploadPath(kind), upload[kind]]),
    ...DATAFLOW_UPLOAD_KINDS.map((kind): [YamlPath, string] => [dataflowUploadPath(kind), config.dataflows.references.upload[kind]]),
  ];
}
