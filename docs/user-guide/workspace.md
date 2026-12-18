[Fabric Supersat](../../README.md) › User Guide

# Workspace

## Selected Workspace

Commands that work in a Fabric workspace use the *Selected Workspace*. Pick it with `Fabric Supersat: Select Workspace` or the status bar item; if none is selected, the first command that needs one asks. The status bar item's tooltip opens it in the Fabric portal, in your browser (`Fabric Supersat: Open Workspace in Browser`) or, in desktop VS Code versions that have it, the integrated browser (`Fabric Supersat: Open Workspace in Integrated Browser`), which keeps its own sign-in.

Each person on the project picks their own workspace, a shared one or their own dev workspace. It's remembered by **name** only, never its ID:

| Situation | Read from |
| --- | --- |
| A folder is open | `.fabric-supersat/settings.yaml` in that folder (the first folder of a multi-root workspace). |
| No folder open, a read-only folder, or [Restricted Mode](diagnostics.md#restricted-mode) | The user setting `fabric-supersat.workspace.name`. |

The file and the user setting are kept in sync, in the window you change them in, whether you use the command, edit the file or change the setting. Opening a folder copies its workspace to the user setting.

Changing the tenant in `Fabric Supersat: Configure Sign-In` clears the selected workspace, since workspaces belong to a tenant.

### The Workspace ID

Only the workspace's name is saved; its ID is found in Fabric when needed:

- **Name to ID.** The first time a command needs the workspace in a session, the extension lists your workspaces in Fabric and finds the one with that name (ignoring case, as Fabric does). The ID is kept until VS Code restarts, or until you sign in again, sign out, or change the sign-in method, client ID or tenant, so the name you see is always the workspace you work in.
- **No workspace with that name** (it was renamed or deleted, or is in another tenant): the command stops, with a **Select Workspace** button.
- **More than one workspace with that name**: the extension never guesses. It lists just those workspaces, each with its ID, for you to pick, and uses that ID until VS Code restarts (or the sign-in changes). Since only the name is saved, the next session asks again. Renaming the workspaces in Fabric so their names are unique avoids this.
- **Telling them apart.** A workspace that shares its name (ignoring case) with another is shown with the start of its ID, for example `Finance (3f2a9c1e)`, or its whole ID if the starts are the same too. This label is used in the status bar, messages and confirmations (`Fabric Supersat: Delete All Notebooks in Workspace` asks you to type it), the headings of lakehouse and environment pickers, the workspace names in `<Name>.yaml`, and the workspace's local folder, `.fabric-supersat/workspaces/<Workspace Name>/`, so two workspaces never share a report, cache or sync state. A workspace that only starts sharing its name later gets a new folder, so [Upload Changed](notebooks.md#upload-changed) treats its items as changed until they're next synced.

### The .fabric-supersat Folder

Everything the extension keeps for you alone goes in `.fabric-supersat/` in the project folder: settings, reports, caches, logs and your notebooks' `.ipynb` files. It's never meant to be committed: the extension puts a `.gitignore` inside it so git ignores the whole folder, and puts it back (with a warning) if it's changed. It **always asks before creating** the folder; if you say no, nothing is written.

`settings.yaml` is meant to be read and edited by hand; your comments and layout are kept, and saving it changes the selected workspace:

```yaml
# Fabric Supersat settings for this project.
# They are yours only: this folder is ignored by git. Edit them here or with
# Fabric Supersat commands; your comments and layout are kept.

# Name of the selected Fabric workspace, which commands work in.
# Change it with "Fabric Supersat: Select Workspace".
workspace:
  name: "Sales (dev)"
```

With Red Hat's [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml), the file gets autocomplete and warnings. A file with a YAML error is ignored, and never overwritten. The settings shared with the project are in the committed [`src/fabric-supersat.yaml`](settings.md#item-settings) instead.

## Workspace Information

`Fabric Supersat: Refresh Workspace Information` saves what Fabric reports about the selected workspace in `.fabric-supersat/workspaces/<Workspace Name>/`, one folder per workspace:

- `<Workspace Name>.md`, a readable report that opens when the command finishes (see `fabric-supersat.reports.openWhenDone`). It has summaries (item counts, notebooks by language, how notebooks, environments and dataflows compare with `src/`), then the workspace and its Git connection, the folder tree, and each item type: notebooks with their language, lakehouses, environment and comparison; lakehouses' connection strings, OneLake paths and tables; warehouses' connection strings; environments' publish state and comparison; dataflows' comparison, and the staging sets Fabric made for them, newest and old. Then member roles (unless `fabric-supersat.metadata.includeMemberRoles` is off), Spark settings, and copyable lists. Anything Fabric won't show you is listed under **Not available**.
- `<Workspace Name>.json`, the same data for other tools.
- `notebooks-cache/`, `environments-cache/` and `dataflows-cache/`, each item as fetched, for the [compare all commands](sync-and-compare.md#comparing-with-a-workspace).

**Notebook details**, **Environment details** and **Dataflow details**, ticked by default, fetch each item's content to fill in the report, which is slower on large workspaces. They also replace the notebook, environment and dataflow caches, and update the sync state for [Upload Changed](notebooks.md#upload-changed): an item found the same as Fabric's counts as unchanged.

The files are for reading only: no command acts on an ID read from them. The command also refreshes the [items cache](#items-cache).

### Environment Uses

<a id="environment-uses"></a>The report's Environments section ends with a table of every environment in the workspace, in `src/Environments`, or used by a notebook, with what is known to use it (the workspace's notebooks, the notebooks in `src/Notebooks`, and the workspace's default environment), and these checks:

- **⚠ used from another workspace**: Fabric runs such a notebook only if both workspaces have the same capacity and network security settings.
- **⚠ not in `src/Environments`**: it can't be uploaded to another workspace. Download it.
- **no known use**: it may still be used elsewhere, for example by notebooks in other workspaces, which Fabric's API doesn't report. The environment's **Lineage and Impact analysis** view in the Fabric portal lists every item that uses it.

The recommendation: use only environments in the notebook's own workspace, and keep them in `src/Environments`.

## Items Cache

The extension keeps a list of every workspace you can see, with its items and folders, so pickers open at once and IDs can be named without asking Fabric each time. It's saved in `.fabric-supersat/cache/workspace-items.json`, shared by every VS Code window on the project. It feeds the lakehouse, environment and folder pickers, the [names](notebooks.md#lakehouse-and-environment-names) in each notebook's `<Name>.yaml`, the [hover over an ID](notebooks.md#hover-over-an-id), and [comparing lakehouse and environment IDs](sync-and-compare.md#comparing-lakehouse-and-environment-ids).

There is no refresh on a timer, since that would use up Fabric's per-minute request quota. It's refreshed:

- The first time it's needed in a session, and after you sign in.
- When bulk commands start: sync, upload all, download all, and refresh workspace information.
- For one workspace, when an item or name a notebook refers to isn't found in it.
- When you ask: `Fabric Supersat: Refresh Items Cache`, or a picker's refresh button.

Only the last asks you to sign in; the automatic refreshes are skipped without a sign-in. Changing the tenant deletes the cache. Without a project folder, or in [Restricted Mode](diagnostics.md#restricted-mode), it's kept in memory only.

If a window can't save the cache because another holds its lock file for too long (for example, a window that closed while saving), you're asked whether to remove the lock. Remove it only if no other window is saving the cache.
