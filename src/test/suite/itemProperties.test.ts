import * as assert from 'assert';
import * as vscode from 'vscode';
import { NEW_ENVIRONMENT_PROPERTIES_FILE } from '../../environments/files';
import { parseFabricPy } from '../../notebooks/format';
import { NEW_PROPERTIES_FILE, readItemProperties, setItemProperty } from '../../notebooks/files';
import {
  addOtherLakehouses,
  readLakehouses,
  removeDefaultLakehouse,
  removeOtherLakehouses,
  setDefaultLakehouse,
} from '../../notebooks/lakehouses';
import { FABRIC_CICD_EXAMPLE_PY, FABRIC_CICD_HELLO_WORLD_PY, LEAN_PYTHON_PY, SCRATCH2_TSQL_LAKEHOUSE_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';
import { readEnvironment, removeEnvironment, setEnvironment } from '../../notebooks/environment';

// FABRIC_CICD_EXAMPLE_PY's default lakehouse "WithoutSchema" is ...09, in workspace ...10.
const WITHOUT_SCHEMA = { id: '00000000-0000-0000-0000-000000000009', name: 'WithoutSchema', workspaceId: '00000000-0000-0000-0000-000000000010' };
const OTHER_A = 'aaaaaaaa-0000-0000-0000-000000000001';
const OTHER_B = 'bbbbbbbb-0000-0000-0000-000000000002';

// What Fabric writes once every lakehouse is removed in the portal (user's real export, 2026-12-02).
const NO_LAKEHOUSES = { default_lakehouse_name: '', default_lakehouse_workspace_id: '', known_lakehouses: [] };
const PORTAL_NO_LAKEHOUSES_HEADER = `# META   "dependencies": {
# META     "lakehouse": {
# META       "default_lakehouse_name": "",
# META       "default_lakehouse_workspace_id": "",
# META       "known_lakehouses": []
# META     }
# META   }`;

function lakehouseMeta(py: string): unknown {
  return (parseFabricPy(py).meta?.dependencies as { lakehouse?: unknown } | undefined)?.lakehouse;
}

suite('Notebook lakehouses', () => {
  test('reads the default and other lakehouses from the header', () => {
    assert.deepStrictEqual(readLakehouses(FABRIC_CICD_EXAMPLE_PY), { default: WITHOUT_SCHEMA, others: [] });
    assert.deepStrictEqual(readLakehouses(LEAN_PYTHON_PY), { default: undefined, others: [] });
    assert.deepStrictEqual(readLakehouses(FABRIC_CICD_HELLO_WORLD_PY), { default: undefined, others: [] });
  });

  test('removing the only lakehouse leaves Fabric’s empty form (as the portal does); setting it again gives Fabric’s own .py back exactly', () => {
    const removed = removeDefaultLakehouse(FABRIC_CICD_EXAMPLE_PY, false);
    assert.deepStrictEqual(parseFabricPy(removed).meta?.dependencies, { lakehouse: NO_LAKEHOUSES });
    assert.ok(removed.includes(PORTAL_NO_LAKEHOUSES_HEADER), removed);
    assert.strictEqual(setDefaultLakehouse(removed, WITHOUT_SCHEMA), FABRIC_CICD_EXAMPLE_PY);
  });

  test('a default lakehouse added to a Python notebook gives the header Fabric writes (as in a real Python notebook)', () => {
    const py = setDefaultLakehouse(LEAN_PYTHON_PY, { id: '00000000-0000-0000-0000-000000000007', name: 'mylakehouse', workspaceId: '00000000-0000-0000-0000-000000000008' });
    const header = (text: string) => text.split('\n# CELL ')[0].split('\n# MARKDOWN ')[0];
    assert.strictEqual(header(py), header(SCRATCH2_TSQL_LAKEHOUSE_PY));
  });

  test('removing the default but keeping it attached writes Fabric’s no-default form', () => {
    const py = removeDefaultLakehouse(FABRIC_CICD_EXAMPLE_PY, true);
    assert.deepStrictEqual(lakehouseMeta(py), {
      default_lakehouse_name: '',
      default_lakehouse_workspace_id: '',
      known_lakehouses: [{ id: WITHOUT_SCHEMA.id }],
    });
    assert.deepStrictEqual(readLakehouses(py), { default: undefined, others: [WITHOUT_SCHEMA.id] });
    // Its code cells are untouched.
    assert.deepStrictEqual(parseFabricPy(py).cells, parseFabricPy(FABRIC_CICD_EXAMPLE_PY).cells);
  });

  test('a new default replaces and detaches the previous one; other lakehouses stay, each listed once', () => {
    const withOthers = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [OTHER_A, OTHER_B]);
    const py = setDefaultLakehouse(withOthers, { id: OTHER_A.toUpperCase(), name: 'A', workspaceId: 'ws' });
    assert.deepStrictEqual(lakehouseMeta(py), {
      default_lakehouse: OTHER_A.toUpperCase(),
      default_lakehouse_name: 'A',
      default_lakehouse_workspace_id: 'ws',
      known_lakehouses: [{ id: OTHER_A }, { id: OTHER_B }],
    });
    assert.deepStrictEqual(readLakehouses(py).others, [OTHER_B]);
    // Kept attached only when asked: removed as default first, keeping it.
    const kept = setDefaultLakehouse(removeDefaultLakehouse(withOthers, true), { id: OTHER_B, name: 'B', workspaceId: 'ws' });
    assert.deepStrictEqual(readLakehouses(kept).others, [WITHOUT_SCHEMA.id, OTHER_A]);
    // A header that lists an ID twice lists it once after.
    const twice = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [OTHER_A]).replace(
      `"id": "${OTHER_A}"`,
      `"id": "${OTHER_A}"\n# META         },\n# META         {\n# META           "id": "${OTHER_A.toUpperCase()}"`,
    );
    assert.deepStrictEqual(readLakehouses(twice).others, [OTHER_A, OTHER_A.toUpperCase()]);
    assert.deepStrictEqual(readLakehouses(setDefaultLakehouse(twice, WITHOUT_SCHEMA)).others, [OTHER_A]);
  });

  test('other lakehouses: added once each at the end, removed by ID (ignoring case), never the default', () => {
    let py = addOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [OTHER_A, OTHER_B, OTHER_A]);
    assert.deepStrictEqual(readLakehouses(py), { default: WITHOUT_SCHEMA, others: [OTHER_A, OTHER_B] });
    assert.strictEqual(addOtherLakehouses(py, [OTHER_B.toUpperCase()]), py, 'already attached: unchanged');
    py = removeOtherLakehouses(py, [OTHER_A.toUpperCase(), WITHOUT_SCHEMA.id]);
    assert.deepStrictEqual(readLakehouses(py), { default: WITHOUT_SCHEMA, others: [OTHER_B] });
    py = removeOtherLakehouses(py, [OTHER_B]);
    assert.strictEqual(py, FABRIC_CICD_EXAMPLE_PY);
  });

  test('other lakehouses on a notebook without any: the no-default form, then Fabric’s empty form', () => {
    const py = addOtherLakehouses(LEAN_PYTHON_PY, [OTHER_A]);
    assert.deepStrictEqual(lakehouseMeta(py), { default_lakehouse_name: '', default_lakehouse_workspace_id: '', known_lakehouses: [{ id: OTHER_A }] });
    const removed = removeOtherLakehouses(py, [OTHER_A]);
    assert.deepStrictEqual(lakehouseMeta(removed), NO_LAKEHOUSES);
    assert.strictEqual(removeOtherLakehouses(removed, [OTHER_A]), removed, 'nothing left to remove: unchanged');
    assert.deepStrictEqual(readLakehouses(removed), { default: undefined, others: [] });
  });

  test('the environment is kept when lakehouses change', () => {
    const py = addOtherLakehouses(FABRIC_CICD_HELLO_WORLD_PY, [OTHER_A]);
    const dependencies = parseFabricPy(py).meta?.dependencies as Record<string, unknown>;
    assert.deepStrictEqual(Object.keys(dependencies), ['environment', 'lakehouse']);
    const removed = parseFabricPy(removeOtherLakehouses(py, [OTHER_A])).meta?.dependencies;
    assert.deepStrictEqual(removed, { ...(parseFabricPy(FABRIC_CICD_HELLO_WORLD_PY).meta?.dependencies as object), lakehouse: NO_LAKEHOUSES });
  });

  test('nothing to remove: the .py is returned as it is', () => {
    assert.strictEqual(removeDefaultLakehouse(LEAN_PYTHON_PY, false), LEAN_PYTHON_PY);
    assert.strictEqual(removeOtherLakehouses(FABRIC_CICD_EXAMPLE_PY, [OTHER_A]), FABRIC_CICD_EXAMPLE_PY);
  });
});

