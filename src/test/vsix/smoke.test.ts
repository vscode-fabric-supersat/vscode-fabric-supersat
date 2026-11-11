// The smoke test of a packaged .vsix (run.ts): the installed extension activates and registers
// every command it contributes. Uses only what the installed extension shows, never the source.
import * as assert from 'assert';
import * as path from 'node:path';
import * as vscode from 'vscode';

suite('Packaged .vsix', () => {
  const id = process.env.SMOKE_EXTENSION_ID!;

  test('is the installed copy, not a development build', () => {
    const ext = vscode.extensions.getExtension(id);
    assert.ok(ext, `${id} isn't installed`);
    const dir = path.resolve(process.env.SMOKE_EXTENSIONS_DIR!);
    assert.ok(path.resolve(ext.extensionPath).startsWith(dir + path.sep), `${ext.extensionPath} isn't in ${dir}`);
    assert.strictEqual((ext.packageJSON as { version: string }).version, process.env.SMOKE_EXTENSION_VERSION);
  });

  test('activates', async () => {
    const ext = vscode.extensions.getExtension(id)!;
    await ext.activate();
    assert.ok(ext.isActive);
  });

  test('registers every command it contributes', async () => {
    const ext = vscode.extensions.getExtension(id)!;
    await ext.activate();
    const contributed = (ext.packageJSON as { contributes: { commands: { command: string }[] } }).contributes.commands.map((c) => c.command);
    assert.ok(contributed.length > 0);
    const all = new Set(await vscode.commands.getCommands(true));
    assert.deepStrictEqual(contributed.filter((c) => !all.has(c)), [], 'contributed, but not registered');
  });
});
