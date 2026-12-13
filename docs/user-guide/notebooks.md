[Fabric Supersat](../../README.md) › User Guide

# Notebooks

Notebooks are kept as files in your project and identified by **name**; no Fabric item ID is stored. So the same files upload to any workspace (for example, Dev, Test and Prod, with their lakehouses and environment matched by name: see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)), and **upload overwrites** the notebook of the same name in the selected workspace.

## Files

| File | Format | Purpose |
| --- | --- | --- |
| `src/Notebooks/<Name>/<Name>.py` | Fabric's Git format: plain Python with `# CELL` markers, as Fabric's own Git integration writes it. | The source to commit. This is what gets uploaded. |
| `src/Notebooks/<Name>/<Name>.yaml` | The notebook's [description, folder](#description-and-folder) and [lakehouse and environment names](#lakehouse-and-environment-names). | Committed with the `.py`. |
| `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb` | Jupyter, generated from the `.py`. Holds the outputs of cells you run locally. | Your local working copy. Ignored by git. While [Fabric Data Engineering](fabric-data-engineering.md) is in use, a notebook's copy there takes its place. |

> **Recommended:** Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) (`ms-toolsai.jupyter`), to run cells locally against a Python kernel.

- **Either file opens in the notebook editor.** Use **Reopen Editor With… → Text Editor** to see the raw file. Fabric Git integration's own `<Name>.Notebook/notebook-content.py` files open in it too, but commands work only on notebooks in `src/Notebooks`.
- **Saving either file updates the other**, keeping the outputs of cells you didn't change.
- **The `.py` is the source of truth.** When it changes outside the editor (for example, `git pull` or a branch switch), or at startup, the `.ipynb` is rebuilt to match it, keeping outputs. A `.py` with no cells never replaces an `.ipynb` that has some. In WSL, on a Windows drive (`/mnt/c/…`), changes made by Windows programs aren't seen until VS Code starts again: WSL doesn't pass them on.
- **Only code and markdown cells**, as in Fabric. Change any other cell (for example, a Jupyter raw cell) to code or markdown, or delete it.
- **Toolbar buttons show only their icons**: the extension sets the default of `notebook.globalToolbarShowLabel` to `never`, which applies to every notebook toolbar. Set it to `always` or `dynamic` to bring the labels back.

### Which Files Count as Notebooks

A file is a notebook only if both its path and content say so: `src/Notebooks/<Name>/<Name>.py` starting with `# Fabric notebook source`, or `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb` with Fabric's metadata. Anything else is never synced, overwritten or uploaded. Only the notebook and its `<Name>.yaml` belong directly in its folder; files in subfolders are left alone.

## Creating

