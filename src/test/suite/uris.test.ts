// pathBelow (src/util/uris.ts): paths below a folder, with a Windows drive letter in either case.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { isInFolder, pathBelow } from '../../util/uris';

suite('pathBelow', () => {
  const folder = vscode.Uri.parse('file:///home/me/project');

  test('the path below the folder, "" for the folder itself, undefined outside it', () => {
    assert.strictEqual(pathBelow(folder, vscode.Uri.parse('file:///home/me/project/src/Notebooks/Load/Load.py')), 'src/Notebooks/Load/Load.py');
    assert.strictEqual(pathBelow(folder, folder), '');
    assert.strictEqual(pathBelow(vscode.Uri.parse('file:///home/me/project/'), vscode.Uri.parse('file:///home/me/project/a')), 'a');
    assert.strictEqual(pathBelow(folder, vscode.Uri.parse('file:///home/me/project2/a')), undefined);
    assert.strictEqual(pathBelow(folder, vscode.Uri.parse('file:///home/me')), undefined);
  });

  test('another scheme or authority is outside', () => {
    assert.strictEqual(pathBelow(folder, vscode.Uri.parse('untitled:/home/me/project/a')), undefined);
    assert.strictEqual(pathBelow(vscode.Uri.parse('file://server/share'), vscode.Uri.parse('file://other/share/a')), undefined);
  });

  // On Windows, VS Code gives the project folder opened from the command line as /D:/..., and the
  // documents and file changes in it as /d:/... (issue #14).
  test('a Windows drive letter matches in either case', () => {
    const windows = vscode.Uri.parse('file:///D:/a/project');
    assert.strictEqual(pathBelow(windows, vscode.Uri.parse('file:///d:/a/project/src/Load.yaml')), 'src/Load.yaml');
    assert.strictEqual(pathBelow(vscode.Uri.parse('file:///d:/a/project'), vscode.Uri.parse('file:///D:/a/project/src')), 'src');
    // Only the drive letter: the rest of the path is compared as it is.
    assert.strictEqual(pathBelow(windows, vscode.Uri.parse('file:///d:/A/project/src')), undefined);
    // Not for other schemes, where /D: is just a folder's name.
    assert.strictEqual(pathBelow(vscode.Uri.parse('memfs:/D:/a'), vscode.Uri.parse('memfs:/d:/a/b')), undefined);
  });

  test('isInFolder: below the folder only, not the folder itself; a drive letter in either case', () => {
    assert.strictEqual(isInFolder(folder, vscode.Uri.parse('file:///home/me/project/src/a.yml')), true);
    assert.strictEqual(isInFolder(folder, folder), false);
    assert.strictEqual(isInFolder(folder, vscode.Uri.parse('file:///home/me/project2/a')), false);
    assert.strictEqual(isInFolder(folder, undefined), false);
    assert.strictEqual(isInFolder(vscode.Uri.parse('file:///D:/a/project'), vscode.Uri.parse('file:///d:/a/project/src')), true);
  });
});
