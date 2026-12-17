import * as assert from 'assert';
import type { Notebook } from '../../fabric/client';
import { checkNotebookFormats, hasFailure } from '../../notebooks/formatTest';
import { nextModule, renderFixture, renderIndex, templateLiteral, type CapturedFixture } from '../live/fixtures/module';
import { readPortalConfig } from '../live/config';
import { apiTwin, applyStep, describeRecipe, FIXTURE_NAMES, MANUAL_RECIPES, type Made, PORTAL_RECIPES, RECIPES, renderNotebook, WELCOME, welcomeText } from '../live/fixtures/recipes';
import { ALL_ZEROS_ID, numberedPlaceholder, PLACEHOLDER_IDS, Sanitiser, TIME_PLACEHOLDER, volatileIds } from '../live/fixtures/sanitise';
import { compareExports, keepTwin } from '../live/portal/compare';
import * as fabric from './fixtures/fabric';

const notebookFixtures = Object.entries(fabric).filter(
  (entry): entry is [string, fabric.NotebookFixture] => typeof entry[1] === 'object' && 'ipynb' in entry[1],
);

suite('Generated Fabric fixtures', () => {
  test('there is one for every recipe (API twins of portal recipes only where kept), and the index has the runners\' placeholder IDs', () => {
    const names = Object.keys(fabric).filter((k) => k !== 'IDS');
    const twins = new Set(PORTAL_RECIPES.map((r) => apiTwin(r).name));
    assert.deepStrictEqual(names.filter((n) => !twins.has(n) || RECIPES.some((r) => r.name === n)).sort(), [...RECIPES, ...PORTAL_RECIPES, ...MANUAL_RECIPES].map((r) => r.name).sort());
    assert.ok(names.every((n) => FIXTURE_NAMES.has(n)), 'no fixture without a recipe');
    assert.deepStrictEqual(fabric.IDS, PLACEHOLDER_IDS);
    for (const [name, fixture] of Object.entries(fabric)) {
      if (name !== 'IDS') {
        const recipe = [...RECIPES, ...PORTAL_RECIPES, ...MANUAL_RECIPES].find((r) => r.name === name);
        assert.strictEqual((fixture as fabric.NotebookFixture).madeBy, recipe?.portal ? 'portal' : 'api', name);
      }
    }
  });

  test('every notebook passes every Test Notebook Formats check (source-only ones: the language check)', async () => {
    assert.ok(notebookFixtures.length > 0);
    for (const [name, fixture] of notebookFixtures) {
      const [extension, gitText] = (['py', 'sql', 'scala', 'r'] as const).map((e) => [e, fixture[e]] as const).find(([, t]) => t !== undefined)!;
      const notebook = { id: name, displayName: name, type: 'Notebook', workspaceId: 'w1' } as Notebook;
      const result = await checkNotebookFormats({ notebook, gitPath: `notebook-content.${extension}`, gitText, ipynbText: fixture.ipynb });
      assert.ok(!hasFailure(result), `${name}: ${JSON.stringify(result.checks)}`);
      const expected = extension === 'py' ? ['pass', 'pass', 'pass', 'pass', 'skip', 'pass'] : ['pass', 'skip', 'skip', 'skip', 'skip', 'skip'];
      assert.deepStrictEqual(result.checks.map((c) => c.status), expected, name);
    }
  });
});

