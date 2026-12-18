// Speedups, diagnostics, sync state, workspace metadata, the format test and comparing with a workspace.
import * as assert from 'assert';
import * as vscode from 'vscode';
import { ID_PREFIX } from '../../constants';
import { showReport } from '../../features/workspaceTools';
import { FabricClient, type Item, type Notebook } from '../../fabric/client';
import { checkNotebookFormats, firstJsonDifference, hasFailure, renderFormatReport, replaceIds } from '../../notebooks/formatTest';
import { ReferenceMapper } from '../../notebooks/references';
import { CANCELLED_ERROR, fetchNotebookSources, type RemoteNotebook, summarizeNotebook } from '../../notebooks/remote';
import { toBase64 } from '../../util/base64';
import { mapLimit } from '../../util/concurrency';
import { ask, notify } from '../../util/notify';
import {
  appendCapped,
  flushDiagnostics,
  noteOutcome,
  type Outcome,
  recordHistory,
  recordRequest,
  type RequestRecord,
  setDiagnosticsTarget,
  setWriteFailureReporter,
  summaryLine,
  withActivity,
} from '../../util/diagnostics';
import { collectWorkspaceMetadata, compareWithLocal, renderMetadataMarkdown } from '../../workspace/metadata';
import {
  changedSinceSync,
  forgetSync,
  hashText,
  readSyncState,
  recordSync,
  workspaceFolderName,
  workspaceStateDir,
} from '../../workspace/state';
import { FABRIC_CICD_EXAMPLE_PY } from './fixtures/fabricSamples';
import { MemFs } from './memFs';
import { PYSPARK_PORTAL_NEW, PYTHON_PORTAL_TSQL_LAKEHOUSE, TSQL_PORTAL_ENDPOINT } from './fixtures/fabric';

const notebook = (id: string, displayName: string): Notebook => ({ id, displayName, type: 'Notebook', workspaceId: 'w1' });
const remote = (name: string, gitText: string | undefined, ipynbText?: string, gitPath = 'notebook-content.py'): RemoteNotebook => ({
  notebook: notebook(`id-${name}`, name),
  gitPath,
  gitText,
  ipynbText,
});

suite('mapLimit', () => {
  test('runs at most `limit` at once and returns results in order', async () => {
    let running = 0;
    let most = 0;
    const results = await mapLimit([30, 10, 20, 5, 15], 2, async (ms, i) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, ms));
      running--;
      return i * 10;
    });
    assert.deepStrictEqual(results, [0, 10, 20, 30, 40]);
    assert.strictEqual(most, 2);
  });

  test('skips items not yet started once cancelled', async () => {
    let cancelled = false;
    const results = await mapLimit([1, 2, 3, 4], 1, async (n) => {
      if (n === 2) {
        cancelled = true;
      }
      return n;
    }, () => cancelled);
    assert.deepStrictEqual(results, [1, 2, undefined, undefined]);
  });
});

suite('Fabric request diagnostics', () => {
  test('the client reports each request and each long-running operation, without tokens', async () => {
    const records: RequestRecord[] = [];
    const responses = [
      new Response(null, { status: 202, headers: { Location: 'https://api.fabric.microsoft.com/v1/operations/op1', 'Retry-After': '2' } }),
      new Response(JSON.stringify({ status: 'Succeeded' }), { status: 200 }),
    ];
    const client = new FabricClient({
      getToken: async () => 'secret-token',
      fetch: (async () => responses.shift()!) as typeof fetch,
      delay: async () => undefined,
      onRequest: (r) => records.push(r),
    });
    await client.updateNotebookDefinition('w1', 'n1', { parts: [] });
    assert.deepStrictEqual(
      records.map((r) => [r.kind, r.method, r.url, r.status, r.retryAfterMs, r.polls, r.waitedMs]),
      [
        ['request', 'POST', 'api.fabric.microsoft.com/v1/workspaces/w1/notebooks/n1/updateDefinition', 202, 2000, undefined, undefined],
        ['request', 'GET', 'api.fabric.microsoft.com/v1/operations/op1', 200, undefined, undefined, undefined],
        ['operation', 'POST', 'api.fabric.microsoft.com/v1/workspaces/w1/notebooks/n1/updateDefinition', undefined, undefined, 1, 2000],
      ],
    );
    assert.ok(!JSON.stringify(records).includes('secret-token'));
  });

  test('a command’s requests are summarised in one line', async () => {
    let line = '';
    await withActivity(
      'Download All Notebooks',
      async () => {
        recordRequest({ kind: 'request', method: 'POST', url: 'x', status: 202, ms: 100, inFlight: 12 });
        recordRequest({ kind: 'throttle', method: 'POST', url: 'x', ms: 5000, bucket: 'platform', reason: 'rate', ratePerSecond: 2.5, burst: 90 });
        recordRequest({ kind: 'throttle', method: 'POST', url: 'x', ms: 3000, bucket: 'platform', reason: 'rate', ratePerSecond: 1.25, burst: 45 });
        recordRequest({ kind: 'throttle', method: 'GET', url: 'x', ms: 10_000, bucket: 'operations', reason: 'capacity', ratePerSecond: 5, burst: 180 });
        recordRequest({ kind: 'request', method: 'POST', url: 'x', status: 429, ms: 100, attempt: 2, inFlight: 7 });
        recordRequest({ kind: 'operation', method: 'POST', url: 'x', ms: 5000, polls: 2, waitedMs: 4000 });
      },
      (_summary, text) => (line = text),
    );
    assert.match(
      line,
      /^Finished Download All Notebooks: 2 requests, 1 long-running operation, up to 12 at once, throttled by Fabric 2 times \(requests paused 8s, rate lowered to 1.25\/s\), Fabric capacity overloaded 1 time \(requests paused 10s\), 1 retried after throttling, \d+(\.\d)?s, of which 4s waiting on Fabric/,
    );
    assert.strictEqual(
      summaryLine({ name: 'X', ms: 372_000, requests: 74, operations: 37, waitedMs: 290_000, retries: 0 }),
      'X: 74 requests, 37 long-running operations, 6m12s, of which 4m50s waiting on Fabric (summed over concurrent requests)',
    );
  });
});

