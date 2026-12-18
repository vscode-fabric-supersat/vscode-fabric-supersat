// Desktop-only tests: the watcher backstop (src/node/folderTreeWatcher.ts) on a real temporary
// folder, with Node's fs.watch. Run only on the platforms the extension uses it on
// (BACKSTOP_PLATFORMS: Linux and macOS): on Windows fs.watch behaves differently (a watched folder
// can't be deleted, and a deleted folder's files aren't reported). Each test runs once per mode the
// platform has: a watch per folder (Linux only: on macOS adding watches loses events, #20) and one
// recursive watch (macOS's mode; Linux's fs.watch has it too).
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BACKSTOP_PLATFORMS, type FolderTreeOptions, type FolderTreeWatcher, nodeWatchFolder, type TreeEventKind, watchFolderTree } from '../../node/folderTreeWatcher';

const MODES = !BACKSTOP_PLATFORMS.includes(process.platform) ? [] : process.platform === 'darwin' ? [true] : [false, true];

for (const recursive of MODES) {
  suite(`folderTreeWatcher, ${recursive ? 'one recursive watch' : 'a watch per folder'}`, () => {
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
        recursive,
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
      // Clean.py alone, created once. It may also be reported changed: on macOS the write's event
      // can arrive after the folder was read (callers skip a file whose text hasn't changed).
      assert.deepStrictEqual(events.filter((e) => !e.startsWith('change ')), ['create Notebooks/Clean/Clean.py']);
      assert.ok(events.every((e) => e.endsWith(' Notebooks/Clean/Clean.py')), events.join(', '));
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
        // With one recursive watch, the top folder's is the only one.
        watch: (folder, onEvent, onError, deep) => {
          if (folder.endsWith(`${path.sep}${recursive ? 'Notebooks' : 'Load'}`)) {
            throw enospc;
          }
          watched.push(folder);
          return nodeWatchFolder(folder, onEvent, onError, deep);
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
        watch: (folder, onEvent, onError, deep) => {
          fail = onError; // the newest folder's watch
          return nodeWatchFolder(folder, onEvent, onError, deep);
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

    test('opens the top folder once when the waiting parent watch sends several events (#23)', async () => {
      // Fake watches: the parent's events are sent by hand; open counts the watches not closed.
      let parentEvent: ((name: string | undefined) => void) | undefined;
      const open = new Map<string, number>();
      await start('Notebooks', {
        watch: (folder, onEvent) => {
          if (folder === tmp) {
            parentEvent = onEvent;
          }
          open.set(folder, (open.get(folder) ?? 0) + 1);
          return { close: () => open.set(folder, (open.get(folder) ?? 0) - 1) };
        },
      });
      write('Notebooks/Clean/Clean.py');
      parentEvent?.('Notebooks');
      parentEvent?.('Notebooks');
      await seen('create Notebooks/Clean/Clean.py');
      await quiet();
      assert.deepStrictEqual(events, ['create Notebooks/Clean/Clean.py']);
      assert.strictEqual(open.get(path.join(tmp, 'Notebooks')), 1);
      assert.strictEqual(open.get(tmp), 0);
    });

    // macOS: a watch started or stopped restarts the stream every watch shares, losing its events
    // (#20); every tree is read again shortly after. Here no event arrives at all.
    if (recursive) {
      test('finds what a watch change lost by reading again, even a top folder made meanwhile', async () => {
        const silent = { close: () => undefined };
        await start('Notebooks', { watch: () => silent });
        write('Notebooks/Clean/Clean.py');
        const other = watchFolderTree({ root: path.join(tmp, 'Other'), depth: 0, match: () => true, onEvent: () => undefined, onError: () => undefined, recursive, watch: () => silent });
        try {
          await seen('create Notebooks/Clean/Clean.py');
          write('Notebooks/Load/Load.py');
          other.dispose(); // a watch stopped
          await seen('create Notebooks/Load/Load.py');
        } finally {
          other.dispose();
        }
      });
    }

    test('reports nothing once disposed', async () => {
      await start('Notebooks');
      watcher?.dispose();
      write('Notebooks/Clean/Clean.py');
      await quiet();
      assert.deepStrictEqual(events, []);
    });
  });
}
