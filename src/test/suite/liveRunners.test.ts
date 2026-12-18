// The live runners' shared parts (src/test/live/), with a fake Fabric: the configuration, the
// safety check that refuses a workspace not clearly for the tests, deleting what they made,
// matching destructive prompts, and the REST client's retries. Every refusal is exercised here,
// which the real workspaces (set up correctly) never do.
import * as assert from 'assert';
import { LiveConfigError, readLiveConfig, readPortalConfig } from '../live/config';
import { FabricApiError, type Folder, type Item, LiveFabric, type LiveSignIn, type Workspace } from '../live/fabricRest';
import { confirm, listedNames, type Prompt, Prompts } from '../live/prompts';
import { deleteConfirmationDetail, stagingSets } from '../../dataflows/staging';
import { extensionEntry, type GitHubRelease, pickRelease, ReleaseError, vsixAsset } from '../live/release';
import { checkWorkspaces, deleteLeftovers, deleteMade, MARKER, PREFIX, SAME_NAME, SAME_NAME_RENAMED, SameNamePairError, sameNamePair, UnsafeWorkspaceError } from '../live/safety';

const CAPACITY = 'cccccccc-0000-0000-0000-000000000001';
const ENV = { FABRIC_LIVE_DEV: 'Sales [Dev]', FABRIC_LIVE_TEST: 'Sales [Test]', FABRIC_LIVE_PROD: 'Sales [Prod]' };
const config = readLiveConfig(ENV);

/** Fabric as the safety check and deleting see it: workspaces, capacities, items and folders, and what was deleted. */
class FakeLive {
  workspaceList: Workspace[] = [
    { id: 'w-dev', displayName: 'Sales [Dev]', description: `Dev. ${MARKER}`, capacityId: CAPACITY },
    { id: 'w-test', displayName: 'Sales [Test]', description: MARKER, capacityId: CAPACITY },
    { id: 'w-prod', displayName: 'Sales [Prod]', description: MARKER, capacityId: CAPACITY },
  ];
  capacityState = 'Active';
  itemsOf = new Map<string, Item[]>();
  foldersOf = new Map<string, Folder[]>();
  readonly deleted: string[] = [];
  failDelete = new Set<string>();

  readonly created: string[] = [];
  readonly renamed: string[] = [];
  createFails?: Error;
  async workspaces(): Promise<Workspace[]> {
    return this.workspaceList.map(({ id, displayName, type }) => ({ id, displayName, type: type ?? 'Workspace' }));
  }
  async createWorkspace(displayName: string, description: string, capacityId: string): Promise<Workspace> {
    if (this.createFails) {
      throw this.createFails;
    }
    const made = { id: `w-new${this.created.length}`, displayName, description, capacityId };
    this.workspaceList.push(made);
    this.created.push(`${displayName}: ${description}`);
    return made;
  }
  async renameWorkspace(id: string, displayName: string): Promise<void> {
    this.workspaceList.find((w) => w.id === id)!.displayName = displayName;
    this.renamed.push(`${id} ${displayName}`);
  }
  async workspace(id: string): Promise<Workspace> {
    return this.workspaceList.find((w) => w.id === id)!;
  }
  async capacities() {
    return [{ id: CAPACITY, displayName: 'Trial', state: this.capacityState }];
  }
  async items(workspaceId: string): Promise<Item[]> {
    return this.itemsOf.get(workspaceId) ?? [];
  }
  async folders(workspaceId: string): Promise<Folder[]> {
    return this.foldersOf.get(workspaceId) ?? [];
  }
  async deleteItem(_workspaceId: string, id: string): Promise<void> {
    if (this.failDelete.has(id)) {
      throw new Error('refused');
    }
    this.deleted.push(id);
  }
  async deleteFolder(_workspaceId: string, id: string): Promise<void> {
    this.deleted.push(id);
  }
  get client(): LiveFabric {
    return this as unknown as LiveFabric;
  }
}

const item = (id: string, type: string, displayName = `${PREFIX}${id}`): Item => ({ id, type, displayName });

