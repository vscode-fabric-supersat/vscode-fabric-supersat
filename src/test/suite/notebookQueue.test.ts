// The per-notebook queue (`notebooks/notebookQueue.ts`) and the record of known file texts
// (`notebooks/knownText.ts`) that tell watcher events apart: both without `vscode`.
import * as assert from 'assert';
import { KnownText, noteWrite } from '../../notebooks/knownText';
import { NotebookQueue } from '../../notebooks/notebookQueue';

/** A promise and the function that resolves it. */
function gate<T = void>(): { promise: Promise<T>; open: (value: T) => void } {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

suite('Known file texts: own writes and saves told apart from outside changes', () => {
  test('a text the extension wrote is known to every watcher, however late its event; another text isn’t', () => {
    const [a, b] = [new KnownText(), new KnownText()];
    try {
      noteWrite('file:/a.yaml', 'names: 1\n');
      for (const known of [a, b]) {
        assert.ok(known.isKnown('file:/a.yaml', 'names: 1\n'));
        assert.ok(!known.isKnown('file:/a.yaml', 'names: 2\n'), 'changed since: from outside');
        assert.ok(!known.isKnown('file:/b.yaml', 'names: 1\n'), 'another file');
      }
    } finally {
      a.dispose();
      b.dispose();
    }
  });

  test('a deleted file is known as deleted; a change one watcher handled is still new to another', () => {
    const [a, b] = [new KnownText(), new KnownText()];
    try {
      noteWrite('file:/a.yaml', undefined);
      assert.ok(a.isKnown('file:/a.yaml', undefined));
      assert.ok(!a.isKnown('file:/a.yaml', ''), 'an empty file isn’t a deleted one');
      a.note('file:/a.py', 'checked out');
      assert.ok(a.isKnown('file:/a.py', 'checked out'));
      assert.ok(!b.isKnown('file:/a.py', 'checked out'));
    } finally {
      a.dispose();
      b.dispose();
    }
  });

  test('a disposed watcher no longer gets the extension’s writes', () => {
    const a = new KnownText();
    a.dispose();
    noteWrite('file:/a.yaml', 'x');
    assert.ok(!a.isKnown('file:/a.yaml', 'x'));
  });
});

suite('Notebook queue: one task at a time per notebook; renames never deadlock a refresh', () => {
  test('tasks for one notebook (ignoring case) run one at a time, in order; other notebooks run at once', async () => {
    const queue = new NotebookQueue();
    const order: string[] = [];
    const first = gate();
    const a = queue.run('Load', 'save', async () => {
      order.push('save starts');
      await first.promise;
      order.push('save ends');
    });
    const b = queue.run('load', 'check', async () => void order.push('check'));
    const other = queue.run('Clean', 'check', async () => void order.push('other notebook'));
    await other;
    assert.deepStrictEqual(order, ['save starts', 'other notebook']);
    first.open();
    await Promise.all([a, b]);
    assert.deepStrictEqual(order, ['save starts', 'other notebook', 'save ends', 'check']);
  });

  test('a rename for a notebook whose task waits on the items cache runs at once; the task waits for it, then is done again', async () => {
    const queue = new NotebookQueue();
    const refreshed = gate();
    const order: string[] = [];
    let attempts = 0;
    const cache = { refresh: () => refreshed.promise };
    const task = queue.run('Load', 'check', async (unit) => {
      attempts++;
      order.push(`check ${attempts} reads`);
      if (attempts === 1) {
        await unit.cache(cache).refresh();
      }
      order.push(`check ${attempts} compares${unit.changed() ? ' (changed)' : ''}`);
      return attempts;
    });
    await tick();
    // The refresh tells its rename listener, which must not wait for the queue.
    const rename = queue.forRename('Load', 'a rename', async () => void order.push('rename'));
    assert.ok('now' in rename, 'run at once');
    await rename.now;
    refreshed.open();
    assert.strictEqual(await task, 2, 'done again, from the files as the rename left them');
    assert.deepStrictEqual(order, ['check 1 reads', 'rename', 'check 1 compares (changed)', 'check 2 reads', 'check 2 compares']);
  });

  test('a task’s cache call returns only after a rename it let run has ended', async () => {
    const queue = new NotebookQueue();
    const renaming = gate();
    const order: string[] = [];
    let renameNow: Promise<void> | undefined;
    const cache = {
      // As a refresh does: it calls the rename listener and waits for it, then the call returns.
      refresh: async () => {
        const run = queue.forRename('Load', 'a rename', async () => {
          await renaming.promise;
          order.push('rename ends');
        });
        renameNow = 'now' in run ? run.now : undefined;
        setTimeout(() => renaming.open(), 20);
        order.push('refresh returns');
      },
    };
    await queue.run('Load', 'check', async (unit) => {
      if (!order.length) {
        await unit.cache(cache).refresh();
      }
      order.push('check goes on');
    });
    assert.ok(renameNow, 'the rename ran at once');
    assert.deepStrictEqual(order, ['refresh returns', 'rename ends', 'check goes on', 'check goes on'], 'then done again, as the rename changed its notebook');
  });

  test('a rename runs in the queue (waited for) when nothing is queued; after the busy task (not waited for) otherwise', async () => {
    const queue = new NotebookQueue();
    const free = queue.forRename('Load', 'a rename', async () => 'renamed');
    assert.ok('now' in free);
    assert.strictEqual(await free.now, 'renamed');

    const writing = gate();
    const order: string[] = [];
    const save = queue.run('Load', 'save', async () => {
      await writing.promise;
      order.push('save');
    });
    await tick();
    const busy = queue.forRename('Load', 'a rename', async () => void order.push('rename'));
    assert.ok('later' in busy, 'not waited for: the save may be waiting for something the refresh holds up');
    const check = queue.run('Load', 'check', async () => void order.push('check'));
    writing.open();
    await Promise.all([save, busy.later, check, queue.settled()]);
    assert.deepStrictEqual(order, ['save', 'rename', 'check'], 'tasks queued after the rename see it');
  });

  test('an error from a task the rename changed is retried; on the last attempt (final) it is thrown', async () => {
    const queue = new NotebookQueue();
    const finals: boolean[] = [];
    const failing = queue.run(
      'Load',
      'apply',
      async (unit) => {
        finals.push(unit.final);
        await unit.cache({ refresh: async () => void queue.forRename('Load', 'a rename', async () => undefined) }).refresh();
        throw new Error('Load.py changed meanwhile');
      },
      { retries: 1 },
    );
    await assert.rejects(failing, /changed meanwhile/);
    assert.deepStrictEqual(finals, [false, true]);
    await assert.rejects(queue.run('Load', 'apply', async () => Promise.reject(new Error('real')), { retries: 2 }), /real/, 'not retried without a rename');
  });

  test('busy says whether anything is running or queued for the notebook', async () => {
    const queue = new NotebookQueue();
    const g = gate();
    const task = queue.run('Load', 'save', () => g.promise);
    assert.ok(queue.busy('LOAD'));
    assert.ok(!queue.busy('Clean'));
    g.open();
    await task;
  });
});
