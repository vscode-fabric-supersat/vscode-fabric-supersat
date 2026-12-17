/**
 * Editing an item's properties and a notebook's lakehouses in the local files, for the next
 * upload to apply in Fabric:
 *
 * - "Add Item Description" / "Remove Item Description" and "Add Item Folder" / "Remove Item
 *   Folder": `description` and `folder` in a notebook's, environment's or dataflow's `<Name>.yaml`.
 * - "Add Notebook Default Lakehouse" / "Remove Notebook Default Lakehouse" and "Add Notebook
 *   Other Lakehouse" / "Remove Notebook Other Lakehouse": the lakehouses in a notebook's `.py`
 *   header (its `.ipynb` follows; see `notebooks/lakehouses.ts`).
 * - "Add Notebook Environment" / "Remove Notebook Environment": the environment in the same
 *   header (see `notebooks/environment.ts`).
 *
 * Lakehouses and environments are picked from every workspace the user can see, grouped by
 * workspace, and folders from the selected workspace's: all from the items cache (see
 * `items/itemsCache.ts`), with a button to list them from Fabric again.
 *
 * The lakehouse and environment commands also write the names of what the header then has to
 * the notebook's `<Name>.yaml` (see `notebooks/referenceNames.ts`).
 *
 * Each works on the item whose file is open (or given, e.g. from the Explorer), or one picked
 * from `src/`. Nothing is changed in Fabric.
 */
import * as vscode from 'vscode';
import { Commands } from '../constants';
import { environmentFiles, environmentFilesFor, listLocalEnvironments, NEW_ENVIRONMENT_PROPERTIES_FILE } from '../environments/files';
import {
  type CachedItem,
  type CachedWorkspace,
  type CachedWorkspaceInfo,
  groupItemsByWorkspace,
  sameId,
  type WorkspaceItems,
  workspaceLabels,
  workspacesNamed,
} from '../items/cache';
import type { ItemsCache } from '../items/itemsCache';
import { type ItemKind, ITEM_KINDS, KINDS_LISTED } from '../items/kinds';
import { dataflowFiles, dataflowFilesFor, listLocalDataflows, NEW_DATAFLOW_PROPERTIES_FILE } from '../dataflows/files';
import { formatFolderPath, folderLabel, folderPathsOf, parseFolderPath } from '../notebooks/folders';
import {
  isNotebookContent,
  type ItemProperty,
  listLocalNotebooks,
  MAX_DESCRIPTION_LENGTH,
  NEW_PROPERTIES_FILE,
  findNotebookContent,
  NotFabricNotebookError,
  type NotebookFiles,
  notebookFiles,
  notebookFilesFor,
  NOTEBOOKS_DIR,
  readItemProperties,
  readText,
  readTextIfExists,
  setItemProperty,
  SOURCE_DIR,
  syncNotebookFiles,
  writeNotebookPy,
  writeReferenceNames,
  checkPropertiesFile,
} from '../notebooks/files';
import {
  addOtherLakehouses,
  type NotebookLakehouses,
  readLakehouses,
  removeDefaultLakehouse,
  removeOtherLakehouses,
  setDefaultLakehouse,
} from '../notebooks/lakehouses';
import { readEnvironment, removeEnvironment, setEnvironment } from '../notebooks/environment';
import { registerCommand } from '../util/commands';
import { ActionNeededError, isQuiet } from '../util/errorFix';
import { reportError } from '../util/errors';
import { exists, requireProjectRoot } from '../util/localState';
import { withProgress } from '../util/progress';
import type { Feature } from './feature';
import { nameList } from './notebooks';
import { openDocument, saveNotebook } from './notebookSync';
import { ask, notify } from '../util/notify';
import { pathBelow } from '../util/uris';

const TITLES = {
  addDescription: 'Add Item Description',
  removeDescription: 'Remove Item Description',
  addFolder: 'Add Item Folder',
  removeFolder: 'Remove Item Folder',
  addDefaultLakehouse: 'Add Notebook Default Lakehouse',
  removeDefaultLakehouse: 'Remove Notebook Default Lakehouse',
  addOtherLakehouse: 'Add Notebook Other Lakehouse',
  removeOtherLakehouse: 'Remove Notebook Other Lakehouse',
  addEnvironment: 'Add Notebook Environment',
  removeEnvironment: 'Remove Notebook Environment',
} as const;

