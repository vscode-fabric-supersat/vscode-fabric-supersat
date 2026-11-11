import * as assert from 'assert';
import { appendFile, mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import { appendCapped, setFileAppender } from '../../util/diagnostics';

suite('Diagnostic files on desktop', () => {
  let folder: string;

  setup(async () => {
    folder = await mkdtemp(join(tmpdir(), 'fss-diagnostics-'));
    setFileAppender((file, bytes) => appendFile(file.fsPath, bytes));
  });

  teardown(async () => {
    setFileAppender();
    await rm(folder, { recursive: true, force: true });
  });

  test('writers that don\'t wait for each other (e.g. two windows on one project) lose no lines', async () => {
    const dir = vscode.Uri.file(folder);
    const file = vscode.Uri.joinPath(dir, 'diagnostics', 'fabric-supersat.log');
    const lines = Array.from({ length: 40 }, (_, i) => `${i % 2 ? 'window B' : 'window A'}: line ${i}`);
    await Promise.all(lines.map((line) => appendCapped(dir, file, `${line}\n`)));
    const written = (await readFile(file.fsPath, 'utf8')).trimEnd().split('\n');
    assert.deepStrictEqual([...written].sort(), [...lines].sort());
  });

  test('a file that would pass its cap is kept as <name>.1 and a new one started', async () => {
    const dir = vscode.Uri.file(folder);
    const file = vscode.Uri.joinPath(dir, 'diagnostics', 'history.jsonl');
    await appendCapped(dir, file, 'aaaaaaaaaa\n', 16);
    await appendCapped(dir, file, 'bbbb\n', 16);
    await appendCapped(dir, file, 'cccccccccc\n', 16);
    assert.strictEqual(await readFile(file.fsPath, 'utf8'), 'cccccccccc\n');
    assert.strictEqual(await readFile(`${file.fsPath}.1`, 'utf8'), 'aaaaaaaaaa\nbbbb\n');
  });
});
