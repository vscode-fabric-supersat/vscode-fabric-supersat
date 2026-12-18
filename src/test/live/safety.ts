// Shared by the live runners (no `vscode`): the check that refuses to run against a workspace
// that isn't clearly one for these tests, and deleting what the tests made.
import { type LiveConfig, SAME_NAME_VARIABLE } from './config';
import type { Folder, Item, LiveFabric, Workspace } from './fabricRest';
import { KINDS_BY_RANK } from '../../items/kinds';
import { isStagingName } from '../../dataflows/staging';

/**
 * Everything the live tests make starts with this: items, folders and lakehouses (whose SQL
 * analytics endpoints take their name). Letters and an underscore only, so it's valid in a
 * lakehouse name.
 */
export const PREFIX = 'LiveTest_';
/**
 * The start of a dataflow's name made in Prod by `prepareLiveRun`, before VS Code starts, so Fabric
 * makes the staging set the staging test (suite.ts) needs as an old one while the other tests run.
 */
export const STAGING_OLD_DATAFLOW = `${PREFIX}StagingOld`;
/**
 * A name unique to this run: Fabric can refuse a deleted item's name for many minutes
 * (ItemDisplayNameNotAvailableYet; over 20 minutes seen for a dataflow, 2026-12-18).
 */
export const runName = (start: string): string => `${start}_${Date.now()}`;
/** Each live test workspace's description must contain this. */
export const MARKER = 'fabric-supersat-live-tests';

export interface LiveWorkspaces {
  dev: Workspace;
  test: Workspace;
  prod: Workspace;
}

export class UnsafeWorkspaceError extends Error {}

/**
 * Whether the tests (or Fabric, for them) made an item: its name has the prefix, or it's a
 * dataflow staging item, which Fabric makes itself when a dataflow is made (see
 * `dataflows/staging.ts`). Those aren't named with the prefix, so the check accepts them, and
 * the cleanup deletes them after everything else.
 */
export const madeForTests = (name: string): boolean => name.startsWith(PREFIX) || isStagingName(name);

/** Types Fabric deletes with another item (a lakehouse's SQL analytics endpoint). */
const DELETED_WITH_PARENT = new Set(['SQLEndpoint']);
/** Items others refer to are deleted after those referring to them: the kinds in reverse rank (see `ItemKindInfo.rank`). */
const DELETE_ORDER = [...KINDS_BY_RANK].reverse().map((k) => k.fabricType);

/**
 * Finds the three workspaces and refuses (throws) unless each is clearly one for these tests:
 * exactly one workspace has each name, the three are different, each has the marker in its
 * description and an active capacity, and each holds only items and folders with the prefix.
 */
