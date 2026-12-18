[Fabric Supersat](../../README.md) › User Guide

# Commands

Run them from the Command Palette (Ctrl+Shift+P or Cmd+Shift+P). **Where** says where else a command is: the notebook editor toolbar (a button, or its **…** menu), the editor title when a notebook's file is open as text, the Explorer's right-click menu (most under **Fabric Supersat**), or the status bar item. Commands that change a local file change only that file: the change reaches Fabric when you upload. Commands that work on many items (download all, upload all, refresh workspace information, sync) work on several at once and can be cancelled.

| Command | Description | Where |
| --- | --- | --- |
| `Fabric Supersat: Add Environment Custom Library` | Creates a new Python module in an environment's custom libraries, for notebooks to `import` once the environment is uploaded and published. See [Environments](environments.md). | Explorer |
| `Fabric Supersat: Add Item Description` | Sets a notebook's, environment's or dataflow's description in its `<Name>.yaml`. See [Description and Folder](notebooks.md#description-and-folder). | Toolbar **…**, Explorer |
| `Fabric Supersat: Add Item Folder` | Sets the [workspace folder](notebooks.md#notebook-folders) a notebook, environment or dataflow goes in, in its `<Name>.yaml`. See [Description and Folder](notebooks.md#description-and-folder). | Toolbar **…**, Explorer |
| `Fabric Supersat: Add Notebook Default Lakehouse` | Sets a notebook's default lakehouse, picked from any of your workspaces. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Add Notebook Environment` | Attaches an environment to a notebook, picked from any of your workspaces. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Add Notebook Other Lakehouse` | Attaches other lakehouses to a notebook, picked from any of your workspaces. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Clear and Run All` | Clears every cell's outputs in the open notebook, then runs all its cells. See [Notebooks](notebooks.md). | Toolbar only |
| `Fabric Supersat: Compare All Dataflows with Workspace` | Lists how every dataflow in `src/Dataflows` compares with the selected workspace's, from the last workspace information refresh, and opens the diff of the one you pick. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Compare All Environments with Workspace` | Lists how every environment in `src/Environments` compares with the selected workspace's, from the last workspace information refresh, and opens the diff of the one you pick. See [Environments](environments.md). | |
| `Fabric Supersat: Compare All Notebooks with Workspace` | Lists how every notebook in `src/Notebooks` compares with the selected workspace's, from the last workspace information refresh, and opens the diff of the one you pick. See [Comparing with a Workspace](sync-and-compare.md#comparing-with-a-workspace). | |
| `Fabric Supersat: Compare Dataflow with Workspace` | Compares a dataflow with its current version in the selected workspace, and opens a diff if they differ. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Compare Environment with Workspace` | Compares an environment with its current version in the selected workspace, and opens a diff if they differ. See [Environments](environments.md). | |
| `Fabric Supersat: Compare Notebook with Workspace` | Compares the open notebook with its current version in the selected workspace, and opens a diff if they differ. See [Comparing with a Workspace](sync-and-compare.md#comparing-with-a-workspace). | Toolbar, editor title |
| `Fabric Supersat: Configure Sign-In` | Shows and changes the sign-in method, app registration client ID and tenant. See [Signing in to Fabric](sign-in.md). | |
| `Fabric Supersat: Create New Dataflow` | Creates a new dataflow in `src/Dataflows`, as Fabric makes a new one. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Create New Environment` | Creates a new environment in `src/Environments` with Fabric's default settings. See [Environments](environments.md). | |
| `Fabric Supersat: Create New Fabric Notebook` | Creates a new PySpark or Python notebook in `src/Notebooks`. See [Notebooks](notebooks.md). | |
| `Fabric Supersat: Delete All Dataflows in Workspace` | Deletes every dataflow in the selected workspace, for everyone using it, after you confirm and type the workspace name. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Delete All Environments in Workspace` | Deletes every environment in the selected workspace, for everyone using it, after you confirm and type the workspace name. See [Environments](environments.md). | |
| `Fabric Supersat: Delete All Notebooks in Workspace` | Deletes every notebook in the selected workspace, for everyone using it, after you confirm and type the workspace name. See [Deleting a notebook](notebooks.md#deleting). | |
| `Fabric Supersat: Delete Dataflow` | Deletes a dataflow locally, in the workspace, or both. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Delete Environment` | Deletes an environment locally, in the workspace, or both. See [Environments](environments.md). | |
| `Fabric Supersat: Delete Notebook` | Deletes a notebook locally, in the workspace, or both. See [Deleting a notebook](notebooks.md#deleting). | Toolbar **…**, Explorer |
| `Fabric Supersat: Delete Old Dataflow Staging Items` | Deletes the old staging lakehouses and warehouses Fabric left in the selected workspace for its dataflows, those you pick, after you confirm and type the workspace name. The newest set is kept while the workspace has dataflows. See [Staging Items](dataflows.md#staging-items). | |
| `Fabric Supersat: Download All Dataflows` | Downloads every dataflow in the selected workspace into `src/Dataflows`, skipping those without CI/CD support. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Download All Environments` | Downloads every environment in the selected workspace into `src/Environments`. See [Environments](environments.md). | |
| `Fabric Supersat: Download All Notebooks` | Downloads every [supported](notebooks.md#supported-notebooks) notebook in the selected workspace into `src/Notebooks`. See [Notebooks](notebooks.md). | |
| `Fabric Supersat: Download Dataflow` | Downloads a dataflow from the selected workspace into `src/Dataflows`. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Download Environment` | Downloads an environment from the selected workspace into `src/Environments`. See [Environments](environments.md). | |
| `Fabric Supersat: Download Notebook` | Downloads a notebook from the selected workspace into `src/Notebooks`. See [Notebooks](notebooks.md). | |
| `Fabric Supersat: Log Fabric Data Engineering Structure` | Diagnostic: writes Fabric Data Engineering's work folder layout to a shareable file. Desktop only. See [Running Notebooks with Fabric Data Engineering](fabric-data-engineering.md). | |
| `Fabric Supersat: Open Settings` | Opens the Settings editor filtered to this extension's settings. See [Settings](settings.md). | |
| `Fabric Supersat: Open Workspace in Browser` | Opens the selected workspace in the Fabric portal in your browser. See [Selected Workspace](workspace.md#selected-workspace). | Status bar tooltip |
| `Fabric Supersat: Open Workspace in Integrated Browser` | Opens the selected workspace in the Fabric portal in VS Code's integrated browser. Desktop only. See [Selected Workspace](workspace.md#selected-workspace). | Status bar tooltip |
| `Fabric Supersat: Publish Environment` | Publishes an environment in the selected workspace, so notebooks use its saved changes. See [Environments](environments.md). | Offered after an upload |
| `Fabric Supersat: Refresh Items Cache` | Lists every workspace you can see, with its items and folders, again from Fabric. See [Items Cache](workspace.md#items-cache). | |
| `Fabric Supersat: Refresh Workspace Information` | Writes a report on everything readable about the selected workspace, and caches its notebooks, environments and dataflows for comparing. See [Workspace Information](workspace.md#workspace-information). | |
| `Fabric Supersat: Remove Item Description` | Removes a notebook's, environment's or dataflow's description from its `<Name>.yaml`. See [Description and Folder](notebooks.md#description-and-folder). | Toolbar **…**, Explorer |
| `Fabric Supersat: Remove Item Folder` | Removes a notebook's, environment's or dataflow's folder from its `<Name>.yaml`, so it goes in the workspace root. See [Description and Folder](notebooks.md#description-and-folder). | Toolbar **…**, Explorer |
| `Fabric Supersat: Remove Notebook Default Lakehouse` | Removes a notebook's default lakehouse, or keeps it attached as another lakehouse. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Remove Notebook Environment` | Detaches a notebook's environment. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Remove Notebook Other Lakehouse` | Detaches other lakehouses from a notebook. See [Lakehouses and Environments](notebooks.md#lakehouses-and-environments). | Toolbar **…**, Explorer |
| `Fabric Supersat: Save and Upload Notebook` | Saves the open notebook and uploads it to the selected workspace, replacing the notebook with the same name or creating it. See [Notebooks](notebooks.md). | Toolbar, editor title |
| `Fabric Supersat: Select Workspace` | Picks the workspace that commands work in. See [Selected Workspace](workspace.md#selected-workspace). | Status bar |
| `Fabric Supersat: Show Log` | Opens the extension's log in the Output panel. See [Diagnostics](diagnostics.md). | |
| `Fabric Supersat: Sign In to Fabric` | Signs in with the configured method and shows the account. See [Signing in to Fabric](sign-in.md). | |
| `Fabric Supersat: Sign Out of Fabric` | Forgets a pasted token, or tells you how to sign out for the other methods. See [Signing in to Fabric](sign-in.md). | |
| `Fabric Supersat: Stop Using Fabric Data Engineering` | Points Fabric Data Engineering back at its previous work folder. Desktop only. See [Running Notebooks with Fabric Data Engineering](fabric-data-engineering.md). | |
| `Fabric Supersat: Switch Between .py and .ipynb` | Opens the open notebook's other file in its place. See [Notebooks](notebooks.md). | Toolbar, editor title |
| `Fabric Supersat: Sync Workspace` | Makes the selected workspace match `src/`, or `src/` match the workspace, after showing what would change. See [Syncing with a Workspace](sync-and-compare.md#syncing-with-a-workspace). | |
| `Fabric Supersat: Test Notebook Formats` | Checks the extension's format conversions against Fabric's own exports of every notebook in the selected workspace, and writes a report. See [Testing Notebook Formats](diagnostics.md#testing-notebook-formats). | |
| `Fabric Supersat: Upload All Dataflows` | Uploads every dataflow in `src/Dataflows` to the selected workspace, or only those [changed](notebooks.md#upload-changed). See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Upload All Environments` | Uploads every environment in `src/Environments` to the selected workspace, or only those [changed](notebooks.md#upload-changed). See [Environments](environments.md). | |
| `Fabric Supersat: Upload All Notebooks` | Uploads every notebook in `src/Notebooks` to the selected workspace, or only those [changed](notebooks.md#upload-changed). See [Notebooks](notebooks.md). | |
| `Fabric Supersat: Upload Dataflow` | Uploads a dataflow to the selected workspace, replacing the one with the same name or creating it. See [Dataflows](dataflows.md). | |
| `Fabric Supersat: Upload Environment` | Uploads an environment to the selected workspace, replacing the one with the same name or creating it. See [Environments](environments.md). | |
| `Fabric Supersat: Use Current Workspace for All Dataflow Destinations` | Rewrites every dataflow's destinations by ID in the selected workspace by name in the current workspace, as the portal's "current workspace" mode writes them. See [Dataflows](dataflows.md#lakehouses-and-warehouses). | |
| `Fabric Supersat: Use Current Workspace for Dataflow Destinations` | The same for one dataflow. See [Dataflows](dataflows.md#lakehouses-and-warehouses). | Explorer |
| `Fabric Supersat: Use Fabric Data Engineering` | Uses Microsoft's Fabric Data Engineering extension to run this project's notebooks on Fabric. Desktop only. See [Running Notebooks with Fabric Data Engineering](fabric-data-engineering.md). | |
