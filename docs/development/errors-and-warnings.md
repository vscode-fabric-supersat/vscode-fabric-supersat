[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Errors and Warnings

Errors that reach `reportError` (`src/util/errors.ts`) are logged and shown at one of three levels, decided by the error itself (`src/util/errorFix.ts`):

- **Info**, not shown: the user cancelled (`QuietError`, e.g. `AuthCancelledError`).
- **Warning**, `<command> could not proceed: …`: something the user sees to, not a failure (`WarningError`). Throw `ActionNeededError`, or give the error class `readonly warning = true`, for situations such as a declined sign-in, no workspace with the saved name, an unsupported notebook, a bad setting value or unsaved changes. `FabricApiError` is a warning for 401 and 403. `AuthError` is a warning unless constructed with `{ unexpected: true }`. In bulk commands such a notebook counts as skipped.
- **Error**, `<command> failed: …`, with its stack trace: anything else. That means a bug, or Fabric or the file system failing unexpectedly. Never throw a plain `Error` for something the user can fix.

Pass `reportError` the command's title as it appears in the Command Palette, e.g. `'Download All Notebooks'`: the command's Finished line then says `(cancelled)`, `(could not proceed)` or `(failed)`. A command that reports a problem another way (e.g. a delete Fabric refused, shown with `notify`) calls `noteOutcome` from `src/util/diagnostics.ts` with its title for the same.