export async function checkWorkspaces(client: LiveFabric, config: LiveConfig): Promise<LiveWorkspaces> {
  const all = await client.workspaces();
  const capacities = await client.capacities();
  const problems: string[] = [];
  const found: Partial<Record<keyof LiveWorkspaces, Workspace>> = {};
  for (const key of ['dev', 'test', 'prod'] as const) {
    const name = config[key];
    const matches = all.filter((w) => w.displayName === name);
    if (matches.length !== 1) {
      problems.push(`"${name}": ${matches.length ? `${matches.length} workspaces have this name` : 'no workspace you can access has this name'}.`);
      continue;
    }
    const workspace = await client.workspace(matches[0].id);
    if (!workspace.description?.includes(MARKER)) {
      problems.push(`"${name}": its description doesn't contain "${MARKER}", which marks a workspace for these tests.`);
    }
    const capacity = capacities.find((c) => c.id === workspace.capacityId);
    if (!workspace.capacityId) {
      problems.push(`"${name}": it has no capacity.`);
    } else if (capacity?.state !== 'Active') {
      problems.push(`"${name}": its capacity is ${capacity ? capacity.state : 'not one you can see'}, not Active.`);
    }
    const foreign = [
      ...(await client.items(workspace.id)).filter((i) => !madeForTests(i.displayName)).map((i) => `${i.type} "${i.displayName}"`),
      ...(await client.folders(workspace.id)).filter((f) => !f.displayName.startsWith(PREFIX)).map((f) => `folder "${f.displayName}"`),
    ];
    if (foreign.length) {
      problems.push(`"${name}": it has items the tests didn't make (names not starting with ${PREFIX}): ${foreign.join(', ')}.`);
    }
    found[key] = workspace;
  }
  if (found.dev && found.test && found.prod && new Set([found.dev.id, found.test.id, found.prod.id]).size !== 3) {
    problems.push('The three names must be three different workspaces.');
  }
  if (problems.length) {
    throw new UnsafeWorkspaceError(`The live tests won't run against these workspaces:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }
  return found as LiveWorkspaces;
}

export interface Deleted {
  deleted: string[];
  failed: string[];
}

/**
 * Deletes every item and folder with the prefix in a workspace: notebooks, then environments,
 * then the rest (lakehouses), then folders, deepest first. Goes on after a failure; returns
 * what it deleted and what failed.
 */
export async function deleteMade(client: LiveFabric, workspaceId: string): Promise<Deleted> {
  const result: Deleted = { deleted: [], failed: [] };
  // Dataflow staging items last: Fabric made them for the dataflows.
  const rank = (i: Item) => (isStagingName(i.displayName) ? DELETE_ORDER.length + 1 : DELETE_ORDER.includes(i.type) ? DELETE_ORDER.indexOf(i.type) : DELETE_ORDER.length);
  const items = (await client.items(workspaceId)).filter((i) => madeForTests(i.displayName) && !DELETED_WITH_PARENT.has(i.type)).sort((a, b) => rank(a) - rank(b));
  for (const item of items) {
    await client.deleteItem(workspaceId, item.id).then(
      () => result.deleted.push(`${item.type} "${item.displayName}"`),
      (err: Error) => result.failed.push(`${item.type} "${item.displayName}": ${err.message}`),
    );
  }
  const folders = await client.folders(workspaceId);
  const depth = (f: Folder): number => {
    const parent = folders.find((p) => p.id === f.parentFolderId);
    return parent ? 1 + depth(parent) : 0;
  };
  for (const folder of folders.filter((f) => f.displayName.startsWith(PREFIX)).sort((a, b) => depth(b) - depth(a))) {
    await client.deleteFolder(workspaceId, folder.id).then(
      () => result.deleted.push(`folder "${folder.displayName}"`),
      (err: Error) => result.failed.push(`folder "${folder.displayName}": ${err.message}`),
    );
  }
  return result;
}

/** Deletes what an earlier run that stopped early left, in each workspace; throws if any can't be deleted. */
export async function deleteLeftovers(client: LiveFabric, workspaces: LiveWorkspaces | readonly Workspace[], log: (line: string) => void = console.log): Promise<void> {
  const failed: string[] = [];
  for (const workspace of Object.values(workspaces)) {
    const result = await deleteMade(client, workspace.id);
    for (const line of result.deleted) {
      log(`Deleted ${line}, left in "${workspace.displayName}" by an earlier run.`);
    }
    failed.push(...result.failed.map((f) => `"${workspace.displayName}": ${f}`));
  }
  if (failed.length) {
    throw new Error(`Couldn't delete what an earlier run left:\n${failed.map((f) => `  ${f}`).join('\n')}`);
  }
}

/** Every personal workspace's name; a shared workspace may have it too, the one way to get two workspaces with one name. */
export const SAME_NAME = 'My workspace';
/** The shared "My workspace" while the rename test has renamed it; renamed back by `sameNamePair` if a run stopped then. */
export const SAME_NAME_RENAMED = `${PREFIX}MyWorkspaceRenamed`;

/** The two workspaces named "My workspace": the account's personal one, and a shared one for these tests. */
export interface SameNamePair {
  personal: Workspace;
  shared: Workspace;
}

/** The pair's tests can't run (said why); they stop, the other tests are unaffected. */
export class SameNamePairError extends Error {}

/**
 * The account's personal "My workspace" and a shared workspace of the same name, for the tests
 * of two workspaces with one name (on unless `FABRIC_LIVE_SAME_NAME=0`). Creates the shared one if there
 * isn't one (on `dev`'s capacity, with the marker), and renames it back if a run stopped while
 * it was renamed. Never deletes either.
 *
 * The rules differ from `checkWorkspaces`'s: the shared one must carry the marker and hold
 * only items and folders with the prefix, like the other three. The personal one may hold
 * other items (the tests make and delete only prefixed items there, and run no command that
 * acts on the whole workspace), but must be on an active capacity. A shared "My workspace"
 * the account can't create (one already exists in the tenant, someone else's) or that isn't
 * marked stops the pair's tests (`SameNamePairError`), saying why.
 */
export async function sameNamePair(client: LiveFabric, dev: Workspace, log: (line: string) => void = console.log): Promise<SameNamePair> {
  const fail = (why: string) => new SameNamePairError(`The tests of two workspaces named "${SAME_NAME}" can't run (${SAME_NAME_VARIABLE}=0 leaves them out): ${why}`);
  const all = await client.workspaces();
  const personals = all.filter((w) => w.type === 'Personal');
  if (personals.length !== 1 || personals[0].displayName !== SAME_NAME) {
    throw fail(`the account should see one personal workspace, named "${SAME_NAME}"; it sees ${personals.map((w) => `"${w.displayName}"`).join(', ') || 'none'}.`);
  }
  const capacities = await client.capacities();
  const active = (w: Workspace) => !!w.capacityId && capacities.find((c) => c.id === w.capacityId)?.state === 'Active';
  const personal = await client.workspace(personals[0].id);
  if (!active(personal)) {
    throw fail(`the personal "${SAME_NAME}" isn't on an active capacity. Assign one to it in the Fabric portal (a trial capacity will do).`);
  }

  let shared = all.filter((w) => w.type !== 'Personal' && w.displayName.toLowerCase() === SAME_NAME.toLowerCase());
  if (!shared.length) {
    const renamed = all.find((w) => w.type !== 'Personal' && w.displayName === SAME_NAME_RENAMED);
    if (renamed && (await client.workspace(renamed.id)).description?.includes(MARKER)) {
      await client.renameWorkspace(renamed.id, SAME_NAME);
      log(`Renamed workspace "${SAME_NAME_RENAMED}" back to "${SAME_NAME}", left renamed by an earlier run.`);
      shared = [renamed];
    } else if (!dev.capacityId) {
      throw fail('the Dev workspace has no capacity to create the shared one on.');
    } else {
      try {
        shared = [await client.createWorkspace(SAME_NAME, `A shared workspace with a personal workspace's name, for the live tests. ${MARKER}`, dev.capacityId)];
        log(`Created a shared workspace named "${SAME_NAME}" (${shared[0].id}), on the Dev workspace's capacity.`);
      } catch (err) {
        throw fail(
          `there is no shared "${SAME_NAME}" the account can see, and creating one failed (${err instanceof Error ? err.message : String(err)}). ` +
            "Only one can exist in a tenant: if someone else has one, it can't be used for these tests.",
        );
      }
    }
  }
  const found = await client.workspace(shared[0].id);
  if (!found.description?.includes(MARKER)) {
    throw fail(`the shared "${SAME_NAME}" (${found.id}) doesn't have "${MARKER}" in its description, so it isn't one for these tests (someone else's?).`);
  }
  if (!active(found)) {
    throw fail(`the shared "${SAME_NAME}" (${found.id}) isn't on an active capacity.`);
  }
  const foreign = [
    ...(await client.items(found.id)).filter((i) => !i.displayName.startsWith(PREFIX)).map((i) => `${i.type} "${i.displayName}"`),
    ...(await client.folders(found.id)).filter((f) => !f.displayName.startsWith(PREFIX)).map((f) => `folder "${f.displayName}"`),
  ];
  if (foreign.length) {
    throw fail(`the shared "${SAME_NAME}" has items the tests didn't make (names not starting with ${PREFIX}): ${foreign.join(', ')}.`);
  }
  return { personal, shared: found };
}

/**
 * What the live runners do before VS Code starts: the safety check (throws, so nothing runs),
 * then deleting what an earlier run left, then making `STAGING_OLD_DATAFLOW` in Prod (the suite
 * makes it if this couldn't). Unless `FABRIC_LIVE_SAME_NAME=0`, also the pair named
 * "My workspace" (created if missing), and its leftovers (prefixed items only, in both). The
 * pair failing doesn't stop the run: it's said here, and the pair's tests fail with the reason.
 */
export async function prepareLiveRun(client: LiveFabric, config: LiveConfig, log: (line: string) => void = console.log): Promise<LiveWorkspaces> {
  const workspaces = await checkWorkspaces(client, config);
  await deleteLeftovers(client, workspaces, log);
  await client.createDataflow(workspaces.prod.id, runName(STAGING_OLD_DATAFLOW)).catch((err: unknown) => log(`Couldn't make ${STAGING_OLD_DATAFLOW} in Prod (the suite makes it): ${String(err)}`));
  if (config.sameName) {
    try {
      const pair = await sameNamePair(client, workspaces.dev, log);
      await deleteLeftovers(client, [pair.personal, pair.shared], log);
    } catch (err) {
      log(`\n${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return workspaces;
}
