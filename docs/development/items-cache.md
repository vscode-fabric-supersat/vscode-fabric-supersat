[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# The Items Cache

The items cache is every workspace the user can see, with all its items (of every type) and folders, as last listed from Fabric. It lets the extension show and use items without asking Fabric each time:

- **Pickers** for lakehouses, environments and folders list it at once, with a refresh button.
- **Names for IDs**: the lakehouse and environment names in each notebook's `<Name>.yaml`, the lakehouse and warehouse names in each dataflow's, and the hover over a header's or a `mashup.pq`'s IDs.
- **Uploads** point lakehouse, warehouse and environment IDs at the target workspace's items of the same name, and **comparisons** go by what an upload would send.
- **Renames** in Fabric, seen when it's refreshed, update the names in `<Name>.yaml`.

It's held in memory and saved in `.fabric-supersat/cache/workspace-items.json`, shared by every VS Code window on the project: each window rereads the file when another wrote it, and changes it holding a lock file. Without a folder, or in Restricted Mode, it's kept in memory only.

It's refreshed on first use in a session, after signing in, at the start of bulk commands, for one workspace when an ID isn't found in it, and when the user asks; never at startup or on a timer, since a full refresh costs 1 + 2 requests per workspace from the per-minute quota. The user guide's [Items Cache](../user-guide/workspace.md#items-cache) has the user's view.

## Where to Look

| Where | What |
| --- | --- |
| `src/items/itemsCache.ts` | The cache: refreshes, the shared file and its lock, renames (`onDidRename`). |
| `src/items/cache.ts` | Its pure parts: file format, lookups, grouping for pickers, `findRenames`, `workspaceLabels`. |
| `src/features/itemProperties.ts` | `pickFromCache`, for every lakehouse, environment and folder picker. |
| `src/notebooks/referenceNames.ts` | The lakehouse and environment names in `<Name>.yaml`, and applying them to the header. |
| `src/features/namesSync.ts` | What notebooks and dataflows share: saving `<Name>.yaml`, watching for changes on disk, and checking names against the content (`NamesKind`). |
| `src/features/notebookNames.ts` | The notebooks' side: `checkNotebookNames`, `resolveNameMismatches`. |
| `src/dataflows/referenceNames.ts`, `src/features/dataflowNames.ts` | The same for a dataflow's `mashup.pq` (renames included), and Use Current Workspace. |
| `src/features/notebookRenames.ts` | Applying renames the cache saw to `<Name>.yaml` and the header. |
| `src/notebooks/notebookQueue.ts` | One queue per notebook for everything that reads or changes its names and header together. |
| `src/notebooks/knownText.ts` | Telling the extension's own writes and editor saves apart from outside changes. |
| `src/features/headerHover.ts`, `src/notebooks/headerHover.ts`, `src/dataflows/mashupHover.ts` | The hover over a header's or a `mashup.pq`'s IDs. |
| `src/notebooks/references.ts`, `src/dataflows/references.ts` | Upload's `ReferenceMapper` and `DataflowReferenceMapper`. |
| `src/workspace/metadata.ts` | `compareWithLocal`, comparing by what an upload would send. |

## Rules

- **Use the cache, not new listing requests**, wherever a command needs items or folders to pick from or names for IDs: `items.workspaces()`, `items.findById()`, and `pickFromCache` for pickers. The first two never ask to sign in.
- **Anything that runs without the user asking** (a hover, a decoration) uses `items.cached()`: the cache as it is, with no refresh and no requests.
- **Automatic refreshes use `refreshInBackground`**; only the user's own requests pass `interactive: true`. Don't add a timer: a refresh costs 1 + 2N requests from the per-minute quota.
- **Wherever the extension writes a notebook header**, call `writeReferenceNames` (`src/notebooks/files.ts`) with the cache as its `NameLookup`, and write through `noteOwnWrite` so watchers ignore it. For a dataflow's `mashup.pq`, `writeDataflowNames` (`src/dataflows/files.ts`).
- **A new upload path** checks names first (`resolveNameMismatches`, `resolveDataflowNameMismatches`) and gives its `ReferenceMapper` both the cache's listing and its lookup.
- **Wherever notebooks are compared**, pass a `ReferenceComparer`, so every comparison agrees on what is `Same`.
- **Work on a notebook's names and header together runs in its `notebookQueue`** (a dataflow's in `dataflowQueue`), using the cache only through it. Rename listeners mustn't wait for a refresh.
- **Name a workspace by its label** wherever it's shown: `workspaceLabels`, `WorkspaceService.selectedLabel`, or `workspaceLabel(workspace)` in messages. Keep `workspace.name` for local state, caches and history.
