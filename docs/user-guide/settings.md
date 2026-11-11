[Fabric Supersat](../../README.md) › User Guide

# Settings

Open them with `Fabric Supersat: Open Settings`. Sign-in settings are deliberately not VS Code settings (see [Signing in to Fabric](sign-in.md)).

| Setting | Default | Does |
| --- | --- | --- |
| `fabric-supersat.workspace.name` | `""` | The [selected workspace](workspace.md#selected-workspace)'s name, kept in sync with `.fabric-supersat/settings.yaml`. User (application) scope. |
| `fabric-supersat.downloads.openWhenDone` | `true` | Opens what `Fabric Supersat: Download Notebook` got and shows what `Fabric Supersat: Download Environment` got in the Explorer. Off: a notification offers to (**Open Notebook**, **Show in Explorer**). `Fabric Supersat: Download All Notebooks` and `Fabric Supersat: Download All Environments` never open anything. |
| `fabric-supersat.reports.openWhenDone` | `true` | Opens the [workspace information](workspace.md#workspace-information) and [format test](diagnostics.md#testing-notebook-formats) reports when they're written. Off: a notification offers to (**Open Report**). |
| `fabric-supersat.metadata.includeMemberRoles` | `true` | Includes member roles (names and email addresses) in [workspace information](workspace.md#workspace-information). |
| `fabric-supersat.diagnostics.logToFiles` | `true` | Keeps the [diagnostic files](diagnostics.md#diagnostic-files) in `.fabric-supersat/diagnostics/`. |
| `fabric-supersat.notebooks.pythonVersion` | `"3.12"` | The Python version of new Python (non-Spark) notebooks, such as `3.11`. Doesn't apply to PySpark notebooks, which use their Spark runtime's version, or change existing notebooks. |
| `fabric-supersat.notebooks.upload.defaultLakehouse` | `replace` | `replace` or `keep`: on upload, points the default lakehouse at the target workspace's lakehouse of the same name, or leaves it as it is. |
| `fabric-supersat.notebooks.upload.otherLakehouses` | `replace` | The same for the other attached lakehouses. |
| `fabric-supersat.notebooks.upload.environment` | `replace` | The same for the environment. |

The `fabric-supersat.notebooks.*` settings are overridden by the project's committed `src/fabric-supersat.yaml` (see [Lakehouses and Environments in Other Workspaces](notebooks.md#lakehouses-and-environments-in-other-workspaces)).