export const itemProperties: Feature = {
  name: 'itemProperties',
  activate(context, { workspace: selected, itemSettings, items: cache }) {
    const selectedWorkspace = () => ({ id: selected.selectedId, name: selected.selected?.name });

    /** Registers a command that reports its errors under its title. */
    const command = (id: string, title: string, run: (arg: unknown) => Promise<void>) =>
      registerCommand(id, title, async (arg?: unknown) => {
        try {
          await run(arg);
        } catch (err) {
          await reportError(title, err);
        }
      });

    context.subscriptions.push(
      command(Commands.addItemDescription, TITLES.addDescription, async (arg) => {
        const item = await itemFor(arg, TITLES.addDescription);
        if (!item) {
          return;
        }
        checkSaved(item.properties);
        const current = (await readItemProperties(item)).description;
        const value = await vscode.window.showInputBox({
          title: `Fabric: ${TITLES.addDescription} (${item.label} "${item.name}")`,
          prompt: `The ${item.label}'s description, kept in ${item.name}.yaml. Upload sets it in Fabric; empty means none (upload clears Fabric's).`,
          value: current,
          validateInput: (v) =>
            v.length > MAX_DESCRIPTION_LENGTH ? `${v.length} characters; Fabric allows at most ${MAX_DESCRIPTION_LENGTH}.` : undefined,
        });
        if (value === undefined) {
          return;
        }
        const changed = await setItemProperty(item, 'description', value, item.template);
        done(
          changed,
          value
            ? `Set the description of ${item.label} "${item.name}" in ${item.name}.yaml. Upload it to set it in Fabric.`
            : `Removed the description from ${item.name}.yaml, so ${item.label} "${item.name}" has none. Upload it to clear the description in Fabric.`,
          value ? `${item.name}.yaml already has that description.` : `${capitalized(item.label)} "${item.name}" already has no description in ${item.name}.yaml.`,
        );
      }),

      command(Commands.removeItemDescription, TITLES.removeDescription, (arg) => removeProperty(arg, 'description', TITLES.removeDescription)),

      command(Commands.addItemFolder, TITLES.addFolder, async (arg) => {
        const item = await itemFor(arg, TITLES.addFolder);
        if (!item) {
          return;
        }
        checkSaved(item.properties);
        const current = (await readItemProperties(item)).folder;
        const folder = await pickFolder(item, current);
        if (folder === undefined) {
          return;
        }
        const changed = await setItemProperty(item, 'folder', folder, item.template);
        done(
          changed,
          folder
            ? `Set the folder of ${item.label} "${item.name}" to ${folderLabel(folder)} in ${item.name}.yaml. Upload it to move it there in Fabric (creating missing folders).`
            : `Removed the folder from ${item.name}.yaml, so ${item.label} "${item.name}" belongs in the workspace root. Upload it to move it there in Fabric.`,
          `${item.name}.yaml already puts it in ${folderLabel(folder)}.`,
        );
      }),

      command(Commands.removeItemFolder, TITLES.removeFolder, (arg) => removeProperty(arg, 'folder', TITLES.removeFolder)),

      command(Commands.addNotebookDefaultLakehouse, TITLES.addDefaultLakehouse, async (arg) => {
        const files = await notebookFor(arg, TITLES.addDefaultLakehouse);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readLakehouses(py);
        const picked = (
          await pickFromCache(cache, {
            title: `Fabric: ${TITLES.addDefaultLakehouse} ("${files.name}")`,
            placeHolder: 'Select the default lakehouse (grouped by workspace)',
            build: (workspaces) => ({
              ...groupedPicks(groupItemsByWorkspace(workspaces, 'Lakehouse', selectedWorkspace()), workspaces, (l) => attachedNote(current, l.id)),
              empty: NO_ITEMS('lakehouses'),
            }),
          })
        )?.[0];
        if (!picked?.pick) {
          return;
        }
        const { item: lakehouse, workspace, workspaceLabel } = picked.pick;
        const next = setDefaultLakehouse(py, { id: lakehouse.id, name: lakehouse.displayName, workspaceId: workspace.id });
        const { changed, note } = await writePy(files, py, next);
        const previous = current.default && !sameId(current.default.id, lakehouse.id) ? ` It replaces "${current.default.name ?? current.default.id}", which is detached.` : '';
        done(
          changed,
          `Set the default lakehouse of notebook "${files.name}" to "${lakehouse.displayName}" (${workspaceLabel}).${previous}${note} Upload it to apply it in Fabric.`,
          `"${lakehouse.displayName}" is already the default lakehouse of notebook "${files.name}".`,
        );
      }),

      command(Commands.removeNotebookDefaultLakehouse, TITLES.removeDefaultLakehouse, async (arg) => {
        const files = await notebookFor(arg, TITLES.removeDefaultLakehouse);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readLakehouses(py).default;
        if (!current) {
          notify('info', `Notebook "${files.name}" has no default lakehouse.`);
          return;
        }
        const name = current.name ? `"${current.name}"` : current.id;
        const remove = 'Remove';
        const keep = 'Keep as Other Lakehouse';
        const choice = await ask('info',
          `Remove the default lakehouse ${name} from notebook "${files.name}"?`,
          {
            modal: true,
            detail: `${remove} detaches it from the notebook. ${keep} leaves it attached, with no default lakehouse. Upload the notebook to apply either in Fabric.`,
          },
          remove,
          keep,
        );
        if (!choice) {
          return;
        }
        const { changed, note } = await writePy(files, py, removeDefaultLakehouse(py, choice === keep));
        done(
          changed,
          choice === keep
            ? `Notebook "${files.name}" has no default lakehouse now; ${name} stays attached.${note} Upload it to apply it in Fabric.`
            : `Removed the default lakehouse ${name} from notebook "${files.name}".${note} Upload it to apply it in Fabric.`,
          `Notebook "${files.name}" is unchanged.`,
        );
      }),

      command(Commands.addNotebookOtherLakehouse, TITLES.addOtherLakehouse, async (arg) => {
        const files = await notebookFor(arg, TITLES.addOtherLakehouse);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readLakehouses(py);
        const picked = (
          await pickFromCache(cache, {
            title: `Fabric: ${TITLES.addOtherLakehouse} ("${files.name}")`,
            placeHolder: 'Select lakehouses to attach (grouped by workspace)',
            canPickMany: true,
            build: (workspaces) => {
              const all = groupItemsByWorkspace(workspaces, 'Lakehouse', selectedWorkspace());
              const groups = all.map((g) => ({ ...g, items: g.items.filter((l) => !attachedNote(current, l.id)) })).filter((g) => g.items.length);
              return {
                ...groupedPicks(groups, workspaces),
                empty: all.length
                  ? `Every lakehouse in your workspaces (as last listed) is already attached to notebook "${files.name}". Use the refresh button to list them from Fabric again.`
                  : NO_ITEMS('lakehouses'),
              };
            },
          })
        )?.flatMap((p) => (p.pick ? [p.pick] : []));
        if (!picked?.length) {
          return;
        }
        const { changed, note } = await writePy(files, py, addOtherLakehouses(py, picked.map((p) => p.item.id)));
        const names = picked.map((p) => p.item.displayName);
        done(
          changed,
          `Attached ${names.length === 1 ? 'lakehouse' : 'lakehouses'} ${nameList(names)} to notebook "${files.name}".${note} Upload it to apply it in Fabric.`,
          `Notebook "${files.name}" is unchanged.`,
        );
      }),

      command(Commands.removeNotebookOtherLakehouse, TITLES.removeOtherLakehouse, async (arg) => {
        const files = await notebookFor(arg, TITLES.removeOtherLakehouse);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readLakehouses(py);
        if (!current.others.length) {
          notify('info',
            `Notebook "${files.name}" has no other lakehouses${current.default ? ' (to remove its default lakehouse, use Remove Notebook Default Lakehouse)' : ''}.`,
          );
          return;
        }
        const names = await lakehouseNames(current);
        const picked = await vscode.window.showQuickPick(
          current.others.map((id) => {
            const name = names.get(id.toLowerCase());
            return { label: name ?? id, description: name ? id : 'name unknown', id };
          }),
          {
            title: `Fabric: ${TITLES.removeOtherLakehouse} ("${files.name}")`,
            placeHolder: 'Select lakehouses to remove from the notebook',
            canPickMany: true,
            matchOnDescription: true,
          },
        );
        if (!picked?.length) {
          return;
        }
        const { changed, note } = await writePy(files, py, removeOtherLakehouses(py, picked.map((p) => p.id)));
        const labels = picked.map((p) => p.label);
        done(
          changed,
          `Removed ${labels.length === 1 ? 'lakehouse' : 'lakehouses'} ${nameList(labels)} from notebook "${files.name}".${note} Upload it to apply it in Fabric.`,
          `Notebook "${files.name}" is unchanged.`,
        );
      }),

      command(Commands.addNotebookEnvironment, TITLES.addEnvironment, async (arg) => {
        const files = await notebookFor(arg, TITLES.addEnvironment);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readEnvironment(py);
        const picked = (
          await pickFromCache(cache, {
            title: `Fabric: ${TITLES.addEnvironment} ("${files.name}")`,
            placeHolder: 'Select the environment (grouped by workspace)',
            build: (workspaces) => ({
              ...groupedPicks(
                groupItemsByWorkspace(workspaces, 'Environment', selectedWorkspace()),
                workspaces,
                (e) => (current && sameId(current.id, e.id) ? 'current' : ''),
              ),
              empty: NO_ITEMS('environments'),
            }),
          })
        )?.[0];
        if (!picked?.pick) {
          return;
        }
        const { item: environment, workspace, workspaceLabel } = picked.pick;
        const { changed, note } = await writePy(files, py, setEnvironment(py, { id: environment.id, workspaceId: workspace.id }));
        done(
          changed,
          `Set the environment of notebook "${files.name}" to "${environment.displayName}" (${workspaceLabel}).${note} Upload it to apply it in Fabric.`,
          `"${environment.displayName}" is already the environment of notebook "${files.name}".`,
        );
      }),

      command(Commands.removeNotebookEnvironment, TITLES.removeEnvironment, async (arg) => {
        const files = await notebookFor(arg, TITLES.removeEnvironment);
        if (!files) {
          return;
        }
        const py = await readPyForEdit(files);
        const current = readEnvironment(py);
        if (!current) {
          notify('info', `Notebook "${files.name}" has no environment.`);
          return;
        }
        const name = (await cache.findById(current.id, { workspaceId: current.workspaceId, type: 'Environment' }))?.item.displayName;
        const label = name ? `"${name}"` : current.id;
        const { changed, note } = await writePy(files, py, removeEnvironment(py));
        done(
          changed,
          `Removed the environment ${label} from notebook "${files.name}".${note} Upload it to apply it in Fabric.`,
          `Notebook "${files.name}" is unchanged.`,
        );
      }),
    );

    async function removeProperty(arg: unknown, property: ItemProperty, title: string): Promise<void> {
      const item = await itemFor(arg, title);
      if (!item) {
        return;
      }
      checkSaved(item.properties);
      const changed = await setItemProperty(item, property, undefined, item.template);
      done(
        changed,
        property === 'description'
          ? `Removed the description from ${item.name}.yaml, so ${item.label} "${item.name}" has none. Upload it to clear the description in Fabric.`
          : `Removed the folder from ${item.name}.yaml, so ${item.label} "${item.name}" belongs in the workspace root. Upload it to move it there in Fabric.`,
        `${capitalized(item.label)} "${item.name}" has no ${property} in ${item.name}.yaml${property === 'folder' ? ' (it belongs in the workspace root)' : ''}.`,
      );
    }

    /**
     * The folder to put an item in: one of the selected workspace's folders (from the items
     * cache), the workspace root (`""`), or a path typed in (created on upload if missing).
     */
    async function pickFolder(item: LocalItem, current: string): Promise<string | undefined> {
      const enter = { label: '$(edit) Enter a Folder Path…', description: 'missing folders are created on upload' };
      const root = { label: '$(root-folder) Workspace Root', description: current === '' ? 'current (no folder in the .yaml file)' : 'no folder in the .yaml file', path: '' };
      const picked = (
        await pickFromCache<vscode.QuickPickItem & { path?: string }>(cache, {
          title: `Fabric: ${TITLES.addFolder} (${item.label} "${item.name}")`,
          placeHolder: 'Enter a folder path, or select the workspace root',
          needsWorkspaces: false,
          build: (workspaces) => {
            const workspace = selectedEntry(workspaces);
            const folders = workspace
              ? [...folderPathsOf(workspace.folders).values()]
                .sort((a, b) => a.localeCompare(b))
                .map((path) => ({ label: `$(folder) ${path}`, description: current.toLowerCase() === path.toLowerCase() ? 'current' : '', path }))
              : [];
            return {
              items: [enter, root, ...folders],
              placeHolder: workspace
                ? `Select a folder in ${workspaceLabels(workspaces.map((w) => w.workspace)).get(workspace.workspace.id.toLowerCase()) ?? workspace.workspace.displayName}, or enter a path`
                : undefined,
            };
          },
        })
      )?.[0];
      if (!picked || picked.path !== undefined) {
        return picked?.path;
      }
      return vscode.window.showInputBox({
        title: `Fabric: ${TITLES.addFolder} (${item.label} "${item.name}")`,
        prompt: 'Workspace folder path, with / between folder names, e.g. Bronze/Ingest. Matched by name in each workspace you upload to.',
        value: current,
        validateInput: (value) => {
          try {
            parseFolderPath(value);
            return undefined;
          } catch (err) {
            return err instanceof Error ? err.message.replace(/^./, (c) => c.toUpperCase()) : String(err);
          }
        },
      }).then((value) => (value === undefined ? undefined : formatFolderPath(parseFolderPath(value))));
    }

    /** The selected workspace's cache entry: by its ID if looked up this session, else by its name if only one workspace has it. */
    function selectedEntry(workspaces: readonly CachedWorkspace[]): CachedWorkspace | undefined {
      const { id, name } = selectedWorkspace();
      if (id) {
        return workspaces.find((w) => sameId(w.workspace.id, id));
      }
      const named = name ? workspacesNamed(workspaces, name) : [];
      return named.length === 1 ? named[0] : undefined;
    }

    /**
     * Names of the lakehouses a notebook refers to, by lowercase ID, from the items cache (in
     * any workspace). The default lakehouse's workspace is listed again if one isn't there.
     */
    async function lakehouseNames(current: NotebookLakehouses): Promise<Map<string, string>> {
      const names = new Map<string, string>();
      for (const id of current.others) {
        const found = await cache.findById(id, { workspaceId: current.default?.workspaceId, type: 'Lakehouse' });
        if (found) {
          names.set(id.toLowerCase(), found.item.displayName);
        }
      }
      return names;
    }

    /**
     * Writes a notebook's new `.py` (and regenerates its `.ipynb`) unless unchanged, and the
     * names of its lakehouses and environment to its `<Name>.yaml` (see `writeReferenceNames`);
     * `py` is what it was read as. `note` is for the message: `''`, or (starting with a space)
     * which attachments `<Name>.yaml` can't name.
     */
    async function writePy(files: NotebookFiles, py: string, next: string): Promise<{ changed: boolean; note: string }> {
      if (next === py) {
        return { changed: false, note: '' };
      }
      checkNotebookSaved(files);
      checkSaved(files.properties);
      if ((await readText(files.py)) !== py) {
        throw new ActionNeededError(`${vscode.workspace.asRelativePath(files.py)} changed while you were choosing. Run the command again.`);
      }
      await itemSettings.createFile();
      await writeNotebookPy(files, next);
      // An all-zeros workspace ID is the notebook's own: the one it's uploaded to.
      const { unnamed } = await writeReferenceNames(files, next, cache, selected.selectedId);
      const note = unnamed.length
        ? ` ${files.name}.yaml has no name for ${unnamed.join(', ')}: not in the items cache.`
        : '';
      return { changed: true, note };
    }
  },
};