Run `Fabric Supersat: Create New Fabric Notebook`, choose **PySpark** (Python on Spark, Fabric's default) or **Python** (without Spark, quicker to start), and enter a name. A Python notebook gets the project's Python version (`notebooks.pythonVersion` in [`src/fabric-supersat.yaml`](#project-settings), else the `fabric-supersat.notebooks.pythonVersion` setting); PySpark notebooks use their Spark runtime's. Nothing is created in Fabric until you upload. An empty `src/Notebooks/<Name>/<Name>.py` made by hand works too.

## Deleting

`Fabric Supersat: Delete Notebook` (toolbar **…** menu, Explorer right-click, or the Command Palette) asks where to delete it, offering only the choices that apply:

- **Local Only**: its `src/Notebooks/<Name>/` and `.fabric-supersat/Notebooks/<Name>/` folders, to the trash where possible.
- **Workspace Only**: in the selected workspace, for everyone using it. Fabric keeps it in the recycle bin only if the workspace has one turned on.
- **Both**: in the workspace first; if Fabric refuses, the local files are kept.

With no folder open, it deletes in the workspace only. `Fabric Supersat: Delete All Notebooks in Workspace` deletes every notebook there, after you confirm and type the workspace name.

## Downloading and Uploading

- **Downloading** (`Fabric Supersat: Download Notebook`, `Fabric Supersat: Download All Notebooks`) gets only the `.py` (one request per notebook), so cell outputs from Fabric aren't downloaded; your `.ipynb` keeps the outputs of unchanged cells. You're asked before local files are replaced; Download All asks once whether to replace or skip those you have.
- **Uploading** (`Fabric Supersat: Save and Upload Notebook`, the cloud button in the toolbar) saves, then uploads the `.py` after you confirm, replacing the notebook of the same name or creating it. `Fabric Supersat: Upload All Notebooks` uploads every notebook in `src/Notebooks`.
- **Lakehouse and environment IDs**, by default, are pointed at the items of the same name and type in the workspace you upload to, in the uploaded copy only: see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces).

### Upload Changed

`Fabric Supersat: Upload All Notebooks` and `Fabric Supersat: Upload All Environments` remember what was last downloaded from, uploaded to, or found the same as each workspace (in `.fabric-supersat/workspaces/<Workspace Name>/sync-state.json`). If only some items changed locally since, they offer **Upload Changed** next to **Upload All**. A different description or folder counts as a change. Upload Changed can't see changes made in Fabric since; Upload All overwrites them.

## Comparing and Syncing

`Fabric Supersat: Compare Notebook with Workspace` and `Fabric Supersat: Compare All Notebooks with Workspace` show how notebooks differ from the selected workspace's; `Fabric Supersat: Sync Workspace` uploads, downloads and deletes them, with environments, to bring the two into line. See [Syncing and Comparing with a Workspace](sync-and-compare.md).

## Description and Folder

A notebook's description and workspace folder are kept in `src/Notebooks/<Name>/<Name>.yaml`, next to the `.py`, with the names of its [lakehouses and environment](#lakehouse-and-environment-names). Environments have one too. **The file is the source of truth**: upload makes Fabric match it, and a value it doesn't have means none.

```yaml
# Fabric notebook properties. The notebook's name is its folder name.
description: "Loads daily sales into the bronze lakehouse."
folder: "Bronze/Ingest"
defaultLakehouse:
  name: "Bronze"
  workspace: "Sales (dev)"
otherLakehouses:
  - name: "Reference"
    workspace: "Shared Data"
environment:
  name: "Spark Libraries"
  workspace: "Sales (dev)"
```

- **Description:** upload sets it in Fabric, or clears it if the file has none (the confirmation says so). Download writes it. At most 256 characters.
- **Edit the file**, or use `Fabric Supersat: Add Item Description` / `Remove Item Description` and `Fabric Supersat: Add Item Folder` / `Remove Item Folder` (one of the workspace's folders, the workspace root, or a path you type). They work on the notebook or environment whose file is open, or one you pick, and are also in the Explorer's right-click **Fabric Supersat** menu and the notebook toolbar's **…** menu.
- **A file that sets nothing is deleted**, <a id="name-yaml-that-sets-nothing"></a>asking first if it has comments of your own.
- With Red Hat's [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml), the file gets autocomplete and warnings.
- With `files.autoSave: afterDelay`, nothing happens while you're typing: the file is acted on when you pause for 3 seconds, switch away, or save it yourself. The same goes for `.fabric-supersat/settings.yaml`.
- It's the extension's own format, not Fabric Git integration's `.platform`.

### Workspace Folders

<a id="notebook-folders"></a>`folder` is the [workspace folder](https://learn.microsoft.com/fabric/fundamentals/workspaces-folders) the item goes in. Folder support is basic and Fabric's folder API is in preview, so the recommendation is to use naming conventions instead.

- Matched **by name** in each workspace, so the same file puts the notebook in the same place in Dev, Test and Prod.
- **Upload** creates missing folders and moves the notebook there; no `folder` means the workspace root. It never renames or deletes folders.
- **Download** writes the notebook's folder. Its local files stay in `src/Notebooks/<Name>/` wherever it is in Fabric: notebook names are unique across the workspace.
- Fabric's folder name rules apply; a `folder` that breaks them stops the upload before anything is sent.
- Needs the Contributor role and, with your own app registration, the `Workspace.ReadWrite.All` permission (see [Add API permissions](sign-in.md#3-add-api-permissions)).

## Running

VS Code offers kernels only to Jupyter notebooks, so a `.py` has one kernel of its own, **Run in the Notebook's .ipynb**. Run cells as usual: the `.py` is saved (after asking), its `.ipynb` is brought up to date and opens in its place, and the same cells run there with the `.ipynb`'s kernel. Carry on in the `.ipynb`; saving it updates the `.py`.

`Fabric Supersat: Clear and Run All` (next to **Run All** in the toolbar) clears every output first. `Fabric Supersat: Switch Between .py and .ipynb` (the swap button) opens the notebook's other file.

To run a notebook on a Fabric Spark kernel instead, see [Running Notebooks with Fabric Data Engineering](fabric-data-engineering.md).

## Lakehouses and Environments

A notebook's `.py` header refers to its **default lakehouse**, **other lakehouses** and **environment** by ID. These commands change it in the local files only, so the change shows in source control and reaches Fabric when you upload. Each works on the notebook whose file is open, or one you pick, and is also in the Explorer's right-click **Fabric Supersat** menu and the notebook toolbar's **…** menu:

| Command | Changes |
| --- | --- |
| `Fabric Supersat: Add Notebook Default Lakehouse` / `Fabric Supersat: Remove Notebook Default Lakehouse` | The default lakehouse. Adding replaces and detaches any previous one; removing asks whether to keep it attached as another lakehouse. |
| `Fabric Supersat: Add Notebook Other Lakehouse` / `Fabric Supersat: Remove Notebook Other Lakehouse` | Other attached lakehouses, several at once. |
| `Fabric Supersat: Add Notebook Environment` / `Fabric Supersat: Remove Notebook Environment` | The environment, replacing any other. |

- **Lakehouses and environments are picked from every workspace you can see**, headed by workspace, from the [items cache](workspace.md#items-cache); the list's refresh button lists them from Fabric again.
- The header is written as Fabric writes it, the `.ipynb` follows, and the [names](#lakehouse-and-environment-names) in `<Name>.yaml` are updated.
- You can also change them by editing the names in `<Name>.yaml` and saving it.

### Lakehouse and Environment Names

`defaultLakehouse`, `otherLakehouses` and `environment` in `<Name>.yaml` name, with their workspace, what the `.py` header refers to by ID, so you can see what a notebook uses. The header's IDs are what Fabric uses; the names are never sent to Fabric.

- **Written** whenever the extension changes the header: download, the lakehouse and environment commands, and an upload that writes IDs locally. Names come from the [items cache](workspace.md#items-cache); one it can't name keeps the name the file has.
- **Editing the names changes the header** when you save the file: each changed name is looked up in the items cache and its IDs go into the `.py` header and `.ipynb`. Nothing changes in Fabric until you upload. A name that can't be found changes nothing, with a warning saying why.

#### Hover Over an ID

In a notebook's `.py` or `.ipynb` opened as text, hover over an ID in the header to see what it is (name, type, workspace, and what the notebook uses it as), from the items cache as it is. Each hover has a **Refresh Items Cache** link.

#### Renamed in Fabric

When an items cache refresh finds a lakehouse, environment or workspace renamed in Fabric, the names in each `<Name>.yaml` that named it are updated, and a renamed default lakehouse's name in the `.py` header too. A warning says what changed. Notebooks with unsaved changes are left alone, and then show as names that don't match the header.

#### Names That Don't Match the Header

Before an upload or sync, and when a notebook's `<Name>.yaml` or `.py` changes on disk outside the extension (a checkout, pull or merge), the names are checked against the header. The extension never fixes a mismatch on its own: it says where they disagree and offers **Use Header** (write the names from the header), **Use Names** (set the header from the names), or leave both (**Upload As Is**, **Leave**).

### Lakehouses and Environments in Other Workspaces

Uploaded unchanged from Dev to Test, a notebook would still use Dev's lakehouses and environment.

**Recommendations.** New notebooks start without a lakehouse or environment.

- **Lakehouses:** don't attach them. Refer to tables by 3-part names (`Lakehouse.Schema.Table`) in the same workspace, and reach other workspaces through shortcuts.
- **Environments:** use only environments in the notebook's own workspace, and keep them in `src/Environments` so each workspace has its own copy, matched by name on upload. Fabric runs a notebook with an environment from another workspace only if both have the same capacity and network security settings ([Microsoft: Create, configure, and use an environment](https://learn.microsoft.com/fabric/data-engineering/create-and-use-environment)). The [workspace report](workspace.md#environment-uses) lists those used from another workspace.

**On upload**, by default each reference, is pointed at the item with the **same name** and type in the workspace you upload to, much as Microsoft's [fabric-cicd](https://microsoft.github.io/fabric-cicd/) does. Each kind of reference (default lakehouse, other lakehouses, environment) can be set to `keep` its IDs instead, in the [project settings](#project-settings).

- **Your local files keep their IDs**: only the uploaded copy gets the new ones, unless you choose, when uploading, to write them to the local files too. Either way, the notebook counts as unchanged for [Upload Changed](#upload-changed) and compares as the same as the workspace's copy.
- References to items already in the target workspace are left as they are.
- If the target workspace has no item with that name, the reference is kept, with a warning. The log lists every ID changed or kept.
- Code cells are never changed: IDs or paths written in code aren't touched.
- [Source control only](#supported-notebooks) notebooks (Spark SQL, T-SQL, Scala, SparkR) are uploaded as they are.

### Project Settings

The rules are set per kind of reference in `src/fabric-supersat.yaml`, **committed with your notebooks** so everyone uploads with the same rules:

```yaml
# Fabric Supersat notebook settings for this project.
# Commit this file with your notebooks: everyone using the project uploads with these
# settings. Edit them here; your comments and layout are kept.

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
```

- **Created** the first time you download, upload or create a notebook, from your current VS Code settings. After that, edit it in the file.
- **Its values override the VS Code [settings](settings.md)** of the same names; a value removed falls back to the VS Code setting.
- **An invalid value** stops the command with an error naming the setting.
- Used in every mode, [Restricted Mode](diagnostics.md#restricted-mode) included.

## Supported Notebooks

A Fabric notebook has a **notebook language**, which decides where its code runs. "SQL" can mean **Spark SQL** (on a Spark cluster, against lakehouse tables) or **T-SQL** (on a warehouse or SQL analytics endpoint).

| Notebook language | Supported | Local file |
| --- | --- | --- |
| **PySpark** (Python on Spark) | Yes, with Spark SQL cells (`%%sql`) | `<Name>.py` and its `.ipynb` |
| **Python** (Python without Spark) | Yes, with T-SQL cells (`%%tsql`) | `<Name>.py` and its `.ipynb` |
| **Spark SQL**, **T-SQL** | Source control only | `<Name>.sql` |
| **Scala**, **SparkR** | Source control only | `<Name>.scala`, `<Name>.r` |

**Source control only** means the file is kept exactly as Fabric exports it and uploaded as it is. Download, upload, compare, sync, delete and `<Name>.yaml` work as for other notebooks, but there is no `.ipynb`, the file opens as text, upload doesn't point its lakehouse or environment IDs at the target workspace's items, and you create these notebooks in Fabric, not with `Fabric Supersat: Create New Fabric Notebook`.

Notebook names must also work as folder names; rename one in Fabric if it doesn't. Downloading a notebook whose language changed in Fabric replaces its local file with the new kind.

**Built-in resources aren't supported.** Files in a notebook's Built-in resources folder aren't downloaded or uploaded, because Fabric's public API doesn't include them ([Microsoft: Notebooks Resources Folder Support in Git](https://learn.microsoft.com/fabric/data-engineering/notebook-source-control-deployment#notebooks-resources-folder-support-in-git); Microsoft's fabric-cicd has the same limitation, [issue #1095](https://github.com/microsoft/fabric-cicd/issues/1095)). Share code as described below instead.

## Sharing Code Between Notebooks

Keep shared code in Fabric items that can be deployed, not in Built-in resources:

| Notebook language | Share code with | How |
| --- | --- | --- |
| **Python** | Another notebook, loaded with `%run` | Put the shared functions in their own Python notebook (for example, `Common`) in the same workspace, and run `%run Common` in its own cell near the top of each notebook that uses it ([Microsoft: Python experience on notebook](https://learn.microsoft.com/fabric/data-engineering/using-python-experience-on-notebook)). |
| **PySpark** | An Environment | Add the shared code to an [environment](environments.md)'s custom libraries (`Fabric Supersat: Add Environment Custom Library`), attach the environment to the notebook (`Fabric Supersat: Add Notebook Environment`), and `import` it ([Microsoft: Library management in Fabric environments](https://learn.microsoft.com/fabric/data-engineering/environment-manage-library)). |
