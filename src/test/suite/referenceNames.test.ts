import * as assert from 'assert';
import * as vscode from 'vscode';
import { FabricClient } from '../../fabric/client';
import { type CachedWorkspace, cachedWorkspace, findItemById } from '../../items/cache';
import { addOtherLakehouses, removeDefaultLakehouse } from '../../notebooks/lakehouses';
import { removeEnvironment, setEnvironment } from '../../notebooks/environment';
import {
  NEW_PROPERTIES_FILE,
  notebookFiles,
  notebookPropertiesText,
  readItemProperties,
  writeReferenceNames,
} from '../../notebooks/files';
import {
  alignHeaderNames,
  compareNames,
  diffNames,
  findByName,
  headerYamlNames,
  mergeNames,
  nameFinder,
  type NameLookup,
  nameKey,
  namesFromHeader,
  namesInYaml,
  namesToFind,
  namesToHeader,
  readYamlNames,
  referenceDifferences,
  type ReferenceName,
  type ResolvedItem,
  yamlNames,
  type YamlNames,
} from '../../notebooks/referenceNames';
import type { RemoteNotebook } from '../../notebooks/remote';
import { comparisonNote, compareWithLocal, type LocalNotebooks, SAME_IDS_NOTE, UPLOAD_CHANGES_IDS_NOTE } from '../../workspace/metadata';
import { readLakehouses } from '../../notebooks/lakehouses';
import { readEnvironment } from '../../notebooks/environment';
import { ReferenceMapper } from '../../notebooks/references';
import { checkNotebookNames } from '../../features/notebookNames';
import type { ItemsCache } from '../../items/itemsCache';
import type { NotebookSettings } from '../../notebooks/notebookSettings';
import { applyReferences, downloadNotebook } from '../../notebooks/transfer';
import { toBase64 } from '../../util/base64';
import { FABRIC_CICD_EXAMPLE_PY, FABRIC_CICD_HELLO_WORLD_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
// FABRIC_CICD_HELLO_WORLD_PY's environment is ...11, its workspace all zeros (the notebook's own).
const DEV = '00000000-0000-0000-0000-000000000010';
const TEST = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER_DEV = 'bbbbbbbb-0000-0000-0000-000000000002';
const LAKEHOUSE = '00000000-0000-0000-0000-000000000009';
const ENVIRONMENT = '00000000-0000-0000-0000-000000000011';
const SILVER = 'cccccccc-0000-0000-0000-000000000003';
const MISSING = 'dddddddd-0000-0000-0000-000000000004';
const TEST_LAKEHOUSE = 'eeeeeeee-0000-0000-0000-000000000005';

function workspace(id: string, displayName: string, items: { id: string; displayName: string; type: string }[]): CachedWorkspace {
  return cachedWorkspace({ id, displayName, type: 'Workspace' }, items.map((i) => ({ ...i, workspaceId: id })), [], '2026-12-05T00:00:00.000Z');
}

/** The items cache as `NameLookup` sees it, recording the workspace each lookup would refresh on a miss. */
function lookup(workspaces: CachedWorkspace[]): NameLookup & { refreshHints: (string | undefined)[] } {
  const refreshHints: (string | undefined)[] = [];
  return {
    refreshHints,
    async findById(id, { workspaceId, type }) {
      const found = findItemById(workspaces, id, type);
      if (!found) {
        refreshHints.push(workspaceId);
      }
      return found;
    },
    async workspaces() {
      return workspaces;
    },
  };
}

const CACHE = [
  workspace(DEV, 'Sales', [
    { id: LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse' },
    { id: ENVIRONMENT, displayName: 'Shared', type: 'Environment' },
  ]),
  // Another workspace called "Sales": both are written with the start of their IDs.
  workspace(OTHER_DEV, 'sales', [{ id: SILVER, displayName: 'Silver', type: 'Lakehouse' }]),
  workspace(TEST, 'Sales Test', [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema', type: 'Lakehouse' }]),
];

/** FABRIC_CICD_EXAMPLE_PY with other lakehouses and the environment attached. */
const ATTACHED = setEnvironment(addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [SILVER]), { id: ENVIRONMENT, workspaceId: DEV });

suite('Reference names', () => {
  test('names each attachment from the cache in any workspace, a shared workspace name with the start of its ID', async () => {
    const names = await namesFromHeader(ATTACHED, lookup(CACHE));
    assert.deepStrictEqual(names, {
      defaultLakehouse: [{ id: LAKEHOUSE, name: { name: 'WithoutSchema', workspace: 'Sales (00000000)' } }],
      otherLakehouses: [{ id: SILVER, name: { name: 'Silver', workspace: 'sales (bbbbbbbb)' } }],
      environment: [{ id: ENVIRONMENT, name: { name: 'Shared', workspace: 'Sales (00000000)' } }],
    });
    const unique = await namesFromHeader(FABRIC_CICD_EXAMPLE_PY, lookup([CACHE[0]]));
    assert.deepStrictEqual(unique.defaultLakehouse[0].name, { name: 'WithoutSchema', workspace: 'Sales' });
  });

  test('a miss refreshes the workspace the header names; all zeros stands for the notebook’s own', async () => {
    const empty = lookup([]);
    const names = await namesFromHeader(setEnvironment(FABRIC_CICD_HELLO_WORLD_PY, { id: ENVIRONMENT, workspaceId: '00000000-0000-0000-0000-000000000000' }), empty, TEST);
    assert.deepStrictEqual(names.environment, [{ id: ENVIRONMENT, name: undefined }]);
    assert.deepStrictEqual(empty.refreshHints, [TEST]);
  });

  test('an attachment the cache can’t name keeps the .yaml’s leftover name, in header order; else it is left out', () => {
    const silver = { name: 'Silver', workspace: 'Sales' };
    const gold = { name: 'Gold', workspace: 'Sales' };
    const old = { name: 'Old', workspace: 'Sales' };
    const header = [{ id: MISSING }, { id: SILVER, name: silver }, { id: 'x' }];
    assert.deepStrictEqual(mergeNames(header, [silver, gold]), { names: [gold, silver], unnamed: ['x'] });
    assert.deepStrictEqual(mergeNames(header, [old, gold, silver]), { names: [old, silver, gold], unnamed: [] });
    assert.deepStrictEqual(mergeNames([{ id: MISSING }], []), { names: [], unnamed: [MISSING] });
    assert.deepStrictEqual(mergeNames([], [old]), { names: [], unnamed: [] }, 'nothing attached: no names');
  });

  test('reads names from the .yaml, ignoring entries that aren’t { name, workspace }', () => {
    assert.deepStrictEqual(namesInYaml({ name: 'A', workspace: 'W' }), [{ name: 'A', workspace: 'W' }]);
    assert.deepStrictEqual(namesInYaml([{ name: 'A', workspace: 'W' }, { name: 'B' }, 'C', null]), [{ name: 'A', workspace: 'W' }]);
    assert.deepStrictEqual(namesInYaml(undefined), []);
  });
});

suite('Reference names in <Name>.yaml', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const files = () => notebookFiles(root, 'Load');
  const text = () => memFs.text(files().properties.path);
  const write = async (content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(files().properties, '..'));
    await vscode.workspace.fs.writeFile(files().properties, new TextEncoder().encode(content));
  };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-names-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-names-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
  });

  test('a new file has the template’s comments and the names, without a placeholder description', async () => {
    assert.deepStrictEqual(await writeReferenceNames(files(), ATTACHED, lookup(CACHE)), { unnamed: [], changed: true });
    const comments = NEW_PROPERTIES_FILE.replace(/^description: ""\n/m, '');
    assert.strictEqual(
      text(),
      `${comments}defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales (00000000)"\n` +
        'otherLakehouses:\n  - name: "Silver"\n    workspace: "sales (bbbbbbbb)"\n' +
        'environment:\n  name: "Shared"\n  workspace: "Sales (00000000)"\n',
    );
    assert.deepStrictEqual(await readItemProperties(files()), { description: '', folder: '' });
  });

  test('nothing attached and no file: none is created', async () => {
    assert.deepStrictEqual(await writeReferenceNames(files(), removeEnvironment(FABRIC_CICD_HELLO_WORLD_PY), lookup(CACHE)), { unnamed: [], changed: false });
    assert.strictEqual(text(), undefined);
  });

  test('updates an existing file in place, keeping its comments and other keys; removing an attachment removes its key', async () => {
    await write('# mine\ndescription: "Loads sales."\n# attached in the portal\nenvironment:\n  name: "Old" # was\n  workspace: "Sales"\nfolder: "Bronze"\n');
    await writeReferenceNames(files(), ATTACHED, lookup([CACHE[0], CACHE[1]]));
    assert.strictEqual(
      text(),
      '# mine\ndescription: "Loads sales."\n# attached in the portal\nenvironment:\n  name: "Shared" # was\n  workspace: "Sales (00000000)"\nfolder: "Bronze"\n' +
        'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales (00000000)"\n' +
        'otherLakehouses:\n  - name: "Silver"\n    workspace: "sales (bbbbbbbb)"\n',
    );
    assert.deepStrictEqual(await writeReferenceNames(files(), ATTACHED, lookup([CACHE[0], CACHE[1]])), { unnamed: [], changed: false });

    await writeReferenceNames(files(), removeEnvironment(removeDefaultLakehouse(ATTACHED, false)), lookup([CACHE[0], CACHE[1]]));
    assert.strictEqual(text(), '# mine\ndescription: "Loads sales."\nfolder: "Bronze"\notherLakehouses:\n  - name: "Silver"\n    workspace: "sales (bbbbbbbb)"\n');
  });

  test('an attachment not in the cache keeps its name in the file (e.g. offline), and is reported if it has none', async () => {
    await write('defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
    const result = await writeReferenceNames(files(), setEnvironment(FABRIC_CICD_EXAMPLE_PY, { id: MISSING, workspaceId: DEV }), lookup([]));
    assert.deepStrictEqual(result, { unnamed: [MISSING], changed: false });
    assert.strictEqual(text(), 'defaultLakehouse:\n  name: "WithoutSchema"\n  workspace: "Sales"\n');
  });

  test('checking names against the header: agree, disagree, or the .yaml can’t be read (reported, not passed over)', async () => {
    const cache = lookup(CACHE);
    const services = {
      cache: { ...cache, refresh: async () => undefined, refreshWorkspace: async () => undefined } as unknown as ItemsCache,
      notebookSettings: {} as NotebookSettings,
      ownWorkspaceId: () => undefined,
    };
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(files().py, '..'));
    await vscode.workspace.fs.writeFile(files().py, new TextEncoder().encode(FABRIC_CICD_EXAMPLE_PY));
    await writeReferenceNames(files(), FABRIC_CICD_EXAMPLE_PY, cache);
    assert.strictEqual(await checkNotebookNames(files(), services), undefined, 'names just written from the header');
    await write('defaultLakehouse: { name: "Silver", workspace: "sales (bbbbbbbb)" }\n');
    assert.deepStrictEqual((await checkNotebookNames(files(), services))?.differences, [
      'Default lakehouse: the header has "WithoutSchema" (Sales (00000000)), the names have "Silver" (sales (bbbbbbbb))',
    ]);
    await write('defaultLakehouse: [unclosed\n');
    const unreadable = await checkNotebookNames(files(), services);
    assert.ok(unreadable?.unreadable && /Load\.yaml.*line \d/.test(unreadable.unreadable), JSON.stringify(unreadable));
  });

  test('a file with a YAML error is never overwritten', async () => {
    await write('defaultLakehouse: [unclosed\n');
    await assert.rejects(writeReferenceNames(files(), ATTACHED, lookup(CACHE)), /line \d/);
    assert.strictEqual(text(), 'defaultLakehouse: [unclosed\n');
  });

  test('names aren’t properties: Fabric’s description and folder, as downloading would write them, keep the file’s names', async () => {
    const yaml = 'description: "Old"\nenvironment:\n  name: "Shared"\n  workspace: "Sales"\n';
    assert.strictEqual(
      notebookPropertiesText(files().properties, yaml, { description: 'New', folder: '' }),
      'description: "New"\nenvironment:\n  name: "Shared"\n  workspace: "Sales"\n',
    );
  });

  test('download writes the names of the downloaded header’s attachments', async () => {
    const encode = (s: string) => new TextEncoder().encode(s);
    const part = (path: string, s: string) => ({ path, payload: toBase64(encode(s)), payloadType: 'InlineBase64' });
    const client = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async () =>
        new Response(JSON.stringify({ definition: { parts: [part('notebook-content.py', FABRIC_CICD_EXAMPLE_PY)] } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    });
    await downloadNotebook(client, root, DEV, { id: 'n1', displayName: 'Load' }, async () => true, { names: lookup([CACHE[0]]) });
    assert.match(text() ?? '', /\ndefaultLakehouse:\n {2}name: "WithoutSchema"\n {2}workspace: "Sales"\n$/);
  });

  test('writing changed IDs on upload writes the target workspace’s names too, and the default lakehouse’s name in the header', async () => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(files().py, '..'));
    await vscode.workspace.fs.writeFile(files().py, new TextEncoder().encode(FABRIC_CICD_EXAMPLE_PY));
    const mapper = new ReferenceMapper(async (ws) => (ws === TEST ? [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema' }] : []), TEST);
    const result = await applyReferences(files(), FABRIC_CICD_EXAMPLE_PY, mapper, true, lookup(CACHE));
    assert.strictEqual(result.written, true);
    assert.match(result.py, /"default_lakehouse": "eeeeeeee-0000-0000-0000-000000000005",\n# META {7}"default_lakehouse_name": "WithoutSchema"/);
    assert.match(text() ?? '', /defaultLakehouse:\n {2}name: "WithoutSchema"\n {2}workspace: "Sales Test"\n$/);
  });
});

suite('Names saved in <Name>.yaml, applied to the header', () => {
  const ref = (name: string, workspace = 'Sales (00000000)'): ReferenceName => ({ name, workspace });
  const none = { defaultLakehouse: [], otherLakehouses: [], environment: [] };

  /** Applies a save from `before` to `after` (parsed `.yaml` contents) to `py`, finding names in CACHE. */
  async function applySave(py: string, before: unknown, after: unknown) {
    const { names, problems } = readYamlNames(after);
    assert.deepStrictEqual(problems, []);
    const diff = diffNames(yamlNames(before), names);
    if (!diff) {
      return { py, changes: [] as string[], problems: [] as string[] };
    }
    const resolved = new Map<string, ResolvedItem>();
    const lookupProblems: string[] = [];
    for (const { ref: r, type, optional } of namesToFind(diff)) {
      const found = findByName(CACHE, r, type);
      if ('item' in found) {
        resolved.set(nameKey(r, type), found.item);
      } else if (!optional) {
        lookupProblems.push(found.problem);
      }
    }
    const aligned = alignHeaderNames(await namesFromHeader(py, lookup(CACHE)), yamlNames(before));
    return { ...namesToHeader(py, diff, aligned, resolved), problems: lookupProblems };
  }

  test('only what the save changed counts: a description edit, or reordering, changes nothing', () => {
    const before = { description: 'a', otherLakehouses: [ref('A'), ref('B')], environment: ref('E') };
    assert.strictEqual(diffNames(yamlNames(before), yamlNames({ ...before, description: 'b' })), undefined);
    assert.strictEqual(diffNames(yamlNames(before), yamlNames({ ...before, otherLakehouses: [ref('b'), ref('A')] })), undefined, 'names ignore case');
    assert.deepStrictEqual(diffNames(yamlNames(before), yamlNames({ otherLakehouses: [ref('A'), ref('C')] })), {
      othersAfter: [ref('A'), ref('C')],
      otherLakehouses: { added: [ref('C')], removed: [ref('B')] },
      environment: { to: undefined },
    });
  });

  test('entries that aren’t { name, workspace } are problems, not detachments', () => {
    assert.deepStrictEqual(readYamlNames({ environment: 'Shared', otherLakehouses: [{ name: 'A' }], defaultLakehouse: null }).problems, [
      '"otherLakehouses" entry 1 should have a name and a workspace, e.g. { name: "Bronze", workspace: "Sales" }',
      '"environment" should have a name and a workspace, e.g. { name: "Bronze", workspace: "Sales" }',
    ]);
    assert.deepStrictEqual(readYamlNames({ otherLakehouses: 'A' }).problems, ['"otherLakehouses" should be a list']);
    assert.deepStrictEqual(readYamlNames(undefined), { names: none, problems: [] });
  });

  test('finds a workspace by its label, by "Name (id)", or by a name only it has; two with the name must be told apart', () => {
    assert.deepStrictEqual(findByName(CACHE, ref('withoutschema', 'Sales Test'), 'Lakehouse'), { item: { id: TEST_LAKEHOUSE, name: 'WithoutSchema', workspaceId: TEST } });
    assert.deepStrictEqual(findByName(CACHE, ref('Silver', 'SALES (bbbbbbbb)'), 'Lakehouse'), { item: { id: SILVER, name: 'Silver', workspaceId: OTHER_DEV } });
    assert.deepStrictEqual(findByName([CACHE[0]], ref('Shared', 'Sales (00000000)'), 'Environment'), { item: { id: ENVIRONMENT, name: 'Shared', workspaceId: DEV } }, 'a label copied from where the name was shared');
    const shared = findByName(CACHE, ref('Silver', 'Sales'), 'Lakehouse');
    assert.ok('problem' in shared && /2 of your workspaces are named "Sales"; write it as one of "Sales \(00000000\)", "sales \(bbbbbbbb\)"/.test(shared.problem), JSON.stringify(shared));
    assert.ok(!('refresh' in shared && shared.refresh), 'refreshing can’t help');
  });

  test('a name not found asks for its workspace, or every workspace, to be listed again', () => {
    assert.deepStrictEqual(findByName(CACHE, ref('Gold', 'Sales Test'), 'Lakehouse'), {
      problem: 'lakehouse "Gold" in workspace "Sales Test": not in that workspace (as last listed)',
      reason: 'not in that workspace (as last listed)',
      refresh: TEST,
    });
    assert.deepStrictEqual(findByName(CACHE, ref('Shared', 'Platform'), 'Environment'), {
      problem: 'environment "Shared" in workspace "Platform": none of your workspaces (as last listed) is named "Platform"',
      reason: 'none of your workspaces (as last listed) is named "Platform"',
      refresh: 'all',
    });
    assert.ok('problem' in findByName(CACHE, ref('Silver', 'sales (bbbbbbbb)'), 'Environment'), 'only items of the type');
  });

  test('setting and removing the environment', async () => {
    const set = await applySave(FABRIC_CICD_EXAMPLE_PY, {}, { environment: ref('Shared') });
    assert.deepStrictEqual(readEnvironment(set.py), { id: ENVIRONMENT, workspaceId: DEV });
    assert.deepStrictEqual(set.changes, ['set the environment to "Shared" (Sales (00000000))']);
    const removed = await applySave(set.py, { environment: ref('Shared') }, {});
    assert.strictEqual(removed.py, removeEnvironment(set.py), 'emptied as Fabric leaves it: "environment": {}');
    assert.strictEqual(readEnvironment(removed.py), undefined);
    assert.deepStrictEqual(removed.changes, ['removed the environment']);
  });

  test('a new default lakehouse detaches the old one, unless the saved file lists it among the others', async () => {
    const before = { defaultLakehouse: ref('WithoutSchema') };
    const moved = await applySave(FABRIC_CICD_EXAMPLE_PY, before, { defaultLakehouse: ref('Silver', 'sales (bbbbbbbb)') });
    assert.deepStrictEqual(readLakehouses(moved.py), { default: { id: SILVER, name: 'Silver', workspaceId: OTHER_DEV }, others: [] });
    const kept = await applySave(FABRIC_CICD_EXAMPLE_PY, before, { defaultLakehouse: ref('Silver', 'sales (bbbbbbbb)'), otherLakehouses: [ref('WithoutSchema')] });
    assert.deepStrictEqual(readLakehouses(kept.py).others, [LAKEHOUSE]);
    const removed = await applySave(FABRIC_CICD_EXAMPLE_PY, before, {});
    assert.deepStrictEqual(readLakehouses(removed.py), { default: undefined, others: [] });
    assert.deepStrictEqual(removed.changes, ['removed the default lakehouse']);
  });

  test('other lakehouses: attached and detached by name; one the cache can’t name stays; never the default', async () => {
    const py = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING, SILVER]);
    const before = { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [ref('Gone'), ref('Silver', 'sales (bbbbbbbb)')] };
    // "Gone" is MISSING's name, kept in the file while the cache can't name it.
    const detached = await applySave(py, before, { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [ref('Gone')] });
    assert.deepStrictEqual(readLakehouses(detached.py).others, [MISSING]);
    const gone = await applySave(py, before, { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [ref('Silver', 'sales (bbbbbbbb)')] });
    assert.deepStrictEqual(readLakehouses(gone.py).others, [SILVER]);
    const removeUnknown = await applySave(FABRIC_CICD_EXAMPLE_PY, { otherLakehouses: [ref('WithoutSchema')] }, {});
    assert.strictEqual(removeUnknown.py, FABRIC_CICD_EXAMPLE_PY, 'the default isn’t detached as another lakehouse');
    const added = await applySave(FABRIC_CICD_EXAMPLE_PY, {}, { otherLakehouses: [ref('WithoutSchema', 'Sales Test')] });
    assert.deepStrictEqual(readLakehouses(added.py).others, [TEST_LAKEHOUSE]);
    assert.deepStrictEqual(added.changes, ['attached "WithoutSchema" (Sales Test)']);
  });

  test('a name that can’t be found is a problem (the header is then left as it is)', async () => {
    const result = await applySave(FABRIC_CICD_EXAMPLE_PY, {}, { environment: ref('Nope', 'Sales Test') });
    assert.deepStrictEqual(result.problems, ['environment "Nope" in workspace "Sales Test": not in that workspace (as last listed)']);
  });
});