/** An item whose `<Name>.yaml` the property commands edit. */
interface LocalItem {
  readonly kind: ItemKind;
  /** The kind's label, e.g. "notebook". */
  readonly label: string;
  readonly name: string;
  readonly root: vscode.Uri;
  readonly properties: vscode.Uri;
  /** A new `<Name>.yaml` starts from this. */
  readonly template: string;
}

/** Each kind's `<Name>.yaml`, its template, the item a URI belongs to, and the items in `src/`: a kind can't be added without one. */
const LOCAL_ITEMS: Readonly<Record<ItemKind, {
  properties(root: vscode.Uri, name: string): vscode.Uri;
  readonly template: string;
  nameFor(root: vscode.Uri, uri: vscode.Uri): string | undefined;
  list(root: vscode.Uri): Promise<readonly { name: string }[]>;
}>> = {
  notebook: {
    properties: (root, name) => notebookFiles(root, name).properties,
    template: NEW_PROPERTIES_FILE,
    nameFor: notebookNameFor,
    list: listLocalNotebooks,
  },
  environment: {
    properties: (root, name) => environmentFiles(root, name).properties,
    template: NEW_ENVIRONMENT_PROPERTIES_FILE,
    nameFor: (root, uri) => environmentFilesFor(root, uri)?.name,
    list: listLocalEnvironments,
  },
  dataflow: {
    properties: (root, name) => dataflowFiles(root, name).properties,
    template: NEW_DATAFLOW_PROPERTIES_FILE,
    nameFor: (root, uri) => dataflowFilesFor(root, uri)?.name,
    list: listLocalDataflows,
  },
};