suite('Notebook environment', () => {
  const ENV = { id: 'eeeeeeee-0000-0000-0000-000000000001', workspaceId: 'ffffffff-0000-0000-0000-000000000002' };
  const dependencies = (py: string) => parseFabricPy(py).meta?.dependencies as Record<string, unknown> | undefined;

  test('reads the environment from the header', () => {
    assert.deepStrictEqual(readEnvironment(FABRIC_CICD_HELLO_WORLD_PY), { id: '00000000-0000-0000-0000-000000000011', workspaceId: '00000000-0000-0000-0000-000000000000' });
    assert.strictEqual(readEnvironment(LEAN_PYTHON_PY), undefined);
    assert.strictEqual(readEnvironment(FABRIC_CICD_EXAMPLE_PY), undefined);
  });

  test('setting replaces the environment in place; setting the same one again changes nothing', () => {
    const py = setEnvironment(FABRIC_CICD_HELLO_WORLD_PY, ENV);
    assert.deepStrictEqual(dependencies(py), { environment: { environmentId: ENV.id, workspaceId: ENV.workspaceId } });
    assert.deepStrictEqual(readEnvironment(py), ENV);
    assert.strictEqual(setEnvironment(py, ENV), py);
    assert.strictEqual(setEnvironment(py, { id: '00000000-0000-0000-0000-000000000011', workspaceId: '00000000-0000-0000-0000-000000000000' }), FABRIC_CICD_HELLO_WORLD_PY);
  });

  test('a new environment goes after the lakehouses; removing it gives the .py back exactly', () => {
    const py = setEnvironment(FABRIC_CICD_EXAMPLE_PY, ENV);
    assert.deepStrictEqual(Object.keys(dependencies(py) ?? {}), ['lakehouse', 'environment']);
    assert.deepStrictEqual(readLakehouses(py), readLakehouses(FABRIC_CICD_EXAMPLE_PY));
    assert.strictEqual(removeEnvironment(py), FABRIC_CICD_EXAMPLE_PY);
  });

  test('on a new notebook ("dependencies": {}), added then removed gives the .py back exactly', () => {
    const py = setEnvironment(LEAN_PYTHON_PY, ENV);
    assert.deepStrictEqual(Object.keys(dependencies(py) ?? {}), ['environment']);
    assert.strictEqual(removeEnvironment(py), LEAN_PYTHON_PY);
  });

  test('removing the only environment leaves "dependencies": {}; nothing to remove returns the .py as it is', () => {
    assert.deepStrictEqual(dependencies(removeEnvironment(FABRIC_CICD_HELLO_WORLD_PY)), {});
    assert.strictEqual(removeEnvironment(LEAN_PYTHON_PY), LEAN_PYTHON_PY);
    assert.strictEqual(removeEnvironment(FABRIC_CICD_EXAMPLE_PY), FABRIC_CICD_EXAMPLE_PY);
  });
});