suite('Names checked against the header', () => {
  const ref = (name: string, workspace = 'Sales (00000000)'): ReferenceName => ({ name, workspace });
  const silver = ref('Silver', 'sales (bbbbbbbb)');
  const find = nameFinder(CACHE);
  const check = async (py: string, yaml: unknown) => compareNames(await namesFromHeader(py, lookup(CACHE)), yamlNames(yaml), find);

  /** Sets the header from the names, as "Use Names" does: the names as the whole state. */
  async function useNames(py: string, yaml: unknown) {
    const names = yamlNames(yaml);
    const aligned = alignHeaderNames(await namesFromHeader(py, lookup(CACHE)), names, find);
    const diff = diffNames(headerYamlNames(aligned), names);
    if (!diff) {
      return { py, changes: [] as string[] };
    }
    const resolved = new Map<string, ResolvedItem>();
    for (const { ref: r, type } of namesToFind(diff)) {
      const found = findByName(CACHE, r, type);
      if ('item' in found) {
        resolved.set(nameKey(r, type), found.item);
      }
    }
    return namesToHeader(py, diff, aligned, resolved);
  }

  test('names that say what the header has agree, whatever their order or case, a workspace by its label or its name', async () => {
    const yaml = { defaultLakehouse: ref('withoutschema'), otherLakehouses: [silver], environment: ref('Shared') };
    assert.deepStrictEqual(await check(ATTACHED, yaml), { differences: [], refresh: [] });
    const unique = compareNames(await namesFromHeader(FABRIC_CICD_EXAMPLE_PY, lookup([CACHE[0]])), yamlNames({ defaultLakehouse: ref('WithoutSchema', 'Sales (00000000)') }), nameFinder([CACHE[0]]));
    assert.deepStrictEqual(unique.differences, [], 'the label form, copied from where the name was shared, names the same item');
    assert.deepStrictEqual(await check(removeEnvironment(FABRIC_CICD_HELLO_WORLD_PY), {}), { differences: [], refresh: [] }, 'nothing attached, no names');
  });

  test('a different default lakehouse or environment says what each side has', async () => {
    const result = await check(ATTACHED, { defaultLakehouse: silver, otherLakehouses: [silver], environment: ref('Shared') });
    assert.deepStrictEqual(result.differences, ['Default lakehouse: the header has "WithoutSchema" (Sales (00000000)), the names have "Silver" (sales (bbbbbbbb))']);
    const none = await check(removeEnvironment(FABRIC_CICD_HELLO_WORLD_PY), { environment: ref('Shared') });
    assert.deepStrictEqual(none.differences, ['Environment: the header has none, the names have "Shared" (Sales (00000000))']);
    const gone = await check(ATTACHED, { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [silver] });
    assert.deepStrictEqual(gone.differences, ['Environment "Shared" (Sales (00000000)) is in the header but not in the names']);
  });

  test('other lakehouses missing from the names, or named but not attached; a name not found asks for a refresh', async () => {
    const result = await check(ATTACHED, {
      defaultLakehouse: ref('WithoutSchema'),
      environment: ref('Shared'),
      otherLakehouses: [ref('WithoutSchema', 'Sales Test'), ref('Gold', 'Sales Test')],
    });
    assert.deepStrictEqual(result.differences, [
      'Other lakehouse "Silver" (sales (bbbbbbbb)) is in the header but not in the names',
      'Other lakehouse "WithoutSchema" (Sales Test) is in the names but not in the header',
      'Other lakehouse "Gold" (Sales Test) is in the names but not in the header (not in that workspace (as last listed))',
    ]);
    assert.deepStrictEqual(result.refresh, [TEST]);
  });

  test('an attachment the cache can’t name agrees with a name the cache can’t find, or none; not with another item’s name', async () => {
    const py = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING]);
    const base = { defaultLakehouse: ref('WithoutSchema') };
    assert.deepStrictEqual((await check(py, { ...base, otherLakehouses: [ref('Gone')] })).differences, [], 'the name kept for it');
    assert.deepStrictEqual((await check(py, base)).differences, [], 'left out, as writing the names leaves it');
    assert.deepStrictEqual((await check(py, { ...base, otherLakehouses: [ref('WithoutSchema', 'Sales Test')] })).differences, [
      'Other lakehouse "WithoutSchema" (Sales Test) is in the names but not in the header',
    ]);
  });

  test('writing the names keeps a name only for an attachment it could be: never one that is another item', () => {
    const header = [{ id: MISSING }];
    const other = ref('WithoutSchema', 'Sales Test');
    assert.deepStrictEqual(mergeNames(header, [other]), { names: [other], unnamed: [] }, 'without finding names, any leftover is kept');
    assert.deepStrictEqual(mergeNames(header, [other], (r) => find(r, 'Lakehouse')), { names: [], unnamed: [MISSING] });
    assert.deepStrictEqual(mergeNames(header, [ref('Gone')], (r) => find(r, 'Lakehouse')), { names: [ref('Gone')], unnamed: [] });
  });

  test('"Use Names" makes the header what the names say: replaced, attached and detached', async () => {
    const result = await useNames(ATTACHED, { defaultLakehouse: ref('WithoutSchema', 'Sales Test'), otherLakehouses: [silver] });
    assert.deepStrictEqual(readLakehouses(result.py), { default: { id: TEST_LAKEHOUSE, name: 'WithoutSchema', workspaceId: TEST }, others: [SILVER] });
    assert.strictEqual(readEnvironment(result.py), undefined);
    assert.deepStrictEqual(result.changes, ['set the default lakehouse to "WithoutSchema" (Sales Test)', 'removed the environment']);
    const same = await useNames(ATTACHED, { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [silver], environment: ref('Shared') });
    assert.strictEqual(same.py, ATTACHED, 'names that agree change nothing');
    const kept = await useNames(addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING]), { defaultLakehouse: ref('WithoutSchema'), otherLakehouses: [ref('Gone')] });
    assert.deepStrictEqual(readLakehouses(kept.py).others, [MISSING], 'an attachment the cache can’t name stays');
  });
});