suite('Command log lines', () => {
  test('every command logs "Starting …" then "Finished …", with requests or just its duration', async () => {
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    await withActivity('Select Workspace', async () => undefined, (_s, line) => log(line), log);
    await withActivity(
      'Delete All Notebooks in Workspace',
      async () => recordRequest({ kind: 'request', method: 'DELETE', url: 'x', status: 200, ms: 5 }),
      (_s, line) => log(line),
      log,
    );
    assert.strictEqual(lines[0], 'Starting Select Workspace…');
    assert.match(lines[1], /^Finished Select Workspace: \d+(\.\d)?s$/);
    assert.strictEqual(lines[2], 'Starting Delete All Notebooks in Workspace…');
    assert.match(lines[3], /^Finished Delete All Notebooks in Workspace: 1 request, \d+(\.\d)?s$/);
    await flushDiagnostics();
  });

  test('a command that throws is logged as failed, and the error still reaches the caller', async () => {
    const lines: string[] = [];
    await assert.rejects(
      withActivity('Sign In to Fabric', async () => { throw new Error('nope'); }, (_s, line) => lines.push(line), (line) => lines.push(line)),
      /nope/,
    );
    assert.strictEqual(lines[0], 'Starting Sign In to Fabric…');
    assert.match(lines[1], /^Finished Sign In to Fabric \(failed\): \d+(\.\d)?s$/);
  });

  test('a command that reports its own error says how it ended, the worst noted counting', async () => {
    const lines: string[] = [];
    const run = (name: string, outcomes: Outcome[]) =>
      withActivity(name, async () => outcomes.forEach((o) => noteOutcome(name, o)), (_s, line) => lines.push(line));
    await run('Delete Environment', ['could not proceed']);
    await run('Upload Notebook', ['cancelled', 'failed', 'could not proceed']);
    await run('Select Workspace', ['cancelled']);
    // Another command's title (e.g. a button's, after its command ended) changes nothing.
    await withActivity('Compare Notebook with Workspace', async () => noteOutcome('Publish Environment', 'failed'), (_s, line) => lines.push(line));
    assert.match(lines[0], /^Finished Delete Environment \(could not proceed\): /);
    assert.match(lines[1], /^Finished Upload Notebook \(failed\): /);
    assert.match(lines[2], /^Finished Select Workspace \(cancelled\): /);
    assert.match(lines[3], /^Finished Compare Notebook with Workspace: /);
  });
});

suite('Overlapping commands', () => {
  test('requests count towards the latest command still running, whatever order commands finish in', async () => {
    const summaries: Record<string, number> = {};
    const report = (s: { name: string; requests: number }) => (summaries[s.name] = s.requests);
    const request = () => recordRequest({ kind: 'request', method: 'GET', url: 'x', status: 200, ms: 1 });
    let finishA!: () => void;
    let finishB!: () => void;
    const a = withActivity('A', () => new Promise<void>((r) => (finishA = r)).then(request), report);
    request(); // A
    const b = withActivity('B', () => new Promise<void>((r) => (finishB = r)).then(request), report);
    request(); // B, the latest running
    finishA(); // A's last request goes to B (still the latest running); then A finishes first.
    await a;
    request(); // B: A has finished
    finishB();
    await b;
    // With nothing running, requests count towards no command (not a finished one).
    request();
    assert.deepStrictEqual(summaries, { A: 1, B: 4 });
    await flushDiagnostics(); // Don't leave the queued lines for another test.
  });
});

suite('Fetching notebooks from Fabric', () => {
  const definition = (path: string, text: string) =>
    new Response(JSON.stringify({ definition: { parts: [{ path, payload: toBase64(new TextEncoder().encode(text)), payloadType: 'InlineBase64' }] } }));

  test('a notebook’s two exports are fetched at once, and the client’s limit caps the requests running', async () => {
    let running = 0;
    let most = 0;
    const client = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      maxConcurrentRequests: 3,
      fetch: (async (input: RequestInfo | URL) => {
        running++;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        return String(input).includes('format=ipynb') ? definition('notebook-content.ipynb', PYSPARK_PORTAL_NEW.ipynb) : definition('notebook-content.py', PYSPARK_PORTAL_NEW.py!);
      }) as typeof fetch,
    });
    const notebooks = [notebook('a', 'A'), notebook('b', 'B'), notebook('c', 'C')];
    // Two notebooks at a time, two exports each: four requests would run, but the client allows three.
    const results = await fetchNotebookSources(client, 'w1', notebooks, { source: 'both', concurrency: 2 });
    assert.strictEqual(most, 3);
    assert.ok(results.every((r) => r.gitText === PYSPARK_PORTAL_NEW.py! && r.ipynbText === PYSPARK_PORTAL_NEW.ipynb));
  });

  test('cancelling returns every notebook: those not reached are marked cancelled, not left out', async () => {
    let cancelled = false;
    const client = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async () => {
        cancelled = true; // The user cancels while the first notebook is being fetched.
        return definition('notebook-content.py', PYSPARK_PORTAL_NEW.py!);
      }) as typeof fetch,
    });
    const results = await fetchNotebookSources(client, 'w1', [notebook('a', 'A'), notebook('b', 'B')], { isCancelled: () => cancelled });
    assert.deepStrictEqual(
      results.map((r) => [r.notebook.displayName, r.gitText !== undefined, r.cancelled ?? false]),
      [['A', true, false], ['B', false, true]],
    );
    assert.strictEqual(results[1].error, CANCELLED_ERROR);
  });
});

