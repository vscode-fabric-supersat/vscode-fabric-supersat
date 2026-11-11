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

## Feature Highlights

- Notebook `.py` for source control and deployment.
- Notebook `.py` custom editor with extensive handling features.
- Notebook `.py` ◄-►  `.ipynb` continuous two-way file sync.
- Notebook `.ipynb` editor and local kernel runner provided by Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter).
- Notebook `.ipynb` run local copy on remote Fabric kernel, see [Running Notebooks with Fabric Data Engineering](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/fabric-data-engineering).
- Environment: Fabric Environment item type handling.
- Sync: Local `src/` ◄-►  Workspace two-way sync (with compare, changed, and lakehouse/environment ID replace/keep).

## Quality Assurances

- Uses Microsoft Fabric Public APIs.
- Extensive test suite.
- Automated builds in GitHub ephemeral environment.
- GitHub Security and Quality alerts.
- Comprehensive documentation.
- Highly maintainable, auditable, and extendible open source development method.

## Getting Started

- Install the Fabric Supersat extension, download the `.vsix` from the [GitHub Releases](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases).
- Install Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter) extension (Recommended, not a hard dependency).
- Install Microsoft's [Fabric Data Engineering](https://marketplace.visualstudio.com/items?itemName=SynapseVSCode.synapse) extension (Recommended, not a hard dependency).
- Fabric Supersat: [Sign in to Fabric](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sign-in).
- Fabric Data Engineering: Sign in to Fabric (Don't select a workspace).
- Work is primarily performed in the VS Code Editor, and source control (e.g. Git) is considered the source of truth.
- Drive by buttons and [Commands](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/commands) (Press Ctrl+Shift+P or Cmd+Shift+P and type):
  - `Fabric Supersat: Create New Fabric Notebook`
  - `Fabric Supersat: Configure Sign-In`
  - `Fabric Supersat: Open Settings`

This Visual Studio Code extension runs in **VS Code Desktop** and **VS Code for the Web** (vscode.dev, github.dev, Codespaces in the browser) from a single TypeScript codebase.

## Documentation

### User Guide

- [Signing in to Fabric](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sign-in)
  - [Azure CLI (default on desktop)](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sign-in#azure-cli-default-on-desktop)
  - [VS Code Sign In (with your own app registration)](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sign-in#vs-code-sign-in-with-your-own-app-registration)
  - [Pasted Token (fallback on the web)](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sign-in#pasted-token-fallback-on-the-web)
- [Commands](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/commands): every command, what it does, and where to find it.
- [Settings](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/settings)
- [Workspace](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/workspace)
  - [Selected Workspace](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/workspace#selected-workspace)
  - [Workspace Information](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/workspace#workspace-information)
  - [Items Cache](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/workspace#items-cache)
- [Notebooks](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks)
  - [Files](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#files)
  - [Creating](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#creating)
  - [Deleting](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#deleting)
  - [Downloading and Uploading](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#downloading-and-uploading)
  - [Comparing and Syncing](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#comparing-and-syncing)
  - [Description and Folder](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#description-and-folder)
  - [Running](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#running)
  - [Lakehouses and Environments](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#lakehouses-and-environments)
  - [Supported Notebooks](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#supported-notebooks)
  - [Sharing Code Between Notebooks](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/notebooks#sharing-code-between-notebooks)
- [Environments](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments)
  - [Files](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#files)
  - [Creating](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#creating)
  - [Deleting](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#deleting)
  - [Downloading and Uploading](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#downloading-and-uploading)
  - [Comparing and Syncing](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#comparing-and-syncing)
  - [Description and Folder](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#description-and-folder)
  - [Publishing](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/environments#publishing)
- [Syncing and Comparing with a Workspace](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sync-and-compare)
  - [Syncing with a Workspace](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sync-and-compare#syncing-with-a-workspace)
  - [Comparing with a Workspace](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/sync-and-compare#comparing-with-a-workspace)
- [Running Notebooks with Fabric Data Engineering](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/fabric-data-engineering)
  - [When the Kernel Keeps Spinning](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/fabric-data-engineering#when-the-kernel-keeps-spinning)
- [Diagnostics](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/diagnostics)
  - [Speed](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/diagnostics#speed)
  - [Diagnostic Files](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/diagnostics#diagnostic-files)
  - [Testing Notebook Formats](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/diagnostics#testing-notebook-formats)
  - [Restricted Mode](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/diagnostics#restricted-mode)

### Development

For contributors: [DEVELOPMENT.md](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/) has the development method, building, releasing, the source layout, and how to add a feature. Its topic pages:

- [Tests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests)
- [Files for People: YAML](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/yaml-files)
- [The Items Cache](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/items-cache)
- [Errors and Warnings](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/errors-and-warnings)
- [Fabric Requests](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/fabric-requests)

## Test Results

Run on Linux (headless, with `xvfb-run`).

| Suite | Command | Runs | Result | Date |
| --- | --- | --- | --- | --- |
| Desktop | `xvfb-run -a npm test` | Shared and desktop-only tests in VS Code 1.149.1 | 664 passing, 0 failing | 2026-12-09 |
| Desktop, folder open | `xvfb-run -a npm test` (second run) | Tests that need a project folder open, in VS Code 1.149.1 | 3 passing, 0 failing | 2026-12-09 |
| Web | `npm run test:web` | Shared tests in headless Chromium | 643 passing, 0 failing | 2026-12-09 |
| Web, folder open | `npm run test:web` (second run) | Tests that need a project folder open, in headless Chromium | 3 passing, 0 failing | 2026-12-09 |
| Live | `xvfb-run -a npm run test:live` | The extension's commands against three real Fabric workspaces, in VS Code 1.149.1 ([opt-in](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests#live-tests)) | 45 passing, 0 failing, 1 skipped (Publish Environment, without `FABRIC_LIVE_PUBLISH=1`; with `FABRIC_LIVE_SAME_NAME=1`) | 2026-12-08 |
| Live, web | `npm run test:live-web` | The same live tests in VS Code for the Web, in headless Chromium, signed in with a pasted token ([opt-in](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests#live-tests)) | 45 passing, 0 failing, 1 skipped (Publish Environment, without `FABRIC_LIVE_PUBLISH=1`; with `FABRIC_LIVE_SAME_NAME=1`) | 2026-12-08 |
| Live fixtures | `npm run test:live-update-fixtures` | Test fixtures made in a real Fabric workspace from recipes, and compared with the generated ones ([opt-in](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests#live-tests)) | 26 samples captured, 0 failing; no fixture changed | 2026-12-08 |
| Live portal fixtures | `npm run test:live-portal` | Test fixtures made in the Fabric portal (driven in headless Chromium) from recipes, each also made through the API ([opt-in](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/tests#live-tests)) | 12 samples captured, 0 failing; no fixture changed | 2026-12-08 |

The web run has fewer tests because the desktop-only ones (Azure CLI sign-in, diagnostic files appended with Node's file system, and the check that the browser runners include every test file) can't run in a browser.

## Can You Help?

If any Microsoft Fabric, VS Code or Microsoft extension people are reading this: get in touch or raise a ticket on GitHub for anything, including making this a VS Code trusted extension or a Fabric-approved satellite extension, or making the web API that Fabric Data Engineering uses public.

If you have a suggestion, issue, or find a bug please raise a ticket on GitHub.

## Disclaimer

This is an independent, community project. It is not affiliated with, endorsed by, or supported by Microsoft. Microsoft, Microsoft Fabric, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies.

## License

[MIT](LICENSE).  

Some icon art comes from third parties under its own license; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