function localItem(root: vscode.Uri, kind: ItemKind, name: string): LocalItem {
  const { properties, template } = LOCAL_ITEMS[kind];
  return { kind, label: ITEM_KINDS[kind].label, name, root, properties: properties(root, name), template };
}

/** The item `arg` (an Explorer or editor URI) or the active editor's file belongs to, or one picked from `src/`. */
async function itemFor(arg: unknown, title: string): Promise<LocalItem | undefined> {
  const root = requireProjectRoot('edit item properties in');
  const uri = arg instanceof vscode.Uri ? arg : activeUri();
  if (uri) {
    for (const { kind } of KINDS_LISTED) {
      const name = LOCAL_ITEMS[kind].nameFor(root, uri);
      if (name) {
        return localItem(root, kind, name);
      }
    }
  }
  const items = (await Promise.all(KINDS_LISTED.map(async ({ kind }) => (await LOCAL_ITEMS[kind].list(root)).map((f) => localItem(root, kind, f.name)))))
    .flat()
    .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
  if (!items.length) {
    notify('info', `No ${KINDS_LISTED.map((k) => k.plural).join(' or ')} in src/.`);
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    items.map((item) => ({ label: item.name, description: item.label, item })),
    { title: `Fabric: ${title}`, placeHolder: `Select a ${KINDS_LISTED.map((k) => k.label).join(' or ')}`, matchOnDescription: true },
  );
  return picked?.item;
}

