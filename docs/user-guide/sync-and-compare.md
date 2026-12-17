[Fabric Supersat](../../README.md) › User Guide

# Syncing and Comparing with a Workspace

## Syncing with a Workspace

`Fabric Supersat: Sync Workspace` brings the selected workspace and `src/Notebooks`, `src/Environments` and `src/Dataflows` into line, in the direction you pick:

| Direction | Different | Only Local | Only in Fabric |
| --- | --- | --- | --- |
| **Make the workspace match src/** | Uploaded, overwriting Fabric's | Created in Fabric | Deleted in Fabric |
| **Make src/ match the workspace** | Downloaded, replacing the local files | Local files deleted | Downloaded |

1. **It checks** that each notebook's lakehouse and environment [names match its header](notebooks.md#names-that-dont-match-the-header), and each dataflow's lakehouse and warehouse [names its mashup.pq](dataflows.md#lakehouse-and-warehouse-names), and asks what to do about any that don't.
2. **It fetches every notebook, environment and dataflow from Fabric**, so it never acts on an out-of-date copy, and [compares](#comparing-with-a-workspace) them, description and folder included. Making `src/` match the workspace includes the lakehouse, warehouse and environment IDs, so notebooks and dataflows whose IDs differ are downloaded.
3. **It lists what would change**, each with its diff, all ticked. Untick any to leave them alone.
4. **It asks you to confirm**, then uploads, downloads and deletes exactly as the upload, download and delete commands do. Changes run in an order that keeps notebooks and their environments consistent. One failure doesn't stop the rest.

Unsupported notebooks, items that couldn't be fetched, and items with unsaved changes that can't be saved are left alone and listed in the log.

Each upload, download and delete works as described in [Notebooks](notebooks.md#downloading-and-uploading), [Environments](environments.md#downloading-and-uploading) and [Dataflows](dataflows.md#downloading-and-uploading). Uploaded environments afterwards need [publishing](environments.md#publishing), which the final message offers.

## Comparing with a Workspace

`Fabric Supersat: Compare All Notebooks with Workspace` and `Fabric Supersat: Compare Notebook with Workspace` compare the notebooks in `src/Notebooks` with the selected workspace's (for environments and dataflows, see [Environments](environments.md#comparing-and-syncing) and [Dataflows](dataflows.md#comparing-and-syncing)). Neither changes anything: to act on the differences, use [Sync Workspace](#syncing-with-a-workspace).

Each notebook is **Different**, **Only in Fabric**, **Only Local**, **Not Supported**, **Not Fetched** or **Same**. It's the same when downloading it would write exactly your file, or uploading your file would send exactly Fabric's. Line endings don't count.

- **Compare All** uses the notebooks cached by the last `Fabric Supersat: Refresh Workspace Information`, so it's quick and sends no requests for them; its title says how up to date the cache is, and its refresh button refreshes and compares again. Pick a notebook to open its diff, Fabric's version on the left.
- **Compare Notebook** (the compare button in the notebook toolbar) fetches the open notebook from Fabric there and then, and opens a diff if they differ.

**Description and folder.** A notebook's description and [workspace folder](notebooks.md#notebook-folders) in Fabric are compared with its `<Name>.yaml` too, and shown next to its status (for example, **Same · description differs**). The properties button opens the `<Name>.yaml` diff.

### Comparing Lakehouse and Environment IDs

<a id="comparing-lakehouse-and-environment-ids"></a>By default, uploading a notebook **replaces** each of its lakehouse and environment references with the item of the same name and type in the workspace you upload to, in the uploaded copy only. A reference with no such item there is kept. Each kind of reference can be set to **keep** its IDs (see [Lakehouses and Environments in Other Workspaces](notebooks.md#lakehouses-and-environments-in-other-workspaces)). Result: a notebook uploaded from Dev to Test has Test's IDs in Test by default, while your local file keeps Dev IDs or optionally the replaced IDs can be written to the local files. The compare commands, Sync Workspace and the workspace report compare such a notebook by what uploading it would send:

- **Same**, with the note *IDs differ only as upload changes them*, when uploading your file would send exactly Fabric's.
- **Different**, saying how its lakehouses and environment differ by name, when it would attach other items than Fabric's copy has.
- With a setting that keeps IDs (`keep`), IDs that differ make the notebook **Different**.

The diff still shows your file as it is, IDs included.