suite('Item properties', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  let files: { root: vscode.Uri; properties: vscode.Uri };
  const text = () => memFs.text(files.properties.path) ?? '';
  const write = async (content: string) => {
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(files.properties, '..'));
    await vscode.workspace.fs.writeFile(files.properties, new TextEncoder().encode(content));
  };

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-props-test', memFs);
  });
  suiteTeardown(() => registration.dispose());
  setup(async () => {
    root = vscode.Uri.parse(`fss-props-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(root);
    files = { root, properties: vscode.Uri.joinPath(root, 'src', 'Notebooks', 'Load', 'Load.yaml') };
  });

  test('adding a description creates the file from the template', async () => {
    assert.strictEqual(await setItemProperty(files, 'description', 'Loads sales.', NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(), NEW_PROPERTIES_FILE.replace(/^description: ""$/m, 'description: "Loads sales."'));
    assert.deepStrictEqual(await readItemProperties(files), { description: 'Loads sales.', folder: '' });
  });

  test('adding a folder to a new file leaves out the placeholder description (which would clear Fabric’s), keeping the comments', async () => {
    assert.strictEqual(await setItemProperty(files, 'folder', '/Bronze/Ingest/', NEW_ENVIRONMENT_PROPERTIES_FILE), true);
    assert.deepStrictEqual(await readItemProperties(files), { description: '', folder: 'Bronze/Ingest' });
    assert.strictEqual(text(), NEW_ENVIRONMENT_PROPERTIES_FILE.replace(/^description: ""$/m, 'folder: "Bronze/Ingest"'));
  });

  test('an empty description or the workspace root is what no value means, so it removes the key', async () => {
    await write('# mine\ndescription: "Old"\nfolder: "A"\n');
    assert.strictEqual(await setItemProperty(files, 'description', '', NEW_PROPERTIES_FILE), true);
    assert.strictEqual(await setItemProperty(files, 'folder', '/', NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(), '# mine\n');
    assert.deepStrictEqual(await readItemProperties(files), { description: '', folder: '' });
    assert.strictEqual(await setItemProperty(files, 'description', '', NEW_PROPERTIES_FILE), false);
  });

  test('no <Name>.yaml reads as no description, in the workspace root (the source of truth)', async () => {
    assert.deepStrictEqual(await readItemProperties(files), { description: '', folder: '' });
    assert.strictEqual(await setItemProperty(files, 'description', '', NEW_PROPERTIES_FILE), false, 'no file is created for nothing');
    assert.strictEqual(memFs.text(files.properties.path), undefined);
  });

  test('updates an existing file in place, keeping comments; unchanged values don’t write', async () => {
    await write('# mine\ndescription: "Old" # note\nfolder: "A"\n');
    assert.strictEqual(await setItemProperty(files, 'description', 'New', NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(), '# mine\ndescription: "New" # note\nfolder: "A"\n');
    assert.strictEqual(await setItemProperty(files, 'description', 'New', NEW_PROPERTIES_FILE), false);
  });

  test('removing a property deletes its key (none; the root); the file’s comment stays', async () => {
    await write('# mine\ndescription: "Old"\nfolder: "A"\n');
    assert.strictEqual(await setItemProperty(files, 'description', undefined, NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(), '# mine\nfolder: "A"\n');
    assert.strictEqual(await setItemProperty(files, 'description', undefined, NEW_PROPERTIES_FILE), false);
    assert.strictEqual(await setItemProperty(files, 'folder', undefined, NEW_PROPERTIES_FILE), true);
    assert.strictEqual(text(), '# mine\n');
    assert.deepStrictEqual(await readItemProperties(files), { description: '', folder: '' });
  });

  test('removing from a missing file creates nothing', async () => {
    assert.strictEqual(await setItemProperty(files, 'folder', undefined, NEW_PROPERTIES_FILE), false);
    assert.strictEqual(memFs.text(files.properties.path), undefined);
  });

  test('refuses a description longer than Fabric allows and a folder Fabric can’t have, writing nothing', async () => {
    await assert.rejects(setItemProperty(files, 'description', 'x'.repeat(257), NEW_PROPERTIES_FILE), /257 characters; Fabric allows at most 256/);
    await assert.rejects(setItemProperty(files, 'folder', 'v1.2', NEW_PROPERTIES_FILE), /character Fabric doesn't allow/);
    assert.strictEqual(memFs.text(files.properties.path), undefined);
  });

  test('a file with a YAML error is never overwritten', async () => {
    await write('description: [unclosed\n');
    await assert.rejects(setItemProperty(files, 'description', 'x', NEW_PROPERTIES_FILE), /line \d/);
    assert.strictEqual(text(), 'description: [unclosed\n');
  });
});