/** The notebook `arg` or the active editor's file belongs to, or one picked from `src/Notebooks`. */
async function notebookFor(arg: unknown, title: string): Promise<NotebookFiles | undefined> {
  const root = requireProjectRoot('edit notebooks in');
  const uri = arg instanceof vscode.Uri ? arg : activeUri();
  const match = uri && notebookFilesFor(root, uri);
  if (match) {
    return match.files;
  }
  const name = uri && notebookNameFor(root, uri);
  if (name) {
    return notebookFiles(root, name);
  }
  const local = await listLocalNotebooks(root);
  if (!local.length) {
    notify('info', 'No notebooks in src/Notebooks.');
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    local.map((files) => ({ label: files.name, files })),
    { title: `Fabric: ${title}`, placeHolder: 'Select a notebook' },
  );
  return picked?.files;
}

/** If `uri` is one of a notebook's files, or anything in its `src/Notebooks/<Name>/` folder (e.g. its `<Name>.yaml`), the notebook's name. */
function notebookNameFor(root: vscode.Uri, uri: vscode.Uri): string | undefined {
  const match = notebookFilesFor(root, uri);
  if (match) {
    return match.files.name;
  }
  return pathBelow(vscode.Uri.joinPath(root, SOURCE_DIR, NOTEBOOKS_DIR), uri)?.split('/')[0] || undefined;
}

