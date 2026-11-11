# Fabric Supersat

Fabric Supersat supports a source code first approach, as shown in Figure 1.

```text
┌────────────────────────┐   CI: test  ┌──────────────────────┐
│   Git Source Control   │ ───────────►│    Test Workspace    │
│        Provider        │             └──────────────────────┘
│    (source of truth)   │ CD: on pass ┌──────────────────────┐
│                        │ ───────────►│ Production Workspace │
└────────────────────────┘             └──────────────────────┘
     ▲               ▲
     │ fetch / push  │
     ▼               ▼
┌───────────┐   ┌───────────┐
│  VS Code  │   │  VS Code  │ ◀[ Fabric Supersat Extension ]
│ feature/A │   │ feature/B │  { local copy, run on local/remote kernel }
└───────────┘   └───────────┘
     ▲               ▲
     │  run / sync   │
     ▼               ▼
┌─────────────────────────┐
│  Development Workspace  │
│ (shared storage stages) │
└─────────────────────────┘
```
Figure 1: Fabric Supersat Usage Example

**Feature Highlights:**

- Notebook `.py` for source control and deployment.
- Notebook `.py` custom editor with extensive handling features.
- Notebook `.py` ◄-►  `.ipynb` continuous two-way file sync.
- Notebook `.ipynb` editor and local kernel runner provided by Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter).
- Notebook `.ipynb` run local copy on remote Fabric kernel, see [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering).
- Environment: Fabric Environment item type handling.
- Sync: Local `src/` ◄-►  Workspace two-way sync (with compare, changed, and lakehouse/environment ID replace/keep).

**Getting Started:**

