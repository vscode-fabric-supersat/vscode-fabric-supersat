[Fabric Supersat](../../README.md) › User Guide

# Dataflows

Fabric Dataflows Gen2 are kept in your project as files, in source control, and identified by **name**, as [notebooks](notebooks.md) and [environments](environments.md) are: the same files upload to any workspace, and **upload overwrites** the dataflow of the same name in the selected workspace. Only dataflows with **CI/CD support** can be kept: Fabric gives no definition for others.

## Files

One file per part of the dataflow's definition, exactly as Fabric sends them ([Microsoft: Dataflow definition](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/dataflow-definition)):

| File | Holds |
| --- | --- |
| `src/Dataflows/<Name>/mashup.pq` | The M code: every query, as one document. |
| `src/Dataflows/<Name>/queryMetadata.json` | Query options and metadata, such as query groups and which queries load. |
| `src/Dataflows/<Name>/<transform>.mdf` | Mapping Data Flow transforms, if the dataflow has any. |
| `src/Dataflows/<Name>/<Name>.yaml` | The dataflow's [description and folder](#description-and-folder), and the [names](#lakehouse-and-warehouse-names) of the lakehouses and warehouses it refers to. |

## Downloading and Uploading

- **Downloading** (`Fabric Supersat: Download Dataflow`, `Fabric Supersat: Download All Dataflows`) gets the dataflow as saved in Fabric. Downloading again replaces the files, after asking (Download All asks once whether to replace or skip those you have); files Fabric no longer has are deleted, so the folder matches Fabric. Other files you add, and your comments in `<Name>.yaml`, are kept. A dataflow without CI/CD support is skipped, saying why.
- **Uploading** (`Fabric Supersat: Upload Dataflow`, `Fabric Supersat: Upload All Dataflows`) saves open files first and asks before changing anything. It replaces the dataflow's definition with `mashup.pq`, `queryMetadata.json` and any `.mdf` files, or creates the dataflow; both `mashup.pq` and `queryMetadata.json` are needed. The upload takes effect at once: there is nothing to publish. Upload All offers to upload only those [changed](notebooks.md#upload-changed).
- **Lakehouse and warehouse IDs** in `mashup.pq` are pointed at the selected workspace's items: see [Lakehouses and Warehouses](#lakehouses-and-warehouses).

## Creating and Deleting

`Fabric Supersat: Create New Dataflow` writes a new dataflow's files as Fabric makes a new one (an empty `mashup.pq`, fast copy and native queries off); nothing is created in Fabric until you upload it. `Fabric Supersat: Delete Dataflow` deletes it **Local Only**, **Workspace Only** or **Both**, as [notebooks](notebooks.md#deleting) are deleted, and `Fabric Supersat: Delete All Dataflows in Workspace` deletes every dataflow there, after you confirm and type the workspace name.

### Staging Items

Fabric makes a staging set in a workspace for its dataflows: a lakehouse (with its SQL analytics endpoint) and a warehouse, named with the time they were made (`StagingLakehouseForDataflows_…`, `StagingWarehouseForDataflows_…`). One set serves every dataflow there, hidden in the workspace. Once all the dataflows are deleted, Fabric shows the set and leaves it there, and the next dataflow gets a new set.

`Fabric Supersat: Delete Old Dataflow Staging Items` lists the selected workspace's old sets, every set but the newest (or every set, if the workspace has no dataflows), with each set's lakehouse tables and, marked beta, the dataflows Fabric's Item Relations API links it to. The [workspace report](workspace.md#workspace-information) lists the sets too. Nothing is ticked: tick the sets to delete. While the workspace has dataflows, the newest set (and any made within 3 minutes of it: several dataflows made at once can make more than one) is kept, and can't be picked; the workspace is listed again just before deleting, so a set that has become the newest meanwhile isn't deleted. Deleting a set deletes everything in it, including any data someone put there; its lakehouse files and warehouse contents aren't checked. You confirm, then type the workspace name.

## Comparing and Syncing

`Fabric Supersat: Compare Dataflow with Workspace` and `Fabric Supersat: Compare All Dataflows with Workspace` show how dataflows differ from the selected workspace's: `mashup.pq` as text (line endings aside), `queryMetadata.json` by its settings, and `.mdf` files by their JSON content. Fabric leaves out a setting of `queryMetadata.json` that has its default value when it saves the file (for example `"allowFastCopy": true`), so a file that spells it out compares the same as Fabric's without it; a value that isn't the default, such as `"allowFastCopy": false`, is a difference. Picking a dataflow that differs lists its differing files, to open in a diff.

`Fabric Supersat: Sync Workspace` uploads, downloads and deletes them, with notebooks and environments, to bring the two into line. See [Syncing and Comparing with a Workspace](sync-and-compare.md).

## Lakehouses and Warehouses

A query reads from a lakehouse or warehouse (a source), or writes to one (a data destination, in a hidden `<Query>_DataDestination` query). Fabric writes each by ID in `mashup.pq`: the workspace's ID, then the item's.

**On upload**, each is pointed at the item of the same name in the selected workspace, and its workspace ID at that workspace, so the same files upload to Dev, Test and Prod; only those IDs change in what is sent, and your files keep theirs. One with no item of that name there is uploaded as it is, with a warning. [Settings](settings.md) `fabric-supersat.dataflows.upload.lakehouses` and `.warehouses` (or `dataflows.upload` in the [item settings](settings.md#item-settings)) can `keep` them instead. Comparing and syncing compare what an upload would send, so IDs the upload changes aren't a difference.

**Destinations in the current workspace.** When you pick a destination in the portal's "current workspace" mode, Fabric writes it by name, with no IDs (`workspaceId = "."`, then `lakehouseName` or `displayName`): it works in whichever workspace the dataflow is in, and an upload leaves it as it is. `Fabric Supersat: Use Current Workspace for Dataflow Destinations` (also in the Explorer, under **Fabric Supersat**) and `Fabric Supersat: Use Current Workspace for All Dataflow Destinations` rewrite a dataflow's destinations by ID that way, those in the selected workspace, naming each item from the items cache; one in another workspace stays by ID, saying why. Sources are left as they are. Upload to apply it in Fabric.

### Lakehouse and Warehouse Names

`lakehouses` and `warehouses` in `<Name>.yaml` name, by query and with their workspace, what `mashup.pq` refers to by ID, so you can see what a dataflow uses:

```yaml
lakehouses:
  - query: "Orders_DataDestination"
    name: "Bronze"
    workspace: "Sales (dev)"
```

They work as a [notebook's names](notebooks.md#lakehouse-and-environment-names) do: written when you download or sync a dataflow; saving a changed name points that query at the item of that name (its IDs in `mashup.pq`, nothing else); updated when the items cache sees an item or workspace renamed; and checked before an upload or sync and when the files change on disk, offering **Use mashup.pq** (write the names from it), **Use Names** (set its IDs from them), or leave both. A query that refers to two items of one kind has an entry for each, in order. Destinations in the current workspace have no entry: `mashup.pq` already names their item. The names are never sent to Fabric.

In `mashup.pq`, hover over a lakehouse, warehouse or workspace ID to see what it is (name, type, workspace, and the queries that use it), from the items cache as it is, as in a [notebook's header](notebooks.md#hover-over-an-id).

## Description and Folder

`src/Dataflows/<Name>/<Name>.yaml` holds the dataflow's description and [workspace folder](notebooks.md#notebook-folders), and works as a [notebook's](notebooks.md#description-and-folder) does.
