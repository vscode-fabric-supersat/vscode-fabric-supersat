# Changelog

## [0.2.0]

- Feature: **Dataflows** Fabric Dataflow Gen2 item type handling, with lakehouse/warehouse destinations #2.
- Feature: **Delete Old Dataflow Staging Items** deletes the old staging lakehouses and warehouses Fabric leaves behind for dataflows #21.
- Fix: **Workspace Report** lakehouse tables were never listed #22.
- Fix: **Folder watcher** files of a folder made while watched were reported created twice #23.

## [0.1.6]

- Fix: **Live test uploads to a beta** after its final release no longer replace results uploaded to the final itself; the portal runner closes two Fabric callouts shown at once, and says when a name is taken by an item that exists #16.

## [0.1.5]

- Build: **Live Fabric portal fixture updates** for #16.
- Build: **A final release's test results read its own version**: live and fixture results run against its beta name the final in its notes and badges, and results uploaded to the beta later reach the final too #16.

## [0.1.4]

- Build: **Live tests of released .vsix**: beta or final released `.vsix` from GitHub Releases tested against live Fabric workspaces #16.
- Build: **Test results on every release**: a `test-results-<version>.json` on each GitHub Release (CI, live and fixture results; live and fixture ones carried over with their version and date), and each docs folder's badges from its own release #16.

## [0.1.3]

- Build: **Windows desktop tests** in CI, in the current VS Code and 1.100.0, on `main` (or manually run from Build VSIX) #14.
- Build: **macOS desktop tests** in CI, in the current VS Code and 1.100.0, on `main` (or manually run from Build VSIX) #15.
- Build: **Release notes' Tests line** gives each operating system's own desktop test count (some tests run on one only).
- Build: **Workflow run titles** say what each run is (e.g. "Release v0.1.3", "Build VSIX on dev", "Tests on dev: ubuntu-latest, VS Code stable, web"), not the commit's title.
- Fix: **macOS file watching** misses changes #20, similar to **Linux file watching** #17 in 0.1.1.
- Fix: **Watcher backstop tests** ran on Windows, where the backstop isn't used #14.
- Fix: **Folder tests on Windows** didn't start: VS Code took the log level argument as a path to open #14.
- Fix: **Windows** saves and file changes in the project could be ignored when VS Code gave the drive letter in another case #14.

## [0.1.2]

- Doc: **README wording** refined for Quality Assurances and raising an issue.

## [0.1.1]

- Fix: **Linux file watching** misses changes #17 (detected by 'flaky' tests on `<Name>.yaml`).
- Doc: **Fix Docs site** "Go to the latest release" link gave a 404.
- Doc: **Test results badges** for each CI row of the README's Test Results table.
- Build: **Tests workflow** can be run manually from the GitHub Actions tab.

## [0.1.0]

- Feature: **Initial base extension** for VS Code desktop and web.
- Feature: **Select Workspace** set workspace, command, and status bar item.
- Feature: **Notebooks and Environments**.