- Install the Fabric Supersat extension.
- Install Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) extension (Recommended, not a hard dependancy).
- Install Microsoft's [Fabric Data Engineering](https://marketplace.visualstudio.com/items?itemName=SynapseVSCode.synapse) extension (Recommended, not a hard dependancy).
- Fabric Supersat: [Sign in to Fabric](#signing-in-to-fabric).
- Fabric Data Engineering: Sign in to Fabric (Don't select a workspace).
- Work is primarily performed in the VS Code Editor, and source control (e.g. Git) is considered the source of truth.
- Drive by buttons and [Commands](#commands) (Press Ctrl+Shift+P or Cmd+Shift+P and type):
  - `Fabric Supersat: Create New Fabric Notebook`
  - `Fabric Supersat: Configure Sign-In`
  - `Fabric Supersat: Open Settings`

This Visual Studio Code extension runs in **VS Code Desktop** and **VS Code for the Web** (vscode.dev, github.dev, Codespaces in the browser) from a single TypeScript codebase.

## Contents

- [Commands](#commands)
- [Settings](#settings)
- [Signing in to Fabric](#signing-in-to-fabric)
  - [Azure CLI (default on desktop)](#azure-cli-default-on-desktop)
  - [VS Code Sign In (with your own app registration)](#vs-code-sign-in-with-your-own-app-registration)
  - [Pasted Token (fallback on the web)](#pasted-token-fallback-on-the-web)
- [Selected Workspace](#selected-workspace)
- [Notebooks](#notebooks)
  - [Supported Notebooks](#supported-notebooks)
  - [Sharing Code Between Notebooks](#sharing-code-between-notebooks)
  - [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)
  - [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments)
  - [Upload Changed](#upload-changed)
- [Environments](#environments)
- [Workspace Information](#workspace-information)
- [Items Cache](#items-cache)
- [Testing Notebook Formats](#testing-notebook-formats)
- [Comparing with a Workspace](#comparing-with-a-workspace)
- [Syncing with a Workspace](#syncing-with-a-workspace)
- [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering)
  - [When the Kernel Keeps Spinning](#when-the-kernel-keeps-spinning)
- [Diagnostics](#diagnostics)
- [Restricted Mode](#restricted-mode)
- [CI Build](#ci-build)
- [Development](#development)
  - [Test Results](#test-results)
- [Can You Help?](#can-you-help)
- [Disclaimer](#disclaimer)
- [License](#license)

## Commands

| Command | Description |
| --- | --- |
| `Fabric Supersat: Add Item Description` | Sets `description` in the `<Name>.yaml` of the notebook or environment whose file is open, or one you pick. Upload then sets it in Fabric; an empty description means none, so upload clears Fabric's. Changes only the local file. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Add Item Folder` | Sets `folder` in the `<Name>.yaml` of the notebook or environment whose file is open, or one you pick: one of the selected workspace's folders (from the [items cache](#items-cache)), the workspace root, or a path you type. Upload then moves the item to that [workspace folder](#notebook-folders), creating any missing folders. Changes only the local file. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Add Notebook Default Lakehouse` | Sets the default lakehouse in the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick: a lakehouse you pick from any of your workspaces, listed by workspace (from the [items cache](#items-cache)). Upload then sets it in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Add Notebook Environment` | Sets the environment in the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick: an environment you pick from any of your workspaces, listed by workspace (from the [items cache](#items-cache)). Upload then attaches it in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Add Notebook Other Lakehouse` | Adds other lakehouses to the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick: lakehouses you pick from any of your workspaces, listed by workspace (from the [items cache](#items-cache)). Upload then attaches them in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Clear and Run All` | Clears every cell's outputs in the open notebook, then runs all its cells with the selected kernel (asking for one if none is selected). Also a notebook toolbar button. See [Notebooks](#notebooks). |
| `Fabric Supersat: Compare All Environments with Workspace` | Compares every environment in `src/Environments` with the selected workspace's, description and folder included, and lists each as Different, Only in Fabric, Only Local, Not Fetched or Same; pick one to open its diff, Fabric on the left. Fetches every environment, since there's no environment cache. Changes nothing in `src/` or Fabric. See [Environments](#environments). |
| `Fabric Supersat: Compare All Notebooks with Workspace` | Compares every notebook in `src/Notebooks` with the selected workspace's, description and folder included, and lists each as Different, Only in Fabric, Only Local, Not Supported, Not Fetched or Same; pick one to open its diff, Fabric on the left. Lakehouse and environment IDs that differ only as uploading would change them count as the same ([with a note](#comparing-lakehouse-and-environment-ids)). Uses the notebooks cached by the last `Fabric Supersat: Refresh Workspace Information`, so it sends no requests for them. Changes nothing in `src/` or Fabric. See [Comparing with a Workspace](#comparing-with-a-workspace). |
| `Fabric Supersat: Compare Environment with Workspace` | Compares the environment whose file is open, or one you pick, with its current version in the selected workspace, description and folder included, and opens a diff if they differ, Fabric on the left. Changes nothing in `src/` or Fabric. See [Environments](#environments). |
| `Fabric Supersat: Compare Notebook with Workspace` | Compares the open notebook with its current version in the selected workspace, description and folder included, and opens a diff if they differ, Fabric on the left. Lakehouse and environment IDs that differ only as uploading would change them count as the same ([with a note](#comparing-lakehouse-and-environment-ids)). Changes nothing in `src/` or Fabric. Also a notebook toolbar button, and an editor title button when the notebook's file is open as text. See [Comparing with a Workspace](#comparing-with-a-workspace). |
| `Fabric Supersat: Configure Sign-In` | Shows and changes the sign-in method, app registration client ID and tenant. See [Signing in to Fabric](#signing-in-to-fabric). |
| `Fabric Supersat: Create New Environment` | Asks for a name and creates `src/Environments/<Name>/Setting/Sparkcompute.yml` with Fabric's default settings, then opens it. Nothing is created in Fabric until you upload it with `Fabric Supersat: Upload Environment`. See [Environments](#environments). |
| `Fabric Supersat: Create New Fabric Notebook` | Asks for the notebook type (PySpark or Python) and a name and creates `src/Notebooks/<Name>/<Name>.py` (and its `.ipynb`) with one empty Python cell, then opens it. Nothing is created in Fabric until you upload it with `Fabric Supersat: Save and Upload Notebook`. See [Notebooks](#notebooks). |
| `Fabric Supersat: Delete All Notebooks in Workspace` | Deletes every notebook in the selected workspace, in Fabric, for everyone using it. Lists them and asks you to confirm, then asks you to type the workspace name. Fabric keeps deleted notebooks in the workspace's recycle bin only if it has one turned on. Your local files aren't changed, so you can upload the notebooks again; [Upload Changed](#upload-changed) treats them as changed. One failure doesn't stop the rest. See [Deleting a notebook](#deleting-a-notebook). |
| `Fabric Supersat: Delete Environment` | Deletes the environment whose file is open, or one you pick: **Local Only**, **Workspace Only** or **Both**, offering only the choices that apply. With no project folder open, it lists the selected workspace's environments and deletes there only. If Fabric refuses because it's in use, lists its [known uses](#environment-uses). See [Environments](#environments). |
| `Fabric Supersat: Delete Notebook` | Deletes the open notebook, or one you pick: **Local Only**, **Workspace Only** or **Both**, offering only the choices that apply. With no project folder open, it lists the selected workspace's notebooks and deletes there only. Also in the notebook toolbar's **…** menu and the Explorer's right-click menu. See [Deleting a notebook](#deleting-a-notebook). |
| `Fabric Supersat: Download All Environments` | Downloads every environment in the selected workspace into `src/Environments`. If some already have local copies, asks once whether to replace or skip them. Cancellable. Works on several environments at once. See [Environments](#environments). |
| `Fabric Supersat: Download All Notebooks` | Downloads every notebook in the selected workspace into `src/Notebooks`. If some already have local copies, asks once whether to replace or skip them. Notebooks that aren't [supported](#supported-notebooks) are skipped; the summary links to the reasons in the log. Cancellable. Works on several notebooks at once. See [Notebooks](#notebooks). |
| `Fabric Supersat: Download Environment` | Downloads an environment you pick from the selected workspace into `src/Environments/<Name>/`, replacing its local files after asking. Then shows it in the Explorer (or offers to: see `fabric-supersat.downloads.openWhenDone`). See [Environments](#environments). |
| `Fabric Supersat: Download Notebook` | Downloads a notebook from the selected workspace into `src/Notebooks/<Name>/`, replacing its local files after asking: with a notebook open, that notebook or another you pick; otherwise, one you pick. Then opens it (or offers to: see `fabric-supersat.downloads.openWhenDone`). See [Notebooks](#notebooks). |
| `Fabric Supersat: Log Fabric Data Engineering Structure` | Diagnostic: writes Fabric Data Engineering's work folder (from its `synapse.localWorkFolderPath` setting) to a new file, `.fabric-supersat/diagnostics/fde-structure-<date and time>.txt`: every folder and file and the contents of its JSON files, with IDs, names, emails and text obscured so it can be shared. Changes nothing in Fabric Data Engineering's folder or settings. Desktop only. See [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering). |
| `Fabric Supersat: Open Settings` | Opens the Settings editor filtered to this extension's settings. See [Settings](#settings). |
| `Fabric Supersat: Open Workspace in Browser` | Opens the selected workspace in the Fabric portal (app.fabric.microsoft.com) in your browser, in the tenant set with `Fabric Supersat: Configure Sign-In`, if any. Also a link in the status bar item's tooltip. See [Selected Workspace](#selected-workspace). |
| `Fabric Supersat: Open Workspace in Integrated Browser` | Opens the selected workspace in the Fabric portal in VS Code's integrated browser, in an editor tab. Desktop only, in VS Code versions that have the integrated browser. Also a link in the status bar item's tooltip. See [Selected Workspace](#selected-workspace). |
| `Fabric Supersat: Publish Environment` | Publishes an environment you pick in the selected workspace, after asking, so notebooks use its saved changes, and shows its progress until it ends. Also offered after an upload. See [Environments](#environments). |
| `Fabric Supersat: Refresh Items Cache` | Lists every workspace you can see, with all its items and folders, from Fabric again, into the [items cache](#items-cache) that pickers and name lookups use. Asks you to sign in if needed. Changes nothing in `src/` or Fabric. See [Items Cache](#items-cache). |
| `Fabric Supersat: Refresh Workspace Information` | Saves everything readable about the selected workspace (item counts, folders, notebooks and their lakehouses, lakehouse and warehouse connection strings, member roles, the [environments' known uses](#environment-uses)…) in `.fabric-supersat/workspaces/<Workspace Name>/<Workspace Name>.md`, then opens it (or offers to: see `fabric-supersat.reports.openWhenDone`). Also caches the workspace's notebooks for `Fabric Supersat: Compare All Notebooks with Workspace`, and updates the sync state for [Upload Changed](#upload-changed). Cancellable. See [Workspace Information](#workspace-information). |
| `Fabric Supersat: Remove Item Description` | Removes `description` from the `<Name>.yaml` of the notebook or environment whose file is open, or one you pick. Upload then clears Fabric's description. Changes only the local file. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Remove Item Folder` | Removes `folder` from the `<Name>.yaml` of the notebook or environment whose file is open, or one you pick. Upload then moves the item to the workspace root. Changes only the local file. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Remove Notebook Default Lakehouse` | Removes the default lakehouse from the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick: detaching it, or keeping it attached as another lakehouse. Upload then removes it in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Remove Notebook Environment` | Removes the environment from the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick. Upload then detaches it in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Remove Notebook Other Lakehouse` | Removes other lakehouses from the `.py` header (and `.ipynb`) of the notebook whose file is open, or one you pick: the ones you pick. Upload then detaches them in Fabric. Changes only the local files. Also in the notebook toolbar's **…** menu and the Explorer's right-click **Fabric Supersat** menu. See [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments). |
| `Fabric Supersat: Save and Upload Notebook` | Saves the open notebook (or the `.sql`, `.scala` or `.r` file of a notebook kept for [source control only](#supported-notebooks)) and uploads it to the selected workspace, after asking, replacing the notebook with the same name or creating it, in the [workspace folder](#notebook-folders) its `<Name>.yaml` names. If its lakehouse and environment [names don't match its header](#names-that-dont-match-the-header), asks first which to use. If the upload changes lakehouse or environment IDs, offers to write them to the local files too (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)). Also a notebook toolbar button, and an editor title button when the notebook's file is open as text. See [Notebooks](#notebooks). |
| `Fabric Supersat: Select Workspace` | Lists your Fabric workspaces and saves the one you pick as the selected workspace. Also by clicking the status bar item, which shows from startup. See [Selected Workspace](#selected-workspace). |
| `Fabric Supersat: Show Log` | Opens the extension's log in the Output panel. See [Diagnostics](#diagnostics). |
| `Fabric Supersat: Sign In to Fabric` | Signs in with the configured method and shows the account. See [Signing in to Fabric](#signing-in-to-fabric). |
| `Fabric Supersat: Sign Out of Fabric` | Forgets a pasted token, or tells you how to sign out for the other methods. See [Signing in to Fabric](#signing-in-to-fabric). |
| `Fabric Supersat: Stop Using Fabric Data Engineering` | Puts Fabric Data Engineering's work folder setting back to what it was before `Fabric Supersat: Use Fabric Data Engineering`, and keeps the copies. Desktop only. See [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering). |
| `Fabric Supersat: Switch Between .py and .ipynb` | Opens the open notebook's other file in its place: the `.py` (what you commit and upload) or the `.ipynb` (with your outputs). Creates the other file first if it's missing. Also a notebook toolbar button, and an editor title button when the notebook's file is open as text. See [Notebooks](#notebooks). |
| `Fabric Supersat: Sync Workspace` | Makes the selected workspace match `src/Notebooks` and `src/Environments` (uploads and deletes in Fabric), or them match the workspace (downloads and deletes local files). Fetches and compares everything first, then lists what would change, each with its diff, for you to untick any; nothing changes until you confirm. Asks which to use for notebooks whose lakehouse and environment [names don't match their header](#names-that-dont-match-the-header): before comparing when making the workspace match, once done when making `src/` match. Cancellable. See [Syncing with a Workspace](#syncing-with-a-workspace). |
| `Fabric Supersat: Test Notebook Formats` | Downloads both `.py` and `.ipynb` Fabric exports of every notebook in the selected workspace and checks the extension's format conversions against them, without changing `src/`. Saves a report in `.fabric-supersat/diagnostics/format-test.md`, then opens it (or offers to: see `fabric-supersat.reports.openWhenDone`). See [Testing Notebook Formats](#testing-notebook-formats). |
| `Fabric Supersat: Upload All Environments` | Saves any open environment files, then uploads every environment in `src/Environments` to the selected workspace (its saved state). Asks once, listing which environments it will overwrite, create and move to another [folder](#notebook-folders); offers **Upload Changed** for only those changed since they were last synced (see [Upload Changed](#upload-changed)). Then offers to publish them. Cancellable. Works on several environments at once. See [Environments](#environments). |
| `Fabric Supersat: Upload All Notebooks` | Saves any open notebooks, then uploads every notebook in `src/Notebooks` to the selected workspace. Asks once, listing which notebooks it will overwrite, create and move to another [folder](#notebook-folders), and which it skips (e.g. not a Fabric notebook); offers **Upload Changed** for only those changed since they were last synced (see [Upload Changed](#upload-changed)). Before that, asks once which to use for notebooks whose lakehouse and environment [names don't match their header](#names-that-dont-match-the-header). If the uploads change lakehouse or environment IDs, offers to write them to the local files too (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)). Cancellable. Works on several notebooks at once. See [Notebooks](#notebooks). |
| `Fabric Supersat: Upload Environment` | Saves the open files of the environment whose file is open, or one you pick, and uploads it to the selected workspace (its saved state), after asking, replacing the environment with the same name or creating it, in the [workspace folder](#notebook-folders) its `<Name>.yaml` names. Then offers to publish it. See [Environments](#environments). |
| `Fabric Supersat: Use Fabric Data Engineering` | Points Microsoft's Fabric Data Engineering extension at `.fabric-supersat/fabric-de` and copies this project's notebooks there, so you can run them on Fabric with its kernel. While it's on, each copy is its notebook's `.ipynb`. Desktop only. See [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering). |

## Settings

Open them with `Fabric Supersat: Open Settings`. Sign-in settings are deliberately not VS Code settings (see [Signing in to Fabric](#signing-in-to-fabric)).

| Setting | Default | Does |
| --- | --- | --- |
| `fabric-supersat.workspace.name` | `""` | The [selected workspace](#selected-workspace)'s name, kept in sync with `.fabric-supersat/settings.yaml`. User (application) scope. |
| `fabric-supersat.downloads.openWhenDone` | `true` | Opens what `Fabric Supersat: Download Notebook` got and shows what `Fabric Supersat: Download Environment` got in the Explorer. Off: a notification offers to (**Open Notebook**, **Show in Explorer**). `Fabric Supersat: Download All Notebooks` and `Fabric Supersat: Download All Environments` never open anything. |
| `fabric-supersat.reports.openWhenDone` | `true` | Opens the [workspace information](#workspace-information) and [format test](#testing-notebook-formats) reports when they're written. Off: a notification offers to (**Open Report**). |
| `fabric-supersat.metadata.includeMemberRoles` | `true` | Includes member roles (names and email addresses) in [workspace information](#workspace-information). |
| `fabric-supersat.diagnostics.logToFiles` | `true` | Keeps the [diagnostic files](#diagnostics) in `.fabric-supersat/diagnostics/`. |
| `fabric-supersat.notebooks.pythonVersion` | `"3.12"` | The Python version of new Python (non-Spark) notebooks, such as `3.11`. Doesn't apply to PySpark notebooks, which use their Spark runtime's version, or change existing notebooks. |
| `fabric-supersat.notebooks.upload.defaultLakehouse` | `replace` | `replace` or `keep`: on upload, points the default lakehouse at the target workspace's lakehouse of the same name, or leaves it as it is. |
| `fabric-supersat.notebooks.upload.otherLakehouses` | `replace` | The same for the other attached lakehouses. |
| `fabric-supersat.notebooks.upload.environment` | `replace` | The same for the environment. |

The `fabric-supersat.notebooks.*` settings are overridden by the project's committed `src/fabric-supersat.yaml` (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)).

## Signing in to Fabric

The default sign-in method, `auto`, uses the **Azure CLI** on desktop. On the web, it uses **VS Code sign-in** if a client ID is set, otherwise a **pasted token**:

| Method | Where | Setup |
| --- | --- | --- |
| [Azure CLI](#azure-cli-default-on-desktop) | Desktop | Install the Azure CLI and run `az login`. |
| [VS Code Sign In](#vs-code-sign-in-with-your-own-app-registration) | Desktop and web | Your own Microsoft Entra app registration. |
| [Pasted Token](#pasted-token-fallback-on-the-web) | Desktop and web | None. Paste a token when asked; it lasts about an hour. |

Choose a different method with `Fabric Supersat: Configure Sign-In`, which also sets the app registration client ID and tenant. **Tenant** lists your tenants to pick from and signs in to the one you pick; if they can't be listed (for example, before your first `az login`, or with a pasted token) you can type a tenant ID or domain instead. **Clear tenant** goes back to your default tenant.

These sign-in settings are deliberately **not** VS Code settings: they are never read from any `settings.json` (user, workspace or folder) or `settings.yaml`, so a project you open can't redirect your sign-in to another tenant or app registration. They are kept in the extension's own storage on the current machine, and the command checks them (the client ID must be a GUID; the tenant a tenant ID or domain).

Every method asks you to sign in only when a command needs it. If something is missing, the error message has a button that fixes it (run `az login`, configure sign-in, and so on).

### Azure CLI (default on desktop)

Uses the account you signed in with `az login`. No app registration is needed: Microsoft has already authorized the Azure CLI for the Fabric API. Microsoft's [fabric-cicd](https://microsoft.github.io/fabric-cicd/) library uses the same approach.

The extension runs `az` by its full path, found in the folders on your `PATH` (only absolute ones). It never runs an `az` from the current folder or a relative `PATH` entry, so a project can't supply its own `az`.

1. [Install the Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) **where the extension runs**. For a remote window (SSH, WSL, Dev Containers, Codespaces) that's the remote machine, not your local one.
2. Sign in to the Azure CLI:
   - Local desktop: `az login --allow-no-subscriptions`
   - Remote window or browser-based VS Code (SSH, WSL, containers, Codespaces, Coder): `az login --use-device-code --allow-no-subscriptions`. The normal browser sign-in redirects to `localhost` on the remote machine, which your browser can't reach. With a device code, you enter a code at https://microsoft.com/devicelogin in any browser instead.
   - Add `--tenant <tenant>` for a specific tenant.
3. Run `Fabric Supersat: Sign In to Fabric` to check. If the Azure CLI isn't signed in, the error has a **Run "az login …"** button that opens a terminal with the right command for your setup.

> **Notes:**  
>
> `--allow-no-subscriptions` lets accounts without an Azure subscription sign in; without it, `az login` fails with "No subscriptions found". If you do have subscriptions, it only adds "tenant level account" entries to `az account list`; your subscriptions are unaffected.
>
> `az account show` can also be used to check if az login was successful.
>
> The extension runs `az account get-access-token --resource https://api.fabric.microsoft.com` (plus `--tenant` when a tenant is set) and reuses the token until shortly before it expires.
>
> To sign out, run `az logout`.


### VS Code Sign In (with your own app registration)

Uses VS Code's built-in Microsoft account provider, so the account appears in VS Code's **Accounts** menu (bottom of the Activity Bar). Sign out from there. This is the only method that works on the web without pasting tokens.

The extension requests `https://analysis.windows.net/powerbi/api/.default`. That gives it whichever Power BI Service (Fabric) permissions you grant the app registration below, so adding a permission later needs no code change. Microsoft's own Fabric extension requests the same scope.

You need your own Microsoft Entra app registration. VS Code's built-in app isn't pre-authorized by Microsoft for the Fabric (Power BI) API, so it always fails with `AADSTS65002`.

#### 1. Register an app

In the [Microsoft Entra admin center](https://entra.microsoft.com), go to **Identity → Applications → App registrations → New registration**:

- **Name:** for example, `Fabric Supersat (VS Code)`.
- **Supported account types:**
  - *Accounts in this organizational directory only* (single tenant): simplest. Set the tenant to this tenant (step 4).
  - *Accounts in any organizational directory* (multi-tenant): needed only if you pick other tenants in `Fabric Supersat: Configure Sign-In` to work in tenants other than the app's own.
- Leave **Redirect URI** empty for now, then select **Register**.

Copy the **Application (client) ID** and **Directory (tenant) ID** from the Overview page.

#### 2. Configure authentication

Under **Authentication**:

- **Add a platform → Mobile and desktop applications**, then add these custom redirect URIs:
  - `http://localhost`: browser sign-in on desktop.
  - `https://vscode.dev/redirect`: sign-in from remote windows (SSH, WSL, containers, tunnels).
  - `msauth.com.microsoft.VSCode://auth`: only if you sign in on macOS with the system account broker.
- **Advanced settings → Allow public client flows: Yes**, for VS Code's device-code fallback.

#### 3. Add API permissions

Under **API permissions → Add a permission**, add these delegated permissions:

| API | Permission | Needed for |
| --- | --- | --- |
| **Power BI Service** | `Workspace.Read.All` | Listing workspaces and notebooks. Required. |
| **Power BI Service** | `Workspace.ReadWrite.All` | Creating workspace folders and moving notebooks into them, for a `folder` in [`<Name>.yaml`](#notebook-folders). Optional. |
| **Power BI Service** | `Environment.ReadWrite.All` (or `Item.ReadWrite.All`) | Downloading, uploading and publishing [environments](#environments): Fabric asks for a write permission even to read an environment's definition. Creating one also needs the Contributor role in the workspace. Optional. |
| **Azure Service Management** | `user_impersonation` | Listing your tenants in `Fabric Supersat: Configure Sign-In` → **Tenant**. Optional. |

Because the extension requests `.default`, every permission it uses must be listed here. Users consent to all of them at their first sign-in. If your organization doesn't allow user consent, an admin must select **Grant admin consent**.

#### 4. Configure the extension

Run `Fabric Supersat: Configure Sign-In` and set:

| Item | Value |
| --- | --- |
| Sign-in method | **VS Code (app registration)** (or leave **Auto** on the web). |
| App registration client ID | The Application (client) ID. Required. |
| Tenant | The Directory (tenant) ID or a domain such as `contoso.onmicrosoft.com`. Required for single-tenant registrations. |

Then run `Fabric Supersat: Sign In to Fabric`. If sign-in fails, the error message names the item or registration step to fix. Details are in `Fabric Supersat: Show Log`.

### Pasted Token (fallback on the web)

The Azure CLI can't run in VS Code for the Web, so the web falls back to asking for an access token. Get one from any machine where you're signed in:

- Azure CLI: `az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv`
- A Fabric notebook: `notebookutils.credentials.getToken('pbi')`

Paste it when asked. The extension checks that the token is for the Fabric API and not expired, then keeps it in VS Code's secret storage until it expires (about an hour), when it asks again. `Fabric Supersat: Sign Out of Fabric` deletes it. Treat a token like a password: anyone who has it can act as you until it expires.

## Selected Workspace

Commands that work in a Fabric workspace use the *Selected Workspace*. Pick it with `Fabric Supersat: Select Workspace` or the status bar item. If none is selected, the first command that needs one asks you to pick it and remembers your choice. To open it in the Fabric portal, hover over the status bar item and click **Open in Browser**, or run `Fabric Supersat: Open Workspace in Browser`. In desktop VS Code versions that have the integrated browser, the tooltip also has **Open in Integrated Browser**, which opens it in a VS Code editor tab (`Fabric Supersat: Open Workspace in Integrated Browser`); the integrated browser keeps its own sign-in, so you sign in to Fabric there the first time.

The extension remembers the selected workspace by **name** only, never its ID, read from:

| Situation | Read from |
| --- | --- |
| A folder is open | `.fabric-supersat/settings.yaml` in that folder (the first folder of a multi-root workspace). |
| No folder open, the folder is read-only (some virtual workspaces), or the folder isn't trusted ([Restricted Mode](#restricted-mode)) | User setting `fabric-supersat.workspace.name`. |

Each person working on the project picks their own workspace: a shared one (for example, to share lakehouse data stages) or their own dev workspace.

The file and the user setting are kept in sync, however you change the workspace:

- `Fabric Supersat: Select Workspace` saves the name in both.
- **Editing `settings.yaml`** copies the name to the user setting when you save the file.
- **Changing the user setting** copies it into `settings.yaml`, if the folder has one. A project without the file still starts with no workspace selected.
- **Opening a folder** copies the workspace named in its `settings.yaml` to the user setting. A folder with no workspace named leaves the setting alone.

The user setting is shared by all your VS Code windows. So changes, whether from the command, the file or the setting, are synced only in the window you made them in (the one with focus). Other open projects keep their own workspace. Deleting `settings.yaml` (for example, with `git clean`) doesn't clear the user setting.

**Name to ID.** The first time a command needs the workspace in a session, the extension lists your workspaces in Fabric and finds the one with that name (ignoring case, as Fabric does). The ID is cached until VS Code restarts, or until you sign in again, sign out, or change the sign-in method, client ID or tenant. So the name you see is always the workspace you work in. If no workspace you can access has that name (it was renamed or deleted, or is in another tenant), the command stops, with a `Fabric Supersat: Select Workspace` button.

If **more than one** workspace has that name, the extension never guesses which one you meant: it lists just those workspaces, each with its ID, and you click the one you want (`Fabric Supersat: Select Workspace` lists them the same way, with a warning). That ID is used until VS Code restarts (or you sign in again, sign out or change sign-in settings). Since only the name is saved, the next session asks you to pick again. Renaming the workspaces in Fabric so their names are unique avoids this.

**Workspaces with the same name are told apart by the start of their ID**, added only when another workspace has the same name (ignoring case), for example `Finance (3f2a9c1e)`; if the starts are the same too, the whole ID is added. This is how the status bar item names the workspace picked this session, how lakehouse and environment pickers head each workspace, and how each workspace's local folder, `.fabric-supersat/workspaces/<Workspace Name>/`, is named, so two workspaces never share a report, notebook cache or sync state. A workspace whose name another workspace has only since its folder was made gets a new folder; its old one is left as it is, so **Upload Changed** treats its items as changed until they're next synced.

The `.fabric-supersat` folder is local to you and should never be committed: the extension puts a `.gitignore` containing `*` inside it, so git ignores the whole folder without any change to your project's own `.gitignore`. If that `.gitignore` is changed so it no longer ignores everything (for example, one committed to the repository), the extension puts its own back and warns you, since the folder holds workspace metadata (member emails, connection strings), logs and your notebooks' local outputs; files committed before then stay tracked until you run `git rm -r --cached .fabric-supersat`.

The extension **always asks before creating** the `.fabric-supersat` folder. It's created when something first needs it: selecting a workspace, downloading or uploading notebooks, or making a notebook's `.ipynb` copy (for example, at startup in a fresh clone). If you say no, nothing is written. Commands ask again the next time they need the folder. Automatic updates (at startup, or when a `.py` changes on disk) don't ask again until VS Code restarts.

The `settings.yaml` file is meant to be read and edited by hand. Your comments and layout are kept when the extension updates it, and the status bar (and the user setting) update when you save it:

```yaml
# Fabric Supersat settings for this project.
# They are yours only: this folder is ignored by git. Edit them here or with
# Fabric Supersat commands; your comments and layout are kept.

# Name of the selected Fabric workspace, which commands work in.
# Change it with "Fabric Supersat: Select Workspace".
workspace:
  name: "Sales (dev)"
```

The notebook settings aren't in this file: they are shared with everyone on the project, so they're committed in `src/fabric-supersat.yaml` (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)).

With Red Hat's [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml) installed, editing the file gives autocomplete, descriptions on hover and warnings for typos. Without it the file is still plain YAML. If the file has a YAML error, it is ignored (no workspace is selected) and the extension won't overwrite it; the error message names the line.

Changing the tenant in `Fabric Supersat: Configure Sign-In` clears the saved workspace (blanking it in the file, and in the user settings) when the tenant changes, since workspaces belong to a tenant; the next command that needs one asks you to pick it.

## Notebooks

Notebooks are kept as files in your project and identified by **name**; no Fabric item ID (GUID) is stored. So notebooks aren't tied to an ID that Fabric owns and changes, they're easily uploaded to other workspaces (for example, Test and Prod, with their lakehouses and environment matched by name: see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)), and **upload overwrites** any notebook of the same name in the selected workspace.

Creating or Downloading a notebook writes two files:

| File | Format | Purpose |
| --- | --- | --- |
| `src/Notebooks/<Name>/<Name>.py` | Fabric's Git format: plain Python with `# CELL` markers, the same content Fabric's own Git integration writes (as `notebook-content.py`). | The source to commit. This is what gets uploaded. |
| `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb` | Jupyter, generated from the `.py`. Holds the outputs of cells you run locally. | Your local working copy. Ignored by git. While `Fabric Supersat: Use Fabric Data Engineering` is on, a notebook with a copy there uses that copy instead (see [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering)). |

Each notebook download takes one request to Fabric: only its Git-format `.py` file is downloaded and saved exactly as Fabric exports it. The `.ipynb` is generated from it, so **cell outputs from Fabric aren't downloaded**. When you download a notebook again, your local `.ipynb` keeps the outputs of cells whose code hasn't changed, as does saving the `.py`. If you already have a local copy, you're asked before it is replaced; a local file with unsaved changes stops the download.

`Fabric Supersat: Download Notebook` with a notebook open (either of its files) asks whether to download that notebook from the selected workspace, replacing its local files (**Download**), or to pick another (**Select Another Notebook…**). If the workspace has no notebook of that name, the list opens and says so. When it's done, the `.ipynb` opens, or the file you had open if you downloaded that notebook. With `fabric-supersat.downloads.openWhenDone` turned off, nothing opens: a notification offers to (**Open Notebook**). `Fabric Supersat: Download All Notebooks` opens nothing either way.

> **Recommended:** Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) (`ms-toolsai.jupyter`). VS Code can open and edit notebooks without it, but you need it to run cells locally against a Python kernel. Kernels run cells in the `.ipynb`; the `.py` has one kernel of its own that hands its runs to the `.ipynb` (see [Running a Notebook's .py](#running-a-notebooks-py)).

- **Either file opens in the notebook editor.** For the `.py`, the extension sets a default for the `workbench.editorAssociations` setting, so a `.py` file directly in a `src/Notebooks/<Name>/` folder opens as a notebook while other Python files open as usual. Notebooks from Fabric's own Git integration (`<Name>.Notebook/notebook-content.py`) open as notebooks too. Use **Reopen Editor With… → Text Editor** to see the raw file.
- **Saving either file updates the other.** Saving the `.ipynb` regenerates the `.py`. Saving the `.py` updates the `.ipynb` and keeps the outputs of cells you didn't change. If the other file is open with unsaved changes, it isn't touched and you get a warning.
- **New code cells get Fabric's cell metadata.** A code cell you add (in either file) is written to the `.py` with the `language` and `language_group` Fabric gives it, so a notebook doesn't change the first time it runs in Fabric. The language comes from the cell's magic (`%%sql` is Spark SQL, `%%tsql` T-SQL), else from the cell's language in the editor, else Python; the group is the notebook's (`synapse_pyspark` for PySpark, `jupyter_python` for Python).
- **The `.py` is the source of truth.** It's the file you commit and upload; the `.ipynb` is always rebuilt to match it. When a `.py` changes outside the editor (for example, `git restore`, a branch switch or `git pull`), its `.ipynb` is regenerated from it, keeping the outputs of unchanged cells. At startup, any `.ipynb` older than its `.py` is regenerated, and a `.py` without one (for example, in a fresh clone) gets its `.ipynb`. An `.ipynb` open with unsaved changes is left alone, with a warning. A `.py` with no cells never replaces an `.ipynb` that has some (for example, a file emptied by mistake); you get a warning instead.
- **Only code and markdown cells.** Fabric notebooks have no other cell types, so the `.py` can't hold, for example, a Jupyter raw cell. Saving an `.ipynb` that has one doesn't update the `.py`: you get a warning asking you to change the cell to code or markdown, or delete it. If the `.ipynb` is rewritten from the `.py` while it still has such cells (you save the `.py`, the `.py` changes on disk, or you download the notebook again), they are removed, since the `.py` is the source of truth, and a warning names how many were removed.
- `Fabric Supersat: Save and Upload Notebook` (the cloud button in the notebook editor toolbar) saves, then uploads the `.py` to the selected workspace. A notebook with the same name (ignoring case) is overwritten, otherwise a new one is created. You're asked to confirm either way.
- **Running a notebook's .py** <a id="running-a-notebooks-py"></a>runs it in its `.ipynb`. VS Code offers kernels (local Python, and Fabric Data Engineering's) only to Jupyter notebooks, so the `.py` has one kernel of its own, **Run in the Notebook's .ipynb** (Fabric Supersat): the only choice in **Select Kernel**, and preferred for every `.py`, so VS Code may select it without asking. Run a cell, **Run All** and so on as usual, and:
  1. If the `.py` has unsaved changes, you're asked to save it first (**Save and Run**), since the `.ipynb` is made from the saved `.py`. Cancel, and nothing runs.
  2. The `.ipynb` is brought up to date with the `.py` (keeping the outputs of unchanged cells) and opens in place of the `.py`, as `Fabric Supersat: Switch Between .py and .ipynb` does.
  3. The same cells run there, with the `.ipynb`'s kernel. The first time, VS Code asks you to select one (for example, a local Python kernel); it's remembered for that file. Carry on in the `.ipynb`: saving it updates the `.py`.

  The `.ipynb` used is the one in use: while `Fabric Supersat: Use Fabric Data Engineering` is on, the notebook's copy, so running the `.py` runs on Fabric with Fabric Data Engineering's kernel (see [Running Notebooks with Fabric Data Engineering](#running-notebooks-with-fabric-data-engineering)). An `.ipynb` with unsaved changes isn't updated from the `.py`: if only its outputs changed (cells were run), its cells are still the `.py`'s and the run goes ahead; if its cells changed, it opens but nothing runs, and a warning asks you to save or revert it first. Outputs are never shown in the `.py`, since its file can't keep them.
- `Fabric Supersat: Clear and Run All` (the button in the notebook editor toolbar, next to **Run All**) clears every cell's outputs, then runs all cells, so no output is left over from an earlier run. From the `.py`, it does this in the `.ipynb`, as above. With Fabric Data Engineering's kernel selected on a file it can't run, it runs nothing and says why instead (see [When the Kernel Keeps Spinning](#when-the-kernel-keeps-spinning)).
- `Fabric Supersat: Switch Between .py and .ipynb` (the swap button in the notebook editor toolbar, or in the editor title when the `.py` is open as text) opens the notebook's other file in place of the one open. If the other file doesn't exist yet, it's created from this one, as saving would. A file with unsaved changes stays open, and you're reminded that saving it updates the other.
- `Fabric Supersat: Compare Notebook with Workspace` (the compare button in the notebook editor toolbar) shows how the notebook differs from its version in the selected workspace. See [Comparing with a Workspace](#comparing-with-a-workspace).
- **Toolbar buttons show only their icons.** Hover over one to see its name. VS Code can't hide labels for one extension's buttons only, so the extension sets the default of the `notebook.globalToolbarShowLabel` setting to `never`. This applies to every notebook toolbar button, including VS Code's own and other extensions'. Set it to `always` or `dynamic` to bring the labels back.

**Deleting a notebook.** <a id="deleting-a-notebook"></a>Run `Fabric Supersat: Delete Notebook` with a notebook open, from the notebook toolbar's **…** menu, or by right-clicking its folder, `.py` or `.ipynb` in the Explorer; otherwise it lists the notebooks in `src/Notebooks` and the selected workspace, saying where each is. A dialog asks where to delete it, offering only the choices that apply:

- **Local Only** deletes `src/Notebooks/<Name>/` (with everything in it, such as `<Name>.yaml`) and `.fabric-supersat/Notebooks/<Name>/`, moving them to the trash where the file system supports it. Source control can restore committed files. Its editors are closed. A file with unsaved changes stops it, before anything is deleted.
- **Workspace Only** deletes it in the selected workspace, for everyone using it. Fabric keeps it in the workspace's recycle bin only if it has one turned on. It's forgotten in the sync state (so **Upload Changed** uploads it again) and in the notebook cache.
- **Both** deletes it in the workspace first; if Fabric refuses, the local files are left alone.

With no project folder open, there are no local files: it lists only the selected workspace's notebooks, and offers only **Workspace Only**. `Fabric Supersat: Delete Environment` works the same way. `Fabric Supersat: Delete All Notebooks in Workspace` needs no folder either.

**Which files count as notebooks.** A file is treated as a notebook only if both its path and its content say so:

- **Path:** `src/Notebooks/<Name>/<Name>.py` or `.fabric-supersat/Notebooks/<Name>/<Name>.ipynb`, with the file named after its folder.
- **Content:** a `.py` must start with the line `# Fabric notebook source`. A `.ipynb` must be a Jupyter notebook carrying Fabric's `microsoft` metadata, which Fabric writes on the notebook and its cells.

A file that fails the content check is never synced, overwritten or uploaded; you get a warning instead. Only the notebook itself (and its optional `<Name>.yaml`, below) belongs directly in its folder. Files in a subfolder (for example, notes) open as ordinary files and are never uploaded. For code shared between notebooks, see [Sharing Code Between Notebooks](#sharing-code-between-notebooks).

**Description and folder (`<Name>.yaml`).** A notebook's description and workspace folder in Fabric are kept in source control in `src/Notebooks/<Name>/<Name>.yaml`, next to the `.py` and named after the notebook like it. Every item type the extension handles keeps its properties this way, in `<Name>.yaml` next to the item. As with the notebook itself, **the file is the source of truth**: upload makes Fabric match it, and a value it doesn't have means none:

```yaml
# Fabric notebook properties. The notebook's name is its folder name.
description: "Loads daily sales into the bronze lakehouse."
folder: "Bronze/Ingest"
defaultLakehouse:
  name: "Bronze"
  workspace: "Sales (dev)"
otherLakehouses:
  - name: "Reference"
    workspace: "Shared Data"
environment:
  name: "Spark Libraries"
  workspace: "Sales (dev)"
```

- **Upload** sets the description in Fabric to the one in the file. It is sent only when it differs from Fabric's (on create, or as a separate property update), and no IDs are stored anywhere.
- **No file, no `description` in it, or `description: ""`:** the notebook has no description, so upload clears any description in Fabric. The upload confirmation says when it will clear one.
- **Download** writes the file only when the notebook has a description in Fabric. If the file already exists, it is updated (your comments are kept); with no description in Fabric, its `description` is removed.
- Fabric allows at most 256 characters. A longer description, or a file with a YAML error, stops the upload with a message naming the file, before anything is sent. `Fabric Supersat: Upload All Notebooks` skips that notebook and says why.
- With Red Hat's YAML extension installed, the file gets autocomplete, a warning for a description past 256 characters, and a warning for characters Fabric doesn't allow in folder names.
- **A file that sets nothing is deleted** <a id="name-yaml-that-sets-nothing"></a>(no keys left: a missing file reads the same), whether a command, a download or sync, an upload writing IDs locally, or your own save in the editor left it that way. An environment's `<Name>.yaml` too. If its only comments are the ones the extension writes in a new file (or it has none), it's deleted at once. If it has comments of your own, it's kept, and you're asked **Delete** or **Keep** once the command ends (a command that empties several asks once, with **Delete All**); a file filled in again by then isn't deleted. A file open with unsaved changes is never deleted.

**Lakehouse and environment names.** <a id="lakehouse-and-environment-names"></a>`defaultLakehouse`, `otherLakehouses` and `environment` name the lakehouses and environment the notebook's `.py` header refers to by ID (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)), each with the workspace it is in, so you can see what a notebook uses without looking IDs up. The header's IDs are what Fabric and the kernel use; the names are never sent to Fabric, and description and folder comparisons leave them out.

- **Written whenever the extension changes the header**: on download (`Fabric Supersat: Download Notebook`, `Fabric Supersat: Download All Notebooks`, and `Fabric Supersat: Sync Workspace` making `src/` match the workspace), by the lakehouse and environment commands (see [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments)), and when an upload writes changed IDs to the local files. Your comments and other keys are kept. A key is removed when nothing of its kind is attached, and no file is created for a notebook with nothing attached. Notebooks kept for [source control only](#supported-notebooks) get no names, since the extension doesn't change their files.
- **Names come from the [items cache](#items-cache)**, which finds each ID in any of your workspaces (the header gives no workspace for other lakehouses), refreshing the workspace the header names if it isn't there. A workspace is written by its name, with the start of its ID only if another of your workspaces has the same name, for example `Finance (3f2a9c1e)`.
- **An attachment the cache can't name** (no access to it, deleted, or not listed yet, for example while offline) keeps the name the file already has for it, as far as that can be told; otherwise it's left out, and the log (or the command's message) gives its ID. It always stays in the header.
- **Editing the names changes the header when you save the file** in the editor. Only the names that save changed are applied, compared with the file as it was just before you saved it, so a description or folder edit, reordering the other lakehouses, or names changed by someone else (for example, from a `git pull`) change no IDs. Each name is looked up in the items cache, in the workspace named next to it (written by its name, or as `Finance (3f2a9c1e)` when two of your workspaces have that name), and the item's ID and workspace ID go into the `.py` header; its `.ipynb` follows, and the names are written back as the header now has them. Nothing is asked:
  - A changed `defaultLakehouse` replaces the default lakehouse. The old one is detached, unless you also list it under `otherLakehouses`. Removing the key detaches it.
  - Lakehouses added to `otherLakehouses` are attached, and those removed are detached. An attachment with no name in the file (one the cache couldn't name) is never detached for that reason.
  - A changed `environment` replaces the environment; removing the key detaches it.
  - **If a name isn't found** (the workspace is listed from Fabric again once, quietly, to look again), two workspaces or items have it, an entry has no `name` or `workspace`, the file has a YAML error (the warning names the line), or the notebook's `.py` or `.ipynb` has unsaved changes, nothing is changed and a warning says why. Fix the file and save it again. A notebook kept for source control only isn't changed either.
  - Nothing changes in Fabric until you upload.
- **Hover over an ID** <a id="hover-over-an-id"></a>in the header of a notebook's `.py` or `.ipynb` opened as text (**Reopen Editor With… → Text Editor**; the notebook editor doesn't show the header) to see what it is: a lakehouse's or environment's name, type and workspace, and what the notebook uses it as (for example, *The default lakehouse, in workspace "Sales"*), or a workspace's name. An all-zeros workspace ID is the notebook's own workspace. The hover also says when the item in the cache isn't the type the header expects, or is in another workspace than the header gives. It shows the [items cache](#items-cache) as it is, with when that workspace was listed, and never asks Fabric: an ID the cache doesn't have says *Not in the items cache*. Each hover has a **Refresh Items Cache** link. It works wherever the header's IDs are in the file, but not for IDs the header doesn't have, or for notebooks kept for [source control only](#supported-notebooks).
- **Renamed in Fabric** <a id="renamed-in-fabric"></a>: when the [items cache](#items-cache) is refreshed and finds a lakehouse, environment or workspace it had listed before (the same ID) with a new name, the names in each notebook's `<Name>.yaml` that named it are updated, and only those: your other entries, comments and layout are kept. So is a workspace whose label changed because another of your workspaces with the same name appeared or went away (for example, `Sales` becomes `Sales (00000000)`, which tells them apart). A renamed default lakehouse also gets its new name in the notebook's `.py` header (`default_lakehouse_name`, and so its `.ipynb`): the notebook then differs from the workspace's copy until you upload it, unless Fabric renamed it in its copy too. Only notebooks whose header has the renamed item are changed, and one warning says what was renamed and which files changed. A notebook with unsaved changes, or whose `<Name>.yaml` has a YAML error, is left as it is and named in the warning: its names then don't match its header, which uploads and `Fabric Supersat: Sync Workspace` offer to fix (below). The refresh finishes only after this, so an upload or sync that starts with one sees the new names. A rename the cache didn't see (for example, of an item it hadn't listed before) is found as names that don't match the header instead.
- **Names that don't match the header** <a id="names-that-dont-match-the-header"></a>are found before an upload or sync, and when a notebook's `<Name>.yaml` or `.py` changes on disk outside the extension (for example, a checkout, pull or merge that changes one but not the other). They match when each attachment the [items cache](#items-cache) names in the header is in the file, and each name in the file is one of the header's attachments (looked up as when you save the file). Order doesn't count. An attachment the cache can't name matches the name the file keeps for it, or no name at all. The extension never fixes a mismatch on its own. It says where the two disagree (for example, *Default lakehouse: the header has "Bronze" (Sales), the names have "Silver" (Sales)*) and offers:
  - **Use Header**: writes the names from the header, as download does.
  - **Use Names**: sets the header (and `.ipynb`) from the names, taking the file as the whole state: what it adds, changes or leaves out is attached, replaced or detached, as saving the file would do. If a name can't be found, the header is left as it is and you're told why.
  - Leave both as they are: **Upload As Is** for an upload (the header is what's uploaded), **Leave** for a sync.

  `Fabric Supersat: Save and Upload Notebook` and `Fabric Supersat: Upload All Notebooks` ask before their usual confirmation (Upload All once, for every notebook that doesn't match). `Fabric Supersat: Sync Workspace` asks before it compares when making the workspace match `src/`, so the comparison sees the fix, and once it's done when making `src/` match the workspace, since its downloads write the names from Fabric's headers. Closing the question before an upload or sync cancels the command. A change on disk gives a warning with **Use Header** and **Use Names** instead, one for all the notebooks changed at once (with **Show Log** for the details), and only once a session for the same mismatch. Your own saves in the editor don't trigger it: saving `<Name>.yaml` applies the names it changed (above). The log lists every mismatch. A `<Name>.yaml` with a YAML error can't be compared, so instead you get a warning naming the line, with a button that opens the file (for one notebook): before or after a sync, and when it changes on disk. Uploads report it themselves, since they read the file's description and folder: Save and Upload Notebook stops, and Upload All Notebooks skips the notebook, saying why.

**Workspace folders.** <a id="notebook-folders"></a>`folder` is the [workspace folder](https://learn.microsoft.com/fabric/fundamentals/workspaces-folders) the notebook is in. Folder support is basic, and Fabric's folder API is in preview at the time of writing, so the recommendation is *not* to use folders, but to use notebook naming conventions instead. It works the same way as `description`, `<Name>.yaml` being the source of truth:

- **Matched by name** in each workspace, never by ID, so the same `<Name>.yaml` puts the notebook in the same place in Dev, Test and Prod. Folder names are matched exactly, or ignoring case if no folder matches exactly.
- **Upload** creates any of the path's folders that don't exist yet, then creates the notebook there, or moves the existing notebook there if it's somewhere else. The confirmation says where the notebook goes. A folder Fabric won't create (for example, the workspace has too many folders) stops that notebook's upload before anything else changes.
- **No file, no `folder` in it, or `folder: ""`:** the notebook belongs in the workspace root, so upload creates it there, or moves it there from any folder it's in. A notebook already in the root sends no folder requests.
- **Download** writes `folder` when the notebook is in a folder. Notebooks in the root get no `folder`, and one the file already has is removed. If Fabric's folders can't be read, the notebook still downloads, and `folder` is left as it was.
- **Upload Changed** counts a notebook as changed if it's in a different folder from the one its `<Name>.yaml` names (the root if none), or has a different description (none if it sets none). `Fabric Supersat: Upload All Notebooks` lists which notebooks it will move and whose description it will clear.
- The compare commands and `Fabric Supersat: Sync Workspace` compare the description and folder too (see [Comparing with a Workspace](#comparing-with-a-workspace)).
- Only the notebook is moved. Upload never renames or deletes folders, even ones it leaves empty.
- Notebook names are unique across the whole workspace, whatever folder they're in, so a notebook's folder never changes which notebook it is. Its local files stay in `src/Notebooks/<Name>/` wherever it is in Fabric.
- Folder names can't contain `~ " # . & * : < > ? { | }`, start or end with a space, or be `recycled` or `recycler`, and can be up to 255 characters. Fabric allows at most 10 levels of folders. A `folder` that breaks these rules stops the upload, with a message naming the file, before anything is sent.
- Creating folders and moving notebooks needs the Contributor role or higher in the workspace and, with your own app registration, the `Workspace.ReadWrite.All` permission (see [Add API permissions](#3-add-api-permissions)).

The `<Name>.yaml` file is the extension's own format, not Fabric Git integration's `.platform`. That format needs a `logicalId`, which this extension doesn't use.

**Creating a notebook.** Run `Fabric Supersat: Create New Fabric Notebook`, choose the type and enter a name. The types are the ones the extension supports: **PySpark** (Python on Spark, Fabric's default) and **Python** (Python without Spark, lighter and quicker to start). It creates both files with one empty Python cell, set up as Fabric sets up that type, and opens the notebook. A Python notebook gets the project's Python version: `notebooks.pythonVersion` in `src/fabric-supersat.yaml`, else the `fabric-supersat.notebooks.pythonVersion` setting (default `3.12`). PySpark notebooks run their Spark runtime's Python version, set in Fabric (workspace settings or an environment). The name is checked as you type: it must work as a folder name and not already exist in the project. Nothing is created in Fabric until you upload. Creating an empty `src/Notebooks/<Name>/<Name>.py` by hand also works: it opens as an empty notebook, and saving it writes a valid Fabric file. Everything the extension writes passes the content check.

### Supported Notebooks

A Fabric notebook has a **notebook language**, which decides where its code runs, and each cell can also have its own **cell language**. "SQL" can mean two different things here:

- **Spark SQL** runs on a Spark cluster, against lakehouse tables.
- **T-SQL** runs on a warehouse or SQL analytics endpoint.

| Notebook language | Supported | Local file | Notes |
| --- | --- | --- | --- |
| **PySpark** (Python on Spark) | Yes | `<Name>.py` and its `.ipynb` | Spark SQL cells (`%%sql`) are supported. |
| **Python** (Python without Spark) | Yes | `<Name>.py` and its `.ipynb` | T-SQL cells (`%%tsql`) are supported. |
| **Spark SQL** | Source control only | `<Name>.sql` | Fabric stores it as `notebook-content.sql`. |
| **T-SQL** | Source control only | `<Name>.sql` | Fabric stores it as `notebook-content.sql`, like Spark SQL (seen in a real export; Microsoft doesn't document it), and it's recognised by its `sqldatawarehouse` kernel. Its attached warehouses and SQL analytics endpoints are stored under `dependencies.warehouse`. |
| **Scala**, **SparkR** | Source control only | `<Name>.scala`, `<Name>.r` | Fabric stores them as `notebook-content.scala` and `.r`. |

**Source control only** means the notebook's Git-format file is kept in `src/Notebooks/<Name>/` exactly as Fabric exports it, and uploaded exactly as it is:

- Download, upload, `Fabric Supersat: Upload All Notebooks`, the compare commands, `Fabric Supersat: Sync Workspace`, `Fabric Supersat: Delete Notebook`, and the description and folder in `<Name>.yaml` work as for other notebooks. Line endings are written and uploaded as LF, and ignored when comparing, as for `.py` files.
- There is no `.ipynb`, and the file opens as plain text, not in the notebook editor. Edit it as text, or in Fabric and download it again.
- Upload doesn't point its lakehouse, environment or warehouse IDs at the target workspace's items (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)), and the lakehouse commands don't change it. The upload confirmation says so when it refers to any.
- `Fabric Supersat: Create New Fabric Notebook` doesn't make them: create the notebook in Fabric, then download it.

Microsoft documents these file names (except T-SQL's). Real samples of each (new notebooks with one cell, 2026-11) show the same layout as a `.py` with the language's comment marker (`--`, `//`, or `#` for SparkR) and cells written as plain code, but samples with more cells, magics and attached items haven't been checked, so the extension never rewrites these files. Upload checks only that the file starts with `Fabric notebook source` after a comment marker (for example, `-- Fabric notebook source`) and has at least one cell.

A notebook's language can be changed in Fabric. Downloading it then replaces its local file with the new kind: for example, `<Name>.py` and its `.ipynb` are removed when it's downloaded as `<Name>.sql`. A notebook folder with more than one of these files can't be uploaded until you delete the extra ones.

Downloading a notebook that isn't supported says why, and it's skipped by `Fabric Supersat: Download All Notebooks`.

Notebook names must also work as folder names: names containing `\ / : * ? " < > |`, or starting or ending with a space, or ending with a dot, are refused rather than changed (a changed name wouldn't match on upload). Rename the notebook in Fabric first.

**Built-in resources aren't supported.** Files in a notebook's Built-in resources folder in Fabric (for example, `helper.py`) aren't downloaded or uploaded, and the extension has no local equivalent, because Fabric's public API doesn't include them ([Microsoft: Notebooks Resources Folder Support in Git](https://learn.microsoft.com/fabric/data-engineering/notebook-source-control-deployment#notebooks-resources-folder-support-in-git)). Microsoft's own deployment tool, fabric-cicd, has the same limitation: Fabric silently ignores resource files sent to its API, so a deployed notebook can fail on its first `import` of a resource ([fabric-cicd issue #1095](https://github.com/microsoft/fabric-cicd/issues/1095), labelled a known product issue). Uploading sends only the notebook's cells and metadata. Microsoft doesn't document whether that leaves a notebook's existing Built-in resources untouched, a single test at the time of writing showed that it did, but that still leaves Built-in resources undocumented and unsupported. Instead of Built-in resources, share code as described below.

### Sharing Code Between Notebooks

Keep shared code in Fabric items that the extension (or Fabric's own tools) can deploy, not in Notebook Built-in resources:

| Notebook language | Share code with | How |
| --- | --- | --- |
| **Python** | Another notebook, loaded with `%run` | Put the shared functions in their own Python notebook (for example, `Common`, created with `Fabric Supersat: Create New Fabric Notebook` → **Python**) and upload it to the same workspace. In each notebook that uses it, run `%run Common` (in its own cell, near the top); its functions and variables are then available. `%run` loads notebooks in the same workspace only, and can't load `.py` files ([Microsoft: Python experience on notebook](https://learn.microsoft.com/fabric/data-engineering/using-python-experience-on-notebook)). |
| **PySpark** | An Environment | Package the shared code as a Python library (`.whl`, or a single `.py`) and add it to a Fabric Environment's custom libraries, then attach the Environment to the notebook (`Fabric Supersat: Add Notebook Environment`, or in Fabric) ([Microsoft: Library management in Fabric environments](https://learn.microsoft.com/fabric/data-engineering/environment-manage-library)). The notebook can then `import` it. The attachment is stored in the notebook's metadata (`dependencies.environment`), which download keeps and upload points at the target workspace's environment of the same name (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)). The extension keeps Environments in source control and uploads and publishes them (see [Environments](#environments)). |

### Lakehouses and Environments in Other Workspaces

A notebook's header (the `# META` block at the top of the `.py`) refers to its **default lakehouse**, any **other lakehouses** attached to it, and its **environment** by ID. Uploaded unchanged to another workspace, for example from Dev to Test, a notebook would still use Dev's lakehouse. The default lakehouse and the environment also name the workspace they are in, by ID. Fabric always writes the real workspace ID.

**Recommendations.** New notebooks start without a lakehouse or environment.

- **Lakehouses:** don't set a default lakehouse or other lakehouses. Refer to tables by 3-part names (`Lakehouse.Schema.Table`) in lakehouses in the same workspace, and reach lakehouses outside the workspace through shortcuts. Ideally keep the names in shared code.
- **Environments:** use only environments in the notebook's own workspace, and keep them in `src/Environments` (see [Environments](#environments)), so each workspace (Dev, Test, Prod) has its own copy, matched by name on upload. Choose `replace` or `keep` with the `environment` setting (below). Fabric runs a notebook with an environment from another workspace only if both workspaces have the same capacity and network security settings, and even then uses the notebook's workspace's pool and compute settings ([Microsoft: Create, configure, and use an environment](https://learn.microsoft.com/fabric/data-engineering/create-and-use-environment)). The [workspace report](#environment-uses) lists the environments used from another workspace.
- If you must set lakehouses, the options below handle them.

**On upload**, by default each reference is pointed at the item with the **same name** (ignoring case) in the workspace you upload to, much as Microsoft's [fabric-cicd](https://microsoft.github.io/fabric-cicd/) does when deploying:

- **Your local files keep their IDs by default**: only the uploaded copy gets the new ones. To write them to the local files too (the `.py` and its `.ipynb`) before uploading, so what's in Fabric is what's on disk, choose so when you upload; it is off every time, and offered only when the upload changes an ID. The [names](#lakehouse-and-environment-names) in `<Name>.yaml` are then written too, as the target workspace's items, and the default lakehouse's name in the header (`default_lakehouse_name`) is kept in step with its ID, as it is in what is uploaded. `Fabric Supersat: Save and Upload Notebook`'s confirmation lists the IDs it changes and adds an **Overwrite and Write IDs Locally** (or **Create and Write IDs Locally**) button; `Fabric Supersat: Upload All Notebooks` and `Fabric Supersat: Sync Workspace` (making the workspace match `src/`) follow their confirmation with an unticked checkbox, *Write the changed lakehouse and environment IDs to the local files*, naming the notebooks it affects (Enter continues, Escape cancels the upload). Written IDs show in source control: commit them, or discard them to go back. Unwritten, a notebook still counts as unchanged for **Upload Changed**, and the compare commands and `Fabric Supersat: Sync Workspace` show it as **Same** as the workspace's copy, with a note that its IDs differ only as upload changes them (see [Comparing with a Workspace](#comparing-with-a-workspace)).
- **Items already in the target workspace are left as they are**, so uploading back to the workspace a notebook came from changes nothing.
- **The name to match** is, in order: the item's name in the [items cache](#items-cache), found by its ID in any of your workspaces; else its name in the notebook's `<Name>.yaml` ([names](#lakehouse-and-environment-names)), for an item the cache doesn't have (for example, one you can't access); else, for the default lakehouse, the name the header stores. The target workspace's items come from the items cache too, listed from Fabric as the upload starts (by the refresh `Fabric Supersat: Upload All Notebooks` and `Fabric Supersat: Sync Workspace` start with, or, for `Fabric Supersat: Save and Upload Notebook`, the target workspace alone).
- **If the target workspace has no item with that name**, or the name isn't known, the reference is kept and you get a warning. The log (`Fabric Supersat: Show Log`) lists each reference kept and why, and every ID changed.
- **An all-zeros workspace ID** (`00000000-0000-0000-0000-000000000000`, as in some of Microsoft's fabric-cicd samples) is read as the notebook's own workspace. Upload writes the target workspace's ID instead, as Fabric replaces the zeros with the real ID anyway. The item is named by its ID like any other, since the cache is searched in every workspace.
- **Other lakehouses** have no workspace in the header; the cache finds them by ID in any workspace, and their workspace in `<Name>.yaml` says where they are. The default lakehouse's own entry among them always follows the default lakehouse's setting.
- **Code cells are never changed.** IDs, paths or connection strings written in code (for example, `abfss://` paths) aren't touched.

**Settings**: one per kind of reference. They are set in `src/fabric-supersat.yaml`, next to `src/Notebooks`, and **committed with your notebooks**, so everyone working on the project uploads with the same rules:

```yaml
# Fabric Supersat notebook settings for this project.
# Commit this file with your notebooks: everyone using the project uploads with these
# settings. Edit them here; your comments and layout are kept.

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
```

- **Created** the first time you download, upload or create a notebook in a project without one, with the settings in effect: your current VS Code settings, defaults included. After that the extension never changes it; edit it in the file.
- **Values in the file override the VS Code settings** of the same names (see [Settings](#settings)). A value you remove from the file falls back to the VS Code setting, and without the file (or with no folder open) the VS Code settings apply on their own.
- **An invalid value** (for example, `environment: swap`, or an unquoted `pythonVersion: 3.10`, which YAML reads as 3.1) stops the command with an error naming the setting, and the file is left alone.
- **`pythonVersion`** is the Python version of new Python notebooks; see [Creating a notebook](#notebooks). A file created before this setting existed has no `pythonVersion`, so the VS Code setting applies until you add it.
- **Used in every mode**, [Restricted Mode](#restricted-mode) included, like the notebook files themselves.
- With Red Hat's YAML extension installed, the file gets autocomplete, descriptions on hover and warnings for typos.
- The VS Code settings are listed in [Settings](#settings).

### Editing Properties, Lakehouses and Environments

These commands change a notebook's or environment's local files only, so the change shows in source control and reaches Fabric when you upload. Each works on the item whose file is open in the editor (any of its files, including `<Name>.yaml`), or asks you to pick one from `src/`. They are also in the Explorer's right-click menu, under **Fabric Supersat**, for a notebook's or environment's folder or files (the lakehouse and environment commands for notebooks only), and in the notebook toolbar's **…** menu for the open notebook:

| Command | Changes |
| --- | --- |
| `Fabric Supersat: Add Item Description` / `Fabric Supersat: Remove Item Description` | `description` in `<Name>.yaml` (notebooks and environments). Add shows the current description to edit, up to Fabric's 256 characters. Remove (or Add with an empty description) deletes the key: the item has no description, so upload clears Fabric's. |
| `Fabric Supersat: Add Item Folder` / `Fabric Supersat: Remove Item Folder` | `folder` in `<Name>.yaml` (notebooks and environments). Add lists the selected workspace's folders (if a workspace is selected and the [items cache](#items-cache) has it), **Workspace Root** and **Enter a Folder Path…** for a path such as `Bronze/Ingest`, checked against Fabric's folder name rules; missing folders are created on upload. Remove (or Add with **Workspace Root**) deletes the key: the item belongs in the workspace root, so upload moves it there. |
| `Fabric Supersat: Add Notebook Default Lakehouse` / `Fabric Supersat: Remove Notebook Default Lakehouse` | The default lakehouse in the notebook's `.py` header, picked from your workspaces' lakehouses: its ID, name and workspace ID, and it's added to the attached lakehouses. A previous default is replaced and detached, so the notebook's lakehouses are the new default and the other lakehouses it already had (as `<Name>.yaml` then names them); to keep the old one attached, add it again with `Fabric Supersat: Add Notebook Other Lakehouse`. Remove asks whether to detach it too (**Remove**) or keep it attached (**Keep as Other Lakehouse**). |
| `Fabric Supersat: Add Notebook Other Lakehouse` / `Fabric Supersat: Remove Notebook Other Lakehouse` | Other attached lakehouses in the notebook's `.py` header (`known_lakehouses`), picked from your workspaces' lakehouses (several at once; those already attached aren't listed). Remove lists the notebook's other lakehouses by name where the [items cache](#items-cache) has them (in any of your workspaces), else by ID; it never removes the default lakehouse. |
| `Fabric Supersat: Add Notebook Environment` / `Fabric Supersat: Remove Notebook Environment` | The environment in the notebook's `.py` header (`dependencies.environment`), picked from your workspaces' environments: its ID and workspace ID, replacing any other. Remove detaches it (named where the items cache has it, else by ID). |

- **Lakehouses and environments are picked from every workspace you can see**, not just the selected one: the list has a heading for each workspace, the selected workspace first, then the others by name, so items with the same name in different workspaces can be told apart. The lists come from the [items cache](#items-cache), so they open at once, as last listed: one created in Fabric since may be missing. The refresh button in the list's title bar lists your workspaces from Fabric again and updates the list, keeping what you ticked. A lakehouse or environment in another workspace is still pointed at the target workspace's item of the same name when you upload, as the [settings](#lakehouses-and-environments-in-other-workspaces) say; to keep it, set that reference to `keep`.
- **`<Name>.yaml`** is created if missing (without a placeholder `description`, when only the folder is set), and otherwise updated in place, keeping your comments; one left [setting nothing](#name-yaml-that-sets-nothing) is deleted (asking first if it has comments of your own). The lakehouse and environment commands also write the [names](#lakehouse-and-environment-names) of what the header then has to it. A file with unsaved changes in an editor, or with a YAML error, stops the command, before anything is changed.
- **The notebook header** is written as Fabric writes it in a `.py` (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)): with no lakehouses left, the header keeps an empty `"lakehouse"` entry (`"known_lakehouses": []`), as Fabric writes it when every lakehouse is removed in the portal. A notebook that never had a lakehouse (for example, a new one) keeps `"dependencies"` without it. An environment is written as `"environment": { "environmentId": …, "workspaceId": … }`, after the lakehouses, and removing it leaves no `"environment"` entry; no real Fabric `.py` has yet shown where Fabric puts it next to lakehouses, or what it leaves when one is detached in the portal. The `.ipynb` is regenerated from the `.py`, keeping its outputs. An open notebook with unsaved changes is saved first, as `Fabric Supersat: Save and Upload Notebook` does; if both its files have unsaved changes, the command stops. Code cells are never changed.
- **Upload Changed** and the compare commands see these changes as they do any other edit. Lakehouses and environments from any workspace are matched by name on upload, as the [settings](#lakehouses-and-environments-in-other-workspaces) say.
- You can also change them by editing the [names](#lakehouse-and-environment-names) in `<Name>.yaml` and saving it.

### Upload Changed

`Fabric Supersat: Upload All Notebooks` remembers what was last downloaded from or uploaded to each workspace, or found the same as Fabric's by `Fabric Supersat: Refresh Workspace Information` or `Fabric Supersat: Compare Notebook with Workspace`, in `.fabric-supersat/workspaces/<Workspace Name>/sync-state.json` (a hash of each notebook's `.py`; [environments](#environments) are recorded there too, by a hash of their files, for `Fabric Supersat: Upload All Environments`). If only some notebooks changed locally since, it offers **Upload Changed** next to **Upload All**. Upload Changed can't see changes made in Fabric since; Upload All overwrites them. Bulk commands update the file a few times in all, not once per notebook: changes made while it's being written are saved together in the next write, which keeps commands quick where file access is slow (for example, with antivirus scanning).

## Environments

Fabric Environments (Spark compute settings and libraries for PySpark notebooks) are kept in your project as files, so they're in source control next to the notebooks that use them, and can be uploaded to other workspaces (for example, Test and Prod) by name, as notebooks are.

`Fabric Supersat: Download Environment` (or `Fabric Supersat: Download All Environments`) writes each environment as files, one per part of its definition in Fabric, exactly as Fabric sends them ([Microsoft: Environment definition](https://learn.microsoft.com/rest/api/fabric/articles/item-management/definitions/environment-definition)). Every part is optional:

| File | Holds |
| --- | --- |
| `src/Environments/<Name>/Setting/Sparkcompute.yml` | Spark compute settings: pool, runtime version, driver and executor sizes, Spark properties. The pool is referred to by ID (`instance_pool_id`). |
| `src/Environments/<Name>/Libraries/PublicLibraries/environment.yml` | Public libraries (from PyPI or Conda), in Conda's YAML format. |
| `src/Environments/<Name>/Libraries/CustomLibraries/<file>` | Custom libraries: `.whl`, `.py`, `.jar` or `.tar.gz`, byte for byte. |
| `src/Environments/<Name>/<Name>.yaml` | The environment's description and [workspace folder](#notebook-folders), as for notebooks. |

- **Download gets the environment as last saved in Fabric**, including changes that are saved but not yet published. For example, a public library added and saved, but not published, is already in `environment.yml`. Publish in Fabric before running notebooks that need the change.
- Like notebooks, environments are identified by **name**: no Fabric ID is stored, and the name must work as a folder name.
- Fabric's `.platform` file (its Git integration's metadata) isn't kept, as for notebooks.
- **Downloading again** replaces the files, after asking. Files under `Libraries/` and `Setting/` that Fabric no longer has (for example, a custom library removed in Fabric) are deleted, so the folder matches Fabric. Other files you add to the folder, and your comments in `<Name>.yaml`, are kept.
- After writing the files, download reads them back and checks they give Fabric's definition exactly; if not, it stops with an error naming the files. Parts Microsoft doesn't document are kept, and listed in the log as a warning.

**Uploading.** `Fabric Supersat: Upload Environment` uploads the environment whose file is open in the editor (or one you pick); `Fabric Supersat: Upload All Environments` uploads every one in `src/Environments`, and offers [Upload Changed](#upload-changed) for those changed since they were last downloaded from or uploaded to that workspace (or whose description or folder differs). Both save open files in the environment's folder first, and ask before changing anything.

- **An upload replaces the environment's definition** in the selected workspace with the files under `Setting/` and `Libraries/` (text files with LF line endings, as notebooks are uploaded; custom libraries byte for byte), or creates the environment if there isn't one with that name. A custom library deleted locally is removed in Fabric. Other files in the folder aren't uploaded.
- **Description and folder** follow `<Name>.yaml`, the source of truth, as for notebooks: upload sets the description (clearing it if the file sets none), creates any missing folders, and moves the environment to the file's folder (the workspace root if it names none).
- An environment with no files under `Setting/` or `Libraries/` isn't uploaded (download it first, or add its `Setting/Sparkcompute.yml`), nor is one whose `<Name>.yaml` has an error.
- **The Spark pool is uploaded as it is.** `Sparkcompute.yml` refers to a custom pool by ID (`instance_pool_id`; none means the starter pool), and a workspace's custom pools have IDs of their own. If the pool isn't one of the target workspace's custom pools, the confirmation says so, but the ID is still uploaded unchanged: it may be a capacity pool, which applies to every workspace on the capacity. Pointing it at a pool of the same name, as notebook references are, isn't done yet: no real sample of an environment on a custom pool has confirmed how Fabric writes it.

**Publishing.** An upload saves the changes in Fabric, just as saving an environment in the Fabric portal does: notebooks use them only once the environment is **published**. After an upload, the message offers **Publish** (for several, **Publish N**), and `Fabric Supersat: Publish Environment` publishes any environment in the selected workspace, after asking.

- Publishing makes the saved changes take effect for every notebook that uses the environment, for everyone using the workspace.
- It can take many minutes (Microsoft's example took about half an hour). A progress notification shows its state (Waiting, Running…) until it ends. Cancelling the notification only stops watching: the publish goes on in Fabric. Watching also stops after an hour.
- Fabric publishes one change at a time per environment: if one is already being published, you're told to wait for it.
- If publishing fails, Fabric's API doesn't say why: open the environment in the Fabric portal to see.

**Comparing.** `Fabric Supersat: Compare Environment with Workspace` (the environment whose file is open, or one you pick) and `Fabric Supersat: Compare All Environments with Workspace` compare `src/Environments` with the selected workspace, the same way notebooks are compared (see [Comparing with a Workspace](#comparing-with-a-workspace)): **Different**, **Only in Fabric**, **Only Local**, **Not Fetched** or **Same**, and the description and folder against `<Name>.yaml`.

- Only the files under `Setting/` and `Libraries/` count. Line endings don't, in the text files (`.yml`, `.yaml`, `.py`); custom libraries are compared byte for byte.
- Environments are fetched from Fabric each time (one request each); unlike notebooks, there's no cache, since custom libraries can be large. An environment found the same is recorded for **Upload Changed**, as for notebooks.
- Picking an environment that differs lists its files that differ, and opens the one you pick in a diff, Fabric's on the left (read-only). For a custom library (a binary file), it says the two sizes instead. The properties button opens the `<Name>.yaml` diff.
- `Fabric Supersat: Sync Workspace` syncs environments along with notebooks (see [Syncing with a Workspace](#syncing-with-a-workspace)).

**Creating and deleting.** `Fabric Supersat: Create New Environment` asks for a name and writes `src/Environments/<Name>/Setting/Sparkcompute.yml` with the settings Fabric gave a new environment in 2026-11: the starter pool and runtime 2.0. Change them if you need to, then upload it; nothing is created in Fabric until you do. `Fabric Supersat: Delete Environment` deletes an environment **Local Only** (its `src/Environments/<Name>/` folder, to the trash where possible), **Workspace Only** (for everyone using the workspace, with its settings and libraries) or **Both** (in the workspace first; if Fabric refuses, the local files are left alone), as `Fabric Supersat: Delete Notebook` does. Fabric won't delete an environment while a notebook uses it or it is the workspace's default environment, and its error doesn't say why, so a refusal is shown as a warning that says so: attach the notebooks that use it to another environment (or none), and change the workspace's default environment if it is this one, then delete it again. The warning lists its known uses: the workspace's notebooks whose header has it, as `Fabric Supersat: Refresh Workspace Information` last cached them (with when; or that they aren't known, without a cache), the notebooks in `src/Notebooks` whose header has it, and the workspace's default environment (read from Fabric then). Other uses can't be found, as in the [workspace report](#environment-uses).

## Workspace Information

The `Fabric Supersat: Refresh Workspace Information` command saves what Fabric reports about the selected workspace in `.fabric-supersat/workspaces/<Workspace Name>/` (one folder per workspace, so Dev, Test and Prod can sit side by side). The folder and files are named after the workspace; a name that can't be a file name on every OS (for example, one with `/` or `:`) is encoded, as `%2F` or `%3A`:

- `<Workspace Name>.md` (with the start of the workspace's ID if [another workspace has its name](#selected-workspace), in the folder name too) is easy to read, and opens in a preview when the command finishes. With `fabric-supersat.reports.openWhenDone` turned off, a notification offers to open it instead (**Open Report**). It starts with summaries: item types and their counts, notebooks by language, and how notebooks compare with `src/Notebooks`. Then come the workspace and its Git connection, the folder tree, and one section per item type. That includes each notebook's language, default lakehouse and environment, and how it compares with `src/Notebooks`, with why it's **Same** though its IDs differ, or how its lakehouses and environment differ (see [Comparing with a Workspace](#comparing-with-a-workspace)) (local-only notebooks are listed there too, as **Only Local**, with the folder and description from their `<Name>.yaml` and the language, default lakehouse and environment from their `<Name>.py`), each lakehouse's SQL connection string, OneLake paths and tables, and each warehouse's connection string. Next are member roles and Spark settings. Finally, copyable lists: names of each item type one per line, and every item as CSV.
- `<Workspace Name>.json` holds the same data, for copying or for other tools.
- `notebooks-cache/<Notebook Name>/` holds each notebook as fetched, for `Fabric Supersat: Compare All Notebooks with Workspace`: Fabric's file (`notebook-content.py`) and `cache-info.json` (its ID, when it was fetched, why it couldn't be, if it couldn't, and its description and folder).

**Environment uses.** <a id="environment-uses"></a>The report's Environments section ends with a table of every environment that is in the workspace, in `src/Environments`, or used by a notebook, with what is known to use it and checks, and the recommendation: use only environments in the notebook's own workspace, and keep them in `src/Environments`. The summary at the top says how many need a look.

- **Known uses** are the workspace's notebooks (their headers, fetched with **Notebook details**; without it they're left out), the notebooks in `src/Notebooks` (their `.py` headers, or source-only files), and the workspace's default environment (its Spark settings name it). Environments in other workspaces are named from the [items cache](#items-cache), and one it doesn't have by the notebook's `<Name>.yaml`.
- **⚠ used from another workspace**: a notebook in the workspace whose environment is in another workspace, or a notebook in `src/Notebooks` whose environment would still be in another workspace if uploaded to this one (its environment setting is `keep`, or this workspace has no environment of that name). Fabric runs such a notebook only if both workspaces have the same capacity and network security settings, so the check also says when the items cache shows the other workspace on another capacity.
- **⚠ not in `src/Environments`**: used, but not kept in source control, so it can't be uploaded to another workspace. Download it.
- **no known use**: in the workspace or `src/Environments`, but nothing above uses it. It may still be used elsewhere: notebooks in other workspaces, and other items such as Spark job definitions, aren't found, as Fabric's API doesn't say what uses an environment.

**Notebook details**, ticked by default in the command's options, fetches each notebook's content to fill in its language, references and comparison. It's slower on workspaces with many notebooks. It also:

- **Caches the notebooks**, replacing the previous cache and removing notebooks no longer in the workspace. If you cancel, notebooks not reached yet keep their previous cached version, which may be out of date: a warning (also in the log) names them, and any with no cached version, which show as **Not Fetched**. After a refresh, downloading, uploading or deleting a notebook, and `Fabric Supersat: Compare Notebook with Workspace`, update that notebook in the cache. Changes made in Fabric by anyone else show only after the next refresh.
- **Updates the sync state** used by **Upload Changed** (see [Upload Changed](#upload-changed)): a notebook found the **Same** as Fabric's is recorded as synced, so Upload Changed skips it, and a local notebook no longer in Fabric is forgotten, so it counts as changed. A **Different** notebook is left as it was, since it may have been changed in Fabric rather than locally.

Without notebook details, the cache and sync state aren't changed. **Member roles** (names and email addresses) are included unless you turn off `fabric-supersat.metadata.includeMemberRoles`. Anything Fabric won't show you, for example, member roles without a role that can see them, is listed under **Not available** at the end, and the rest is still saved. If the workspace's item list isn't available, the cache and sync state aren't changed, and no notebook is called **Only Local**.

The files are for reading only: no command acts on an ID read from them. Items are still known by name: a notebook or environment by its name in `src/`, and the lakehouses and environments a notebook uses by the IDs in its header, which the [items cache](#items-cache) (not these files) names and finds. Run the command again to refresh them. (The [items cache](#items-cache) is kept separately, for pickers and names.) The command also refreshes the items cache, as described there.

## Items Cache

The extension keeps a list of every workspace you can see, with all its items (of every type) and folders, so it can show them without asking Fabric each time. It's held in memory, and saved in `.fabric-supersat/cache/workspace-items.json` so it lasts after VS Code closes (it's read back when next needed). The file holds when every workspace was last listed (`lastFullRefreshAt`), then every workspace, by name: its ID, name, type and capacity, each item's ID, name, type and folder, and each folder's ID, name and parent folder. Item descriptions aren't kept.

The lakehouse, environment and folder pickers (see [Editing Properties, Lakehouses and Environments](#editing-properties-lakehouses-and-environments)) list it at once, with a refresh button, Remove Notebook Other Lakehouse and Remove Notebook Environment use it to name what they remove, it gives the [lakehouse and environment names](#lakehouse-and-environment-names) written to each notebook's `<Name>.yaml` and shown when you [hover over an ID](#hover-over-an-id) in a notebook's header (which never refreshes it), and the compare commands and `Fabric Supersat: Sync Workspace` use it to [compare lakehouse and environment IDs](#comparing-lakehouse-and-environment-ids) by what an upload would send. Connection strings and member roles aren't kept here; they are in the [workspace information](#workspace-information) report.

**When it's refreshed.** A full refresh lists your workspaces, then each workspace's items and folders: 1 request, plus 2 per workspace. There is no refresh on a timer, since that would use up Fabric's per-minute request quota for nothing. Instead, it's refreshed:

- **The first time it's needed in a session** (for example, opening a picker), never at startup. So a fresh clone, with no cache yet, gets one when first needed.
- **After you sign in** (`Fabric Supersat: Sign In to Fabric`, or picking a tenant in `Fabric Supersat: Configure Sign-In`).
- **When these commands start**: `Fabric Supersat: Sync Workspace`, `Fabric Supersat: Upload All Notebooks`, `Fabric Supersat: Upload All Environments`, `Fabric Supersat: Download All Notebooks`, `Fabric Supersat: Download All Environments` and `Fabric Supersat: Refresh Workspace Information`. It runs alongside the command, which waits for it only to [name](#lakehouse-and-environment-names) the lakehouses and environment of the notebooks it downloads (or writes changed IDs to), and, for uploads and comparisons, to match them in the target workspace (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)). If it fails (for example, you weren't signed in yet), the target workspace alone is listed for the upload.
- **For one workspace**, when a lakehouse or environment isn't in the cache but the notebook header names the workspace it is in (3 requests, at most once a minute per workspace). For a download, an all-zeros workspace ID stands for the workspace downloaded from. Also when a name in a notebook's `<Name>.yaml` isn't found, when saving the file or checking it against the header: its workspace is listed again, or every workspace if the cache doesn't have one with that name (skipped if everything was listed less than a minute ago). `Fabric Supersat: Save and Upload Notebook` and `Fabric Supersat: Compare Notebook with Workspace` list the target workspace this way too.
- **When you ask**: `Fabric Supersat: Refresh Items Cache` (for example, before working offline, or after creating items in Fabric), or a picker's refresh button. Only these may ask you to sign in. A picker whose first refresh found nothing (for example, because you weren't signed in) also refreshes asking you to sign in, since you want the list.

The automatic refreshes never ask you to sign in: without a sign-in they're skipped and the cache is used as it is (tried again a minute later). They are also skipped if everything was listed less than a minute ago, by this or another VS Code window on the same project. Each full refresh saves the file (with its new `lastFullRefreshAt`); a refresh of one workspace saves it only if that workspace changed, without changing `lastFullRefreshAt`. Each workspace's own `listedAt` says when it was last listed with those contents. A workspace no longer listed (deleted, or no longer shared with you) is removed, as is one whose items can't be listed (for example, without access; named in the log as a warning), so the cache holds only what Fabric last listed. Pickers opened while a refresh is under way show the cache as it was.

**Several VS Code windows** on the same project share the file. A window reads it again when another has changed it, and writes it whole, to a temporary file that then replaces it, so no window ever reads half of it. Reading the file to change it and writing it back is done holding a lock file, `cache/workspace-items.lock`, so no other window writes in between: a refresh of one workspace changes only that workspace in the file as it is then. The lock is held for a moment only, and removed after.

If a window can't get the lock within a few seconds (another window holds it, or one that closed while saving left it), it asks: **Could not obtain the items cache lock. Remove the lock file and continue?** The dialog says when the lock was taken. Remove it only if no other window is saving the cache. If you don't, the cache is still used, but not saved this time. An automatic refresh doesn't stop to ask: a notification (once a session) says the cache wasn't saved and offers **Remove Lock File**, and the next refresh saves it.

**Other rules.**

- **Signing out**, or changing the sign-in method or client ID, makes the next use refresh again, since the account may have changed. **Changing the tenant** deletes the cache, since its workspaces belong to the old tenant; other windows on the project then forget theirs too.
- **Workspaces with the same name** are listed in pickers with the start of their ID, for example `Finance (3f2a9c1e)` (see [Selected Workspace](#selected-workspace)).
- **Renames** a refresh finds (the same ID with a new name) update the notebooks' [names](#renamed-in-fabric). Only the window that refreshes does this, comparing with the file as it was before, so two windows on one project don't both do it.
- **Automatic refreshes never create `.fabric-supersat`**: without it, the cache is kept in memory until VS Code closes. `Fabric Supersat: Refresh Items Cache` and the refresh button create it (asking first, as always).
- **No project folder, or [Restricted Mode](#restricted-mode)**: the cache is kept in memory only. Its files aren't read or written, since an untrusted folder could come with its own.

## Testing Notebook Formats

`Fabric Supersat: Test Notebook Formats` checks that the extension handles every notebook in the selected workspace exactly as Fabric exports it. For each notebook it downloads both Fabric exports (the Git-format `notebook-content.py`, or `.sql`, `.scala`, `.r`, and the `.ipynb`), and checks, without changing anything in `src/`:

1. Reading and rewriting Fabric's `.py` gives back exactly the same text.
2. The `.py` generated from Fabric's `.ipynb` is identical to Fabric's `.py`.
3. The `.ipynb` generated from Fabric's `.py` (what download writes; here keeping Fabric's outputs, as a local `.ipynb`'s outputs are kept) matches Fabric's `.ipynb`.
4. Both exports agree on the notebook's language (for example, T-SQL). Download decides from the Git-format file. For a notebook kept for [source control only](#supported-notebooks), the other checks are skipped, since its file isn't converted; its samples are still useful for confirming the format.
5. Uploading it back to its own workspace leaves its lakehouse and environment IDs alone. A warning here usually means it refers to items in another workspace.
6. It has only the header keys (`kernel_info`, `dependencies`) and cell types (code, markdown) the extension knows. Other header keys are left out by download, upload and editing, and an `.ipynb` with other cell types (for example, raw cells) isn't synced to the `.py`, so a warning here lists what they are.

The report is `.fabric-supersat/diagnostics/format-test.md`, with the results also in `format-test.json`. It opens in a preview when the command finishes, next to a message with the totals; with `fabric-supersat.reports.openWhenDone` turned off, the message offers to open it instead (**Open Report**). It has a table of every notebook's checks and the first difference for each failure. Both exports of each failing notebook are saved in `.fabric-supersat/diagnostics/samples/<Notebook>/`, with every ID replaced by a numbered placeholder (the same ID gets the same placeholder in both files), ready to share as an example. **Review samples before sharing**: names, code and cell outputs are kept as they are.

## Comparing with a Workspace

`Fabric Supersat: Compare All Notebooks with Workspace` and `Fabric Supersat: Compare Notebook with Workspace` compare notebooks in `src/Notebooks` with the selected workspace (for environments, see [Environments](#environments)). Neither changes `src/` or Fabric: they're a convenience, or a last resort for getting back on track with the source-code-first workflow. To act on the differences, use `Fabric Supersat: Sync Workspace` (see [Syncing with a Workspace](#syncing-with-a-workspace)).

A notebook counts as the same when downloading it would write exactly your file (a `<Name>.py` where Fabric now has a `.sql` file, for example, is different), or when uploading your file would send exactly Fabric's. Each notebook is shown as **Different**, **Only in Fabric**, **Only Local**, **Not Supported**, **Not Fetched** or **Same**.

**Lakehouse and environment IDs.** <a id="comparing-lakehouse-and-environment-ids"></a>A notebook's `.py` header refers to its lakehouses and environment by ID, and an upload points them at the workspace's items of the same name, as the [settings](#lakehouses-and-environments-in-other-workspaces) say. So a notebook uploaded from Dev to Test without writing the IDs to your files has Test's IDs in Test, and yours has Dev's. The compare commands, `Fabric Supersat: Sync Workspace` and `Fabric Supersat: Refresh Workspace Information` compare such a notebook by what uploading it would send:

- **Same, with a note** (*IDs differ only as upload changes them*) when uploading your `.py` would send exactly Fabric's file. The log lists each ID the upload changes. It's recorded for **Upload Changed** as unchanged, and `Fabric Supersat: Sync Workspace` making the workspace match `src/` has nothing to upload for it (unless its description or folder differs). Making `src/` match the workspace, which includes its IDs, downloads it (**Different**, *only its lakehouse and environment IDs differ*), so your files then have the workspace's IDs.
- **Different**, with how its lakehouses and environment differ by name, when what it would upload doesn't attach the same items as Fabric's copy, for example *Default lakehouse: Fabric's "Bronze" (Sales (test)), yours "Silver" (Sales (test))*, or *Environment "Spark Libraries" (Sales (test)): only in Fabric's*. "Yours" is what uploading would send: an item the upload matches by name is named in the workspace you compare with, and one it keeps in its own. Shown under the notebook's name in the lists, and in `Fabric Supersat: Compare Notebook with Workspace`'s message and the log.
- With a setting that keeps IDs (`keep`), an upload doesn't change them, so IDs that differ from Fabric's make the notebook **Different**.
- Items are named and matched from the [items cache](#items-cache), and your `<Name>.yaml`'s [names](#lakehouse-and-environment-names) for IDs it can't name. A notebook kept for [source control only](#supported-notebooks) is compared as text, since upload sends it as it is. So is every notebook if `src/fabric-supersat.yaml` has an error (the log says so).
- **Same, with a note** (*upload would change its IDs*) when your file is exactly Fabric's, but uploading it would now change its IDs (for example, it was uploaded with `keep`, and the setting is now `replace`). Downloading would write your file, so there's nothing to download, and the diff shows none. But it isn't recorded for **Upload Changed** (one recorded before is forgotten), so Upload Changed uploads it, and `Fabric Supersat: Sync Workspace` making the workspace match `src/` uploads it (**Different**, with that note). The log lists the IDs the upload changes.
- The diff still shows your file as it is, IDs included.

The `Fabric Supersat: Compare All Notebooks with Workspace` command compares every notebook in `src/Notebooks` with the workspace's notebooks as of its last `Fabric Supersat: Refresh Workspace Information` (the cached notebooks; see [Workspace Information](#workspace-information)). It sends no requests to Fabric for the notebooks, and uses the items cache as it is to compare IDs (refreshed only on its first use in a session, or to look up an ID it doesn't have), so it's quick, and the title says how up to date the notebook cache is (when its oldest notebook was fetched). If there's no cache yet, it offers to refresh, then compares. The refresh button in the list's title bar refreshes and compares again. The list shows differences first, and stays open while you look through it. Pick a notebook to open it:

- **Different** or **Same** opens a diff: Fabric's version on the left (read-only), your `src/` file on the right. A **Same** notebook whose description or folder differs opens its `<Name>.yaml` diff instead.
- The properties button next to a notebook whose description or folder differs opens its `<Name>.yaml` diff.
- **Only in Fabric** opens Fabric's version, read-only.
- **Only Local** opens your file.

The `Fabric Supersat: Compare Notebook with Workspace` command (also the compare button in the notebook toolbar) compares the open notebook with its current version in Fabric, fetched there and then (and the workspace's items, listed into the items cache to compare IDs). It opens a diff if they differ, opens Fabric's version if you have no local `.py` (or source-only file), and otherwise says whether it's the same, not in the workspace, or not supported. If only the description or folder differs, it says so and opens the `<Name>.yaml` diff; if the content differs too, it opens the content diff and offers **Compare <Name>.yaml**. It compares the saved file. It also updates that notebook in the cache (if there is one) and in the sync state, as a refresh does.

**Description and folder.** For a notebook in both places, its description and [workspace folder](#notebook-folders) in Fabric are compared with its `<Name>.yaml` too, the source of truth, and shown next to its status (for example, **Same · description differs**):

- They differ if Fabric's isn't the same as the file's. A value the file doesn't set (no file, or no `description` or `folder` in it) is no description, or the workspace root, so a description in Fabric, or a folder other than the root, differs from it.
- Folders are compared as paths, ignoring case, as upload matches them.
- The [lakehouse and environment names](#lakehouse-and-environment-names) aren't compared: they're a view of the `.py` header, which is compared with the content. The properties diff's left side keeps your file's names.
- A `<Name>.yaml` with an error isn't compared, and that's shown instead (**its .yaml properties file can't be read**).

The properties diff shows `<Name>.yaml` on both sides: on the left as downloading would write it (Fabric's description and folder, in your file with your comments), on the right your file (empty if you have none). Caches written before descriptions and folders were kept have none to compare; `Fabric Supersat: Refresh Workspace Information` adds them.

## Syncing with a Workspace

The `Fabric Supersat: Sync Workspace` command brings the selected workspace and `src/Notebooks` and `src/Environments` into line, in the direction you pick:

| Direction | Different | Only Local | Only in Fabric |
| --- | --- | --- | --- |
| **Make the workspace match src/** | Uploaded, overwriting Fabric's | Created in Fabric | Deleted in Fabric |
| **Make src/ match the workspace** | Downloaded, replacing the local files | Local files deleted | Downloaded |

[Environments](#environments) are synced the same way, compared as `Fabric Supersat: Compare All Environments with Workspace` does, and listed with the notebooks (marked **Environment:**). Uploaded environments go to their saved state in Fabric, as `Fabric Supersat: Upload Environment` does, and afterwards the message offers to publish them. Environments are synced before notebooks, so a notebook uploaded to the workspace is pointed at an environment this sync creates there (matched by name, as on any upload); the checkbox that offers to write changed IDs to the local files counts such notebooks too. A notebook and an environment can have the same name: each kind is compared and synced on its own.

1. **Making the workspace match `src/`, it checks the lakehouse and environment names** in each notebook's `<Name>.yaml` against its `.py` header first. If any don't match, it asks whether to use the header, use the names or leave them (see [Names that don't match the header](#names-that-dont-match-the-header)), before comparing, so the comparison and the upload see the fix. A **Use Names** fix that changes a header shows as a change to the notebook, as any edit would. Making `src/` match the workspace, it checks once the sync is done instead (also when everything was already in sync, but not if you cancel): downloads write the names from Fabric's headers, so only notebooks the sync didn't download can still disagree. There, **Use Names** makes the notebook differ from the workspace's.
2. **It fetches every notebook and environment from Fabric** (one request each, cancellable), rather than using the notebook cache, so it never acts on an out-of-date copy. Like `Fabric Supersat: Refresh Workspace Information` with notebook details, that replaces the notebook cache and updates the sync state. Cancelling the fetch changes nothing.
3. **It compares** each notebook as [Comparing with a Workspace](#comparing-with-a-workspace) describes: line endings ignored, lakehouse and environment IDs [compared by what an upload would send](#comparing-lakehouse-and-environment-ids) when making the workspace match `src/` (so a notebook whose IDs an upload would change is uploaded, even if its file is Fabric's), and by the files themselves when making `src/` match the workspace (so IDs that differ are downloaded), description and folder included. A notebook the **Same** in content still counts as changed when its description or folder differs: syncing to the workspace sets Fabric's to the ones `<Name>.yaml` names (moving the notebook, and creating folders as needed), and syncing to `src/Notebooks` writes Fabric's into `<Name>.yaml`, keeping your comments. A description or folder only in Fabric (one `<Name>.yaml` doesn't set) is cleared, or the notebook moved to the workspace root, when syncing to the workspace, and written into `<Name>.yaml` when syncing to `src/Notebooks`. Notebooks that differ in content are uploaded or downloaded whole, which brings their description and folder into line too.
4. **It lists what would change**, all ticked, with any description and folder differences. Untick any to leave them alone. Each has a compare button that opens its content diff (Fabric on the left), and, where the description or folder differs, a properties button that opens its `<Name>.yaml` diff, as `Fabric Supersat: Compare All Notebooks with Workspace` does. The list stays open while you look.
5. **It asks you to confirm**, listing each kind of change. Then it uploads, downloads and deletes exactly as `Fabric Supersat: Upload All Notebooks`, `Fabric Supersat: Download All Notebooks` and `Fabric Supersat: Delete Notebook` do: uploads point lakehouse and environment references at the workspace's items (see [Lakehouses and Environments in Other Workspaces](#lakehouses-and-environments-in-other-workspaces)) and create any folders `<Name>.yaml` names; downloads keep the outputs of unchanged cells; deletes in Fabric are for everyone using the workspace; local deletes move `src/Notebooks/<Name>/` and `.fabric-supersat/Notebooks/<Name>/` to the trash where possible. One failure doesn't stop the rest.

Left alone in both directions, and listed in the log: notebooks that aren't [supported](#supported-notebooks), and items that couldn't be fetched (a local item whose Fabric version couldn't be fetched is never treated as Only Local). Syncing to the workspace saves open notebook and environment files first, as `Fabric Supersat: Upload All Notebooks` and `Fabric Supersat: Upload All Environments` do, and leaves out any it can't save. Syncing to `src/` leaves out items with unsaved changes in an editor, rather than replacing or deleting files under it.

## Running Notebooks with Fabric Data Engineering

Microsoft's [Fabric Data Engineering](https://marketplace.visualstudio.com/items?itemName=SynapseVSCode.synapse) extension (`SynapseVSCode.synapse`) has a kernel that runs notebooks on Fabric, but only for notebooks in its own **work folder**. The `Fabric Supersat: Use Fabric Data Engineering` command (desktop only) connects the two:

1. It asks first, showing Fabric Data Engineering's current work folder.
2. It copies each notebook in this project that is also in the selected workspace (matched by name) into `.fabric-supersat/fabric-de/`, laid out the way Fabric Data Engineering expects. A new copy starts from the notebook's `.ipynb` in `.fabric-supersat/Notebooks`, so its outputs come along. A copy that already exists is kept and brought up to date with the `.py`, keeping the outputs of unchanged cells. Notebooks not in the workspace are skipped: upload them first (Fabric Data Engineering needs a notebook ID issued by Fabric).
3. It sets Fabric Data Engineering's `synapse.localWorkFolderPath` setting to that folder. **This setting applies to every project on the computer.** The `Fabric Supersat: Stop Using Fabric Data Engineering` command puts the previous value back and keeps the copies.

Then open a copy, select a kernel from the Fabric collection (PySpark or Python), and run it. You need `ipykernel` in the Python environment Fabric Data Engineering uses, and:

- **Sign in to Fabric Data Engineering** (with its own sign-in) before running a cell. Without it, the Fabric kernel just keeps spinning, with no error.
- **Don't select a workspace in Fabric Data Engineering.** It isn't needed (the copies already say which workspace each notebook is in), and leaving it unselected avoids its notifications.
- **Use only its kernel.** Its other actions aren't needed, and some of them break the link with your `.py` (below). Download, upload, compare and so on with Fabric Supersat.
- **Run the copy, not the `.fabric-supersat/Notebooks` `.ipynb`.** Running the notebook's `.py` runs its copy (see [Running a Notebook's .py](#running-a-notebooks-py)). Fabric Data Engineering's Fabric kernels are offered on every Jupyter notebook, the `.fabric-supersat/Notebooks` `.ipynb` included, but they run only notebooks in its work folder: on any other file the run never finishes (see [When the Kernel Keeps Spinning](#when-the-kernel-keeps-spinning)).

**While it's on, the copies are the notebooks' `.ipynb` files.** "On" means Fabric Data Engineering's work folder setting is this project's `.fabric-supersat/fabric-de`; there is no separate setting. A notebook with a copy for the selected workspace uses that copy wherever this extension uses a notebook's `.ipynb` (see [Notebooks](#notebooks)). The `.py` is still the source of truth:

- **Saving a copy updates its `.py`**, and saving the `.py` (or a `.py` changed on disk) updates the copy, keeping the outputs of unchanged cells. The notebook toolbar buttons (`Fabric Supersat: Save and Upload Notebook`, `Fabric Supersat: Compare Notebook with Workspace`, `Fabric Supersat: Switch Between .py and .ipynb`…) work on copies.
- **Downloading** writes into the copy, and `Fabric Supersat: Switch Between .py and .ipynb` opens it.
- **The selected workspace decides which copy is used**: its copy in that workspace's folder, matched by the workspace's ID once it's been looked up in the session, otherwise by name. Selecting another workspace switches to that workspace's copies, or back to `.fabric-supersat/Notebooks` for notebooks without one there. Notebooks without a copy (for example, not uploaded yet) keep using `.fabric-supersat/Notebooks`.
- **New and deleted notebooks**: uploading a notebook that is new in the workspace (or downloading one) gives it a copy, starting from its `.fabric-supersat/Notebooks` `.ipynb`. A notebook that turns up in `src/Notebooks` any other way (from `git pull`, copied in, or created) is looked up in the selected workspace, and gets a copy if it's there. Fabric is asked only if you're already signed in, with no sign-in prompt. Each notebook is looked up once per session, and again if its `.py` is created again. A notebook that isn't in the workspace yet gets its copy when you upload it. If you weren't signed in, upload or download it, or run `Fabric Supersat: Use Fabric Data Engineering` again. This happens only for a workspace that `Fabric Supersat: Use Fabric Data Engineering` has already copied notebooks for. If a notebook was deleted and created again in Fabric, so it has a new ID, its copy moves to the new ID. A notebook deleted from the workspace (or found not to be in it by a comparison) loses its copy, and the copy's `.ipynb` goes back to `.fabric-supersat/Notebooks` if it's newer, so its outputs are kept. `Fabric Supersat: Delete Notebook` → **Local Only** or **Both** deletes its copies too, along with its `.fabric-supersat/Notebooks/<Name>/` folder (with **Both**, the copy's `.ipynb` goes back there first, as for any notebook deleted from the workspace, then the folder is deleted, so the outputs end up in the trash where the file system has one).
- `Fabric Supersat: Stop Using Fabric Data Engineering` copies each copy of the selected workspace back to `.fabric-supersat/Notebooks` where the copy is newer, so outputs follow the notebooks, then keeps the copies.
- A copy is also kept in sync with its `.py` when saved while this is off, but the `.py` updates only the `.ipynb` in use.

In Fabric Data Engineering's own tree, a copy shows as **modified** when it differs from the notebook in the workspace, as far as Fabric Supersat knows: when its `.py` isn't what was last downloaded from, uploaded to, or found the same as the workspace's (the same check as **Upload Changed**, with no extra requests to Fabric). Otherwise it shows as unchanged until you edit the copy. Downloading, uploading and comparisons that find a notebook the same update this. As with **Upload Changed**, a change someone else made in Fabric after your last download or upload isn't noticed. These Fabric Data Engineering actions in particular don't work on copies, by design:

- **Publishing** from Fabric Data Engineering: upload with Fabric Supersat instead (the `.py` is the source of truth). The copy has no `etag`, which Fabric Data Engineering's publish uses.
- **Setting the default lakehouse or switching the environment** from Fabric Data Engineering: change them in Fabric Supersat's notebook header and upload. The copy has no `conf/lighter-config.json`, which holds Fabric Data Engineering's own connection settings.
- **Updating a copy from Fabric** ("update from remote") with Fabric Data Engineering: download with Fabric Supersat instead. Fabric Data Engineering replaces the copy with Fabric's own `.ipynb` and changes its `.artifact-info`, which moves the metadata in the notebook's `.py` once the copy is synced to it, so the `.py` no longer matches Fabric's Git format.

Fabric Data Engineering has no public API for this. The copies follow its work folder's file structure as of versions 1.28.0 (the Marketplace release) and 1.28.1 (its pre-release), and a later version may change it. If its work folder reports a different layout version, the command stops rather than writing files it would misread.

The `Fabric Supersat: Log Fabric Data Engineering Structure` command helps when a new Fabric Data Engineering version changes its work folder. Set its work folder and download a notebook with Fabric Data Engineering itself, then run the command. It reads the folder named in `synapse.localWorkFolderPath`, changing nothing there, and writes a new file each time it runs, `.fabric-supersat/diagnostics/fde-structure-<date and time>.txt` (**Open** or **Copy** from its message), so runs before and after a Fabric Data Engineering update can be compared. The file has:

- every folder and file, with sizes. IDs become `<id-1>`, `<id-2>`… and names `<name-1>`…, the same placeholder each time the same ID or name appears, so you can see which folder belongs to which item;
- the contents of its JSON files (`.artifact-info`, `.workspace-info`, `conf/lighter-config.json` and so on), with keys kept and values obscured: IDs and names as above, numeric IDs (keys ending in `id`, such as a user's `ownerUserId`) as `<number-1>`…, emails as `<email-1>`…, dates as their format (`dddd-dd-ddTdd:dd:dd`), other text as its length. Other numbers, true/false, empty values and kernel or language names are kept;
- each `.ipynb` as a summary: its metadata (obscured), how many cells of each type, and the first cell's metadata. Cell code and outputs are left out;
- `.vfscache/`, `.vfsmeta/` and `.stubs/` (the virtual workspace's file cache and metadata, and PySpark type stubs, none of which the work folder route uses) one level deep only: names, sizes and file counts, without contents.

Check the file before sharing it anyway: a name stored under a JSON key that isn't an ID or email (rare) is still obscured as a value, but the key itself is shown.

### When the Kernel Keeps Spinning

Fabric Data Engineering's kernel gives no error when it can't run a notebook: the cell just keeps spinning. Fabric Supersat can't stop the kernel being selected, since VS Code doesn't let one extension change another's kernels (Fabric Data Engineering's Fabric kernels are run by the Jupyter extension), but it notices when it's selected on a file it can't run:

- A **warning button** (an amber triangle) appears in the notebook toolbar, just after **Run All**. Click it for what's wrong, with buttons for the fixes that apply: **Open the Copy** (in place of the file open), `Fabric Supersat: Use Fabric Data Engineering`, `Fabric Supersat: Save and Upload Notebook` (a notebook that isn't in the workspace yet gets its copy when uploaded), and **Select Another Kernel** (for example, a local Python kernel, to run the file where it is).
- `Fabric Supersat: Clear and Run All` in the toolbar runs nothing, and says the same instead. VS Code's own run buttons still run, and keep spinning.

The warning appears when Fabric Data Engineering's kernel is selected on:

- a notebook's `.fabric-supersat/Notebooks` `.ipynb`. Open its copy instead (`Fabric Supersat: Switch Between .py and .ipynb` on the `.py` opens it too);
- a copy, while Fabric Data Engineering's work folder isn't this project's: after `Fabric Supersat: Stop Using Fabric Data Engineering`, or after `Fabric Supersat: Use Fabric Data Engineering` in another project, since the setting is the same for every project. Run `Fabric Supersat: Use Fabric Data Engineering` again.

If a copy's run keeps spinning with no warning, check that you're signed in to Fabric Data Engineering, and that the notebook is in the selected workspace (upload it, or run `Fabric Supersat: Use Fabric Data Engineering` again, if it was created or renamed since).

## Diagnostics

**Speed.** Most of the time spent downloading and uploading is waiting for Fabric to finish each request, so bulk commands (`Fabric Supersat: Download All Notebooks`, `Fabric Supersat: Upload All Notebooks`, `Fabric Supersat: Refresh Workspace Information`, `Fabric Supersat: Test Notebook Formats`) send many requests at once, within the limits Fabric documents ([Microsoft: Throttling](https://learn.microsoft.com/rest/api/fabric/articles/throttling)). There is no setting. Fabric's limits are per user, so other tools using your account at the same time count against them too. If Fabric throttles requests or says its capacity is overloaded, they pause and are retried, and the command's `Finished` line says so (below). Passing faults are retried too, except when creating a notebook, since Fabric may have created it anyway: upload it again, and it's found by name and updated. A long-running operation (such as exporting or updating a notebook) that hasn't finished 10 minutes after Fabric accepted it is reported as timed out. Uploads of the same notebook run one at a time, from any command. How requests are limited, retried and checked is in DEVELOPMENT.md's [Fabric Requests](DEVELOPMENT.md#fabric-requests).

While `fabric-supersat.diagnostics.logToFiles` is on (the default), the extension keeps these files in `.fabric-supersat` (git-ignored, each capped in size, with one older copy kept as `<name>.1`):

| File | Contents |
| --- | --- |
| `diagnostics/requests.jsonl` | One line per Fabric request: time, command, method, address, status, duration, retries, the wait Fabric asked for, how many requests were running at once, and, for a request Fabric answered with an error, Fabric's `errorCode` and `requestId` if it sent them. Lines for a long-running operation share its `operationId`: the request Fabric accepted (202), each status check (with the `state` Fabric reported, such as `Running`, and its `percentComplete`), and the result fetch. Then one summary line (`"kind":"operation"`): how many times it was polled, how long was spent waiting, how long Fabric says it took (`fabricMs`), and how it ended (`result`: `succeeded`, `failed`, `timedOut`, or `error` if it couldn't be followed), with Fabric's `errorCode` and `requestId` when it didn't succeed. One line (`"kind":"throttle"`) each time throttling paused a bucket's requests: which bucket, why (`rate` or `capacity`), for how long, and the bucket's budget after it. Never tokens or notebook contents. |
| `diagnostics/fabric-supersat.log` | For reading: a copy of the Output channel (`Fabric Supersat: Show Log`), readable after VS Code closes. What each command did, between its `Starting <command>…` and `Finished <command>: …` lines, including every message it showed (at the message's level: info, warning or error) and every question it asked, with the answer (`Asked: Delete environment "Shared"? → Both`, or `→ dismissed`). |
| `diagnostics/history.jsonl` | What changed: one line per notebook or environment downloaded, uploaded, deleted in Fabric or published, whether it worked or not: time, command, action, `kind` (`notebook` or `environment`), `item` (its name), workspace, `result` (`downloaded`, `created`, `updated`, `deleted`, `published`, `publishing` if watching a publish stopped before it ended, or `failed` with the `error`), and the lakehouse and environment IDs an upload changed. |

Every command logs two lines, `Starting <command>…` when it starts and `Finished <command>: …` when it ends. For a command that talks to Fabric, the second is a summary, for example: `Finished Download All Notebooks: 302 requests, 100 long-running operations, up to 32 at once, 2m51s, of which 33m20s waiting on Fabric`. If Fabric throttled the command, the summary says so, for example `throttled by Fabric 2 times (requests paused 1m05s, rate lowered to 1.25/s)` or `Fabric capacity overloaded 1 time (requests paused 5s)`. Waiting time is summed over requests running at once, so it can exceed the command's duration. Other commands just say how long they took (`Finished Select Workspace: 2.4s`). A command that didn't end as asked says how after its name: `(failed)` for an error, `(could not proceed)` for a warning (see below) such as Fabric refusing to delete an environment, or `(cancelled)`. A notification's button that does more Fabric work, such as **Publish** after an upload, logs as a command of its own (`Starting Publish Environment…`). Lines in all three files name the command they're from, so they can be matched up. These files are only written once `.fabric-supersat` exists; logging never creates it. On desktop, lines are appended, so two VS Code windows open on the same project both keep theirs. When `fabric-supersat.log` reaches its cap partway through a command, the command's first lines are at the end of `fabric-supersat.log.1`, and the new file begins with a line saying so (`Continued from fabric-supersat.log.1…`). If a file can't be written, the Output channel (`Fabric Supersat: Show Log`) says so, with how many lines are missing from it.

**Errors and warnings.** An **error** in the log means something unexpected: a problem in the extension, or Fabric failing. Something you can see to is a **warning** that says the command could not proceed and why, for example `Download All Notebooks could not proceed: user did not consent to login.` Examples are a declined or expired sign-in, no workspace with the saved name, no access to the workspace, a file that isn't a Fabric notebook, a notebook type that isn't supported, or unsaved changes. The notification is a warning too, with the same buttons to fix it. In bulk commands, a notebook stopped for such a reason is counted as **skipped** and logged as a warning; only unexpected problems count as **failed**. Cancelling a sign-in prompt is only logged.

## Restricted Mode

A folder you haven't trusted (VS Code's [Restricted Mode](https://code.visualstudio.com/docs/editor/workspace-trust)) could have been prepared by someone else, so until you trust it the extension doesn't read or write the folder's `.fabric-supersat/settings.yaml`, and uses the workspace in your user settings instead, nor its [items cache](#items-cache) files, keeping the cache in memory instead. The files are used as soon as you trust the folder.

The notebook settings in `src/fabric-supersat.yaml`, and the folder's own values for the `fabric-supersat.notebooks.*` settings, apply in every mode, like the notebook files they go with. A notebook's two files are kept in sync in every mode, Restricted Mode included: saving either file updates the other, a `.py` changed on disk (git discard, checkout, pull) updates the `.ipynb`, and at startup each `.ipynb` older than its `.py` is regenerated. In any mode, the extension never writes through a symbolic link inside the project (for example, a `.fabric-supersat` folder that links elsewhere): the write fails with an error naming the link.

## CI Build

GitHub Actions (`.github/workflows/build.yml`) type-check, lint and build a `.vsix` on every push and pull request; tests run locally, not in CI. Each file is named `<name>-<version>+<commit>.vsix`, e.g. `vscode-fabric-supersat-0.0.1+1a2b3c4.vsix`, so you can tell which commit it was built from.

Download the latest builds from https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/actions. GitHub delivers each inside a zip: unzip it to get the `.vsix`, then install it with `code --install-extension <file>.vsix` (or **Extensions → … → Install from VSIX…**).

## Development

Building, testing, the source layout and how to add a feature are in [DEVELOPMENT.md](DEVELOPMENT.md).

### Test Results

Run: 2026-12-05, on Linux (headless, with `xvfb-run`).

| Suite | Command | Runs | Result |
| --- | --- | --- | --- |
| Desktop | `xvfb-run -a npm test` | Shared and desktop-only tests in VS Code 1.149.0 | 584 passing, 0 failing |
| Desktop, folder open | `xvfb-run -a npm test` (second run) | Tests that need a project folder open, in VS Code 1.149.0 | 3 passing, 0 failing |
| Web | `npm run test:web` | Shared tests in headless Chromium | 565 passing, 0 failing |
| Web, folder open | `npm run test:web` (second run) | Tests that need a project folder open, in headless Chromium | 3 passing, 0 failing |

The web run has fewer tests because the desktop-only ones (Azure CLI sign-in, diagnostic files appended with Node's file system, and the check that the browser runners include every test file) can't run in a browser.

## Can You Help?

If any Microsoft Fabric, VS Code or Microsoft extension people are reading this: get in touch or raise a ticket on GitHub for anything, including making this a VS Code trusted extension or a Fabric-approved satellite extension, or making the web API that Fabric Data Engineering uses public.

If you have a suggestion, issue, or find a bug please raise a ticket on GitHub.

## Disclaimer

This is an independent, community project. It is not affiliated with, endorsed by, or supported by Microsoft. Microsoft, Microsoft Fabric, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies.

## License

[MIT](LICENSE).  

Some icon art comes from third parties under its own license; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
