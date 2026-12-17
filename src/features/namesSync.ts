/**
 * Keeps the item names in an item's `<Name>.yaml` and the IDs in its content in step, for any
 * kind that has them (`NamesKind`): a notebook's lakehouses and environment against its `.py`
 * header (`notebookNames.ts`), a dataflow's lakehouses and warehouses against its `mashup.pq`
 * (`dataflowNames.ts`). Each kind says how to read, compare and apply its names; this module
 * does the rest the same way for every kind:
 *
 * - **Saving `<Name>.yaml` in the editor** applies the names that save changed to the content,
 *   compared with the file as it was on disk just before. Their IDs come from the items cache
 *   (a workspace is refreshed once if a name isn't in it, at most once a minute; `findNames`);
 *   nothing is asked. If a name can't be found, or two items or workspaces have it, the content
 *   is left as it is and a warning says why.
 * - **An autosave while the file is being edited** (`util/autosave.ts`) does nothing, and logs
 *   nothing: no lookups, no content change, no warnings. Once the user is done with the file (a
 *   pause, another tab, or a save they meant), it is handled as a save, compared with the file
 *   as it was before the first of those autosaves, so a half-typed name is never looked up and
 *   a failure is a warning then.
 * - **Checking** finds items whose names and content disagree, e.g. after a checkout, pull or
 *   merge changed one of them. It never fixes anything on its own: uploads and Sync Workspace
 *   ask first (`resolveMismatches`), and a file changed on disk outside the extension gets a
 *   warning (`watchNamesOnDisk`), each offering to use the content's IDs (write the names from
 *   them) or the names (set the IDs from them).
 * - **One at a time per item**: applying a save, a check and the fixes run in the item's queue
 *   (`NotebookQueue`, shared with renames from the items cache), so a check never sees a
 *   half-applied change, and one change never makes another fail because a file "changed
 *   meanwhile". They use the items cache only through the queue's `Unit.cache`.
 * - **A change on disk is told apart from the extension's own writes and saves in the editor
 *   by the file's text** (`OwnChanges`), not by how long ago they were.
 */
import * as vscode from 'vscode';
import { workspaceLabels } from '../items/cache';
import type { ItemsCache } from '../items/itemsCache';
import { deleteIfEmptied, OwnChanges, readTextIfExists } from '../notebooks/files';
import type { NotebookQueue, Unit } from '../notebooks/notebookQueue';
import { findByName, type Lookup, nameKey, type ReferenceName, type Refresh, type ResolvedItem } from '../notebooks/referenceNames';
import { type AutosaveOptions, isAutosaveWhileEditing, trackEditing } from '../util/autosave';
import { runAsCommand } from '../util/commands';
import { ActionNeededError } from '../util/errorFix';
import { reportError } from '../util/errors';
import { type FileEvents, watchFiles } from '../util/fileWatcher';
import { projectRoot } from '../util/localState';
import { getLogger } from '../util/logger';
import { ask, notify } from '../util/notify';
import { withProgress } from '../util/progress';
import { parseYamlText } from '../util/yamlFile';
import { openDocument } from './notebookSync';

export const USE_NAMES = 'Use Names';

/** What every kind's names services have: the items cache (replaced by the queue's in each task). */
export interface NamesServicesBase {
  cache: ItemsCache;
}

/** The item files names work on: its name and `<Name>.yaml`. */
export interface NamedItemFiles {
  readonly name: string;
  readonly properties: vscode.Uri;
  readonly root: vscode.Uri;
}

/** An item whose `<Name>.yaml` names and content disagree, and where; or whose `<Name>.yaml` can't be read, so they can't be compared. */
export interface Mismatch<F extends NamedItemFiles> {
  files: F;
  differences: string[];
  /** The `<Name>.yaml`'s YAML error, naming its line: neither fix can be made until it's fixed. */
  unreadable?: string;
}

/** An item whose `<Name>.yaml` was written from its content without a name for some of its references (their IDs). */
export interface UnnamedReferences {
  name: string;
  ids: string[];
}

/** When names are checked before or after a command: an upload, a sync making the workspace match `src/`, or after a sync made `src/` match the workspace. */
export type CheckWhen = 'upload' | 'sync' | 'synced';

/**
 * How one kind's names are kept in step with its content. `F` its files, `D` what a save
 * changed in its names, `S` its services.
 */