/**
 * A notebook's `.py` to edit, after saving its open file (which updates the other). Made from
 * its `.ipynb` if it has no `.py` yet. Throws if it has neither, or isn't a Fabric notebook.
 */
async function readPyForEdit(files: NotebookFiles): Promise<string> {
  const content = await findNotebookContent(files);
  if (content && content.extension !== 'py') {
    throw new ActionNeededError(
      `${content.uri.path.split('/').pop()} is a notebook kept for source control only, which the extension doesn't change. ` +
        'Change its lakehouses in Fabric, then download it.',
    );
  }
  checkNotebookSaved(files, true);
  // The names in <Name>.yaml are written too.
  checkSaved(files.properties);
  await checkPropertiesFile(files);
  await saveNotebook(files);
  let py = await readTextIfExists(files.py);
  if (py === undefined) {
    if (!(await exists(files.ipynb))) {
      throw new ActionNeededError(`Notebook "${files.name}" has no local files.`);
    }
    await syncNotebookFiles(files, 'ipynb');
    py = await readText(files.py);
  }
  if (!isNotebookContent('py', py)) {
    throw new NotFabricNotebookError(files.py, 'py');
  }
  return py;
}

/** Throws if both of a notebook's files have unsaved changes (or, unless `oneMaySave`, either has). */
function checkNotebookSaved(files: NotebookFiles, oneMaySave = false): void {
  const dirty = [files.py, files.ipynb].filter((uri) => openDocument(uri)?.isDirty);
  if (dirty.length > (oneMaySave ? 1 : 0)) {
    throw new ActionNeededError(
      dirty.length > 1
        ? `Both files of notebook "${files.name}" have unsaved changes. Save one and revert the other first.`
        : `${vscode.workspace.asRelativePath(dirty[0])} has unsaved changes. Save or revert it first.`,
    );
  }
}

