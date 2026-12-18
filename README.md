# Fabric Supersat

Fabric Supersat supports a source code first approach, as shown in Figure 1.

<img src="./images/usage-example.png" width="632" alt="Diagram: a Git source control provider is the source of truth. CI deploys it to a Test workspace, and CD deploys it to a Production workspace when the tests pass. Developers fetch from and push to Git from VS Code, one feature branch each, where the Fabric Supersat extension keeps a local copy and runs it on a local or remote kernel. Each VS Code runs and syncs with a shared Development workspace.">

Figure 1: Fabric Supersat Usage Example

## Feature Highlights

- Notebook `.py` for source control and deployment.
- Notebook `.py` custom editor with extensive handling features.
- Notebook `.py` ◄-►  `.ipynb` continuous two-way file sync.
- Notebook `.ipynb` editor and local kernel runner provided by Microsoft's [Jupyter extension](https://marketplace.visualstudio.com/items?itemName=ms-toolsai.jupyter).
- Notebook `.ipynb` run local copy on remote Fabric kernel, see [Running Notebooks with Fabric Data Engineering](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/fabric-data-engineering).
- Environments: Fabric Environment item type handling.
- Dataflows: Fabric Dataflow Gen2 item type handling.
- Sync: Local `src/` ◄-►  Workspace two-way sync (with compare, changed, and lakehouse/warehouse/environment ID replace/keep).

## Quality Assurances

- Uses Microsoft Fabric Public APIs.
- GitHub Security and Quality alerts monitored and fixed.
- CI/CD automated test, build, and release using GitHub Actions (ephemeral virtual machines).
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

Start at the [User Guide](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/) overview, or go straight to a page:

- [Getting Started](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/getting-started)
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
- [Dataflows](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows)
  - [Files](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#files)
  - [Downloading and Uploading](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#downloading-and-uploading)
  - [Creating and Deleting](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#creating-and-deleting)
    - [Staging Items](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#staging-items)
  - [Comparing and Syncing](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#comparing-and-syncing)
  - [Lakehouses and Warehouses](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#lakehouses-and-warehouses)
  - [Description and Folder](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/dataflows#description-and-folder)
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
- [License](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/license)
- [Third-Party Notices](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/user-guide/third-party-notices)

### Development

For contributors: [Development](https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/latest/development/) has the development method, building, releasing, the source layout, and how to add a feature.

## Test Results

Run on Linux (headless, with `xvfb-run`) unless the row says otherwise. The desktop, web and package tests run in CI (on Linux, and the desktop tests on Windows and macOS too), and a failing test stops the build; their badges show the counts of this version's latest release. The live tests and fixture updates are run locally. Live release tests download and run a released .vsix against a live Fabric workspace; their badges show the latest results, with the version and date they were run.

| Suite | Command | Runs | Result |
| --- | --- | --- | --- |
| Desktop | `xvfb-run -a npm test` | Shared, desktop-only and folder tests in VS Code 1.100.0 (the oldest supported) and the current release, in CI on Ubuntu | [![Desktop, VS Code 1.100.0](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-ubuntu-1.100.0.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) [![Desktop, current VS Code](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-ubuntu-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Desktop, Windows | `npm test` | Shared, desktop-only and folder tests in VS Code 1.100.0 and the current release, in CI on Windows | [![Desktop, Windows, VS Code 1.100.0](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-windows-1.100.0.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) [![Desktop, Windows, current VS Code](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-windows-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Desktop, macOS | `npm test` | Shared, desktop-only and folder tests in VS Code 1.100.0 and the current release, in CI on macOS | [![Desktop, macOS, VS Code 1.100.0](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-macos-1.100.0.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) [![Desktop, macOS, current VS Code](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-desktop-macos-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Web | `npm run test:web` | Shared and folder tests in headless Chromium, in CI on Ubuntu | [![Web](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-web-ubuntu-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Package | `xvfb-run -a npm run test:vsix -- <file.vsix>` | The `.vsix` just built, installed into the current VS Code release: it activates and registers its commands, in CI on Ubuntu | [![Package](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-package-ubuntu-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Live | `xvfb-run -a npm run test:live` | The extension's commands against three real Fabric workspaces, in the current VS Code release | [![Live](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-live-linux-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Live, web | `npm run test:live-web` | The same live tests in the current release of VS Code for the Web, in headless Chromium, signed in with a pasted token | [![Live, web](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-live-web-linux-stable.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Live fixtures | `npm run test:live-update-fixtures` | Test fixtures made in a real Fabric workspace from recipes, and compared with the generated ones | [![Live fixtures](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-live-fixtures-linux.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |
| Live portal fixtures | `npm run test:live-portal` | Test fixtures made in the Fabric portal (driven in headless Chromium) from recipes, each also made through the API | [![Live portal fixtures](https://img.shields.io/endpoint?url=https://vscode-fabric-supersat.github.io/vscode-fabric-supersat/v0.2/tests-live-portal-linux.json)](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/releases) |

## Can You Help?

If any Microsoft Fabric, VS Code or Microsoft extension people are reading this: get in touch or raise a [GitHub Issue](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/issues/new) for anything, including making Fabric Supersat a VS Code trusted extension or a Fabric-approved satellite extension, and ideally making the web API that Fabric Data Engineering uses public (specifically the remote kernel run).

If you have a suggestion, issue, or find a bug please raise a [GitHub Issue](https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/issues/new).

## Disclaimer

This is an independent, community project. It is not affiliated with, endorsed by, or supported by Microsoft. Microsoft, Microsoft Fabric, Visual Studio Code and VS Code are trademarks of the Microsoft group of companies.