export interface NamesKind<F extends NamedItemFiles, D, S extends NamesServicesBase> {
  /** `notebook`, `dataflow`. */
  noun: string;
  /** `notebooks`, `dataflows`. */
  nouns: string;
  /** What the names name, for messages: `lakehouse and environment`. */
  what: string;
  /** The content holding the IDs, for messages: `.py header`, `mashup.pq`. */
  content: string;
  /** The same, short, after "any … change": `header`, `mashup.pq`. */
  contentShort: string;
  /** The fix that writes the names from the content: `Use Header`, `Use mashup.pq`. */
  useContent: string;
  /** Titles of the commands applying a save and fixing names: `Apply Notebook Names`, `Fix Notebook Names`. */
  titles: { apply: string; fix: string };
  /** The item's queue (keyed by its name). */
  queue: NotebookQueue;
  /** A new `<Name>.yaml`'s text, for deleting one that sets nothing after a save. */
  template: string;
  /** The item `uri` is the `<Name>.yaml` of (`watched`: or one of the files the disk watcher watches) in `root`. */
  filesOf(root: vscode.Uri | undefined, uri: vscode.Uri, watched: boolean): F | undefined;
  /** An item's files, by name. */
  filesNamed(root: vscode.Uri, name: string): F;
  /** The files the disk watcher watches, below the project folder. */
  watchGlob: string;
  /** What a save of `<Name>.yaml` from `old` to `saved` changed in the names (`diff`: none, nothing); a `problem` to warn about, applying nothing. */
  changed(files: F, old: string | undefined, saved: string): { diff?: D; problem?: string };
  /** Applies the names a save changed to the content, in the item's queue; says what changed with `show`. */
  applySave(files: F, old: string | undefined, diff: D, services: S, show: typeof notify): Promise<void>;
  /** Whether the item's names say what its content does, in its queue (see `checkNames`). */
  check(files: F, services: S): Promise<Mismatch<F> | undefined>;
  /** Writes the names from the content, in its queue: the IDs left without a name. */
  useContentNames(files: F, services: S): Promise<string[]>;
  /** Sets the content from the names, in its queue: what changed. */
  useYamlNames(files: F, services: S): Promise<string[]>;
  /** What `useContent`, `USE_NAMES` and leaving them do, by when it's asked. */
  explain: Record<CheckWhen, string>;
  /** Says which items' content still has references their `<Name>.yaml` doesn't name, and what to do. */
  unnamedMessage(unnamed: readonly UnnamedReferences[]): string;
}

/** How long after a change on disk the watcher checks, so a burst (e.g. a checkout) is checked once. */
const WATCH_DELAY_MS = 1000;

/**
 * Told the name of each item found in step by a check, or put in step by a fix, from any
 * command, by kind (its `noun`): the watcher then forgets what it warned about for it, so the
 * same disagreement coming back later is warned about again.
 */
const inStepListeners = new Set<(noun: string, name: string) => void>();
export function noteInStep(noun: string, name: string): void {
  inStepListeners.forEach((listener) => listener(noun, name));
}

/**
 * Runs `task` in the item's queue, with `services` whose items cache it uses through the queue
 * (`Unit.cache`), so a rename the cache sees meanwhile can't wait on it.
 */
export function inQueue<T, S extends NamesServicesBase>(queue: NotebookQueue, name: string, what: string, services: S, task: (services: S, unit: Unit) => Promise<T>): Promise<T> {
  return queue.run(name, what, (unit) => task({ ...services, cache: unit.cache(services.cache) }, unit));
}

/** What `watchNames` takes from VS Code and the rest of the extension; tests pass their own. */
export interface NamesWatchOptions extends AutosaveOptions {
  /** The project folder; defaults to `projectRoot`. */
  root?: () => vscode.Uri | undefined;
  /** Shows a message; defaults to `notify`. */
  notify?: typeof notify;
  /** Reports why a save's names weren't applied; defaults to `reportError`. */
  report?: (title: string, err: unknown) => Promise<void>;
  /** Watches the files a pattern matches on disk; defaults to `watchFiles` (VS Code's watcher, and the Linux and macOS backstop). */
  watch?: (pattern: vscode.RelativePattern) => FileEvents;
  /** How long after a change on disk the watcher checks; defaults to 1s. */
  watchDelayMs?: number;
}