suite('Live runners: configuration', () => {
  test('the three names, trimmed; Publish and the same-name tests on unless set to 0', () => {
    assert.deepStrictEqual(readLiveConfig({ ...ENV, FABRIC_LIVE_DEV: '  Sales [Dev] ' }), { dev: 'Sales [Dev]', test: 'Sales [Test]', prod: 'Sales [Prod]', publish: true, sameName: true });
    for (const [value, on] of [['1', true], [' ', true], ['0', false], [' 0 ', false]] as const) {
      assert.strictEqual(readLiveConfig({ ...ENV, FABRIC_LIVE_PUBLISH: value }).publish, on, `publish ${value}`);
      assert.strictEqual(readLiveConfig({ ...ENV, FABRIC_LIVE_SAME_NAME: value }).sameName, on, `same name ${value}`);
    }
  });

  test('a switch set to anything but 0, 1 or blank stops it, so "false" can’t mean on', () => {
    for (const name of ['FABRIC_LIVE_PUBLISH', 'FABRIC_LIVE_SAME_NAME']) {
      for (const value of ['yes', 'false', 'off', '00']) {
        assert.throws(() => readLiveConfig({ ...ENV, [name]: value }), (err: Error) => err instanceof LiveConfigError && err.message === `${name} must be 0 (off) or 1 (on, the default), not "${value}".`);
      }
    }
  });

  test('a missing or blank name stops it, saying what to set', () => {
    assert.throws(
      () => readLiveConfig({ FABRIC_LIVE_DEV: 'Sales [Dev]', FABRIC_LIVE_TEST: ' ' }),
      (err: Error) => err instanceof LiveConfigError && /FABRIC_LIVE_TEST: name of the Test workspace/.test(err.message) && /FABRIC_LIVE_PROD/.test(err.message) && !/FABRIC_LIVE_DEV/.test(err.message),
    );
  });

  test('two names the same (ignoring case) stop it', () => {
    assert.throws(() => readLiveConfig({ ...ENV, FABRIC_LIVE_PROD: 'sales [dev]' }), /must name three different workspaces/);
  });

  test('the portal runner: user and password both or neither; its state outside the repo by default', () => {
    assert.throws(() => readPortalConfig('/home/me', { FABRIC_LIVE_PORTAL_USER: 'a@b.c' }), /Set both FABRIC_LIVE_PORTAL_USER and FABRIC_LIVE_PORTAL_PASSWORD, or neither/);
    assert.deepStrictEqual(readPortalConfig('/home/me', {}), { stateFile: '/home/me/.cache/fabric-supersat/portal-state.json', headed: false, only: [] });
    assert.deepStrictEqual(readPortalConfig('/home/me', { FABRIC_LIVE_PORTAL_ONLY: 'A, B,', FABRIC_LIVE_PORTAL_HEADED: '1' }).only, ['A', 'B']);
  });

  test('FABRIC_LIVE_RELEASE: a beta’s or final release’s tag, beta or latest; unset, the local build', () => {
    assert.strictEqual(readLiveConfig(ENV).release, undefined);
    assert.strictEqual(readLiveConfig({ ...ENV, FABRIC_LIVE_RELEASE: ' ' }).release, undefined);
    for (const release of ['v0.1.0-beta.1', 'v0.1.0', 'v10.20.30-beta.12', 'beta', 'latest']) {
      assert.strictEqual(readLiveConfig({ ...ENV, FABRIC_LIVE_RELEASE: ` ${release} ` }).release, release);
    }
    for (const release of ['0.1.0', 'v0.1', 'v0.1.0-beta.01', 'v0.1.0-beta.0', 'v0.1.0-rc.1', 'Latest', 'v01.1.0']) {
      assert.throws(() => readLiveConfig({ ...ENV, FABRIC_LIVE_RELEASE: release }), (err: Error) => err instanceof LiveConfigError && /FABRIC_LIVE_RELEASE must be/.test(err.message), release);
    }
  });
});

