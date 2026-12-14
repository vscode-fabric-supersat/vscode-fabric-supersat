// Desktop-only tests: the Linux watcher backstop (src/node/folderTreeWatcher.ts) on a real
// temporary folder, with Node's fs.watch. Run on Linux only, the one platform the extension uses it
// on (src/node/extension.ts): elsewhere fs.watch behaves differently (on Windows a watched folder
// can't be deleted, and a deleted folder's files aren't reported), and VS Code's watcher has no gap.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { type FolderTreeOptions, type FolderTreeWatcher, nodeWatchFolder, type TreeEventKind, watchFolderTree } from '../../node/folderTreeWatcher';

if (process.platform === 'linux') {
  suite('folderTreeWatcher', () => {
    let tmp: string;
    let watcher: FolderTreeWatcher | undefined;
    let events: string[];
    let errors: unknown[];

    setup(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-tree-'));
      events = [];
      errors = [];
    });

    teardown(() => {
      watcher?.dispose();
      watcher = undefined;
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    /** Starts watching `root` (relative to the temporary folder); events are noted as "<kind> <path relative to it>". */
    async function start(root: string, options: Partial<FolderTreeOptions> = {}): Promise<void> {
      watcher = watchFolderTree({
        root: path.join(tmp, root),
        depth: 1,
        match: (rel) => /^[^/]+\/[^/]+\.(py|yaml)$/.test(rel),
        onEvent: (kind: TreeEventKind, file: string) => events.push(`${kind} ${path.relative(tmp, file).split(path.sep).join('/')}`),
        onError: (err) => errors.push(err),
        ...options,
      });
      await watcher.settled();
    }

    /** Waits until every expected event has been seen (in any order, among others). */
    async function seen(...expected: string[]): Promise<void> {
      const deadline = Date.now() + 5000;
      while (expected.some((e) => !events.includes(e))) {
        if (Date.now() > deadline) {
          assert.fail(`Not seen: ${expected.filter((e) => !events.includes(e)).join(', ')}; seen: ${events.join(', ') || 'nothing'}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        await watcher?.settled();
      }
    }

    /** Lets any late events arrive, then settles. */
    async function quiet(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 200));
      await watcher?.settled();
    }

    const write = (rel: string, text = 'x') => {
      fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
      fs.writeFileSync(path.join(tmp, rel), text);
    };

    test('does not report what is already there, then reports a new folder written to at once', async () => {
      write('Notebooks/Load/Load.py');
      await start('Notebooks');

      // The bug VS Code's watcher has: a folder made, and a file written into it straight away.
      write('Notebooks/Clean/Clean.py');
      write('Notebooks/Clean/Clean.yaml');
      await seen('create Notebooks/Clean/Clean.py', 'create Notebooks/Clean/Clean.yaml');

      fs.appendFileSync(path.join(tmp, 'Notebooks/Clean/Clean.yaml'), 'y');
      fs.appendFileSync(path.join(tmp, 'Notebooks/Load/Load.py'), 'y');
      await seen('change Notebooks/Clean/Clean.yaml', 'change Notebooks/Load/Load.py');
      await quiet();
      assert.ok(!events.some((e) => e.includes('create Notebooks/Load/')), events.join(', '));
      assert.deepStrictEqual(errors, []);
    });

    test('misses none of 40 folders made in a burst, each written to at once', async () => {
      await start('Notebooks');
      const names = Array.from({ length: 40 }, (_, i) => `N${i}`);
      for (const name of names) {
        write(`Notebooks/${name}/${name}.py`);
      }
      await seen(...names.map((name) => `create Notebooks/${name}/${name}.py`));
    });

    test('reports only the files match accepts, within depth', async () => {
      await start('Notebooks');
      write('Notebooks/Clean/notes.txt');
      write('Notebooks/top.py');
      write('Notebooks/Clean/deeper/Deep.py');
      write('Notebooks/Clean/Clean.py');
      await seen('create Notebooks/Clean/Clean.py');
      await quiet();
      assert.deepStrictEqual(events, ['create Notebooks/Clean/Clean.py']);
    });

    test('reports files in folders made several levels deep at once', async () => {
      await start('fde', { depth: 4, match: () => true });
      write('fde/ws/SynapseNotebook/item/Clean/Clean.ipynb');
      write('fde/ws/workspace.json');
      await seen('create fde/ws/SynapseNotebook/item/Clean/Clean.ipynb', 'create fde/ws/workspace.json');
    });

    test('waits for the top folder to be made, then reports what is in it', async () => {
      await start('project/src/Notebooks');
      write('project/other.txt');
      write('project/src/Notebooks/Clean/Clean.py');
      await seen('create project/src/Notebooks/Clean/Clean.py');

      // Deleted and made again: its files are deleted, then new.
      fs.rmSync(path.join(tmp, 'project/src'), { recursive: true });
      await seen('delete project/src/Notebooks/Clean/Clean.py');
      write('project/src/Notebooks/Load/Load.py');
      await seen('create project/src/Notebooks/Load/Load.py');
      assert.deepStrictEqual(errors, []);
    });

    test('reports the files of a deleted folder, and a folder made again under its name', async () => {
      write('Notebooks/Clean/Clean.py');
      write('Notebooks/Clean/Clean.yaml');
      await start('Notebooks');

      fs.rmSync(path.join(tmp, 'Notebooks/Clean'), { recursive: true });
      await seen('delete Notebooks/Clean/Clean.py', 'delete Notebooks/Clean/Clean.yaml');

      write('Notebooks/Clean/Clean.py');
      await seen('create Notebooks/Clean/Clean.py');
      fs.appendFileSync(path.join(tmp, 'Notebooks/Clean/Clean.py'), 'y');
      await seen('change Notebooks/Clean/Clean.py');
    });

    test('reports a file replaced by a rename (an atomic save) as changed', async () => {
      write('Notebooks/Clean/Clean.py');
      await start('Notebooks');
      write('Notebooks/Clean/.Clean.py.tmp', 'new');
      fs.renameSync(path.join(tmp, 'Notebooks/Clean/.Clean.py.tmp'), path.join(tmp, 'Notebooks/Clean/Clean.py'));
      await seen('change Notebooks/Clean/Clean.py');
      await quiet();
      assert.ok(!events.some((e) => e.startsWith('delete')), events.join(', '));
    });

    test('stops at once, and says why once, when a folder cannot be watched', async () => {
      write('Notebooks/Load/Load.py');
      const enospc = Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' });
      const watched: string[] = [];
      await start('Notebooks', {
        watch: (folder, onEvent, onError) => {
          if (folder.endsWith(`${path.sep}Load`)) {
            throw enospc;
          }
          watched.push(folder);
          return nodeWatchFolder(folder, onEvent, onError);
        },
      });
      assert.deepStrictEqual(errors, [enospc]);
      write('Notebooks/Clean/Clean.py');
      await quiet();
      assert.deepStrictEqual(events, []);
      assert.deepStrictEqual(errors, [enospc]);
    });

    test('stops, and says why once, when a watch fails later', async () => {
      let fail: ((err: unknown) => void) | undefined;
      await start('Notebooks', {
        watch: (folder, onEvent, onError) => {
          fail = onError; // the newest folder's watch
          return nodeWatchFolder(folder, onEvent, onError);
        },
      });
      fs.mkdirSync(path.join(tmp, 'Notebooks'));
      write('Notebooks/Clean/Clean.py');
      await seen('create Notebooks/Clean/Clean.py');
      const err = Object.assign(new Error('EACCES'), { code: 'EACCES' });
      fail?.(err);
      fail?.(err);
      write('Notebooks/Load/Load.py');
      await quiet();
      assert.deepStrictEqual(errors, [err]);
      assert.ok(!events.includes('create Notebooks/Load/Load.py'), events.join(', '));
    });

    test('reports nothing once disposed', async () => {
      await start('Notebooks');
      watcher?.dispose();
      write('Notebooks/Clean/Clean.py');
      await quiet();
      assert.deepStrictEqual(events, []);
    });
  });
}
