[Fabric Supersat](../../README.md) › User Guide

# Diagnostics

`Fabric Supersat: Show Log` opens the extension's log. Every command logs a `Starting <command>…` line and a `Finished <command>: …` line, with everything it showed or asked in between. For a command that talks to Fabric, the last line sums up its requests, for example `Finished Download All Notebooks: 302 requests, 100 long-running operations, up to 32 at once, 2m51s`, and says if Fabric throttled it. A command that didn't end as asked says how: `(failed)`, `(could not proceed)` or `(cancelled)`.

**Errors and warnings.** An **error** means something unexpected: a problem in the extension, or Fabric failing. Something you can fix yourself (a declined sign-in, no access, unsaved changes, an unsupported notebook…) is a **warning** saying the command could not proceed and why, with buttons to fix it where there are any. Bulk commands count such items as **skipped**, and only unexpected problems as **failed**.

## Speed

Bulk commands send many requests at once, within the limits Fabric documents ([Microsoft: Throttling](https://learn.microsoft.com/rest/api/fabric/articles/throttling)). There is no setting to tune: the extension throttles itself automatically, going as fast as Fabric allows and slowing down only when Fabric says to. Fabric's limits are per user, so other tools using your account count against them too. Throttled requests and passing faults are retried. How is in the development notes' [Fabric Requests](../development/fabric-requests.md).

## Diagnostic Files

While `fabric-supersat.diagnostics.logToFiles` is on (the default), the extension keeps these files in `.fabric-supersat/diagnostics/`, each capped in size. They're written only once `.fabric-supersat` exists.

| File | Contents |
| --- | --- |
| `fabric-supersat.log` | A copy of the log, readable after VS Code closes. |
| `history.jsonl` | One line per notebook, environment or dataflow downloaded, uploaded, deleted in Fabric or published, and per dataflow staging item deleted, whether it worked or not, with the lakehouse and environment IDs an upload changed. |
| `requests.jsonl` | One line per Fabric request and long-running operation: what was asked, how long it took, retries and throttling. Never tokens or notebook contents. |

Lines in all three name the command they're from, so they can be matched up.

## Testing Notebook Formats

`Fabric Supersat: Test Notebook Formats` checks that the extension handles every notebook in the selected workspace exactly as Fabric exports it. It downloads both of each notebook's Fabric exports (Git format and `.ipynb`) and checks the extension's conversions against them, without changing `src/`.

The report, `.fabric-supersat/diagnostics/format-test.md`, has a table of every notebook's checks and the first difference for each failure. Both exports of each failing notebook are saved in `.fabric-supersat/diagnostics/samples/<Notebook>/`, with IDs replaced by placeholders, ready to share as an example. **Review samples before sharing**: names, code and cell outputs are kept as they are.

## Restricted Mode

A folder you haven't trusted (VS Code's [Restricted Mode](https://code.visualstudio.com/docs/editor/workspace-trust)) could have been prepared by someone else. Until you trust it, the extension doesn't read or write its `.fabric-supersat/settings.yaml` (it uses the workspace in your user settings instead) or its [items cache](workspace.md#items-cache) files.

The item settings in `src/fabric-supersat.yaml` apply in every mode, and a notebook's two files are kept in sync in every mode. In any mode, the extension never writes through a symbolic link inside the project: the write fails with an error naming the link.