/** Throws if `uri` is open with unsaved changes (they would be lost or overwrite the edit). */
function checkSaved(uri: vscode.Uri): void {
  if (openDocument(uri)?.isDirty) {
    throw new ActionNeededError(`${vscode.workspace.asRelativePath(uri)} has unsaved changes. Save or revert it first.`);
  }
}

/** A picked item, its workspace, and how to name that workspace (with the start of its ID if another has its name). */
type GroupedPick = vscode.QuickPickItem & { pick?: { item: CachedItem; workspace: CachedWorkspaceInfo; workspaceLabel: string } };

/**
 * Pick list content for `groups`: each workspace's name as a separator, then its items, each
 * described by `describe`. A workspace whose name another of `all` has gets the start of its
 * ID, so they can be told apart (see `workspaceLabels`). VS Code hides separators while the
 * list is filtered, so `filtered` has the same items with their workspace in the description.
 */
function groupedPicks(
  groups: readonly WorkspaceItems[],
  all: readonly CachedWorkspace[],
  describe?: (item: CachedItem) => string,
): Pick<CachedPickContent<GroupedPick>, 'items' | 'filtered' | 'key'> {
  const labels = workspaceLabels(all.map((w) => w.workspace));
  const items: GroupedPick[] = [];
  const filtered: GroupedPick[] = [];
  for (const { workspace, items: groupItems } of groups) {
    const workspaceLabel = labels.get(workspace.id.toLowerCase()) ?? workspace.displayName;
    items.push({ label: workspaceLabel, kind: vscode.QuickPickItemKind.Separator });
    for (const item of groupItems) {
      const note = describe?.(item) || undefined;
      const pick = { item, workspace, workspaceLabel };
      items.push({ label: item.displayName, description: note, pick });
      filtered.push({ label: item.displayName, description: note ? `${workspaceLabel} · ${note}` : workspaceLabel, pick });
    }
  }
  return { items, filtered, key: (i) => (i.pick ? `${i.pick.workspace.id}\n${i.pick.item.id}` : i.label).toLowerCase() };
}

/** How a lakehouse is attached to the notebook now, for a pick list: `''` if it isn't. */
function attachedNote(current: NotebookLakehouses, id: string): string {
  return current.default && sameId(current.default.id, id) ? 'current default' : current.others.some((o) => sameId(o, id)) ? 'attached' : '';
}

/** The placeholder of a picker with no items of a kind to offer. */
const NO_ITEMS = (plural: string) => `No ${plural} in your workspaces (as last listed). Use the refresh button to list them from Fabric again.`;