suite('Local diagnostic files, history and sync state', () => {
  const memFs = new MemFs();
  let registration: vscode.Disposable;
  let run = 0;
  let root: vscode.Uri;
  const text = (uri: vscode.Uri) => memFs.text(uri.path);

  suiteSetup(() => {
    registration = vscode.workspace.registerFileSystemProvider('fss-diag-test', memFs);
  });
  suiteTeardown(() => {
    setDiagnosticsTarget();
    registration.dispose();
  });
  setup(async () => {
    root = vscode.Uri.parse(`fss-diag-test:/project${++run}`);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(root, '.fabric-supersat'));
  });

  test('requests and history are appended as JSON lines in .fabric-supersat', async () => {
    const dir = vscode.Uri.joinPath(root, '.fabric-supersat');
    setDiagnosticsTarget(async () => dir);
    recordRequest({ kind: 'request', method: 'GET', url: 'api.fabric.microsoft.com/v1/workspaces', status: 200, ms: 42 });
    await withActivity(
      'Upload Notebook',
      async () =>
        recordHistory({ action: 'upload', kind: 'notebook', item: 'Load', workspace: 'Sales (dev)', result: 'updated', replaced: ['Lakehouse "Bronze": a → b'] }),
      () => undefined,
    );
    await flushDiagnostics();
    const request = JSON.parse(text(vscode.Uri.joinPath(dir, 'diagnostics', 'requests.jsonl'))!.trim());
    assert.strictEqual(request.url, 'api.fabric.microsoft.com/v1/workspaces');
    assert.ok(request.time);
    const history = JSON.parse(text(vscode.Uri.joinPath(dir, 'diagnostics', 'history.jsonl'))!.trim());
    assert.deepStrictEqual({ ...history, time: undefined }, {
      time: undefined,
      command: 'Upload Notebook',
      action: 'upload',
      kind: 'notebook',
      item: 'Load',
      workspace: 'Sales (dev)',
      result: 'updated',
      replaced: ['Lakehouse "Bronze": a → b'],
    });
  });

  test('every notification and every answer to a question is in the log file', async () => {
    const dir = vscode.Uri.joinPath(root, '.fabric-supersat');
    setDiagnosticsTarget(async () => dir);
    const window = vscode.window as { -readonly [K in keyof typeof vscode.window]: (typeof vscode.window)[K] };
    const original = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage };
    window.showWarningMessage = (async (_message: string, options: vscode.MessageOptions) => (options.modal ? 'Both' : undefined)) as typeof window.showWarningMessage;
    window.showInformationMessage = (async () => undefined) as typeof window.showInformationMessage;
    try {
      notify('warning', 'Environment "Shared" wasn\'t deleted in Sales: Fabric refused.');
      notify('info', 'Shown and logged by reportError already.', [], undefined, { logged: true });
      assert.strictEqual(await ask('warning', 'Delete environment "Shared"?', { modal: true, detail: 'Not logged' }, 'Both', 'Local Only'), 'Both');
      assert.strictEqual(await ask('info', 'Open it?', {}, 'Open'), undefined);
    } finally {
      Object.assign(window, original);
    }
    await flushDiagnostics();
    const log = text(vscode.Uri.joinPath(dir, 'diagnostics', 'fabric-supersat.log')) ?? '';
    assert.match(log, /\[warn\] Environment "Shared" wasn't deleted in Sales: Fabric refused\.\n/);
    assert.ok(!log.includes('Shown and logged by reportError already.'));
    assert.match(log, /\[info\] Asked: Delete environment "Shared"\? → Both\n/);
    assert.match(log, /\[info\] Asked: Open it\? → dismissed\n/);
    assert.ok(!log.includes('Not logged'));
  });

  test('a log file started when the last passed its cap says where the lines before are', async () => {
    const dir = vscode.Uri.joinPath(root, '.fabric-supersat');
    const file = vscode.Uri.joinPath(dir, 'diagnostics', 'fabric-supersat.log');
    const continued = 'Continued from fabric-supersat.log.1\n';
    await appendCapped(dir, file, 'Starting Delete Environment…\n', 40, continued);
    await appendCapped(dir, file, 'Finished Delete Environment: 1 request\n', 40, continued);
    assert.strictEqual(text(file.with({ path: `${file.path}.1` })), 'Starting Delete Environment…\n');
    assert.strictEqual(text(file), `${continued}Finished Delete Environment: 1 request\n`);
  });

  test('lines that can\'t be written are said so in the Output channel, once while it keeps failing the same way', async () => {
    const reported: string[] = [];
    const previous = setWriteFailureReporter((message) => reported.push(message));
    setDiagnosticsTarget(async () => vscode.Uri.parse('fss-no-such-scheme:/project/.fabric-supersat'));
    try {
      recordHistory({ action: 'delete', kind: 'environment', item: 'Shared', workspace: 'Sales', result: 'deleted' });
      await flushDiagnostics();
      recordHistory({ action: 'delete', kind: 'environment', item: 'Other', workspace: 'Sales', result: 'deleted' });
      await flushDiagnostics();
    } finally {
      setWriteFailureReporter(previous);
    }
    assert.deepStrictEqual(reported, ['Couldn\'t write fss-no-such-scheme:/project/.fabric-supersat/diagnostics/history.jsonl, so 1 line is missing from it']);
  });

  test('nothing is written without a target (no folder, untrusted, or logging off)', async () => {
    setDiagnosticsTarget(async () => undefined);
    recordRequest({ kind: 'request', method: 'GET', url: 'x', status: 200, ms: 1 });
    await flushDiagnostics();
    assert.strictEqual(text(vscode.Uri.joinPath(root, '.fabric-supersat', 'diagnostics', 'requests.jsonl')), undefined);
  });

  test('a file that would pass its cap is moved to <name>.1 and a new one started', async () => {
    const dir = vscode.Uri.joinPath(root, '.fabric-supersat');
    const file = vscode.Uri.joinPath(dir, 'diagnostics', 'test.log');
    await appendCapped(dir, file, 'aaaaaaaaaa\n', 16);
    await appendCapped(dir, file, 'bbbb\n', 16);
    await appendCapped(dir, file, 'cccccccccc\n', 16);
    assert.strictEqual(text(file), 'cccccccccc\n');
    assert.strictEqual(text(file.with({ path: `${file.path}.1` })), 'aaaaaaaaaa\nbbbb\n');
  });

  test('sync state: notebooks changed since last synced with a workspace', async () => {
    await recordSync(root, 'Sales (dev)', 'Load', 'v1', 'download');
    await Promise.all([recordSync(root, 'Sales (dev)', 'B', 'b', 'upload'), recordSync(root, 'Sales (dev)', 'A', 'a', 'upload')]);
    const state = await readSyncState(root, 'Sales (dev)');
    assert.deepStrictEqual(Object.keys(state.notebooks), ['A', 'B', 'Load'], 'concurrent updates all kept, sorted');
    assert.strictEqual(state.notebooks.Load.hash, await hashText('v1'));
    assert.strictEqual(await changedSinceSync(state, 'Load', 'v1'), false);
    assert.strictEqual(await changedSinceSync(state, 'Load', 'v2'), true);
    assert.strictEqual(await changedSinceSync(state, 'Never synced', 'x'), true);
    // Line endings don't count (a local file may have CRLF on Windows).
    await recordSync(root, 'Sales (dev)', 'Multi', 'a\nb\n', 'download');
    const after = await readSyncState(root, 'Sales (dev)');
    assert.strictEqual(await changedSinceSync(after, 'Multi', 'a\r\nb\r\n'), false);
    assert.deepStrictEqual(await readSyncState(root, 'Other'), { notebooks: {}, environments: {}, dataflows: {} }, 'per workspace');
    assert.ok(text(vscode.Uri.joinPath(workspaceStateDir(root, 'Sales (dev)'), 'sync-state.json')));
  });

  test('sync state: changes made while a write is under way share the next write; none are lost', async () => {
    let writes = 0;
    const listener = memFs.onDidChangeFile((events) => {
      writes += events.filter((e) => e.uri.path.endsWith('/sync-state.json') && e.type !== vscode.FileChangeType.Deleted).length;
    });
    // Calls made while a write is under way, as on a disk: the first write is held until every
    // call has been made (hashing 100 notebooks takes a few milliseconds).
    const whileWriting = async (calls: () => Promise<unknown>) => {
      const release = memFs.holdWrites();
      const done = calls();
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      await done;
    };
    try {
      const names = Array.from({ length: 100 }, (_, i) => `NB ${String(i).padStart(3, '0')}`);
      await whileWriting(() => Promise.all(names.map((name) => recordSync(root, 'Bulk', name, name, 'download'))));
      assert.ok(writes <= 3, `100 records took ${writes} writes`);
      assert.deepStrictEqual(Object.keys((await readSyncState(root, 'Bulk')).notebooks), names);

      // As Delete All does: each notebook forgotten as its DELETE returns, plus one never recorded.
      writes = 0;
      await whileWriting(() => Promise.all([...names.slice(1), 'Never recorded'].map((name) => forgetSync(root, 'Bulk', name.toLowerCase()))));
      assert.ok(writes <= 3, `100 deletions took ${writes} writes`);
      assert.deepStrictEqual(Object.keys((await readSyncState(root, 'Bulk')).notebooks), [names[0]]);

      // Changes arriving one after another, each after the last write finished, each still write.
      writes = 0;
      await recordSync(root, 'Bulk', 'Late 1', 'x', 'upload');
      await recordSync(root, 'Bulk', 'Late 2', 'y', 'upload');
      assert.strictEqual(writes, 2);
      // Nothing to change: nothing written.
      writes = 0;
      await forgetSync(root, 'Bulk', 'Never recorded');
      assert.strictEqual(writes, 0);
    } finally {
      listener.dispose();
    }
  });

  test('workspace names become safe folder names', () => {
    assert.strictEqual(workspaceFolderName('Sales (dev)'), 'Sales (dev)');
    assert.strictEqual(workspaceFolderName('A/B: "C"?'), 'A%2FB%3A %22C%22%3F');
    assert.strictEqual(workspaceFolderName('100% done.'), '100%25 done%2E');
    assert.strictEqual(workspaceFolderName('..'), '.%2E');
  });
});

