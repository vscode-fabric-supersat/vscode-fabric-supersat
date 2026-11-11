[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Files for People: YAML

Files the extension writes for people to read and edit (`.fabric-supersat/settings.yaml`, `src/fabric-supersat.yaml` and each item's `<Name>.yaml`) are YAML, with the `.yaml` extension.

## Where to Look

| Where | What |
| --- | --- |
| `src/util/yamlFile.ts` | Reading and updating them: `updateYamlFile` keeps comments and layout, a new file starts from a commented template, and a file with YAML errors is never overwritten (`YamlFileError`). |
| `src/notebooks/files.ts` | `writeItemYaml`, for an item's `<Name>.yaml`: a file left setting nothing is deleted, or the user is asked (`noteEmptiedFile`, `src/items/emptiedFiles.ts`). Saves in the editor go through `deleteIfEmptied`. |
| `schemas/` | A JSON schema per file, registered under `yamlValidation` in `package.json`. |

## Rules

- **Read and write them only through `src/util/yamlFile.ts`**, so they all behave the same way. Read values with the typed accessors, such as `YamlFile.getString`: strings are written double-quoted, so IDs, names and dates are never read back as numbers or booleans.
- **Write an item's `<Name>.yaml` only through `writeItemYaml`.** Downloads remove a key rather than write `""`.
- **Give each file a schema**, so people with Red Hat's YAML extension get autocomplete, hover descriptions and typo warnings. Put the explanation in each property's `description` (that's what the hover shows), keep `additionalProperties: false` so typos are flagged, and add new keys when a feature adds them.
- **Local, per-person files go in `.fabric-supersat/`**, which git ignores through the `.gitignore` the extension creates there.
