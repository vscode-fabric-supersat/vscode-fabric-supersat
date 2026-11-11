[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Adding an Item Kind

Notebooks and environments are *item kinds*. Each is kept by name in `src/<Folder>/<Name>/`, with its description and workspace folder in `<Name>.yaml` (read with `readItemProperties`, written with `writePropertiesFile`). `<Name>.yaml` is the source of truth like the item's other files: a missing file or key reads as `''` (no description, the workspace root), and upload, the compare commands and `Fabric Supersat: Sync Workspace` treat it as such; there is no "leave Fabric's as it is". They share code that takes the kind as a parameter:

- `src/items/kinds.ts`: add the kind to `ItemKind` and `ITEM_KINDS` (Fabric type, API path, `src/` folder, sync state key). The client's `updateItem` and `deleteItem` then work for it.
- Sync state (`src/workspace/state.ts`): `recordItemSync`, `forgetItemSync` and `itemChangedSinceSync` take the kind and a content hash the kind defines (a notebook's `.py` as LF; an environment's `hashEnvironment`). `onDidRecordSync` events carry the kind: listeners for one kind (Fabric Data Engineering's copies, for notebooks) ignore the others.
- Comparing (`src/workspace/metadata.ts`): `compareContent` gives the status from what each side has, with the kind's own equality (line endings ignored for text); `compareItemProperties` compares `<Name>.yaml` with Fabric's.
- `Fabric Supersat: Sync Workspace` planning (`src/workspace/sync.ts`) and bulk commands (`src/items/bulk.ts`), and deleting in Fabric (`src/items/delete.ts`), are the same for every kind.
- `Fabric Supersat: Sync Workspace` runs the kinds in the order `orderSyncSteps` (`src/workspace/sync.ts`) gives: uploads and downloads with items that others refer to first (environments before notebooks), then deletes in reverse, so Fabric never refuses to delete an item still in use. If notebooks can refer to the new kind, list it before them, `expect` the ones it creates on the `ReferenceMapper` (so the check before uploading counts the notebooks they change), and `refresh` the mapper once they exist.

What the kind's content is, and how it's converted to and from Fabric's definition, is the kind's own (`src/notebooks/`, `src/environments/`).