const REFRESH_BUTTON: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('refresh'), tooltip: 'List Your Workspaces from Fabric Again' };

/** What a cached picker shows: its items, and placeholders for when it has none, or to replace the default. */
interface CachedPickContent<T> {
  items: T[];
  /** The items to show while text is typed to filter the list, if not `items`. */
  filtered?: T[];
  /** What identifies an item across `items`, `filtered` and refreshes (by default its label and description). */
  key?: (item: T) => string;
  empty?: string;
  placeHolder?: string;
}

/**
 * A pick list built from the items cache, shown at once. Its title bar has a refresh button,
 * which lists every workspace from Fabric again (asking to sign in if needed) and rebuilds the
 * list, keeping what was selected. Unless `needsWorkspaces` is false, an empty cache is
 * refreshed first (see `ItemsCache.workspacesForPicker`). Resolves to the items picked (one,
 * unless `canPickMany`), or `undefined` if the list was closed.
 */
export async function pickFromCache<T extends vscode.QuickPickItem>(
  cache: ItemsCache,
  options: {
    title: string;
    placeHolder: string;
    canPickMany?: boolean;
    needsWorkspaces?: boolean;
    build: (workspaces: CachedWorkspace[]) => CachedPickContent<T>;
  },
): Promise<readonly T[] | undefined> {
  const load = () => (options.needsWorkspaces === false ? cache.workspaces() : cache.workspacesForPicker());
  const first = options.build(cache.isFresh ? await load() : await withProgress('Loading your workspaces…', load));
  const quickPick = vscode.window.createQuickPick<T>();
  quickPick.title = options.title;
  quickPick.canSelectMany = options.canPickMany ?? false;
  quickPick.matchOnDescription = true;
  quickPick.buttons = [REFRESH_BUTTON];
  let content = first;
  const show = () => {
    const key = content.key ?? ((i: T) => i.label + '\n' + (i.description ?? ''));
    const selected = new Set(quickPick.selectedItems.map(key));
    const items = quickPick.value && content.filtered ? content.filtered : content.items;
    quickPick.items = items;
    if (quickPick.canSelectMany) {
      quickPick.selectedItems = items.filter((i) => selected.has(key(i)));
    }
    const pickable = items.some((i) => i.kind !== vscode.QuickPickItemKind.Separator);
    quickPick.placeholder = !pickable && content.empty ? content.empty : (content.placeHolder ?? options.placeHolder);
  };
  show();
  // Switch between the grouped and the filtered items when typing starts or the text is cleared.
  let filtering = false;
  quickPick.onDidChangeValue((value) => {
    if (content.filtered && !!value !== filtering) {
      filtering = !!value;
      show();
    }
  });
  return new Promise((resolve) => {
    let refreshing = false;
    let done = false;
    const finish = (result: readonly T[] | undefined) => {
      if (!done) {
        done = true;
        resolve(result);
        quickPick.dispose();
      }
    };
    quickPick.onDidAccept(() => finish(quickPick.selectedItems.length ? [...quickPick.selectedItems] : undefined));
    // A sign-in prompt while refreshing hides the list: it's shown again after.
    quickPick.onDidHide(() => !refreshing && finish(undefined));
    quickPick.onDidTriggerButton(async () => {
      refreshing = true;
      quickPick.busy = true;
      quickPick.enabled = false;
      try {
        await cache.refresh({ interactive: true, force: true });
      } catch (err) {
        if (!isQuiet(err)) {
          notify('warning', `Couldn't list your workspaces from Fabric, so the list is as last listed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      refreshing = false;
      if (done) {
        return;
      }
      content = options.build(await cache.workspaces());
      show();
      quickPick.busy = false;
      quickPick.enabled = true;
      quickPick.show();
    });
    quickPick.show();
  });
}

/** Logs and shows the outcome of an edit. */
function done(changed: boolean, message: string, unchanged: string): void {
  notify('info', changed ? message : unchanged);
}

function capitalized(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function activeUri(): vscode.Uri | undefined {
  return vscode.window.activeNotebookEditor?.notebook.uri ?? vscode.window.activeTextEditor?.document.uri;
}