suite('Notebook summaries and the format test', () => {
  test('summarises a notebook’s language and references from its header', () => {
    assert.deepStrictEqual(summarizeNotebook('notebook-content.py', FABRIC_CICD_EXAMPLE_PY), {
      language: 'PySpark',
      kernel: 'synapse_pyspark',
      cells: 1,
      defaultLakehouse: {
        id: '00000000-0000-0000-0000-000000000009',
        name: 'WithoutSchema',
        workspaceId: '00000000-0000-0000-0000-000000000010',
      },
      otherLakehouses: [],
      environment: undefined,
      warehouses: [],
    });
    assert.strictEqual(summarizeNotebook('notebook-content.py', PYTHON_PORTAL_TSQL_LAKEHOUSE.py!).language, 'Python');
    assert.strictEqual(summarizeNotebook('notebook-content.sql', '-- Fabric notebook source\n').language, 'Spark SQL');
  });

  test('real Fabric exports pass every check', async () => {
    for (const [py, ipynb] of [
      [PYTHON_PORTAL_TSQL_LAKEHOUSE.py!, PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb],
      [PYSPARK_PORTAL_NEW.py!, PYSPARK_PORTAL_NEW.ipynb],
    ]) {
      const result = await checkNotebookFormats(remote('N', py, ipynb));
      assert.deepStrictEqual(
        result.checks.map((c) => [c.id, c.status]),
        [
          ['supported', 'pass'],
          ['pyRoundTrip', 'pass'],
          ['pyFromIpynb', 'pass'],
          ['ipynbFromPy', 'pass'],
          ['references', 'skip'],
          ['knownContent', 'pass'],
        ],
      );
      assert.ok(!hasFailure(result));
    }
  });

  test('a mismatch fails with the first difference; a T-SQL notebook is skipped', async () => {
    const result = await checkNotebookFormats(remote('Mixed', PYSPARK_PORTAL_NEW.py!, PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb));
    const fromIpynb = result.checks.find((c) => c.id === 'pyFromIpynb')!;
    assert.strictEqual(fromIpynb.status, 'fail');
    assert.match(fromIpynb.detail!, /^First difference at line \d+/);
    assert.ok(hasFailure(result));

    const sqlHeader = '-- Fabric notebook source\n\n-- METADATA ********************\n\n-- META {\n-- META   "kernel_info": {\n-- META     "name": "sqldatawarehouse"\n-- META   }\n-- META }\n';
    const tsql = await checkNotebookFormats(remote('Report', sqlHeader, TSQL_PORTAL_ENDPOINT.ipynb, 'notebook-content.sql'));
    assert.deepStrictEqual(tsql.checks.map((c) => c.status), ['pass', 'skip', 'skip', 'skip', 'skip', 'skip']);
    assert.match(tsql.checks[1].detail!, /T-SQL/);
    assert.strictEqual(tsql.language, 'T-SQL');

    // The two exports disagreeing about T-SQL is itself a failure.
    const disagree = await checkNotebookFormats(remote('Report', '-- Fabric notebook source\n', TSQL_PORTAL_ENDPOINT.ipynb, 'notebook-content.sql'));
    assert.strictEqual(disagree.checks[0].status, 'fail');
    assert.match(disagree.checks[0].detail!, /Download decides from the Git-format file/);
  });

  test('unknown header keys and cell types are reported as a warning', async () => {
    const py = PYSPARK_PORTAL_NEW.py!.replace('# META   "kernel_info"', '# META   "future_key": 1,\n# META   "kernel_info"');
    const ipynb = JSON.stringify({ ...JSON.parse(PYSPARK_PORTAL_NEW.ipynb), cells: [...JSON.parse(PYSPARK_PORTAL_NEW.ipynb).cells, { cell_type: 'raw', source: 'x', metadata: {} }] });
    const result = await checkNotebookFormats(remote('Future', py, ipynb));
    const known = result.checks.find((c) => c.id === 'knownContent')!;
    assert.strictEqual(known.status, 'warn');
    assert.match(known.detail!, /Header keys in notebook-content\.py that aren't known.*: future_key\./);
    assert.match(known.detail!, /Cell types in the \.ipynb .*: raw \(1\)/);
    // Generating the .py from that .ipynb is refused (raw cell), which is a failure.
    assert.strictEqual(result.checks.find((c) => c.id === 'pyFromIpynb')?.status, 'fail');
  });

  test('uploading back to its own workspace: references check', async () => {
    const own = new ReferenceMapper(async () => [{ id: '00000000-0000-0000-0000-000000000009', displayName: 'WithoutSchema' }], '00000000-0000-0000-0000-000000000010');
    const result = await checkNotebookFormats(remote('Example', FABRIC_CICD_EXAMPLE_PY), own);
    assert.strictEqual(result.checks.find((c) => c.id === 'references')?.status, 'pass');
  });

  test('IDs in samples are replaced consistently; all zeros are kept', () => {
    const a = 'x 6EFD09F3-db4a-492f-a66f-0b3690985ea9 y dff2733d-8f28-47e4-a50f-484472a0ce79 00000000-0000-0000-0000-000000000000';
    const b = '"6efd09f3-db4a-492f-a66f-0b3690985ea9"';
    assert.deepStrictEqual(replaceIds([a, b]), [
      'x 00000000-0000-0000-0000-000000000001 y 00000000-0000-0000-0000-000000000002 00000000-0000-0000-0000-000000000000',
      '"00000000-0000-0000-0000-000000000001"',
    ]);
  });

  test('the report summarises results and details each failure', async () => {
    const results = [
      await checkNotebookFormats(remote('Good', PYSPARK_PORTAL_NEW.py!, PYSPARK_PORTAL_NEW.ipynb)),
      await checkNotebookFormats(remote('Bad', PYSPARK_PORTAL_NEW.py!, PYTHON_PORTAL_TSQL_LAKEHOUSE.ipynb)),
      await checkNotebookFormats({ notebook: notebook('x', 'Gone'), error: '404 Not Found' }),
    ];
    const report = renderFormatReport('Sales (dev)', '2026-11-14T00:00:00Z', results);
    assert.match(report, /^# Notebook format test: Sales \\\(dev\\\)/, 'the workspace name is shown as it is (escaped)');
    assert.match(report, /- Notebooks: 3\n- All checks passed: 1\n- With warnings: 0\n- With failures: 2/);
    assert.match(report, /\| Good \| PySpark \| ✅ \| ✅ \| ✅ \| ✅ \| – \|/);
    assert.match(report, /### Bad[\s\S]*❌ \*\*\.py generated from \.ipynb matches Fabric’s \.py\*\*/);
    assert.match(report, /### Gone\n\nNot fetched: 404 Not Found/);
  });

  test('a cancelled run: unchecked notebooks aren’t failures, and the report says it’s incomplete', async () => {
    const results = [
      await checkNotebookFormats(remote('Good', PYSPARK_PORTAL_NEW.py!, PYSPARK_PORTAL_NEW.ipynb)),
      await checkNotebookFormats({ notebook: notebook('y', 'Later'), error: CANCELLED_ERROR, cancelled: true }),
    ];
    assert.ok(!hasFailure(results[1]));
    assert.strictEqual(results[1].cancelled, true);
    const report = renderFormatReport('Sales', '2026-11-15T00:00:00Z', results);
    assert.match(report, /- All checks passed: 1\n- With warnings: 0\n- With failures: 0\n- Not checked \(cancelled\): 1/);
    assert.match(report, /\*\*The run was cancelled\*\*: 1 of 2 notebooks weren't checked\. The samples from the previous run were kept/);
    assert.match(report, /\| Later \| – cancelled \|/);
    assert.doesNotMatch(report, /### Later/);
  });

  test('JSON differences name the path', () => {
    assert.strictEqual(firstJsonDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), undefined);
    assert.strictEqual(firstJsonDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }), '$.a[1].b: Fabric has 2, generated has 3');
    assert.strictEqual(firstJsonDifference({ a: 1 }, {}), '$.a: Fabric has 1, generated has missing');
    // Fabric's .ipynb says "lakehouse": null where its .py (and so the generated .ipynb) leaves it out.
    assert.strictEqual(firstJsonDifference({ metadata: { dependencies: { lakehouse: null } } }, { metadata: { dependencies: {} } }), undefined);
    assert.strictEqual(firstJsonDifference({ metadata: { dependencies: null } }, { metadata: {} }), undefined);
    // Elsewhere, null and missing still differ.
    assert.strictEqual(firstJsonDifference({ cells: [{ execution_count: null }] }, { cells: [{}] }), '$.cells[0].execution_count: Fabric has null, generated has missing');
    // A cell's metadata: Fabric's null (a notebook made through the API) is the generated {}; anything in it still counts.
    assert.strictEqual(firstJsonDifference({ cells: [{ metadata: null }] }, { cells: [{ metadata: {} }] }), undefined);
    assert.strictEqual(firstJsonDifference({ cells: [{ metadata: null }] }, { cells: [{ metadata: { tags: [] } }] }), '$.cells[0].metadata: Fabric has null, generated has {"tags":[]}');
    assert.strictEqual(firstJsonDifference({ metadata: null }, { metadata: {} }), '$.metadata: Fabric has null, generated has {}');
  });
});

suite('Workspace metadata and comparing with local notebooks', () => {
  const items: Item[] = [
    { id: 'nb1', displayName: 'Example', type: 'Notebook', workspaceId: 'ws', folderId: 'f2' },
    { id: 'nb2', displayName: 'Fabric Only', type: 'Notebook', workspaceId: 'ws' },
    { id: '00000000-0000-0000-0000-000000000009', displayName: 'WithoutSchema', type: 'Lakehouse', workspaceId: 'ws', description: 'Raw | data' },
    { id: 'wh1', displayName: 'Sales DW', type: 'Warehouse', workspaceId: 'ws' },
  ];
  /** Fabric's Git-format export (what metadata and compare fetch). */
  const definition = (py: string) => ({
    definition: { parts: [{ path: 'notebook-content.py', payload: toBase64(new TextEncoder().encode(py)), payloadType: 'InlineBase64' }] },
  });
  const routes: Record<string, unknown> = {
    'GET /v1/workspaces/ws': { id: 'ws', displayName: 'Sales', type: 'Workspace', capacityId: 'cap1' },
    'GET /v1/workspaces/ws/items': { value: items },
    'GET /v1/workspaces/ws/folders': { value: [{ id: 'f1', displayName: 'Bronze' }, { id: 'f2', displayName: 'Loads', parentFolderId: 'f1' }] },
    'GET /v1/workspaces/ws/lakehouses/00000000-0000-0000-0000-000000000009': {
      properties: { oneLakeTablesPath: 'abfss://tables', sqlEndpointProperties: { connectionString: 'x.datawarehouse.fabric.microsoft.com', id: 'sql1' } },
    },
    // List Tables answers in `data`, not `value` (as Fabric does).
    'GET /v1/workspaces/ws/lakehouses/00000000-0000-0000-0000-000000000009/tables': { data: [{ name: 'sales', type: 'Managed', format: 'Delta' }] },
    'GET /v1/workspaces/ws/warehouses': { value: [{ id: 'wh1', displayName: 'Sales DW', properties: { connectionString: 'dw.fabric.microsoft.com' } }] },
    'GET /v1/workspaces/ws/git/connection': { gitConnectionState: 'NotConnected' },
    'GET /v1/workspaces/ws/spark/settings': { pool: { starterPool: { maxNodeCount: 1 } } },
    'POST /v1/workspaces/ws/notebooks/nb1/getDefinition': definition(FABRIC_CICD_EXAMPLE_PY.replace('00000000-0000-0000-0000-000000000010', 'ws')),
    'POST /v1/workspaces/ws/notebooks/nb2/getDefinition': definition(PYSPARK_PORTAL_NEW.py!),
  };
  const client = new FabricClient({
    getToken: async () => 'tok',
    delay: async () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      if (key === 'GET /v1/workspaces/ws/roleAssignments') {
        return new Response(JSON.stringify({ errorCode: 'InsufficientPrivileges', message: 'Not allowed' }), { status: 403 });
      }
      const body = routes[key];
      return body === undefined
        ? new Response(JSON.stringify({ message: `No route ${key}` }), { status: 404 })
        : new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch,
  });
  const examplePy = FABRIC_CICD_EXAMPLE_PY.replace('00000000-0000-0000-0000-000000000010', 'ws');
  // Attached to this workspace's lakehouse and another workspace's environment.
  const localOnlyPy = examplePy.replace(
    '# META   "dependencies": {\n',
    '# META   "dependencies": {\n# META     "environment": { "environmentId": "env1", "workspaceId": "other" },\n',
  );
  const local = {
    names: ['Example', 'Local Only'],
    readContent: async (name: string) => ({ file: `${name}.py`, text: name === 'Example' ? examplePy : localOnlyPy }),
    readProperties: async (name: string) => (name === 'Local Only' ? { folder: 'Bronze/Drafts', description: 'Draft' } : { description: '', folder: '' }),
  };

  test('collects every section, lists what was refused, and compares notebooks with local files', async () => {
    const { metadata: m, notebooks } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, {
      notebookDetails: true,
      memberRoles: true,
      concurrency: 4,
      account: 'me@contoso.com',
      local,
    });
    assert.deepStrictEqual(notebooks?.map((n) => n.notebook.displayName).sort(), ['Example', 'Fabric Only'], 'every notebook fetched is returned, for the cache');
    assert.deepStrictEqual(m.summary.itemTypes, [
      { type: 'Notebook', count: 2 },
      { type: 'Lakehouse', count: 1 },
      { type: 'Warehouse', count: 1 },
    ]);
    assert.deepStrictEqual(m.summary.notebookLanguages, [{ language: 'PySpark', count: 2 }]);
    assert.deepStrictEqual(m.summary.local, { Same: 1, Different: 0, 'Only in Fabric': 1, 'Not Supported': 0, 'Not Fetched': 0, 'Only Local': 1 });
    assert.deepStrictEqual(m.folders.map((f) => f.path), ['Bronze', 'Bronze/Loads']);
    const example = m.notebooks.find((n) => n.name === 'Example')!;
    assert.deepStrictEqual(example.defaultLakehouse, { id: '00000000-0000-0000-0000-000000000009', name: 'WithoutSchema', workspace: 'this workspace' });
    assert.strictEqual(example.folder, 'Bronze/Loads');
    assert.strictEqual(m.lakehouses[0].oneLakeTablesPath, 'abfss://tables');
    assert.deepStrictEqual(m.onlyLocal?.map((n) => n.name), ['Local Only']);
    const localOnly = m.onlyLocal![0];
    assert.strictEqual(localOnly.folder, 'Bronze/Drafts', 'folder and description from <Name>.yaml');
    assert.strictEqual(localOnly.description, 'Draft');
    assert.strictEqual(localOnly.language, 'PySpark', 'the rest from <Name>.py');
    assert.deepStrictEqual(localOnly.defaultLakehouse, { id: '00000000-0000-0000-0000-000000000009', name: 'WithoutSchema', workspace: 'this workspace' });
    assert.deepStrictEqual(localOnly.environment, { id: 'env1', name: undefined, workspace: 'other' });
    assert.deepStrictEqual(m.unavailable.map((u) => u.section), ['Member roles']);
    assert.match(m.unavailable[0].reason, /Not allowed/);

    assert.strictEqual(m.notebooks.find((n) => n.name === 'Example')!.local, 'Same', 'statuses are title case in the .json too');
    const md = renderMetadataMarkdown(m, 'Sales.json');
    assert.match(md, /^# Sales\n\nFabric workspace information, refreshed .* as me@contoso\.com\./);
    assert.match(md, /run "Refresh Workspace Information" again to refresh it\. The same data is in Sales\.json\./);
    assert.match(md, /## Summary\n\n\| Item type \| Count \|\n\| --- \| --- \|\n\| Notebook \| 2 \|/);
    assert.match(md, /\| \*\*Total\*\* \| \*\*4\*\* \|/);
    assert.match(md, /\| Only in Fabric \| 1 \|/);
    assert.match(md, /\| Example \| Bronze\/Loads \| PySpark \|.*\| Same \|/);
    assert.match(
      md,
      /\| Local Only \| Bronze\/Drafts \| PySpark \| WithoutSchema \| env1 \\\(workspace other\\\) \| Only Local \|/,
      'local-only notebooks are rows of the notebooks table, with what their local files say',
    );
    assert.doesNotMatch(md, /Only in `src\/Notebooks`/);
    assert.match(md, /SQL connection string:\n\n```\nx\.datawarehouse\.fabric\.microsoft\.com\n```/);
    assert.match(md, /Raw \\\| data/, 'pipes in cells are escaped');
    assert.match(md, /```csv\ntype,name,id\n/);
    assert.match(md, /## Not available\n\n\| Section \| Reason \|\n\| --- \| --- \|\n\| Member roles \|/);
  });

  test('environment uses: the notebooks’ environments, the project’s, and the checks, in the .json and the page', async () => {
    const { metadata: m } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, {
      notebookDetails: true,
      memberRoles: false,
      concurrency: 4,
      local,
      environments: { local: ['Spare'], cache: async () => [] },
    });
    assert.deepStrictEqual(
      m.environmentUses?.map((e) => [e.name ?? e.id, e.uses.map((u) => u.notebook), e.notes.map((n) => n.text)]),
      [
        ['env1', ['Local Only'], ['used from another workspace by "Local Only" in src/Notebooks', 'not in src/Environments', 'not in the items cache, so its name is unknown']],
        ['Spare', [], ['no known use']],
      ],
    );
    const md = renderMetadataMarkdown(m);
    assert.match(md, /\*\*1 environment needs a look\*\* \(see \[Environment uses\]\(#environment-uses\)\)\./);
    assert.match(md, /### Environment uses\n\nRecommended: Use only environments in the notebook's own workspace/);
    assert.match(md, /\| env1 \| other \| no \| "Local Only" in src\/Notebooks \| ⚠ used from another workspace/);
    assert.match(md, /\| Spare \|  \| yes \|  \| no known use \|/);
    const without = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, { notebookDetails: false, memberRoles: false, concurrency: 2 });
    assert.strictEqual(without.metadata.environmentUses, undefined, 'only when asked for');
  });

  test('environment details: each environment compared with src/Environments, returned for the cache, and in the page', async () => {
    const yml = 'runtime_version: 2.0\n';
    const environmentPart = (text: string) => ({ path: 'Setting/Sparkcompute.yml', payload: toBase64(new TextEncoder().encode(text)), payloadType: 'InlineBase64' });
    const withEnvironments: Record<string, unknown> = {
      ...routes,
      'GET /v1/workspaces/ws/items': {
        value: [
          ...items,
          { id: 'envA', displayName: 'Spark', type: 'Environment', workspaceId: 'ws', folderId: 'f1', description: 'Shared' },
          { id: 'envB', displayName: 'Changed', type: 'Environment', workspaceId: 'ws' },
          { id: 'envC', displayName: 'Broken', type: 'Environment', workspaceId: 'ws' },
        ],
      },
      'GET /v1/workspaces/ws/environments/envA': { properties: { publishDetails: { state: 'Success' } } },
      'POST /v1/workspaces/ws/environments/envA/getDefinition': { definition: { parts: [environmentPart(yml), { path: '.platform', payload: '', payloadType: 'InlineBase64' }] } },
      'POST /v1/workspaces/ws/environments/envB/getDefinition': { definition: { parts: [environmentPart('runtime_version: 1.3\n')] } },
    };
    const environmentClient = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = withEnvironments[`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`];
        return body === undefined ? new Response(JSON.stringify({ message: 'Not found' }), { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
    const file = (text: string) => [{ path: 'Setting/Sparkcompute.yml', bytes: new TextEncoder().encode(text) }];
    const localEnvironments = {
      names: ['Broken', 'Changed', 'Draft', 'spark'],
      // CRLF: line endings don't count.
      readFiles: async (name: string) => (name === 'spark' ? file(yml.replace(/\n/g, '\r\n')) : file(yml)),
      readProperties: async (name: string) => (name === 'Draft' ? { description: 'Not yet', folder: 'Bronze' } : { description: '', folder: name === 'spark' ? 'Bronze' : '' }),
    };
    const collect = (environmentDetails: boolean) =>
      collectWorkspaceMetadata(environmentClient, { id: 'ws', name: 'Sales' }, { notebookDetails: false, memberRoles: false, concurrency: 2, environmentDetails, localEnvironments });
    const { metadata: m, environments } = await collect(true);
    assert.deepStrictEqual(environments?.map((e) => [e.item.displayName, e.files?.map((f) => f.path) ?? e.error]).sort(), [
      ['Broken', environments?.find((e) => e.item.id === 'envC')?.error],
      ['Changed', ['Setting/Sparkcompute.yml']],
      ['Spark', ['Setting/Sparkcompute.yml']],
    ], 'every environment fetched is returned, for the cache, without .platform');
    assert.deepStrictEqual(
      m.environments.map((e) => [e.name, e.folder, e.local, e.localNote]),
      [
        ['Broken', undefined, 'Not Fetched', undefined],
        ['Changed', undefined, 'Different', undefined],
        ['Spark', 'Bronze', 'Same', 'description differs'],
      ],
      'matched ignoring case; the description against <Name>.yaml',
    );
    assert.strictEqual(m.environments[2].publishDetails && (m.environments[2].publishDetails as { state: string }).state, 'Success');
    assert.deepStrictEqual(m.onlyLocalEnvironments, [{ name: 'Draft', folder: 'Bronze', description: 'Not yet' }]);
    assert.deepStrictEqual(m.summary.localEnvironments, { Same: 1, Different: 1, 'Only in Fabric': 0, 'Not Supported': 0, 'Not Fetched': 1, 'Only Local': 1 });
    const md = renderMetadataMarkdown(m);
    assert.match(md, /Environments compared with `src\/Environments`[^\n]*\n\n\| Status \| Count \|\n\| --- \| --- \|\n\| Same \| 1 \|\n\| Different \| 1 \|\n\| Not Fetched \| 1 \|\n\| Only Local \| 1 \|/);
    assert.match(md, /## Environments\n\n\| Name \| Folder \| ID \| Publish state \| Local \|/);
    assert.match(md, /\| Spark \| Bronze \| envA \| Success \| Same \\\(description differs\\\) \|/, 'parentheses escaped, as in every cell');
    assert.match(md, /\| Broken \|  \| envC \|  \| Not Fetched: .*\|/);
    assert.match(md, /\| Draft \| Bronze \|  \|  \| Only Local \|/);

    const without = await collect(false);
    assert.strictEqual(without.environments, undefined, 'nothing fetched, nothing to cache');
    assert.strictEqual(without.metadata.summary.localEnvironments, undefined);
    assert.strictEqual(without.metadata.environments[0].local, undefined);
    assert.deepStrictEqual(without.metadata.onlyLocalEnvironments?.map((e) => e.name), ['Draft'], 'local-only ones are still listed');
    assert.match(renderMetadataMarkdown(without.metadata), /\| Draft \| Bronze \|  \|  \| Only Local \|/);
  });

  test('without notebook details, local-only notebooks still show their folder and description, or why they can’t', async () => {
    const withBroken = {
      ...local,
      names: [...local.names, 'Broken'],
      readProperties: async (name: string) => {
        if (name === 'Broken') {
          throw new Error('bad YAML');
        }
        return local.readProperties(name);
      },
    };
    const { metadata: m } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, { notebookDetails: false, memberRoles: false, concurrency: 2, local: withBroken });
    assert.deepStrictEqual(m.onlyLocal?.map((n) => n.name), ['Broken', 'Local Only']);
    assert.match(m.onlyLocal![0].error!, /^Broken\.yaml: bad YAML$/);
    assert.strictEqual(m.onlyLocal![0].language, 'PySpark', 'the .py is still read');
    const md = renderMetadataMarkdown(m);
    assert.match(md, /\| Name \| Folder \| Description \| Local \|/);
    assert.match(md, /\| Local Only \| Bronze\/Drafts \| Draft \| Only Local \|/);
    assert.match(md, /\| Broken \|  \| error: Broken\.yaml: bad YAML \| Only Local \|/);
  });

  test('without notebook details or member roles, no notebook content is fetched', async () => {
    const { metadata: m, notebooks } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, { notebookDetails: false, memberRoles: false, concurrency: 2 });
    assert.strictEqual(notebooks, undefined, 'nothing to cache');
    assert.strictEqual(m.summary.notebookLanguages, undefined);
    assert.strictEqual(m.roles, undefined);
    assert.deepStrictEqual(m.unavailable, []);
    assert.strictEqual(m.notebooks[0].language, undefined);
  });

  test('cancelled while fetching notebook details: the summary says how many weren’t fetched', async () => {
    let calls = 0;
    const { metadata: m } = await collectWorkspaceMetadata(client, { id: 'ws', name: 'Sales' }, {
      notebookDetails: true,
      memberRoles: false,
      concurrency: 1,
      local,
      onProgress: (message) => (calls += message.startsWith('notebook ') ? 1 : 0),
      isCancelled: () => calls >= 1,
    });
    assert.strictEqual(m.summary.notebooksCancelled, 1);
    const cancelled = m.notebooks.find((n) => n.error === CANCELLED_ERROR);
    assert.ok(cancelled, 'the notebook not fetched is listed, with why');
    assert.strictEqual(cancelled.local, 'Not Fetched');
    assert.match(renderMetadataMarkdown(m), /\*\*Cancelled\*\*: details of 1 notebook weren't fetched\./);
  });

  test('without the item list, no notebook is called local-only and nothing is returned for the cache', async () => {
    const failing = new FabricClient({
      getToken: async () => 'tok',
      delay: async () => undefined,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
        const body = key === 'GET /v1/workspaces/ws/items' ? undefined : routes[key];
        return body === undefined
          ? new Response(JSON.stringify({ errorCode: 'InsufficientPrivileges', message: 'Not allowed' }), { status: 403 })
          : new Response(JSON.stringify(body), { status: 200 });
      }) as typeof fetch,
    });
    const { metadata: m, notebooks } = await collectWorkspaceMetadata(failing, { id: 'ws', name: 'Sales' }, {
      notebookDetails: true,
      memberRoles: false,
      concurrency: 2,
      local,
    });
    assert.ok(m.unavailable.some((u) => u.section === 'Items'));
    assert.strictEqual(m.onlyLocal, undefined);
    assert.strictEqual(notebooks, undefined);
  });

  test('compares with the file as downloading would write it', async () => {
    const workspaceId = '00000000-0000-0000-0000-000000000010';
    const fabric = remote('Example', FABRIC_CICD_EXAMPLE_PY);
    const zeros = FABRIC_CICD_EXAMPLE_PY.replace(workspaceId, '00000000-0000-0000-0000-000000000000');
    const files = (py: string, file = 'Example.py') => ({ names: ['Example'], readContent: async () => ({ file, text: py }) });
    assert.strictEqual((await compareWithLocal(fabric, files(FABRIC_CICD_EXAMPLE_PY))).status, 'Same');
    // A local file with CRLF line endings (e.g. git on Windows) is still the same.
    assert.strictEqual((await compareWithLocal(fabric, files(FABRIC_CICD_EXAMPLE_PY.replace(/\n/g, '\r\n')))).status, 'Same');
    // All zeros where Fabric has the real ID differs (Fabric replaces the zeros on upload).
    assert.strictEqual((await compareWithLocal(fabric, files(zeros))).status, 'Different');
    assert.strictEqual((await compareWithLocal(fabric, { names: [], readContent: async () => undefined })).status, 'Only in Fabric');
    assert.strictEqual((await compareWithLocal({ notebook: notebook('x', 'X'), error: 'boom' }, files(''))).status, 'Not Fetched');
    const unknown = { ...remote('S', '// x', undefined, 'notebook-content.cs'), unsupported: 'not a known format' };
    assert.strictEqual((await compareWithLocal(unknown, files(''))).status, 'Not Supported');
  });

  test('compares a notebook kept for source control only with its source-only file', async () => {
    const sql = '-- Fabric notebook source\n\n-- CELL ********************\n\nSELECT 1\n';
    const fabric = remote('Example', sql, undefined, 'notebook-content.sql');
    const files = (text: string, file: string) => ({ names: ['Example'], readContent: async () => ({ file, text }) });
    assert.strictEqual((await compareWithLocal(fabric, files(sql, 'Example.sql'))).status, 'Same');
    assert.strictEqual((await compareWithLocal(fabric, files(sql.replace(/\n/g, '\r\n'), 'Example.sql'))).status, 'Same');
    assert.strictEqual((await compareWithLocal(fabric, files(sql.replace('1', '2'), 'Example.sql'))).status, 'Different');
    // The same text in a file of another kind (e.g. a .py from when it was a PySpark notebook) differs.
    assert.strictEqual((await compareWithLocal(fabric, files(sql, 'Example.py'))).status, 'Different');
  });
});

suite('Opening a command’s report', () => {
  const report = vscode.Uri.file('/project/.fabric-supersat/diagnostics/format-test.md');
  function fakeUi(openWhenDone?: boolean) {
    const calls: string[] = [];
    const clicks: (() => unknown)[] = [];
    return {
      calls,
      clicks,
      ui: {
        openWhenDone,
        open: async (uri: vscode.Uri) => void calls.push(`open ${uri.path}`),
        notify: (level: string, message: string, buttons: readonly string[], onChoice?: (choice: string) => unknown) => {
          calls.push(`${level}: ${message} [${buttons.join(', ')}]`);
          if (onChoice) {
            clicks.push(() => onChoice(buttons[0]));
          }
        },
      },
    };
  }

  test('opens the report by default, with the message but no button', async () => {
    const { calls, ui } = fakeUi(true);
    await showReport('warning', 'Format test: 1 of 2 notebooks failed a check.', report, ui);
    assert.deepStrictEqual(calls, [`open ${report.path}`, 'warning: Format test: 1 of 2 notebooks failed a check. []']);
  });

  test('a message without a level isn’t shown when the report opens', async () => {
    const { calls, ui } = fakeUi(true);
    await showReport(undefined, 'Refreshed information for Dev.', report, ui);
    assert.deepStrictEqual(calls, [`open ${report.path}`]);
  });

  test('with the setting off, a notification offers to open it', async () => {
    const { calls, clicks, ui } = fakeUi(false);
    await showReport(undefined, 'Refreshed information for Dev.', report, ui);
    assert.deepStrictEqual(calls, ['info: Refreshed information for Dev. [Open Report]']);
    await clicks[0]();
    assert.deepStrictEqual(calls.slice(1), [`open ${report.path}`]);
  });

  test('without a report (another command refreshed first), only a message with a level shows', async () => {
    const { calls, ui } = fakeUi(false);
    await showReport(undefined, 'Refreshed information for Dev.', undefined, ui);
    await showReport('warning', 'Some sections weren’t available.', undefined, ui);
    assert.deepStrictEqual(calls, ['warning: Some sections weren’t available. []']);
  });

  test('the setting defaults to opening the report, and is read when not given', async () => {
    const settings = vscode.workspace.getConfiguration(ID_PREFIX);
    assert.strictEqual(settings.inspect<boolean>('reports.openWhenDone')?.defaultValue, true);
    await settings.update('reports.openWhenDone', false, vscode.ConfigurationTarget.Global);
    try {
      const { calls, ui } = fakeUi();
      await showReport('info', 'Format test: all 2 notebooks passed.', report, ui);
      assert.deepStrictEqual(calls, ['info: Format test: all 2 notebooks passed. [Open Report]']);
    } finally {
      await settings.update('reports.openWhenDone', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