suite('Live runners: the release to test', () => {
  const release = (tag: string, prerelease = tag.includes('-beta.'), draft = false, assets = [`vscode-fabric-supersat-${tag.slice(1)}.vsix`]): GitHubRelease => ({
    tag_name: tag,
    prerelease,
    draft,
    assets: assets.map((name) => ({ name, browser_download_url: `https://example.test/${name}` })),
  });
  // Not in version order, as GitHub may list them; a draft and someone's own tag too.
  const releases = [
    release('v0.1.2'),
    release('v0.1.10-beta.1'),
    release('v0.1.3-beta.2'),
    release('v0.1.10-beta.2', true, true),
    release('v0.1.9'),
    release('v0.1.3-beta.10'),
    release('v0.1.3'),
    release('nightly', true),
  ];

  test('beta and latest: the newest beta and final release by version, not by order; drafts never', () => {
    assert.strictEqual(pickRelease('beta', releases).tag_name, 'v0.1.10-beta.1');
    assert.strictEqual(pickRelease('latest', releases).tag_name, 'v0.1.9');
    assert.strictEqual(pickRelease('beta', [release('v0.1.3-beta.2'), release('v0.1.3-beta.10')]).tag_name, 'v0.1.3-beta.10');
    assert.throws(() => pickRelease('latest', [release('v0.1.0-beta.1')]), (err: Error) => err instanceof ReleaseError && /No final release/.test(err.message));
    assert.throws(() => pickRelease('beta', [release('v0.1.0')]), /No beta/);
  });

  test('a tag: that release, if it is a pre-release exactly when it is a beta', () => {
    assert.strictEqual(pickRelease('v0.1.3-beta.2', releases).tag_name, 'v0.1.3-beta.2');
    assert.strictEqual(pickRelease('v0.1.2', releases).tag_name, 'v0.1.2');
    assert.throws(() => pickRelease('v0.1.4', releases), /No release v0.1.4/);
    assert.throws(() => pickRelease('v0.1.10-beta.2', releases), /No release v0.1.10-beta.2/);
    assert.throws(() => pickRelease('v0.1.0', [release('v0.1.0', true)]), /is a pre-release/);
    assert.throws(() => pickRelease('v0.1.0-beta.1', [release('v0.1.0-beta.1', false)]), /is not a pre-release/);
  });

  test('its one .vsix', () => {
    assert.deepStrictEqual(vsixAsset(release('v0.1.0', false, false, ['notes.txt', 'x-0.1.0.vsix'])), { name: 'x-0.1.0.vsix', url: 'https://example.test/x-0.1.0.vsix' });
    assert.throws(() => vsixAsset(release('v0.1.0', false, false, [])), /has 0 .vsix files/);
    assert.throws(() => vsixAsset(release('v0.1.0', false, false, ['a.vsix', 'b.vsix'])), /has 2 .vsix files/);
  });

  test('unpacking: only what is under extension/, and never a path that could leave the folder', () => {
    assert.strictEqual(extensionEntry('extension/package.json'), 'package.json');
    assert.strictEqual(extensionEntry('extension/dist/web/extension.js'), 'dist/web/extension.js');
    for (const outside of ['extension.vsixmanifest', '[Content_Types].xml', 'extension/', 'extension/dist/']) {
      assert.strictEqual(extensionEntry(outside), undefined, outside);
    }
    for (const unsafe of ['extension/../x', 'extension/dist/../../x', 'extension//x', 'extension/./x', 'extension/a\\..\\x', 'extension/C:/x']) {
      assert.throws(() => extensionEntry(unsafe), (err: Error) => err instanceof ReleaseError && /Unsafe path/.test(err.message), unsafe);
    }
  });
});

