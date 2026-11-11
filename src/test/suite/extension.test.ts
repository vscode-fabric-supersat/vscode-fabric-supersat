// Shared tests: run in desktop VS Code (`npm test`) and in the browser (`npm run test:web`).
import * as assert from 'assert';
import * as vscode from 'vscode';
import { Commands, EXTENSION_FULL_ID } from '../../constants';
import { FDE_ON_CONTEXT } from '../../features/fabricDataEngineering';
import { INTEGRATED_BROWSER_CONTEXT } from '../../features/workspace';

suite('Extension', () => {
  suiteSetup(async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_FULL_ID);
    assert.ok(ext, 'extension not found');
    await ext.activate();
  });

  test('the notebook reference settings apply in Restricted Mode, like src/fabric-supersat.yaml', () => {
    const json = vscode.extensions.getExtension(EXTENSION_FULL_ID)!.packageJSON as {
      capabilities: { untrustedWorkspaces: { restrictedConfigurations?: string[] } };
    };
    assert.deepStrictEqual(json.capabilities.untrustedWorkspaces.restrictedConfigurations ?? [], []);
  });

  test('registers its commands', async () => {
    const all = await vscode.commands.getCommands(true);
    for (const id of Object.values(Commands)) {
      assert.ok(all.includes(id), `missing command ${id}`);
    }
  });

  test('shows Open Workspace in Integrated Browser in the Command Palette only where VS Code has it', () => {
    const json = vscode.extensions.getExtension(EXTENSION_FULL_ID)!.packageJSON as {
      contributes: { menus: { commandPalette: { command: string; when?: string }[] } };
    };
    const entry = json.contributes.menus.commandPalette.find(
      (e) => e.command === Commands.openWorkspaceInIntegratedBrowser,
    );
    assert.strictEqual(entry?.when, INTEGRATED_BROWSER_CONTEXT);
  });

  test('with Fabric Data Engineering\'s kernel on a file it can\'t run, the toolbar warns and Clear and Run All explains', () => {
    const json = vscode.extensions.getExtension(EXTENSION_FULL_ID)!.packageJSON as {
      contributes: { menus: { 'notebook/toolbar': { command: string; when?: string }[] } };
    };
    const toolbar = json.contributes.menus['notebook/toolbar'];
    const when = (command: string) => toolbar.find((e) => e.command === command)!.when!;
    const files: Record<string, { notebookType: string; resourcePath: string; supersat: boolean; copy: boolean }> = {
      py: { notebookType: 'fabric-supersat-notebook', resourcePath: '/p/src/Notebooks/Load/Load.py', supersat: true, copy: false },
      local: { notebookType: 'jupyter-notebook', resourcePath: '/p/.fabric-supersat/Notebooks/Load/Load.ipynb', supersat: true, copy: false },
      copy: {
        notebookType: 'jupyter-notebook',
        resourcePath: '/p/.fabric-supersat/fabric-de/ws-1/SynapseNotebook/nb-1/Load/Load.ipynb',
        supersat: true,
        copy: true,
      },
      windowsCopy: {
        notebookType: 'jupyter-notebook',
        resourcePath: 'c:\\p\\.fabric-supersat\\fabric-de\\ws-1\\SynapseNotebook\\nb-1\\Load\\Load.ipynb',
        supersat: true,
        copy: true,
      },
      other: { notebookType: 'jupyter-notebook', resourcePath: '/p/analysis/Load.ipynb', supersat: false, copy: false },
    };
    for (const [label, file] of Object.entries(files)) {
      for (const kernel of [
        undefined,
        // A local Python kernel, as the Jupyter extension names it.
        'ms-toolsai.jupyter/.jvsc74a57bd0916dbcbb3f70747c44a77c7bcd40155683ae19c65e1c03b4aa3499c5328201f1./bin/python3./bin/python3.-m#ipykernel_launcher',
        'ms-toolsai.jupyter/0a1b2c..jupyter-env./python3./.-m#ipykernel_launcher',
        // Fabric Data Engineering's Fabric kernels (PySpark, Python), as the Jupyter extension names them (seen with FDE 1.28).
        'ms-toolsai.jupyter/069145e002168431c0656b3811d3f53fcf2fac78b44c6b8cabd120a52a7b54a3..synapse_pyspark./python3./.-m#synapsekernel.synapse_pyspark',
        'ms-toolsai.jupyter/069145e002168431c0656b3811d3f53fcf2fac78b44c6b8cabd120a52a7b54a3..jupyter././.',
      ]) {
        for (const on of [false, true]) {
          const context = { notebookType: file.notebookType, resourcePath: file.resourcePath, notebookKernel: kernel, [FDE_ON_CONTEXT]: on };
          const fde = !!kernel && /synapsekernel|\.\.jupyter\.\//.test(kernel);
          const cantRun = file.supersat && fde && (!file.copy || !on);
          const at = `${label}, kernel ${kernel}, ${on ? 'on' : 'off'}`;
          assert.strictEqual(evaluateWhen(when(Commands.explainFabricDataEngineeringKernel), context), cantRun, `warning: ${at}`);
          assert.strictEqual(evaluateWhen(when(Commands.clearAndRunAllNotRunnable), context), cantRun, `explaining Clear and Run All: ${at}`);
          assert.strictEqual(evaluateWhen(when(Commands.clearAndRunAll), context), file.supersat && !cantRun, `Clear and Run All: ${at}`);
        }
      }
    }
  });
});

/**
 * Evaluates a when clause the way VS Code does, for the forms package.json uses: `||`, `&&`
 * (binding tighter), `!`, parentheses, `key == value`, `key =~ /regex/flags` and plain keys.
 */
function evaluateWhen(when: string, context: Record<string, string | boolean | undefined>): boolean {
  let i = 0;
  const at = (token: string) => {
    while (when[i] === ' ') {
      i++;
    }
    return when.startsWith(token, i);
  };
  const word = () => {
    at('');
    const match = /^[\w.-]+/.exec(when.slice(i));
    assert.ok(match, `expected a key or value at "${when.slice(i)}"`);
    i += match[0].length;
    return match[0];
  };
  const or = (): boolean => {
    let value = and();
    while (at('||')) {
      i += 2;
      value = and() || value;
    }
    return value;
  };
  const and = (): boolean => {
    let value = term();
    while (at('&&')) {
      i += 2;
      value = term() && value;
    }
    return value;
  };
  const term = (): boolean => {
    if (at('!')) {
      i++;
      return !term();
    }
    if (at('(')) {
      i++;
      const value = or();
      assert.ok(at(')'), `expected ) at "${when.slice(i)}"`);
      i++;
      return value;
    }
    const value = context[word()];
    if (at('==')) {
      i += 2;
      return value === word();
    }
    if (at('=~')) {
      i += 2;
      at('');
      const regex = /^\/((?:\\.|\[(?:\\.|[^\]])*\]|[^/\\[])*)\/([a-z]*)/.exec(when.slice(i));
      assert.ok(regex, `expected a regex at "${when.slice(i)}"`);
      i += regex[0].length;
      return new RegExp(regex[1], regex[2]).test(String(value));
    }
    return !!value;
  };
  const result = or();
  at('');
  assert.strictEqual(when.slice(i), '', 'unparsed');
  return result;
}