/** `watchNames`' handlers, to dispose of. */
export interface NamesWatcher extends vscode.Disposable {
  /** Resolves once every save and change on disk seen so far has been handled (for tests). */
  settled(): Promise<void>;
}

/**
 * Applies the names a save of an item's `<Name>.yaml` in the editor changed to its content, and
 * warns about items whose files changed on disk outside the extension so that their names and
 * content disagree (see the top of this file).
 */
export function watchNames<F extends NamedItemFiles, D, S extends NamesServicesBase>(kind: NamesKind<F, D, S>, services: S, options: NamesWatchOptions = {}): NamesWatcher {
  const root = options.root ?? projectRoot;
  const show = options.notify ?? notify;
  const report = options.report ?? reportError;
  const quietSave = options.quietSave ?? isAutosaveWhileEditing;
  /** Each `<Name>.yaml` being saved: its text on disk just before the save, and whether the save is quiet. */
  const before = new Map<string, { read: Promise<string | undefined>; quiet: boolean }>();
  /**
   * Each `<Name>.yaml` autosaved while being edited, and not yet handled as a save: its text
   * before the first of those autosaves (`baseline`, what the save is compared with), and the
   * text last autosaved, to tell whether someone else changed the file since (then the file
   * as it was then is the baseline).
   */
  const pending = new Map<string, { baseline: string | undefined; saved: string }>();
  /** Once the user is done with a file autosaved while being edited, it's handled as a save. */
  const editing = trackEditing((uri) => {
    const key = uri.toString();
    const files = kind.filesOf(root(), uri, false);
    if (!files) {
      return;
    }
    let disk: string | undefined;
    let read = false;
    track(
      inQueue(kind.queue, files.name, `the autosaved ${files.name}.yaml`, services, async (unitServices, unit) => {
        // Read once: done again after a rename meanwhile, it applies the same save.
        if (!read) {
          read = true;
          disk = await readTextIfExists(uri).catch(() => undefined);
          if (!pending.has(key) || disk === undefined) {
            pending.delete(key);
            disk = undefined;
            return;
          }
        }
        if (disk !== undefined) {
          await handleSave(files, key, disk, disk, unitServices, unit);
        }
      }),
    );
  }, options);
  /** Work started and not yet finished (`settled`). */
  const inFlight = new Set<Promise<unknown>>();
  const track = (work: Promise<unknown>) => {
    inFlight.add(work);
    const done = () => inFlight.delete(work);
    work.then(done, done);
  };

  const disposables = [
    vscode.workspace.onWillSaveTextDocument((event) => {
      if (!kind.filesOf(root(), event.document.uri, false)) {
        return;
      }
      const read = readTextIfExists(event.document.uri).catch(() => undefined);
      before.set(event.document.uri.toString(), { read, quiet: quietSave(event) });
      event.waitUntil(read.then(() => []));
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      const files = kind.filesOf(root(), document.uri, false);
      const key = document.uri.toString();
      const previous = before.get(key);
      before.delete(key);
      if (!files || !previous) {
        return;
      }
      const text = document.getText();
      if (previous.quiet) {
        // Only noted: what the file said before, for when the user is done with it.
        track(
          kind.queue.run(
            files.name,
            `an autosave of ${files.name}.yaml`,
            async () => {
              const disk = await previous.read;
              const waiting = pending.get(key);
              pending.set(key, { baseline: waiting && waiting.saved === disk ? waiting.baseline : disk, saved: text });
            },
            { retries: 0 },
          ),
        );
        editing.wait(document.uri);
        return;
      }
      editing.done(document.uri);
      track(inQueue(kind.queue, files.name, `the save of ${files.name}.yaml`, services, async (unitServices, unit) => handleSave(files, key, await previous.read, text, unitServices, unit)));
    }),
    editing,
    watchNamesOnDisk(kind, services, {
      root,
      show,
      track,
      watch: options.watch ?? ((pattern) => watchFiles(pattern)),
      delayMs: options.watchDelayMs ?? WATCH_DELAY_MS,
    }),
  ];

  /** What each save being handled (by `handleSave`) compares with, worked out on its first attempt: done again after a rename meanwhile, it applies the same change. */
  const handling = new Map<string, { old: string | undefined; diff?: D }>();

  /**
   * Handles a save of an item's `<Name>.yaml` as `text`, whose text on disk was `disk` just
   * before: compared with the file before the autosaves that led up to it, if any (`pending`).
   * Runs in the item's queue, with `unitServices`' items cache.
   */
  async function handleSave(files: F, key: string, disk: string | undefined, text: string, unitServices: S, unit: Unit): Promise<void> {
    let first = handling.get(key);
    if (!first) {
      const waiting = pending.get(key);
      pending.delete(key);
      // Unless someone else changed the file since the last autosave.
      const old = waiting && waiting.saved === disk ? waiting.baseline : disk;
      const { diff, problem } = kind.changed(files, old, text);
      if (problem) {
        show('warning', problem);
      }
      first = { old, diff };
      handling.set(key, first);
    }
    const { old, diff } = first;
    let again = false;
    try {
      if (diff) {
        await runAsCommand(kind.titles.apply, async () => {
          try {
            await kind.applySave(files, old, diff, unitServices, show);
          } catch (err) {
            // A rename meanwhile: the queue applies the save again.
            if (unit.changed() && !unit.final) {
              again = true;
              throw err;
            }
            await report(kind.titles.apply, err);
          }
        });
      }
    } finally {
      if (!again) {
        handling.delete(key);
      }
    }
    // After the names it changed are applied: a file that sets nothing now is deleted (or asked about).
    await deleteIfEmptied(files.root, files.properties, kind.template).catch((err: unknown) =>
      getLogger().warn(`${files.name}.yaml not deleted: ${err instanceof Error ? err.message : String(err)}`),
    );
  }

  return {
    dispose: () => disposables.forEach((d) => d.dispose()),
    settled: async () => {
      while (inFlight.size) {
        await Promise.allSettled([...inFlight]);
      }
    },
  };
}