suite('Live runners: the safety check and deleting what the tests made', () => {
  let fabric: FakeLive;
  setup(() => {
    fabric = new FakeLive();
  });
  const refusal = async () => {
    try {
      await checkWorkspaces(fabric.client, config);
    } catch (err) {
      assert.ok(err instanceof UnsafeWorkspaceError, String(err));
      return err.message;
    }
    assert.fail('the check let the workspaces through');
  };

  test('three marked, empty workspaces on an active capacity pass; items and folders with the prefix are fine', async () => {
    fabric.itemsOf.set('w-dev', [item('n1', 'Notebook')]);
    fabric.foldersOf.set('w-dev', [{ id: 'f1', displayName: `${PREFIX}Folder` }]);
    const found = await checkWorkspaces(fabric.client, config);
    assert.deepStrictEqual([found.dev.id, found.test.id, found.prod.id], ['w-dev', 'w-test', 'w-prod']);
  });

  test('refuses a name no workspace has, or two have', async () => {
    fabric.workspaceList = fabric.workspaceList.filter((w) => w.id !== 'w-test');
    fabric.workspaceList.push({ id: 'w-dev2', displayName: 'Sales [Dev]', description: MARKER, capacityId: CAPACITY });
    const message = await refusal();
    assert.match(message, /"Sales \[Dev\]": 2 workspaces have this name\./);
    assert.match(message, /"Sales \[Test\]": no workspace you can access has this name\./);
  });

  test('refuses a workspace without the marker, without a capacity, or on a capacity that isn’t active', async () => {
    fabric.workspaceList[0].description = 'Dev';
    delete fabric.workspaceList[1].capacityId;
    fabric.workspaceList[2].capacityId = 'not-visible';
    let message = await refusal();
    assert.match(message, /"Sales \[Dev\]": its description doesn't contain "fabric-supersat-live-tests"/);
    assert.match(message, /"Sales \[Test\]": it has no capacity\./);
    assert.match(message, /"Sales \[Prod\]": its capacity is not one you can see, not Active\./);
    fabric = new FakeLive();
    fabric.capacityState = 'Paused';
    message = await refusal();
    assert.match(message, /its capacity is Paused, not Active\./);
  });

  test('refuses a workspace holding items or folders the tests didn’t make', async () => {
    fabric.itemsOf.set('w-test', [item('n1', 'Notebook', 'Sales Load'), item('n2', 'Notebook')]);
    fabric.foldersOf.set('w-prod', [{ id: 'f1', displayName: 'Bronze' }]);
    const message = await refusal();
    assert.match(message, /"Sales \[Test\]": it has items the tests didn't make \(names not starting with LiveTest_\): Notebook "Sales Load"\./);
    assert.match(message, /"Sales \[Prod\]": .*folder "Bronze"\./);
  });

  test('refuses three names that are not three different workspaces', async () => {
    // As two of the names might, were the names matched loosely.
    fabric.workspace = async (id) => fabric.workspaceList.find((w) => w.id === (id === 'w-prod' ? 'w-test' : id))!;
    assert.match(await refusal(), /The three names must be three different workspaces\./);
  });

  test('deletes notebooks, then environments, then the rest; leaves SQL endpoints and items without the prefix; folders deepest first', async () => {
    fabric.itemsOf.set('w-dev', [
      item('lh', 'Lakehouse'),
      item('ep', 'SQLEndpoint'),
      item('env', 'Environment'),
      item('nb', 'Notebook'),
      item('theirs', 'Notebook', 'Sales Load'),
    ]);
    fabric.foldersOf.set('w-dev', [
      { id: 'top', displayName: `${PREFIX}Top` },
      { id: 'deep', displayName: `${PREFIX}Deep`, parentFolderId: 'mid' },
      { id: 'mid', displayName: `${PREFIX}Mid`, parentFolderId: 'top' },
      { id: 'other', displayName: 'Bronze' },
    ]);
    const result = await deleteMade(fabric.client, 'w-dev');
    assert.deepStrictEqual(fabric.deleted, ['nb', 'env', 'lh', 'deep', 'mid', 'top']);
    assert.deepStrictEqual(result.failed, []);
  });

  test('Fabric’s dataflow staging items pass the check, and are deleted after the dataflows', async () => {
    fabric.itemsOf.set('w-dev', [
      item('slh', 'Lakehouse', 'StagingLakehouseForDataflows_20261217051408'),
      item('sep', 'SQLEndpoint', 'StagingLakehouseForDataflows_20261217051408'),
      item('swh', 'Warehouse', 'StagingWarehouseForDataflows_20261217051408'),
      item('df', 'Dataflow'),
    ]);
    await checkWorkspaces(fabric.client, config);
    await deleteMade(fabric.client, 'w-dev');
    assert.deepStrictEqual(fabric.deleted, ['df', 'slh', 'swh']);
    fabric.itemsOf.set('w-test', [item('x', 'Lakehouse', 'StagingLakehouseForDataflows_x')]);
    assert.match(await refusal(), /Lakehouse "StagingLakehouseForDataflows_x"/);
  });

  test('a delete that fails doesn’t stop the rest; leftovers that can’t be deleted stop the run', async () => {
    fabric.itemsOf.set('w-test', [item('nb', 'Notebook'), item('env', 'Environment')]);
    fabric.failDelete.add('nb');
    const result = await deleteMade(fabric.client, 'w-test');
    assert.deepStrictEqual([fabric.deleted, result.failed], [['env'], [`Notebook "${PREFIX}nb": refused`]]);
    const workspaces = await checkWorkspaces(fabric.client, config);
    const lines: string[] = [];
    await assert.rejects(deleteLeftovers(fabric.client, workspaces, (l) => lines.push(l)), /Couldn't delete what an earlier run left:\n {2}"Sales \[Test\]": Notebook "LiveTest_nb": refused/);
  });
});

suite('Live runners: destructive prompts', () => {
  const prompt = (text: string, detail?: string): Prompt => ({ kind: 'message', text, detail, buttons: ['Delete'] });

  test('listedNames: names quoted in the text and in the detail’s lists; a folder named with them isn’t one', () => {
    assert.deepStrictEqual(
      listedNames(prompt('Delete notebook "LiveTest_A"?', 'Notebooks to delete: "LiveTest_B" in "LiveTest_Folder", "LiveTest_C" to "/"\n\n"LiveTest_D", "LiveTest_E"\n\nThis can’t be undone.')),
      ['LiveTest_A', 'LiveTest_B', 'LiveTest_C', 'LiveTest_D', 'LiveTest_E'],
    );
  });

  test('listedNames: a list cut short ("and 3 more") is refused, since what it hides can’t be checked', () => {
    assert.throws(() => listedNames(prompt('Delete 5 notebooks?', 'Notebooks: "LiveTest_A", "LiveTest_B" and 3 more')), /lists more items than it shows/);
  });

  test('a confirm rule refuses a prompt listing anything without the prefix, and answers one listing only the tests’', async () => {
    const prompts = new Prompts();
    const foreign = prompt('Delete notebook "Sales Load"?');
    const answered = await prompts.during([confirm('Delete notebook "Sales Load"?', 'Delete')], async () => assert.throws(() => prompts.respond(foreign), /refused to confirm .* "Sales Load", not made by the tests/));
    assert.deepStrictEqual(answered.problems, []);
    const ours = prompt('Delete notebook "LiveTest_A"?');
    await prompts.during([confirm('Delete notebook "LiveTest_A"?', 'Delete')], async () => assert.strictEqual(prompts.respond(ours)?.answer, 'Delete'));
  });

  test('a confirm rule accepts the staging items Fabric made for the tests’ dataflows, as Delete Old Dataflow Staging Items lists them, and still refuses others', async () => {
    const lakehouse = { id: 'l1', displayName: 'StagingLakehouseForDataflows_20261217204133', type: 'Lakehouse' };
    const warehouse = { id: 'w1', displayName: 'StagingWarehouseForDataflows_20261217204133', type: 'Warehouse' };
    const [set] = stagingSets([lakehouse, warehouse]);
    const prompts = new Prompts();
    const ours = prompt('Delete 1 old staging set in Sales [Test]?', deleteConfirmationDetail([{ set }], []));
    assert.deepStrictEqual(listedNames(ours), [lakehouse.displayName, warehouse.displayName]);
    await prompts.during([confirm(ours.text, 'Delete')], async () => assert.strictEqual(prompts.respond(ours)?.answer, 'Delete'));
    const foreign = prompt(ours.text, `${ours.detail}\n\n"Sales Warehouse"`);
    await prompts.during([confirm(ours.text, 'Delete')], async () => assert.throws(() => prompts.respond(foreign), /refused to confirm .* "Sales Warehouse", not made by the tests/));
  });

  test('a confirm rule refuses a prompt that lists no names, since there is nothing to check', async () => {
    const prompts = new Prompts();
    const unnamed = prompt('Delete all 3 notebooks in LiveTest_W?', 'This can’t be undone.');
    const answered = await prompts.during([confirm('Delete all 3 notebooks in LiveTest_W?', 'Delete')], async () =>
      assert.throws(() => prompts.respond(unnamed), /refused to confirm .*: it lists no names to check/),
    );
    assert.deepStrictEqual(answered.problems, []);
  });

  test('a confirm rule matches its prompt’s text exactly (or a whole line of it), not a part', async () => {
    const prompts = new Prompts();
    const answered = await prompts.during([confirm('Delete notebook "LiveTest_A"?', 'Delete', { optional: true })], async () =>
      prompts.respond(prompt('Delete notebook "LiveTest_A"? And "Sales Load"')),
    );
    assert.strictEqual(answered.result, undefined, 'not answered');
    assert.match(answered.problems.join('\n'), /no rule answered/);
  });
});

suite('Live runners: the REST client', () => {
  const realFetch = globalThis.fetch;
  let requests: string[];
  let responses: ((url: string, init?: RequestInit) => Response | Promise<Response>)[];
  const signIn: LiveSignIn = { token: async () => ({ value: 't', expiresAt: Date.now() + 3600_000 }), account: async () => 'a', tenant: async () => 't' };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

  setup(() => {
    requests = [];
    responses = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? 'GET'} ${url.replace('https://api.fabric.microsoft.com/v1', '')}`);
      const next = responses.shift();
      assert.ok(next, `an unexpected request: ${url}`);
      return next(url, init);
    }) as typeof fetch;
  });
  teardown(() => {
    globalThis.fetch = realFetch;
  });

  test('a create that gets a 5xx isn’t sent again: it’s looked up by name, and found, returned', async () => {
    responses.push(
      () => json(503, { errorCode: 'ServiceUnavailable' }),
      () => json(200, { value: [{ id: 'n1', displayName: 'LiveTest_A', type: 'Notebook' }] }),
    );
    const made = await new LiveFabric(signIn).createNotebook('w', 'LiveTest_A', { 'notebook-content.py': '' });
    assert.strictEqual(made.id, 'n1');
    assert.deepStrictEqual(requests, ['POST /workspaces/w/notebooks', 'GET /workspaces/w/items?type=Notebook']);
  });

  test('a create that couldn’t reach Fabric, and isn’t found after, fails with the fault, sent once', async () => {
    responses.push(
      () => Promise.reject(new TypeError('fetch failed')),
      () => json(200, { value: [] }),
    );
    const fabric = new LiveFabric(signIn, { lookupTimeoutMs: 0 });
    await assert.rejects(fabric.createLakehouse('w', 'LiveTest_L'), (err: Error) => err instanceof FabricApiError && err.status === 0 && /fetch failed/.test(err.message));
    assert.deepStrictEqual(requests, ['POST /workspaces/w/lakehouses', 'GET /workspaces/w/items?type=Lakehouse']);
  });

  test('checking an operation that gets a 4xx fails at once', async () => {
    responses.push(
      () => json(202, {}, { Location: 'https://api.fabric.microsoft.com/v1/operations/op1' }),
      () => json(404, { errorCode: 'OperationNotFound' }),
    );
    await assert.rejects(new LiveFabric(signIn).notebookDefinition('w', 'n1'), (err: Error) => err instanceof FabricApiError && err.status === 404 && /checking its operation: 404/.test(err.message));
    assert.deepStrictEqual(requests, ['POST /workspaces/w/notebooks/n1/getDefinition?format=fabricGitSource', 'GET /operations/op1']);
  });

  test('an operation that ends is followed to its result', async () => {
    responses.push(
      () => json(202, {}, { Location: 'https://api.fabric.microsoft.com/v1/operations/op1' }),
      () => json(200, { status: 'Succeeded' }),
      () => json(200, { definition: { parts: [{ path: 'notebook-content.py', payload: btoa('# Fabric notebook source\n') }] } }),
    );
    assert.deepStrictEqual(await new LiveFabric(signIn).notebookDefinition('w', 'n1'), { 'notebook-content.py': '# Fabric notebook source\n' });
  });

  test('a SQL analytics endpoint: from the lakehouse’s properties, or, when they have none, the endpoint item of its name', async () => {
    responses.push(() => json(200, { displayName: 'LiveTest_L', properties: { sqlEndpointProperties: { id: 'e1', provisioningStatus: 'Success' } } }));
    assert.strictEqual(await new LiveFabric(signIn).sqlEndpoint('w', 'l1'), 'e1');
    responses.push(
      () => json(200, { displayName: 'LiveTest_L', properties: { sqlEndpointProperties: null } }),
      () => json(200, { value: [{ id: 'e2', displayName: 'LiveTest_L', type: 'SQLEndpoint' }] }),
    );
    assert.strictEqual(await new LiveFabric(signIn).sqlEndpoint('w', 'l1'), 'e2');
    assert.deepStrictEqual(requests.slice(1), ['GET /workspaces/w/lakehouses/l1', 'GET /workspaces/w/items?type=SQLEndpoint']);
  });
});

suite('Live runners: the pair of workspaces named "My workspace"', () => {
  let fabric: FakeLive;
  const dev = { id: 'w-dev', displayName: 'Sales [Dev]', capacityId: CAPACITY };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  setup(() => {
    fabric = new FakeLive();
    fabric.workspaceList.push({ id: 'w-me', displayName: SAME_NAME, type: 'Personal', description: '', capacityId: CAPACITY });
    // The personal one may hold anything: the tests only make and delete prefixed items there.
    fabric.itemsOf.set('w-me', [item('r1', 'Report', 'Governance report')]);
    lines.length = 0;
  });
  const refusal = async () => {
    try {
      await sameNamePair(fabric.client, dev, log);
    } catch (err) {
      assert.ok(err instanceof SameNamePairError, String(err));
      return err.message;
    }
    assert.fail('the pair was let through');
  };

  test('creates the shared one, marked, on the Dev capacity, when there is none; then uses it', async () => {
    const pair = await sameNamePair(fabric.client, dev, log);
    assert.strictEqual(pair.personal.id, 'w-me');
    assert.deepStrictEqual(fabric.created, [`${SAME_NAME}: A shared workspace with a personal workspace's name, for the live tests. ${MARKER}`]);
    assert.strictEqual(pair.shared.capacityId, CAPACITY);
    assert.match(lines[0], /^Created a shared workspace named "My workspace"/);
    const again = await sameNamePair(fabric.client, dev, log);
    assert.strictEqual(again.shared.id, pair.shared.id);
    assert.strictEqual(fabric.created.length, 1, 'not created twice');
    assert.deepStrictEqual(fabric.deleted, [], 'never deletes either');
  });

  test('renames back a shared one an earlier run left renamed', async () => {
    fabric.workspaceList.push({ id: 'w-s', displayName: SAME_NAME_RENAMED, description: MARKER, capacityId: CAPACITY });
    const pair = await sameNamePair(fabric.client, dev, log);
    assert.strictEqual(pair.shared.id, 'w-s');
    assert.deepStrictEqual(fabric.renamed, [`w-s ${SAME_NAME}`]);
    assert.deepStrictEqual(fabric.created, []);
  });

  test("stops, saying why: someone else's shared one, one with others' items, one it can't create, a personal one off capacity", async () => {
    fabric.workspaceList.push({ id: 'w-s', displayName: SAME_NAME, description: 'Team space', capacityId: CAPACITY });
    assert.match(await refusal(), /the shared "My workspace" \(w-s\) doesn't have "fabric-supersat-live-tests" in its description/);
    fabric.workspaceList.at(-1)!.description = MARKER;
    fabric.itemsOf.set('w-s', [item('n1', 'Notebook', 'Team notebook')]);
    assert.match(await refusal(), /has items the tests didn't make .*Notebook "Team notebook"/);

    fabric = new FakeLive();
    fabric.workspaceList.push({ id: 'w-me', displayName: SAME_NAME, type: 'Personal', capacityId: CAPACITY });
    fabric.createFails = new FabricApiError('POST /workspaces: 409 WorkspaceNameAlreadyExists', 409);
    assert.match(await refusal(), /creating one failed \(POST \/workspaces: 409 WorkspaceNameAlreadyExists\)\. Only one can exist in a tenant/);

    delete fabric.workspaceList.at(-1)!.capacityId;
    assert.match(await refusal(), /the personal "My workspace" isn't on an active capacity/);
  });
});