suite('ReferenceMapper with names', () => {
  const targetOnly = async (ws: string) => (ws === TEST ? [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema' }, { id: 'test-silver', displayName: 'Silver' }] : []);

  test('other lakehouses in any workspace are named by the cache, so matched by name in the target', async () => {
    const py = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [SILVER]);
    const without = await new ReferenceMapper(targetOnly, TEST).retarget(py);
    assert.deepStrictEqual(readLakehouses(without.py).others, [SILVER], 'without names, Silver isn’t in the default’s workspace listing');
    const withCache = await new ReferenceMapper(targetOnly, TEST, undefined, { lookup: lookup(CACHE) }).retarget(py);
    assert.deepStrictEqual(readLakehouses(withCache.py).others, ['test-silver']);
  });

  test('an ID the cache can’t name is matched by the .yaml’s name for it; the cache’s name comes first', async () => {
    const py = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING]);
    const yaml = { defaultLakehouse: [{ name: 'Elsewhere', workspace: 'X' }], otherLakehouses: [{ name: 'silver', workspace: 'Gone' }], environment: [] };
    const result = await new ReferenceMapper(targetOnly, TEST, undefined, { lookup: lookup(CACHE) }).preview(py, yaml);
    assert.deepStrictEqual(result.kept, []);
    assert.deepStrictEqual(readLakehouses(result.py), { default: { id: TEST_LAKEHOUSE, name: 'WithoutSchema', workspaceId: TEST }, others: ['test-silver'] });
  });

  test('an all-zeros environment is named by the cache and matched in the target', async () => {
    const py = setEnvironment(FABRIC_CICD_HELLO_WORLD_PY, { id: ENVIRONMENT, workspaceId: '00000000-0000-0000-0000-000000000000' });
    const list = async (ws: string, type: string) => (ws === TEST && type === 'Environment' ? [{ id: 'test-env', displayName: 'Shared' }] : []);
    const result = await new ReferenceMapper(list, TEST, undefined, { lookup: lookup(CACHE) }).retarget(py);
    assert.deepStrictEqual(readEnvironment(result.py), { id: 'test-env', workspaceId: TEST });
  });
});