// ---------------------------------------------------------------------------------------
// Checking and fixing

/**
 * Reads a `<Name>.yaml`'s text for checking its names: its parsed content, or the YAML error
 * as a mismatch (`unreadable`), so it is reported, not passed over.
 */
export async function readNamesFile<F extends NamedItemFiles>(files: F): Promise<{ parsed: unknown } | { mismatch: Mismatch<F> }> {
  const text = await readTextIfExists(files.properties);
  try {
    return { parsed: text === undefined ? undefined : parseYamlText(files.properties, text).document.toJS() };
  } catch (err) {
    return { mismatch: { files, differences: [], unreadable: err instanceof Error ? err.message : String(err) } };
  }
}

/** Each kind's check for each item, one at a time (a refresh for one helps the next). An item that can't be checked is logged and left out. */
export async function checkAll<F extends NamedItemFiles, D, S extends NamesServicesBase>(kind: NamesKind<F, D, S>, items: readonly F[], services: S): Promise<Mismatch<F>[]> {
  const mismatches: Mismatch<F>[] = [];
  for (const files of items) {
    try {
      const mismatch = await kind.check(files, services);
      if (mismatch) {
        mismatches.push(mismatch);
      } else {
        noteInStep(kind.noun, files.name);
      }
    } catch (err) {
      getLogger().warn(`${capitalize(kind.noun)} "${files.name}": ${kind.what} names not checked: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return mismatches;
}

/**
 * Checks `items` before an upload or a sync (`'sync'`: one making the workspace match `src/`),
 * or after a sync made `src/` match the workspace (`'synced'`), and, if any names don't match
 * their content, asks (modal) whether to use the content, use the names, or leave them, and
 * does it. Returns whether to go on: `false` if the question was dismissed, or a fix failed and
 * going on was declined (after a sync, there is nothing left to go on with).
 */
export async function resolveMismatches<F extends NamedItemFiles, D, S extends NamesServicesBase>(kind: NamesKind<F, D, S>, items: readonly F[], services: S, when: CheckWhen): Promise<boolean> {
  const checked = await withProgress(`Checking ${kind.what} names…`, () => checkAll(kind, items, services));
  const unreadable = checked.filter((m) => m.unreadable);
  // An upload reports them itself: reading the description stops it (Upload All skips the item, saying why).
  if (unreadable.length && when !== 'upload') {
    warnUnreadable(kind, unreadable);
  }
  const mismatches = checked.filter((m) => !m.unreadable);
  if (!mismatches.length) {
    return true;
  }
  logMismatches(kind, mismatches);
  const leave = when === 'upload' ? 'Upload As Is' : 'Leave';
  const choice = await ask('warning', mismatchTitle(kind, mismatches), { modal: true, detail: [mismatchDetail(mismatches), kind.explain[when]].join('\n\n') }, kind.useContent, USE_NAMES, leave);
  if (!choice) {
    return false;
  }
  if (choice !== kind.useContent && choice !== USE_NAMES) {
    return true;
  }
  const { failed, unnamed } = await withProgress(`Fixing ${kind.what} names…`, () => fixMismatches(kind, mismatches, choice, services));
  if (unnamed.length) {
    notify('warning', kind.unnamedMessage(unnamed), [], undefined, { logged: true });
  }
  if (!failed.length) {
    return true;
  }
  if (when === 'synced') {
    notify('warning', `${choice} didn't work for ${failed.map((f) => `"${f.name}"`).join(', ')}: ${failed.map((f) => f.reason).join(' ')}`, [], undefined, { logged: true });
    return true;
  }
  const go = when === 'upload' ? 'Upload As Is' : 'Continue';
  const answer = await ask(
    'warning',
    `${choice} didn't work for ${failed.length === 1 ? `${kind.noun} "${failed[0].name}"` : `${failed.length} ${kind.nouns}`}. ${when === 'upload' ? 'Upload anyway?' : 'Sync anyway?'}`,
    { modal: true, detail: failed.map((f) => f.reason).join('\n\n') },
    go,
  );
  return answer === go;
}

/**
 * Applies `fix` (the kind's `useContent` or `USE_NAMES`) to each mismatched item, one at a
 * time; one failure doesn't stop the rest. `unnamed` are the items fixed by `useContent` whose
 * content has references the items cache can't name: left out of the `.yaml`, so the files
 * still don't say the same.
 */
export async function fixMismatches<F extends NamedItemFiles, D, S extends NamesServicesBase>(
  kind: NamesKind<F, D, S>,
  mismatches: readonly Mismatch<F>[],
  fix: string,
  services: S,
): Promise<{ fixed: string[]; failed: { name: string; reason: string }[]; unnamed: UnnamedReferences[] }> {
  const fixed: string[] = [];
  const failed: { name: string; reason: string }[] = [];
  const unnamed: UnnamedReferences[] = [];
  const log = getLogger();
  const label = (name: string) => `${capitalize(kind.noun)} "${name}"`;
  for (const { files } of mismatches) {
    try {
      if (fix === kind.useContent) {
        const ids = await kind.useContentNames(files, services);
        if (ids.length) {
          unnamed.push({ name: files.name, ids });
          log.warn(`${label(files.name)}: wrote the names in ${files.name}.yaml from its ${kind.content}, except for ${ids.join(', ')}: ${UNNAMED_REASON}`);
        } else {
          log.info(`${label(files.name)}: wrote the names in ${files.name}.yaml from its ${kind.content}`);
        }
      } else {
        const changes = await kind.useYamlNames(files, services);
        log.info(`${label(files.name)} from ${files.name}.yaml: ${changes.length ? changes.join('; ') : 'nothing to change'}`);
      }
      fixed.push(files.name);
      noteInStep(kind.noun, files.name);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      log.warn(reason);
      failed.push({ name: files.name, reason });
    }
  }
  return { fixed, failed, unnamed };
}

export const UNNAMED_REASON = 'not in the items cache (no access, deleted, or created since it was listed)';

function mismatchTitle<F extends NamedItemFiles>(kind: NamesKind<F, unknown, NamesServicesBase>, mismatches: readonly Mismatch<F>[]): string {
  return mismatches.length === 1
    ? `The ${kind.what} names in ${mismatches[0].files.name}.yaml don't match ${kind.noun} "${mismatches[0].files.name}"'s ${kind.content}.`
    : `The ${kind.what} names in ${mismatches.length} ${kind.nouns}' <Name>.yaml don't match their ${kind.content}.`;
}

/** Each mismatch on a line, the first few only. */
function mismatchDetail<F extends NamedItemFiles>(mismatches: readonly Mismatch<F>[], max = 8): string {
  const lines = mismatches.slice(0, max).map((m) => `${m.files.name}: ${m.differences.join('; ')}.`);
  if (mismatches.length > max) {
    lines.push(`…and ${mismatches.length - max} more (see the log).`);
  }
  return lines.join('\n');
}

/** Warns that these items' `<Name>.yaml` can't be read, so their names weren't checked, with the file a click away. */
function warnUnreadable<F extends NamedItemFiles>(kind: NamesKind<F, unknown, NamesServicesBase>, unreadable: readonly Mismatch<F>[], show = notify): void {
  const message =
    unreadable.length === 1
      ? `The ${kind.what} names of ${kind.noun} "${unreadable[0].files.name}" weren't checked against its ${kind.content}: ${unreadable[0].unreadable}`
      : `The ${kind.what} names of ${unreadable.length} ${kind.nouns} weren't checked against their ${kind.content}, as their <Name>.yaml can't be read: ${unreadable.map((m) => m.unreadable).join(' ')}`;
  const open = unreadable.length === 1 ? [`Open ${unreadable[0].files.name}.yaml`] : [];
  show('warning', message, open, () => vscode.window.showTextDocument(unreadable[0].files.properties));
}

function logMismatches<F extends NamedItemFiles>(kind: NamesKind<F, unknown, NamesServicesBase>, mismatches: readonly Mismatch<F>[]): void {
  const log = getLogger();
  for (const { files, differences } of mismatches) {
    log.warn(`${capitalize(kind.noun)} "${files.name}": the names in ${files.name}.yaml don't match its ${kind.content}: ${differences.join('; ')}`);
  }
}

// ---------------------------------------------------------------------------------------
// Watching

/**
 * Watches each item's files (the kind's `watchGlob`) for changes on disk made outside the
 * extension (checkout, pull, merge, another tool): the extension's own writes and saves in the
 * editor are left out, by the file's text once the burst is over (`OwnChanges`). A short while
 * after the last change, it checks the items changed and warns once about those whose names
 * and content disagree, offering to fix them. The same disagreement isn't warned about twice
 * in a session.
 */
function watchNamesOnDisk<F extends NamedItemFiles, D, S extends NamesServicesBase>(
  kind: NamesKind<F, D, S>,
  services: S,
  {
    root: projectFolder,
    show,
    track,
    watch: createWatcher,
    delayMs,
  }: {
    root: () => vscode.Uri | undefined;
    show: typeof notify;
    /** Notes work started, for `NamesWatcher.settled`. */
    track: (work: Promise<unknown>) => void;
    watch: (pattern: vscode.RelativePattern) => FileEvents;
    delayMs: number;
  },
): vscode.Disposable {
  /** Which changes on disk are the extension's own writes or saves in the editor. */
  const own = new OwnChanges((uri) => kind.filesOf(projectFolder(), uri, true) !== undefined);
  const pending = new Map<string, vscode.Uri[]>();
  /** What each item was last warned about. */
  const warned = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Ends the work `track`ed while a check is waiting for its timer. */
  let waited: (() => void) | undefined;
  let running = Promise.resolve();
  let watcher: vscode.Disposable | undefined;

  const onChange = (uri: vscode.Uri) => {
    const files = kind.filesOf(projectFolder(), uri, true);
    if (!files) {
      return;
    }
    pending.set(files.name, [...(pending.get(files.name) ?? []), uri]);
    clearTimeout(timer);
    if (!waited) {
      track(new Promise<void>((resolve) => (waited = resolve)));
    }
    timer = setTimeout(() => {
      const done = waited;
      waited = undefined;
      running = running.then(check).catch((err: unknown) => {
        getLogger().warn(`${capitalize(kind.noun)} names not checked after a change on disk: ${err instanceof Error ? err.message : String(err)}`);
      });
      track(running);
      done?.();
    }, delayMs);
  };

  const check = async () => {
    const root = projectFolder();
    const changed = [...pending];
    pending.clear();
    const log = getLogger();
    const names: string[] = [];
    for (const [name, uris] of changed) {
      const seen = new Set<string>();
      let outside = false;
      for (const uri of uris) {
        if (seen.has(uri.toString())) {
          continue;
        }
        seen.add(uri.toString());
        const read = await own.read(uri);
        log.debug(
          `${vscode.workspace.asRelativePath(uri)} ${read.text === undefined ? 'deleted' : 'changed'} on disk: ${
            read.outside ? 'from outside the extension and the editor, so checked' : 'as the extension wrote it, VS Code saved it, or it was last checked, so not checked'
          }`,
        );
        outside ||= read.outside;
      }
      if (outside) {
        names.push(name);
      }
    }
    if (!root || !names.length) {
      return;
    }
    const mismatches: Mismatch<F>[] = [];
    for (const name of names) {
      const key = name.toLowerCase();
      const [mismatch] = await checkAll(kind, [kind.filesNamed(root, name)], services);
      const signature = mismatch && (mismatch.unreadable ?? mismatch.differences.join('\n'));
      if (!signature) {
        warned.delete(key);
      } else if (warned.get(key) !== signature) {
        warned.set(key, signature);
        mismatches.push(mismatch!);
      }
    }
    const unreadable = mismatches.filter((m) => m.unreadable);
    if (unreadable.length) {
      warnUnreadable(kind, unreadable, show);
    }
    const fixable = mismatches.filter((m) => !m.unreadable);
    if (fixable.length) {
      warnChanged(fixable);
    }
  };

  const warnChanged = (mismatches: Mismatch<F>[]) => {
    logMismatches(kind, mismatches);
    const message =
      mismatches.length === 1
        ? `${capitalize(kind.noun)} "${mismatches[0].files.name}" changed on disk: the names in ${mismatches[0].files.name}.yaml don't match its ${kind.content}: ${mismatches[0].differences.join('; ')}.`
        : `${mismatches.length} ${kind.nouns} changed on disk: the names in their <Name>.yaml don't match their ${kind.content}: ${mismatches.map((m) => m.files.name).join(', ')} (see the log).`;
    const buttons = mismatches.length === 1 ? [kind.useContent, USE_NAMES] : [kind.useContent, USE_NAMES, 'Show Log'];
    show('warning', message, buttons, async (choice) => {
      if (choice === 'Show Log') {
        getLogger().show();
        return;
      }
      await runAsCommand(kind.titles.fix, async () => {
        const { fixed, failed, unnamed } = await fixMismatches(kind, mismatches, choice!, services);
        if (failed.length) {
          show('warning', `${choice} didn't work for ${failed.map((f) => `"${f.name}"`).join(', ')}: ${failed.map((f) => f.reason).join(' ')}`, [], undefined, { logged: true });
        }
        if (unnamed.length) {
          show('warning', kind.unnamedMessage(unnamed), [], undefined, { logged: true });
        }
        const inStep = fixed.filter((name) => !unnamed.some((u) => u.name === name));
        if (inStep.length) {
          show('info', `${choice}: ${inStep.map((n) => `"${n}"`).join(', ')} ${inStep.length === 1 ? 'is' : 'are'} in step. Upload to apply any ${kind.contentShort} change in Fabric.`);
        }
      });
    });
  };

  const forget = (noun: string, name: string) => noun === kind.noun && warned.delete(name.toLowerCase());
  inStepListeners.add(forget);

  const watch = () => {
    watcher?.dispose();
    watcher = undefined;
    const root = projectFolder();
    if (!root) {
      return;
    }
    const fsWatcher = createWatcher(new vscode.RelativePattern(root, kind.watchGlob));
    const subscriptions = [
      fsWatcher.onDidChange(onChange),
      fsWatcher.onDidCreate(onChange),
      // A deleted `<Name>.yaml` no longer names what the content has; deleted content has nothing to check.
      fsWatcher.onDidDelete((uri) => kind.filesOf(projectFolder(), uri, false) !== undefined && onChange(uri)),
    ];
    watcher = { dispose: () => [...subscriptions, fsWatcher].forEach((d) => d.dispose()) };
  };
  watch();
  const folders = vscode.workspace.onDidChangeWorkspaceFolders(watch);
  return {
    dispose: () => {
      clearTimeout(timer);
      waited?.();
      folders.dispose();
      watcher?.dispose();
      own.dispose();
      inStepListeners.delete(forget);
    },
  };
}

// ---------------------------------------------------------------------------------------
// Shared

/** A YAML file's content, or `undefined` if it isn't valid YAML (logged). */
export function safeParse(uri: vscode.Uri, text: string): unknown {
  try {
    return parseYamlText(uri, text).document.toJS() as unknown;
  } catch (err) {
    getLogger().debug(`Names in ${uri.path.split('/').pop()} not read: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** Throws if any of `uris` has unsaved changes in an editor (writing it would overwrite them, or the disk isn't what's shown). */
export function checkSaved(uris: readonly vscode.Uri[], failure: string, retry: string): void {
  const dirty = uris.find((uri) => openDocument(uri)?.isDirty);
  if (dirty) {
    throw new ActionNeededError(`${failure}: ${vscode.workspace.asRelativePath(dirty)} has unsaved changes. Save or revert it, then ${retry}.`);
  }
}

type RefreshOutcome = 'listed' | 'recent' | 'failed';

/** Refreshes the items cache quietly where names weren't found (a check's `refresh`), as `findNames` does. */
export async function refreshQuietly(cache: ItemsCache, refresh: Iterable<Refresh>): Promise<void> {
  await refreshForNames(cache, [...new Set(refresh)]);
}

/** Refreshes the items cache quietly where names weren't found: those workspaces (at most once a minute each), or every one (unless listed less than a minute ago). */
async function refreshForNames(cache: ItemsCache, refresh: readonly Refresh[]): Promise<Map<Refresh, RefreshOutcome>> {
  const outcomes = new Map<Refresh, RefreshOutcome>();
  if (refresh.includes('all')) {
    try {
      outcomes.set('all', (await cache.refresh()) ? 'listed' : 'recent');
    } catch (err) {
      getLogger().debug(`Items cache: not refreshed for names: ${err instanceof Error ? err.message : String(err)}`);
      outcomes.set('all', 'failed');
    }
    return outcomes;
  }
  await Promise.all(refresh.map(async (id) => outcomes.set(id, await cache.refreshWorkspaceForMiss(id))));
  return outcomes;
}

/** What `findNames` says about how it used the items cache, after refreshing for names it didn't find. */
function describeRefresh(outcomes: ReadonlyMap<Refresh, RefreshOutcome>, labels: ReadonlyMap<string, string>, allFound: boolean): string {
  const named = (target: Refresh) => (target === 'all' ? 'your workspaces' : `workspace "${labels.get(target.toLowerCase()) ?? target}"`);
  const groups = (outcome: RefreshOutcome) => [...outcomes].filter(([, o]) => o === outcome).map(([target]) => named(target));
  const listed = groups('listed');
  const parts = [
    ...(listed.length ? [`after listing ${listed.join(' and ')} from Fabric again`] : []),
    ...groups('recent').map((w) => `${w} ${w === 'your workspaces' ? 'were' : 'was'} listed from Fabric less than a minute ago, so not again`),
    ...groups('failed').map((w) => `${w} couldn't be listed from Fabric (see the log)`),
  ];
  const hint = !allFound && listed.length < outcomes.size ? ' If it was just created, run "Fabric Supersat: Refresh Items Cache", then save again.' : '';
  return `${allFound ? 'IDs from the items cache' : 'Looked up in the items cache'}${parts.length ? `, ${parts.join('; ')}` : ''}.${hint}`;
}

/**
 * Finds names in the items cache. Names not found are looked for again once, after refreshing
 * (silently) the workspace they should be in (at most once a minute), or every workspace if
 * theirs isn't cached (unless all were listed less than a minute ago). `optional` names that
 * can't be found aren't problems. `source` says, for a message, whether the cache was used as
 * it was or after listing from Fabric, and why a workspace wasn't listed again.
 */
export async function findNames(
  cache: ItemsCache,
  wanted: readonly { ref: ReferenceName; type: string; optional?: boolean }[],
): Promise<{ resolved: Map<string, ResolvedItem>; problems: string[]; source: string }> {
  const lookAll = async () => {
    const workspaces = await cache.workspaces();
    return wanted.map((w) => ({ ...w, found: findByName(workspaces, w.ref, w.type) }));
  };
  let results = await lookAll();
  const refresh = [...new Set(results.flatMap((r) => ('refresh' in r.found && r.found.refresh ? [r.found.refresh] : [])))];
  let outcomes = new Map<Refresh, RefreshOutcome>();
  if (refresh.length) {
    outcomes = await refreshForNames(cache, refresh);
    results = await lookAll();
  }
  const allFound = results.every((r) => 'item' in r.found || r.optional);
  const source = describeRefresh(outcomes, workspaceLabels((await cache.cached()).map((w) => w.workspace)), allFound);
  const resolved = new Map<string, ResolvedItem>();
  const problems: string[] = [];
  for (const { ref, type, optional, found } of results) {
    if ('item' in found) {
      resolved.set(nameKey(ref, type), found.item);
    } else if (!optional) {
      problems.push((found as Exclude<Lookup, { item: ResolvedItem }>).problem);
    }
  }
  return { resolved, problems, source };
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
