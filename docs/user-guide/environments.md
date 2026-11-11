[Fabric Supersat](../../README.md) › User Guide

# Environments

Fabric Environments (Spark compute settings and libraries for PySpark notebooks) are kept in your project as files, in source control next to the notebooks that use them, and identified by **name**, as [notebooks](notebooks.md) are: the same files upload to any workspace (for example, Dev, Test and Prod), and **upload overwrites** the environment of the same name in the selected workspace.

## Files

One file per part of the environment's definition, exactly as Fabric sends them ([Microsoft: Environment definition](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/environment-definition)). Every part is optional:

| File | Holds |
| --- | --- |
| `src/Environments/<Name>/Setting/Sparkcompute.yml` | Spark compute settings: pool, runtime version, driver and executor sizes, Spark properties. |
| `src/Environments/<Name>/Libraries/PublicLibraries/environment.yml` | Public libraries (from PyPI or Conda). |
| `src/Environments/<Name>/Libraries/CustomLibraries/<file>` | Custom libraries: `.whl`, `.py`, `.jar` or `.tar.gz`. |
| `src/Environments/<Name>/<Name>.yaml` | The environment's [description and folder](#description-and-folder). |

**Resources** (the environment's Resources folder) aren't downloaded or uploaded: Fabric's API doesn't include them. For code in source control, use custom libraries instead.

## Creating

`Fabric Supersat: Create New Environment` writes a new environment's `Setting/Sparkcompute.yml` with Fabric's defaults; nothing is created in Fabric until you upload it. `Fabric Supersat: Add Environment Custom Library` adds a new `.py` module to its custom libraries; copy `.whl`, `.jar` and `.tar.gz` files in yourself.

## Deleting

`Fabric Supersat: Delete Environment` deletes it **Local Only**, **Workspace Only** or **Both**, as [notebooks](notebooks.md#deleting) are deleted. Fabric won't delete an environment a notebook uses, or the workspace's default environment: the warning lists its known uses, and points to the environment's **Lineage and Impact analysis** view in the Fabric portal for the rest. `Fabric Supersat: Delete All Environments in Workspace` deletes every environment there, after you confirm and type the workspace name, skipping any Fabric refuses.

## Downloading and Uploading

- **Downloading** (`Fabric Supersat: Download Environment`, `Fabric Supersat: Download All Environments`) gets the environment as last saved in Fabric, including saved changes not yet published. Downloading again replaces the files, after asking (Download All asks once whether to replace or skip those you have); files Fabric no longer has are deleted, so the folder matches Fabric. Other files you add, and your comments in `<Name>.yaml`, are kept.
- **Uploading** (`Fabric Supersat: Upload Environment`, `Fabric Supersat: Upload All Environments`) saves open files first and asks before changing anything. It replaces the environment's definition with the files under `Setting/` and `Libraries/`, or creates the environment. A custom library deleted locally is removed in Fabric. Upload All offers to upload only those [changed](notebooks.md#upload-changed).
- **The Spark pool is uploaded as it is**, by ID. If it isn't one of the target workspace's custom pools, the confirmation says so.
- **Notebooks use an upload only once it's [published](#publishing).**

## Comparing and Syncing

`Fabric Supersat: Compare Environment with Workspace` and `Fabric Supersat: Compare All Environments with Workspace` show how environments differ from the selected workspace's. Only the files under `Setting/` and `Libraries/` count: the YAML files by their content (quotes, key order and comments don't count), custom libraries byte for byte. Picking an environment that differs lists its differing files, to open in a diff.

`Fabric Supersat: Sync Workspace` uploads, downloads and deletes them, with notebooks, to bring the two into line. See [Syncing and Comparing with a Workspace](sync-and-compare.md).

## Description and Folder

`src/Environments/<Name>/<Name>.yaml` holds the environment's description and [workspace folder](notebooks.md#notebook-folders), and works as a [notebook's](notebooks.md#description-and-folder) does (without lakehouse and environment names).

## Publishing

An upload saves the changes in Fabric, as saving in the Fabric portal does: notebooks use them only once the environment is **published**. After an upload, the message offers **Publish**; `Fabric Supersat: Publish Environment` publishes any environment in the selected workspace.

- Publishing applies to every notebook using the environment, for everyone using the workspace.
- It can take many minutes; a progress notification shows its state. Cancelling it only stops watching.
- If publishing fails, open the environment in the Fabric portal to see why: Fabric's API doesn't say.
