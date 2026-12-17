[Fabric Supersat](../../README.md) › User Guide

# Settings

Open them with `Fabric Supersat: Open Settings`. Sign-in settings are deliberately not VS Code settings (see [Signing in to Fabric](sign-in.md)).

| Setting | Default | Does |
| --- | --- | --- |
| `fabric-supersat.workspace.name` | `""` | The [selected workspace](workspace.md#selected-workspace)'s name, kept in sync with `.fabric-supersat/settings.yaml`. User (application) scope. |
| `fabric-supersat.downloads.openWhenDone` | `true` | Opens what `Fabric Supersat: Download Notebook` got and shows what `Fabric Supersat: Download Environment` and `Fabric Supersat: Download Dataflow` got in the Explorer. Off: a notification offers to (**Open Notebook**, **Show in Explorer**). `Fabric Supersat: Download All Notebooks`, `Fabric Supersat: Download All Environments` and `Fabric Supersat: Download All Dataflows` never open anything. |
| `fabric-supersat.reports.openWhenDone` | `true` | Opens the [workspace information](workspace.md#workspace-information) and [format test](diagnostics.md#testing-notebook-formats) reports when they're written. Off: a notification offers to (**Open Report**). |
| `fabric-supersat.metadata.includeMemberRoles` | `true` | Includes member roles (names and email addresses) in [workspace information](workspace.md#workspace-information). |
| `fabric-supersat.diagnostics.logToFiles` | `true` | Keeps the [diagnostic files](diagnostics.md#diagnostic-files) in `.fabric-supersat/diagnostics/`. |
| `fabric-supersat.notebooks.pythonVersion` | `"3.12"` | The Python version of new Python (non-Spark) notebooks, such as `3.11`. Doesn't apply to PySpark notebooks, which use their Spark runtime's version, or change existing notebooks. |
| `fabric-supersat.notebooks.upload.defaultLakehouse` | `replace` | `replace` or `keep`: on upload, points the default lakehouse at the target workspace's lakehouse of the same name, or leaves it as it is. |
| `fabric-supersat.notebooks.upload.otherLakehouses` | `replace` | The same for the other attached lakehouses. |
| `fabric-supersat.notebooks.upload.environment` | `replace` | The same for the environment. |
| `fabric-supersat.dataflows.upload.lakehouses` | `replace` | `replace` or `keep`: on upload, points the lakehouses a dataflow's `mashup.pq` refers to by ID at the target workspace's lakehouses of the same name, or leaves them. See [Dataflows](dataflows.md#lakehouses-and-warehouses). |
| `fabric-supersat.dataflows.upload.warehouses` | `replace` | The same for warehouses. |

The `fabric-supersat.notebooks.*` and `fabric-supersat.dataflows.*` settings are overridden by the project's [item settings](#item-settings).

## Item Settings

`src/fabric-supersat.yaml` sets how [notebooks](notebooks.md#lakehouses-and-environments-in-other-workspaces) and [dataflows](dataflows.md#lakehouses-and-warehouses) upload, **committed with them** so everyone uploads with the same rules:

```yaml
# Fabric Supersat item settings for this project.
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
```

- **Created** the first time you download, upload or create a notebook, or download or upload a dataflow, from your current VS Code settings. After that, edit it in the file.
- **Its values override the VS Code settings** above of the same names; a value removed falls back to the VS Code setting.
- **An invalid value** stops the command with an error naming the setting.
- Used in every mode, [Restricted Mode](diagnostics.md#restricted-mode) included.
