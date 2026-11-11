[Fabric Supersat](../../README.md) › User Guide

# Signing in to Fabric

The default sign-in method, `auto`, uses the **Azure CLI** on desktop. On the web, it uses **VS Code sign-in** if a client ID is set, otherwise a **pasted token**:

| Method | Where | Setup |
| --- | --- | --- |
| [Azure CLI](#azure-cli-default-on-desktop) | Desktop | Install the Azure CLI and run `az login`. |
| [VS Code Sign In](#vs-code-sign-in-with-your-own-app-registration) | Desktop and web | Your own Microsoft Entra app registration. |
| [Pasted Token](#pasted-token-fallback-on-the-web) | Desktop and web | None. Paste a token when asked; it lasts about an hour. |

Choose a different method with `Fabric Supersat: Configure Sign-In`, which also sets the app registration client ID and tenant. **Tenant** lists your tenants to pick from and signs in to the one you pick; if they can't be listed (for example, before your first `az login`, or with a pasted token) you can type a tenant ID or domain instead. **Clear tenant** goes back to your default tenant.

These sign-in settings are deliberately **not** VS Code settings, so a project you open can't redirect your sign-in to another tenant or app registration: they're kept in the extension's own storage on this machine.

Every method asks you to sign in only when a command needs it. If something is missing, the error message has a button that fixes it (run `az login`, configure sign-in, and so on).

## Azure CLI (default on desktop)

Uses the account you signed in with `az login`. No app registration is needed: Microsoft has already authorized the Azure CLI for the Fabric API. Microsoft's [fabric-cicd](https://microsoft.github.io/fabric-cicd/) library uses the same approach.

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
> To sign out, run `az logout`.


## VS Code Sign In (with your own app registration)

Uses VS Code's built-in Microsoft account provider, so the account appears in VS Code's **Accounts** menu (bottom of the Activity Bar). Sign out from there. This is the only method that works on the web without pasting tokens.

You need your own Microsoft Entra app registration. VS Code's built-in app isn't pre-authorized by Microsoft for the Fabric (Power BI) API, so it always fails with `AADSTS65002`.

### 1. Register an app

In the [Microsoft Entra admin center](https://entra.microsoft.com), go to **Identity → Applications → App registrations → New registration**:

- **Name:** for example, `Fabric Supersat (VS Code)`.
- **Supported account types:**
  - *Accounts in this organizational directory only* (single tenant): simplest. Set the tenant to this tenant (step 4).
  - *Accounts in any organizational directory* (multi-tenant): needed only if you pick other tenants in `Fabric Supersat: Configure Sign-In` to work in tenants other than the app's own.
- Leave **Redirect URI** empty for now, then select **Register**.

Copy the **Application (client) ID** and **Directory (tenant) ID** from the Overview page.

### 2. Configure authentication

Under **Authentication**:

- **Add a platform → Mobile and desktop applications**, then add these custom redirect URIs:
  - `http://localhost`: browser sign-in on desktop.
  - `https://vscode.dev/redirect`: sign-in from remote windows (SSH, WSL, containers, tunnels).
  - `msauth.com.microsoft.VSCode://auth`: only if you sign in on macOS with the system account broker.
- **Advanced settings → Allow public client flows: Yes**, for VS Code's device-code fallback.

### 3. Add API permissions

Under **API permissions → Add a permission**, add these delegated permissions:

| API | Permission | Needed for |
| --- | --- | --- |
| **Power BI Service** | `Workspace.Read.All` | Listing workspaces and notebooks. Required. |
| **Power BI Service** | `Workspace.ReadWrite.All` | Creating workspace folders and moving notebooks into them, for a `folder` in [`<Name>.yaml`](notebooks.md#notebook-folders). Optional. |
| **Power BI Service** | `Environment.ReadWrite.All` (or `Item.ReadWrite.All`) | Downloading, uploading and publishing [environments](environments.md): Fabric asks for a write permission even to read an environment's definition. Creating one also needs the Contributor role in the workspace. Optional. |
| **Azure Service Management** | `user_impersonation` | Listing your tenants in `Fabric Supersat: Configure Sign-In` → **Tenant**. Optional. |

Because the extension requests `.default`, every permission it uses must be listed here. Users consent to all of them at their first sign-in. If your organization doesn't allow user consent, an admin must select **Grant admin consent**.

### 4. Configure the extension

Run `Fabric Supersat: Configure Sign-In` and set:

| Item | Value |
| --- | --- |
| Sign-in method | **VS Code (app registration)** (or leave **Auto** on the web). |
| App registration client ID | The Application (client) ID. Required. |
| Tenant | The Directory (tenant) ID or a domain such as `contoso.onmicrosoft.com`. Required for single-tenant registrations. |

Then run `Fabric Supersat: Sign In to Fabric`. If sign-in fails, the error message names the item or registration step to fix. Details are in `Fabric Supersat: Show Log`.

## Pasted Token (fallback on the web)

The Azure CLI can't run in VS Code for the Web, so the web falls back to asking for an access token. Get one from any machine where you're signed in:

- Azure CLI: `az account get-access-token --resource https://api.fabric.microsoft.com --query accessToken -o tsv`
- A Fabric notebook: `notebookutils.credentials.getToken('pbi')`

Paste it when asked. The extension checks that the token is for the Fabric API and not expired, then keeps it in VS Code's secret storage until it expires (about an hour), when it asks again. `Fabric Supersat: Sign Out of Fabric` deletes it. Treat a token like a password: anyone who has it can act as you until it expires.