suite('Comparing by what an upload would send', () => {
  // The target workspace TEST has its own "WithoutSchema" (TEST_LAKEHOUSE).
  const list = async (ws: string) => (ws === TEST ? [{ id: TEST_LAKEHOUSE, displayName: 'WithoutSchema' }] : []);
  const mapper = () => new ReferenceMapper(list, TEST, undefined, { lookup: lookup(CACHE) });
  const fabricCopy = (text: string): RemoteNotebook => ({
    notebook: { id: 'n1', displayName: 'Example', type: 'Notebook', workspaceId: TEST },
    gitPath: 'notebook-content.py',
    gitText: text,
  });
  const local = (text: string, names?: YamlNames): LocalNotebooks => ({
    names: ['Example'],
    readContent: async () => ({ file: 'Example.py', text }),
    ...(names ? { readNames: async () => names } : {}),
  });
  const NO_NAMES: YamlNames = { defaultLakehouse: [], otherLakehouses: [], environment: [] };

  test('IDs that differ only as upload changes them: Same, with a note and the IDs it changes', async () => {
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    assert.notStrictEqual(uploaded, FABRIC_CICD_EXAMPLE_PY);
    assert.strictEqual((await compareWithLocal(fabricCopy(uploaded), local(FABRIC_CICD_EXAMPLE_PY))).status, 'Different', 'as text');
    const compared = await compareWithLocal(fabricCopy(uploaded), local(FABRIC_CICD_EXAMPLE_PY), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Same');
    assert.deepStrictEqual(compared.idsMatched, [`Lakehouse "WithoutSchema": ${LAKEHOUSE} → ${TEST_LAKEHOUSE}`]);
    assert.strictEqual(comparisonNote(compared), SAME_IDS_NOTE);
    // CRLF in the local file doesn't count either.
    const crlf = await compareWithLocal(fabricCopy(uploaded), local(FABRIC_CICD_EXAMPLE_PY.replace(/\n/g, '\r\n')), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(crlf.status, 'Same');
  });

  test('with "keep" (no mapper), IDs that differ are Different, named by workspace', async () => {
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    const compared = await compareWithLocal(fabricCopy(uploaded), local(FABRIC_CICD_EXAMPLE_PY), { lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Different');
    assert.deepStrictEqual(compared.references, ['Default lakehouse: Fabric\'s "WithoutSchema" (Sales Test), yours "WithoutSchema" (Sales (00000000))']);
    assert.strictEqual(comparisonNote(compared), compared.references![0]);
  });

  test('Different: the attachments upload would send that Fabric’s copy hasn’t, and the other way, by name', async () => {
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    // Fabric's copy has an environment; the local one an other lakehouse the cache can't name, which its .yaml names.
    const fabric = setEnvironment(uploaded, { id: ENVIRONMENT, workspaceId: DEV });
    const ours = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING]);
    const names = { ...NO_NAMES, otherLakehouses: [{ name: 'Gold', workspace: 'Gone' }] };
    const compared = await compareWithLocal(fabricCopy(fabric), local(ours, names), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Different');
    assert.deepStrictEqual(compared.references, [
      'Other lakehouse "Gold" (Gone): only in yours',
      'Environment: Fabric\'s "Shared" (Sales (00000000)), yours none',
    ]);
  });

  test('Different code with the same attachments: no reference note', async () => {
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    const edited = FABRIC_CICD_EXAMPLE_PY.replace('# CELL ********************', '# CELL ********************\n\nx = 1\n');
    const compared = await compareWithLocal(fabricCopy(uploaded), local(edited), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Different');
    assert.strictEqual(compared.references, undefined);
    assert.strictEqual(comparisonNote(compared), undefined);
  });

  test('a <Name>.yaml that can’t be read: the IDs are named by the cache only', async () => {
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    const broken: LocalNotebooks = { ...local(FABRIC_CICD_EXAMPLE_PY), readNames: async () => Promise.reject(new Error('YAML error')) };
    const compared = await compareWithLocal(fabricCopy(uploaded), broken, { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Same');
  });

  test('the same as Fabric’s file, but upload would change its IDs: Same, with a note and the IDs; none with "keep"', async () => {
    const compared = await compareWithLocal(fabricCopy(FABRIC_CICD_EXAMPLE_PY), local(FABRIC_CICD_EXAMPLE_PY), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST });
    assert.strictEqual(compared.status, 'Same');
    assert.deepStrictEqual(compared.idsToChange, [`Lakehouse "WithoutSchema": ${LAKEHOUSE} → ${TEST_LAKEHOUSE}`]);
    assert.strictEqual(comparisonNote(compared), UPLOAD_CHANGES_IDS_NOTE);
    const kept = await compareWithLocal(fabricCopy(FABRIC_CICD_EXAMPLE_PY), local(FABRIC_CICD_EXAMPLE_PY), { lookup: lookup(CACHE), workspaceId: TEST });
    assert.deepStrictEqual(kept, { status: 'Same' });
    // Already pointing at the workspace's items: nothing to change.
    const uploaded = (await mapper().retarget(FABRIC_CICD_EXAMPLE_PY)).py;
    assert.deepStrictEqual(await compareWithLocal(fabricCopy(uploaded), local(uploaded), { mapper: mapper(), lookup: lookup(CACHE), workspaceId: TEST }), { status: 'Same' });
  });

  test('referenceDifferences: none for the same attachments, in any order', async () => {
    const a = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [SILVER, MISSING]);
    const b = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [MISSING, SILVER]);
    assert.deepStrictEqual(await referenceDifferences(a, b, lookup(CACHE), DEV), []);
    assert.deepStrictEqual(await referenceDifferences(a, FABRIC_CICD_EXAMPLE_PY, lookup(CACHE), DEV), [
      'Other lakehouse "Silver" (sales (bbbbbbbb)): only in yours',
      `Other lakehouse ID ${MISSING}, which the items cache can't name: only in yours`,
    ]);
  });
});
