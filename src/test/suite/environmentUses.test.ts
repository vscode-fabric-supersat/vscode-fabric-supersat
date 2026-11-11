// Environments' known uses and their checks (C10), for the Workspace Information report and
// Delete Environment's refusal.
import * as assert from 'assert';
import type { Item } from '../../fabric/client';
import { environmentUses, type EnvironmentUsesInput, refusalUsesText } from '../../environments/uses';
import { ALL_ZEROS_ID, type CachedWorkspace, cachedWorkspace } from '../../items/cache';

const DEV = 'aaaaaaaa-0000-0000-0000-000000000001';
const SHARED = 'bbbbbbbb-0000-0000-0000-000000000002';
const ELSEWHERE = 'cccccccc-0000-0000-0000-000000000003';
const LIBS = 'aaaaaaaa-1111-0000-0000-000000000001';
const SPARE = 'aaaaaaaa-1111-0000-0000-000000000002';
const COMMON = 'bbbbbbbb-1111-0000-0000-000000000001';
const GONE = 'dddddddd-1111-0000-0000-000000000001';

const AT = '2026-12-05T10:00:00.000Z';
const env = (id: string, displayName: string, workspaceId: string): Item => ({ id, displayName, type: 'Environment', workspaceId });
const ws = (id: string, displayName: string, capacityId: string, items: Item[]): CachedWorkspace =>
  cachedWorkspace({ id, displayName, type: 'Workspace', capacityId }, items, [], AT);

const CACHE = [
  ws(DEV, 'Sales', 'cap1', [env(LIBS, 'Spark Libraries', DEV), env(SPARE, 'Spare', DEV)]),
  ws(SHARED, 'Shared Data', 'cap1', [env(COMMON, 'Common', SHARED)]),
  ws(ELSEWHERE, 'Elsewhere', 'cap2', [env('eeeeeeee-1111-0000-0000-000000000001', 'Far', ELSEWHERE)]),
];

const input = (overrides: Partial<EnvironmentUsesInput> = {}): EnvironmentUsesInput => ({
  workspace: { id: DEV, name: 'Sales' },
  environments: [
    { id: LIBS, name: 'Spark Libraries' },
    { id: SPARE, name: 'Spare' },
  ],
  localEnvironments: ['Spark Libraries', 'Unused Local'],
  notebooks: [
    { notebook: 'Load', id: LIBS, workspaceId: DEV },
    { notebook: 'Clean', id: LIBS, workspaceId: ALL_ZEROS_ID },
    { notebook: 'Report', id: COMMON, workspaceId: SHARED },
  ],
  localNotebooks: [{ notebook: 'Draft', id: GONE, workspaceId: ELSEWHERE, name: { name: 'Old Libs', workspace: 'Elsewhere' } }],
  defaultEnvironment: 'spark libraries',
  cache: CACHE,
  ...overrides,
});

suite('Environment uses', () => {
  test('every environment in the workspace, in src/Environments or used, with its uses and checks', () => {
    const entries = environmentUses(input());
    assert.deepStrictEqual(
      entries.map((e) => [e.name, e.workspace, e.inWorkspace, e.local, e.uses.map((u) => u.notebook ?? u.by), e.notes.map((n) => `${n.level}: ${n.text}`)]),
      [
        ['Spare', 'Sales', true, false, [], ['info: no known use']],
        ['Spark Libraries', 'Sales', true, true, ['Load', 'Clean', 'workspaceDefault'], []],
        ['Old Libs', 'Elsewhere', false, false, ['Draft'], ['warning: used from another workspace by "Draft" in src/Notebooks, and its workspace is on another capacity than Sales, so their sessions won\'t start', 'warning: not in src/Environments']],
        ['Common', 'Shared Data', false, false, ['Report'], ['warning: used from another workspace by notebook "Report"', 'warning: not in src/Environments']],
        ['Unused Local', undefined, false, true, [], ['info: no known use']],
      ],
    );
    assert.strictEqual(entries.find((e) => e.name === 'Old Libs')?.id, GONE, 'an ID the cache can’t name is named by <Name>.yaml');
  });

  test('a project notebook counts as uploaded to the workspace: kept elsewhere only if the upload would keep it there', () => {
    const local = (elsewhereWhenUploaded?: boolean) =>
      environmentUses(input({ notebooks: [], localNotebooks: [{ notebook: 'Draft', id: COMMON, workspaceId: SHARED, elsewhereWhenUploaded }] })).find((e) => e.id === COMMON)!;
    assert.deepStrictEqual(local(false).uses, [{ by: 'localNotebook', notebook: 'Draft' }], 'matched by name on upload');
    assert.deepStrictEqual(local(true).uses, [{ by: 'localNotebook', notebook: 'Draft', otherWorkspace: true }]);
    assert.deepStrictEqual(local(undefined).uses, [{ by: 'localNotebook', notebook: 'Draft', otherWorkspace: true }], 'without a preview, its header decides');
  });

  test('a default environment the workspace doesn’t list, unread notebooks, and an ID nothing names', () => {
    const entries = environmentUses(input({ environments: undefined, notebooks: undefined, localEnvironments: [], localNotebooks: [{ notebook: 'X', id: GONE }], defaultEnvironment: 'Base' }));
    assert.deepStrictEqual(
      entries.map((e) => [e.name, e.id, e.inWorkspace, e.uses.map((u) => u.by), e.notes.map((n) => n.text)]),
      [
        ['Base', undefined, true, ['workspaceDefault'], ['not in src/Environments']],
        [undefined, GONE, true, ['localNotebook'], ['not in src/Environments', 'not in the items cache, so its name is unknown']],
      ],
    );
  });

  test('Delete Environment’s refusal: the known uses, how up to date they are, and where the rest are shown (the portal)', () => {
    const entry = environmentUses(input()).find((e) => e.id === LIBS);
    assert.strictEqual(
      refusalUsesText({ entry, workspace: 'Sales', notebooksCached: true, notebooksAsOf: AT }),
      `Known uses: notebooks "Load", "Clean"; the workspace's default environment. The notebooks in Sales are as Refresh Workspace Information last cached them (${AT}). ` +
        "Notebooks in other workspaces, and other items, may use it too: the environment's Lineage and Impact analysis view in the Fabric portal lists the notebooks and other items that use it, in any workspace.",
    );
    assert.match(refusalUsesText({ workspace: 'Sales', notebooksCached: false, defaultUnknown: true }), /^No known uses\. The notebooks in Sales aren't known: Refresh Workspace Information lists them\. The default environment of Sales couldn't be read\./);
  });
});