suite('Fixture runner (src/test/live/fixtures)', () => {
  const workspace = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const lakehouse = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const sanitiser = new Sanitiser({
    ids: new Map([
      [workspace, 'workspace'],
      [lakehouse.toUpperCase(), 'lakehouse'],
    ]),
    names: new Map([
      ['LiveTest_lh', 'lh'],
      ['LiveTest_lh_main', 'lh_main'],
    ]),
    forbidden: ['Sales [Dev]', 'someone@example.com', 'LiveTest_'],
  });

  test('IDs become placeholders named for their role (valid GUIDs, never all zeros); names and times are neutral', () => {
    const out = sanitiser.sanitise(`"${workspace}" "${lakehouse}" "${ALL_ZEROS_ID}" "LiveTest_lh_main" "2026-12-07T05:02:17.1993Z"`);
    assert.strictEqual(out, `"${PLACEHOLDER_IDS.workspace}" "${PLACEHOLDER_IDS.lakehouse}" "${ALL_ZEROS_ID}" "lh_main" "${TIME_PLACEHOLDER}"`);
    assert.deepStrictEqual(sanitiser.problems(out), []);
    for (const id of Object.values(PLACEHOLDER_IDS)) {
      assert.match(id, /^[1-9]{8}-[1-9]{4}-4[1-9]{3}-8[1-9]{3}-\d{12}$/);
    }
    assert.strictEqual(new Set(Object.values(PLACEHOLDER_IDS)).size, Object.keys(PLACEHOLDER_IDS).length);
  });

  test('anything identifying left after sanitising is a problem: an ID with no role, a workspace name, the account, the prefix', () => {
    const unknown = '9b2e1d8a-3c4f-4a5b-8c6d-7e8f9a0b1c2d';
    const problems = sanitiser.problems(`${unknown} sales [dev] SOMEONE@example.com LiveTest_other`);
    assert.deepStrictEqual(problems, [`an ID with no role: ${unknown}`, '"Sales [Dev]"', '"someone@example.com"', '"LiveTest_"']);
  });

  test('IDs new each time a sample is made (cell IDs, a run\'s IDs) are numbered in order; the account\'s name is replaced', () => {
    const [c1, c2, session, user] = ['0a1b2c3d-1111-4aaa-8bbb-000000000001', '0a1b2c3d-1111-4aaa-8bbb-000000000002', '0a1b2c3d-1111-4aaa-8bbb-000000000003', '0a1b2c3d-1111-4aaa-8bbb-000000000004'];
    const status = JSON.stringify({ [`aad:${user}:${user}::${session}`]: { ownerUserId: user, displayName: 'Jo Bloggs' } });
    const ipynb = JSON.stringify({
      cells: [
        { cell_type: 'markdown', id: c1, metadata: {} },
        { cell_type: 'code', id: c2, outputs: [{ data: { meta: { session_id: session } } }], metadata: { cellStatus: status } },
      ],
    });
    const numbered = volatileIds(ipynb);
    assert.deepStrictEqual([...numbered], [
      [c1, numberedPlaceholder('cell', 1)],
      [c2, numberedPlaceholder('cell', 2)],
      [session, numberedPlaceholder('run', 1)],
      [user, numberedPlaceholder('run', 2)],
    ]);
    assert.deepStrictEqual(volatileIds('not JSON'), new Map());
    const withRun = new Sanitiser({ ids: new Map(), numbered, names: new Map([['Jo Bloggs', 'Test User']]), forbidden: ['Jo Bloggs'] });
    const out = withRun.sanitise(ipynb);
    assert.ok(!out.includes('Jo Bloggs') && out.includes('Test User'));
    assert.deepStrictEqual(withRun.problems(out), [], 'numbered placeholders are known IDs');
    assert.match(numberedPlaceholder('run', 12), /^77777777-7777-4777-8777-000000000012$/);
  });

  test('a portal recipe\'s API twin: same name with _API_, Fabric\'s welcome cell as its text, no run', () => {
    const run = PORTAL_RECIPES.find((r) => r.name === 'PYTHON_PORTAL_RUN')!;
    const twin = apiTwin(run);
    assert.strictEqual(twin.name, 'PYTHON_API_RUN');
    assert.ok(twin.kind === 'notebook' && !twin.portal && twin.steps.length === 0);
    const created = apiTwin(PORTAL_RECIPES.find((r) => r.name === 'PYSPARK_PORTAL_NEW')!);
    assert.ok(created.kind === 'notebook');
    assert.deepStrictEqual(created.cells, [{ markdown: true, source: '# Title' }, { source: '# Welcome to your new notebook\n# Type here in the cell editor to add code!\n' }]);
    assert.strictEqual(welcomeText('tsql'), '-- Welcome to your new notebook\n-- Type here in the cell editor to add code!\n');
    // A portal recipe of the same cells as an API recipe has that recipe as its twin.
    assert.ok(RECIPES.some((r) => r.name === apiTwin(PORTAL_RECIPES.find((p) => p.name === 'PYTHON_PORTAL_ONE_CELL')!).name));
    assert.deepStrictEqual(describeRecipe({ kind: 'notebook', name: 'X', portal: true, language: 'scala', cells: [WELCOME], steps: [{ do: 'run' }] }, { main: 'm', other: 'o', otherWorkspace: 'w', environment: 'e', warehouse: 'h' }), [
      "create a Scala notebook in the portal with cells: Fabric's welcome cell",
      'run all cells',
    ]);
    assert.ok(PORTAL_RECIPES.every((r) => r.portal && r.name.includes('_PORTAL_')));
  });

  test('the report compares the portal\'s exports with the twin\'s; a twin is kept only when its Git-format file differs', () => {
    const same = compareExports({ py: 'a\nb', ipynb: '{"x":1}' }, { py: 'a\nb', ipynb: '{"x":2}' });
    assert.deepStrictEqual(same.map((d) => [d.member, d.status]), [['py', 'same'], ['ipynb', 'different']]);
    assert.deepStrictEqual(same[1].first, { line: 2, portal: ' "x": 1', api: ' "x": 2' }, 'the .ipynb laid out one key per line');
    assert.strictEqual(keepTwin(same), false);
    const differs = compareExports({ py: 'a\nb' }, { py: 'a\nc', ipynb: '{}' });
    assert.deepStrictEqual(differs.map((d) => [d.member, d.status, d.differentLines]), [['py', 'different', 1], ['ipynb', 'API only', undefined]]);
    assert.strictEqual(keepTwin(differs), true);
    assert.strictEqual(keepTwin(compareExports({ parts: { 'a.yml': '1' } }, { parts: { 'a.yml': '2' } })), true);
  });

  test('the portal runner\'s variables: browser state outside the repo, both or neither of user and password', () => {
    assert.deepStrictEqual(readPortalConfig('/home/me', {}), { stateFile: '/home/me/.cache/fabric-supersat/portal-state.json', headed: false, only: [] });
    assert.deepStrictEqual(
      readPortalConfig('/h', { FABRIC_LIVE_PORTAL_STATE: '/s.json', FABRIC_LIVE_PORTAL_USER: 'u', FABRIC_LIVE_PORTAL_PASSWORD: 'p', FABRIC_LIVE_PORTAL_HEADED: '1', FABRIC_LIVE_PORTAL_ONLY: 'A, B' }),
      { stateFile: '/s.json', user: 'u', password: 'p', headed: true, only: ['A', 'B'] },
    );
    assert.throws(() => readPortalConfig('/h', { FABRIC_LIVE_PORTAL_USER: 'u' }), /Set both/);
  });

  test('a module is rewritten only when its content changes, so an unchanged run leaves no diff', () => {
    const fixture: CapturedFixture = { name: 'X_API_Y', kind: 'notebook', madeBy: 'api', recipe: ['create'], members: { py: 'a `b` ${c} \\d\r\n', ipynb: '{}' } };
    const first = renderFixture(fixture, '2026-01-01');
    assert.ok(first.includes("changed: '2026-01-01'"));
    assert.ok(first.startsWith('// Generated by `npm run test:live-update-fixtures`'));
    assert.ok(renderFixture({ ...fixture, runner: 'portal' }, '2026-01-01').startsWith('// Generated by `npm run test:live-portal`'));
    assert.ok(first.includes('py: `a \\`b\\` \\${c} \\\\d\\r\n`,'), first);
    assert.strictEqual(nextModule(fixture, first, '2026-12-31'), first, 'same content: same date');
    const changed = nextModule({ ...fixture, members: { ...fixture.members, ipynb: '{"a":1}' } }, first, '2026-12-31');
    assert.ok(changed.includes("changed: '2026-12-31'"));
    assert.strictEqual(nextModule(fixture, undefined, '2026-12-31'), renderFixture(fixture, '2026-12-31'));
    // A run's cellStatus, which Fabric writes differently each time, isn't a change; the rest of the .ipynb is.
    const run = (status: string, text = 'hi') => ({ ...fixture, members: { ipynb: JSON.stringify({ cells: [{ metadata: { cellStatus: status }, text }] }) } });
    const full = renderFixture(run(JSON.stringify({ 'aad:x': { state: 'finished' } })), '2026-01-01');
    assert.strictEqual(nextModule(run('{}'), full, '2026-12-31'), full);
    assert.ok(nextModule(run('{}', 'bye'), full, '2026-12-31').includes("changed: '2026-12-31'"));
    assert.strictEqual(templateLiteral('\u0001'), '`\\u0001`');
    assert.ok(renderIndex(['B', 'A'], { workspace: 'w' }).indexOf("from './A'") < renderIndex(['B', 'A'], { workspace: 'w' }).indexOf("from './B'"));
  });

  test('recipes send the Git format: an empty cell as two blank lines, blocks in Fabric\'s order', () => {
    const made: Made = {
      workspaceId: 'w',
      otherWorkspaceId: 'w2',
      lakehouses: { main: { id: 'l1', name: 'main' }, other: { id: 'l2', name: 'other' }, otherWorkspace: { id: 'l3', name: 'far' } },
      endpointId: 'e',
      environmentId: 'env',
      environmentName: 'environment',
      warehouse: { id: 'h', name: 'warehouse' },
    };
    const empty = renderNotebook('tsql', { dependencies: {}, cells: [{ source: '' }] });
    assert.strictEqual(empty.path, 'notebook-content.sql');
    assert.match(empty.text, /-- CELL \*+\n\n\n-- METADATA/);
    let state = applyStep({ dependencies: {}, cells: [] }, { do: 'attachEnvironment' }, made);
    state = applyStep(state, { do: 'attachEndpoint' }, made);
    state = applyStep(state, { do: 'attachDefaultLakehouse', lakehouse: 'main' }, made);
    assert.deepStrictEqual(Object.keys(state.dependencies), ['lakehouse', 'environment', 'warehouse']);
    state = applyStep(state, { do: 'removeLakehouses' }, made);
    assert.deepStrictEqual(state.dependencies.lakehouse, { default_lakehouse_name: '', default_lakehouse_workspace_id: '', known_lakehouses: [] });
  });
});
