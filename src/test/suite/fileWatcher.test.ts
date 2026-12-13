// util/fileWatcher.ts: the backstop's tree from a glob, and its events merged with VS Code's watcher (fake backstop).
import * as assert from 'assert';
import * as vscode from 'vscode';
import { type FolderTreeWatch, globTree, setFolderTreeWatch, watchFiles } from '../../util/fileWatcher';

suite('fileWatcher', () => {
  suite('globTree', () => {
    test('notebook files: below src/Notebooks, one folder deep', () => {
      const tree = globTree('src/Notebooks/*/*.{py,yaml}')!;
      assert.deepStrictEqual({ folders: tree.folders, depth: tree.depth }, { folders: ['src', 'Notebooks'], depth: 1 });
      assert.ok(tree.match.test('Clean/Clean.py'));
      assert.ok(tree.match.test('Clean/Clean.yaml'));
      assert.ok(!tree.match.test('Clean/Clean.ipynb'));
      assert.ok(!tree.match.test('Clean.py'));
      assert.ok(!tree.match.test('Clean/deeper/Clean.py'));
      assert.ok(!tree.match.test('Clean/Clean.pyc'));
    });

    test('a ** reaches as deep as the caller says, and matches every file', () => {
      assert.strictEqual(globTree('**'), undefined);
      const tree = globTree('**', 4)!;
      assert.deepStrictEqual({ folders: tree.folders, depth: tree.depth }, { folders: [], depth: 4 });
      assert.ok(tree.match.test('ws/SynapseNotebook/item/Clean/Clean.ipynb'));
      const middle = globTree('a/**/*.py', 3);
      assert.ok(middle?.match.test('x.py') && middle.match.test('b/c/x.py') && !middle.match.test('b/x.yaml'));
    });

    test('no tree for one file or for brackets', () => {
      assert.strictEqual(globTree('src/fabric-supersat.yaml'), undefined);
      assert.strictEqual(globTree('src/[ab]/*.py'), undefined);
    });

    test('? matches one character and regular expression characters are plain', () => {
      const tree = globTree('a/?.(x)+')!;
      assert.ok(tree.match.test('b.(x)+'));
      assert.ok(!tree.match.test('bc.(x)+'));
      assert.ok(!tree.match.test('b.xx'));
    });
  });

  suite('watchFiles', () => {
    const root = vscode.Uri.file('/fabric-supersat-file-watcher-test');
    let started: { root: string; depth: number; match: (relative: string) => boolean; onEvent: (kind: 'create' | 'change' | 'delete', file: string) => void; onError: (err: unknown) => void }[];
    let disposed: number;
    const fake: FolderTreeWatch = (options) => {
      started.push(options);
      return { dispose: () => disposed++ };
    };

    setup(() => {
      started = [];
      disposed = 0;
      setFolderTreeWatch(fake);
    });

    teardown(() => setFolderTreeWatch(undefined));

    test('the backstop watches the tree the pattern names, and its events come through', () => {
      const watcher = watchFiles(new vscode.RelativePattern(root, 'src/Notebooks/*/*.{py,yaml}'));
      const seen: string[] = [];
      watcher.onDidCreate((uri) => seen.push(`create ${uri.path}`));
      watcher.onDidChange((uri) => seen.push(`change ${uri.path}`));
      watcher.onDidDelete((uri) => seen.push(`delete ${uri.path}`));
      assert.strictEqual(started.length, 1);
      assert.strictEqual(started[0].root, vscode.Uri.joinPath(root, 'src', 'Notebooks').fsPath);
      assert.strictEqual(started[0].depth, 1);
      assert.ok(started[0].match('Clean/Clean.yaml'));

      const file = vscode.Uri.joinPath(root, 'src/Notebooks/Clean/Clean.py');
      for (const kind of ['create', 'change', 'delete'] as const) {
        started[0].onEvent(kind, file.fsPath);
      }
      assert.deepStrictEqual(seen, ['create', 'change', 'delete'].map((kind) => `${kind} ${file.path}`));
      watcher.dispose();
      assert.strictEqual(disposed, 1);
    });

    test('events the caller ignores are not passed on', () => {
      const watcher = watchFiles(new vscode.RelativePattern(root, '**'), { ignoreChange: true, depth: 4 });
      const seen: string[] = [];
      watcher.onDidCreate(() => seen.push('create'));
      watcher.onDidChange(() => seen.push('change'));
      watcher.onDidDelete(() => seen.push('delete'));
      assert.strictEqual(started[0].depth, 4);
      for (const kind of ['create', 'change', 'delete'] as const) {
        started[0].onEvent(kind, vscode.Uri.joinPath(root, 'a').fsPath);
      }
      assert.deepStrictEqual(seen, ['create', 'delete']);
      watcher.dispose();
    });

    test('no backstop off disk, for one file, without a platform backstop, or after it fails', () => {
      watchFiles(new vscode.RelativePattern(vscode.Uri.parse('vscode-test-web://mount/project'), 'src/Notebooks/*/*.py')).dispose();
      watchFiles(new vscode.RelativePattern(root, 'src/fabric-supersat.yaml')).dispose();
      assert.strictEqual(started.length, 0);
      setFolderTreeWatch(undefined);
      watchFiles(new vscode.RelativePattern(root, 'src/Notebooks/*/*.py')).dispose();
      assert.strictEqual(started.length, 0);

      setFolderTreeWatch(fake);
      const watcher = watchFiles(new vscode.RelativePattern(root, 'src/Notebooks/*/*.py'));
      // Logged (once per folder), and VS Code's watcher carries on.
      started[0].onError(Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' }));
      started[0].onError(new Error('again'));
      watcher.dispose();
    });
  });
});
