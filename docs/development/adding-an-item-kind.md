[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Adding an Item Kind

Notebooks, environments and dataflows are *item kinds*. Each is kept by name in `src/<Folder>/<Name>/`, with its description and workspace folder in `<Name>.yaml` (read with `readItemProperties`, written with `writePropertiesFile`). `<Name>.yaml` is the source of truth like the item's other files: a missing file or key reads as `''` (no description, the workspace root), and upload, the compare commands and `Fabric Supersat: Sync Workspace` treat it as such; there is no "leave Fabric's as it is".

A kind is described in one place, and the shared code loops over the kinds. Tables keyed by `ItemKind` make the type checker list what a new kind still needs.

## Where to Look

| Where | What |
| --- | --- |
| `src/items/kinds.ts` | Start here: add the kind to `ITEM_KINDS` (Fabric type, label, API path, `src/` folder, sync state key, compare cache folder, `rank`). `rank` puts kinds that others refer to first (environments before notebooks): Sync Workspace changes them in that order and deletes in reverse, as do the live tests' cleanup. `KINDS_BY_RANK` is that order, `KINDS_LISTED` the order kinds are shown in. |
| `src/fabric/client.ts` | `listItemsOfKind`, `getItemDefinition`, `updateItemDefinition`, `createItem`, `updateItem` and `deleteItem` work for any kind, by its API path. Definitions count toward `DEFINITION_LIMIT`. |
| `src/items/parts/` | For a kind kept as its definition's parts, byte for byte (as environments and dataflows are): describe it with a `PartsSpec` (which paths are content, which are documented, which are text, YAML or JSON) and use the shared conversion, comparing, hashing and folder code. Its `PartsKind` (`transfer.ts`) adds what downloading and uploading need: the new `<Name>.yaml`, the compare cache, which errors mean Fabric has no definition for an item, what makes an item impossible to upload, and checks of its own before an upload. Examples: `ENVIRONMENT_PARTS` and `ENVIRONMENT_KIND` (`src/environments/`), `DATAFLOW_PARTS` and `DATAFLOW_KIND` (`src/dataflows/`). |
| `src/features/partsItems.ts` | A parts-as-files kind's Download, Download All, Upload and Upload All commands (`registerPartsDownloads`, `registerPartsUploads`, with Upload Changed), its picker, bulk summary and `<Name>.yaml` tidying, worded from its labels. A kind adds what its uploads need (environments: the note that an upload still needs publishing, and the offer to publish). |
| `src/features/partsTools.ts`, `src/items/parts/compare.ts`, `src/items/parts/remote.ts` | A parts-as-files kind's compare, create, delete and delete all commands (`registerPartsTools`, with its new files and what deleting it means in `PartsToolsOptions`), fetching and comparing. A kind compares a JSON part by its own rules with `PartsSpec.jsonNormalise` (dataflows: `queryMetadata.json`'s documented defaults). |
| `src/workspace/state.ts` | Sync state, by the kind's key: `recordItemSync`, `forgetItemSync` and `itemChangedSinceSync` with a content hash the kind defines (`hashParts` for a parts-as-files kind). `onDidRecordSync` events carry the kind. |
| `src/items/compareCache.ts` | The compare cache, with a `CacheCodec` per kind (`partsCache` in `src/items/parts/cache.ts` makes a parts-as-files kind's). |
| `src/workspace/metadata.ts`, `src/workspace/sync.ts` | `compareContent`, `compareItemProperties` and `planSync` are the same for every kind. |
| `src/features/workspaceSync.ts` | Sync Workspace: add the kind's `SyncParticipant` to `PARTICIPANTS` (`undefined` leaves a kind out while it's being built); `partsParticipant` is a parts-as-files kind's. Its hooks are for what is the kind's own (notebooks' name checks and references, environments' offer to publish). If notebooks can refer to the new kind, give it a lower `rank` and have the notebook participant `expect` the ones the sync creates. |
| `src/items/bulk.ts`, `src/items/delete.ts` | Bulk commands and deleting in Fabric. A kind Fabric refuses to delete while in use explains why in `DELETE_REFUSALS`. |
| `src/features/itemProperties.ts` | The description and folder commands: add the kind to `LOCAL_ITEMS`. |
| `package.json`, `schemas/` | The kind's commands, Explorer menu and `<Name>.yaml` schema. The Extension test checks every kind has them. |
| `src/test/live/` | Recipes for the kind's fixtures: add a maker to `API_MAKERS` (`fixtures/run.ts`). |

What the kind's content is, its commands' wording, and its section of the workspace report are the kind's own (`src/notebooks/`, `src/environments/`, `src/dataflows/`).
