// `npm run test:scripts`: the release scripts' own logic (test-badges.mjs, live-results.mjs, docs-versions.mjs), with
// Node's test runner: they're plain Node scripts, run by the workflows without a build.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, docsFolder, newerDocs } from './docs-versions.mjs';
import { turnedOff, runRow } from './live-results.mjs';
import {
  countFixtures, countLog, finalResults, folderBadges, mergeRows, parseResults, releaseNotes, releaseResults,
  countsRows, replaceNotes, resultsFile, rowName,
} from './test-badges.mjs';

const ci = [
  { suite: 'desktop', os: 'ubuntu-latest', channel: 'stable', vscode: '1.150.0', passing: 698, skipped: 0, failing: 0 },
  { suite: 'desktop', os: 'macos-latest', channel: '1.100.0', vscode: '1.100.0', passing: 688, skipped: 1, failing: 0 },
  { suite: 'web', os: 'ubuntu-latest', channel: 'stable', passing: 656, skipped: 0, failing: 0 },
  { suite: 'package', os: 'ubuntu-latest', channel: 'stable', vscode: '1.150.0', passing: 2, skipped: 0, failing: 0 },
];
const live = {
  suite: 'live', os: 'linux', channel: 'stable', vscode: '1.150.0', passing: 46, skipped: 0, failing: 0,
  tested: 'v0.1.4-beta.1', date: '2026-12-16', off: [],
};
const fixtures = { suite: 'live-fixtures', os: 'linux', passing: 26, skipped: 0, failing: 0, tested: 'v0.1.4-beta.1', date: '2026-12-16', off: [] };

test('counts mocha summaries, summed, colour codes and all', () => {
  assert.deepEqual(countLog('  \x1b[32m 40 passing\x1b[0m (3m)\n  1 pending\nx\n  6 passing (2s)\n  2 failing\n'),
    { passing: 46, skipped: 1, failing: 2 });
});

test('counts fixture updates: captured, failed and stopped samples', () => {
  const out = 'Making 3 samples\n  Captured A.\n  Captured B (vs API: same).\n  Failed C: 500\n  Stopped at D: MFA\n  C failed in the portal, so it\'s made again: x\n';
  assert.deepEqual(countFixtures(out), { passing: 2, skipped: 0, failing: 2 });
});

test("a release's results file is named by its version, as its .vsix is", () => {
  assert.equal(resultsFile('v0.1.3'), 'test-results-0.1.3.json');
  assert.equal(resultsFile('v0.1.4-beta.2'), 'test-results-0.1.4-beta.2.json');
});

test("CI counts from builds before skipped was named so: mocha's pending", () => {
  assert.deepEqual(countsRows([{ suite: 'web', os: 'ubuntu-latest', passing: 3, pending: 1, failing: 0 }]),
    [{ suite: 'web', os: 'ubuntu-latest', passing: 3, skipped: 1, failing: 0 }]);
});

test('row names: suite, os without -latest, then channel if any', () => {
  assert.equal(rowName(ci[0]), 'desktop-ubuntu-stable');
  assert.equal(rowName(live), 'live-linux-stable');
  assert.equal(rowName(fixtures), 'live-fixtures-linux');
});

test("a beta's results: its CI rows, and only the previous release's manually run rows", () => {
  const previous = { schemaVersion: 1, tag: 'v0.1.3', rows: [{ ...ci[0], passing: 1 }, live] };
  const results = releaseResults('v0.1.4-beta.2', ci, previous);
  assert.equal(results.schemaVersion, 1);
  assert.equal(results.tag, 'v0.1.4-beta.2');
  assert.equal('run' in results, false);
  assert.equal(results.rows.length, 5);
  assert.equal(results.rows.find(r => rowName(r) === 'desktop-ubuntu-stable').passing, 698);
  assert.deepEqual(results.rows.find(r => r.suite === 'live'), live);
  assert.throws(() => releaseResults('v0.1.4-beta.2', [ci[2]]), /No desktop/);
});

test("a final release's results are its beta's, with its own tag, and the beta's own runs read it", () => {
  const older = { ...fixtures, tested: 'v0.1.3', date: '2026-12-14' };
  const made = releaseResults('v0.1.4-beta.1', ci, { schemaVersion: 1, tag: 'v0.1.3', rows: [older] });
  const beta = { ...made, rows: mergeRows(made.rows, [live]) };
  const final = finalResults('v0.1.4', beta);
  assert.equal(final.tag, 'v0.1.4');
  assert.equal(final.beta, 'v0.1.4-beta.1');
  assert.equal(final.rows.length, beta.rows.length);
  // Run against the beta: the final's (the same .vsix). Carried over from v0.1.3: still v0.1.3's.
  assert.deepEqual(final.rows.find(r => r.suite === 'live'), { ...live, tested: 'v0.1.4' });
  assert.deepEqual(final.rows.find(r => r.suite === 'live-fixtures'), older);
  assert.deepEqual(final.rows.filter(r => !r.date), beta.rows.filter(r => !r.date));
  assert.equal(beta.rows.find(r => r.suite === 'live').tested, 'v0.1.4-beta.1', "the beta's file is left as it is");
  assert.match(releaseNotes(final), /desktop 46 passing \(VS Code 1\.150\.0; v0\.1\.4, 2026-12-16\)/);
  assert.match(releaseNotes(final), /fixtures 26 captured \(v0\.1\.3, 2026-12-14\)/);
  assert.equal(folderBadges(final, [], 'v0.1')['tests-live-linux-stable.json'].label, 'v0.1.4');
});

test('merging replaces rows of the same name', () => {
  const rows = mergeRows([live, fixtures], [{ ...live, passing: 45, failing: 1 }]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(r => r.suite === 'live').failing, 1);
});

test('refuses a results file of a newer format, or not one', () => {
  assert.throws(() => parseResults({ schemaVersion: 2, tag: 'v1.0.0', rows: [] }), /schemaVersion 2/);
  assert.throws(() => parseResults({ tag: 'v1.0.0' }), /isn't a test results file/);
  assert.equal(parseResults('{"schemaVersion":1,"tag":"v1.0.0","rows":[]}').tag, 'v1.0.0');
});

test("a folder's badges: CI rows labelled with the release, manually run rows with the version and date run", () => {
  const results = { schemaVersion: 1, tag: 'v0.1.4', rows: [...ci, { ...live, off: ['Publish Environment'] }] };
  const shown = ['tests-desktop-ubuntu-stable.json', 'tests-live-web-linux-stable.json', 'tests-live-fixtures-linux.json', 'tests-new-ubuntu-stable.json'];
  const badges = folderBadges(results, shown, 'v0.1.4');
  assert.deepEqual(badges['tests-desktop-ubuntu-stable.json'],
    { schemaVersion: 1, label: 'v0.1.4', message: '698 passing · VS Code 1.150.0', color: 'brightgreen' });
  assert.equal(badges['tests-desktop-macos-1.100.0.json'].message, '688 passing, 1 skipped · VS Code 1.100.0');
  assert.deepEqual(badges['tests-live-linux-stable.json'], {
    schemaVersion: 1, label: 'v0.1.4-beta.1', message: '46 passing · VS Code 1.150.0 · Publish Environment off · 2026-12-16', color: 'brightgreen',
  });
  assert.equal(badges['tests-live-web-linux-stable.json'].message, 'not run');
  assert.equal(badges['tests-live-fixtures-linux.json'].message, 'not run');
  assert.equal(badges['tests-new-ubuntu-stable.json'].message, 'no results');
  assert.deepEqual(badges['tests.json'], { schemaVersion: 1, label: 'tests · v0.1.4', message: '698 passing, 1 skipped', color: 'brightgreen' });
});

test('fixture badges count samples captured; a failing row is red', () => {
  const results = { schemaVersion: 1, tag: 'v0.1.4', rows: [ci[0], { ...fixtures, failing: 1 }] };
  const badge = folderBadges(results, [], 'v0.1.4')['tests-live-fixtures-linux.json'];
  assert.equal(badge.message, '26 captured, 1 failing · 2026-12-16');
  assert.equal(badge.color, 'red');
});

test('with no results, every badge is no results or not run', () => {
  const badges = folderBadges(undefined, ['tests-web-ubuntu-stable.json', 'tests-live-linux-stable.json'], 'v0.2');
  assert.deepEqual(badges, {
    'tests.json': { schemaVersion: 1, label: 'tests · v0.2', message: 'no results', color: 'lightgrey' },
    'tests-web-ubuntu-stable.json': { schemaVersion: 1, label: 'v0.2', message: 'no results', color: 'lightgrey' },
    'tests-live-linux-stable.json': { schemaVersion: 1, label: 'v0.2', message: 'not run', color: 'lightgrey' },
  });
});

test('release notes: the CI line, and the manually run line (or not run)', () => {
  const results = { schemaVersion: 1, tag: 'v0.1.4', rows: [...ci, live, fixtures] };
  const [tests, , liveLine] = releaseNotes(results).split('\n');
  assert.equal(tests, '**Tests:** desktop VS Code 1.100.0 and 1.150.0: 698 passing on Ubuntu, 688 on macOS; ' +
    `656 in VS Code for the Web, on Ubuntu; the packaged \`.vsix\` installed and smoke tested.`);
  assert.equal(liveLine, '**Live tests:** desktop 46 passing (VS Code 1.150.0; v0.1.4-beta.1, 2026-12-16); ' +
    'fixtures 26 captured (v0.1.4-beta.1, 2026-12-16).');
  assert.match(releaseNotes({ ...results, rows: ci }), /\*\*Live tests:\*\* not run\.$/);
});

test('replaces the test lines of release notes, keeping the rest', () => {
  const body = '- Fix: x.\n\n**Tests:** old.\n\n**Live tests:** not run.\n\n**Install:** y.\n\n**Documentation:** z';
  assert.equal(replaceNotes(body, '**Tests:** new.\n\n**Live tests:** run.'),
    '- Fix: x.\n\n**Tests:** new.\n\n**Live tests:** run.\n\n**Install:** y.\n\n**Documentation:** z');
});

test("a manually run test's row: counts, VS Code's version from the suite title, what was off", () => {
  const out = '  Live (web, VS Code 1.107.0): the extension against real Fabric workspaces\n  45 passing (4m)\n  1 failing\n';
  const env = { FABRIC_LIVE_PUBLISH: '0' };
  assert.deepEqual(runRow('live-web', out, { tag: 'v0.1.4-beta.1', date: '2026-12-16', platform: 'linux', env }), {
    suite: 'live-web', os: 'linux', channel: 'stable', vscode: '1.107.0', passing: 45, skipped: 0, failing: 1,
    tested: 'v0.1.4-beta.1', date: '2026-12-16', off: ['Publish Environment'],
  });
  assert.equal(runRow('live', 'Error: no workspace\n', { tag: 'v1.0.0', date: 'd', platform: 'linux', env: {} }), undefined);
  assert.deepEqual(turnedOff('live-portal', { FABRIC_LIVE_PORTAL_ONLY: 'A,B' }), ['other recipes']);
  assert.deepEqual(turnedOff('live', { FABRIC_LIVE_SAME_NAME: '0' }), ['same-name workspaces']);
});

test("docs folders: a release's docs never replace a later patch's or beta's", () => {
  assert.equal(docsFolder('v0.1.4'), 'v0.1');
  assert.equal(docsFolder('v0.1.4-beta.2'), 'v0.1-beta.2');
  assert.equal(docsFolder('dev'), undefined);
  const versions = { betas: { 'v0.2-beta.1': 'v0.2.0-beta.1' }, built: { 'v0.1': 'v0.1.5', 'v0.1-beta.1': 'v0.1.5-beta.1' } };
  assert.equal(newerDocs(versions, 'v0.1.4'), 'v0.1.5');
  assert.equal(newerDocs(versions, 'v0.1.5'), undefined); // rebuilt: same release
  assert.equal(newerDocs(versions, 'v0.1.6'), undefined);
  assert.equal(newerDocs(versions, 'v0.1.4-beta.1'), 'v0.1.5-beta.1');
  assert.equal(newerDocs(versions, 'v0.1.5-beta.1'), undefined); // a closed beta, rebuilt
  // A beta folder from before the "built" map: its open beta.
  assert.equal(newerDocs(versions, 'v0.2.0-beta.1'), undefined);
  assert.equal(newerDocs({ betas: { 'v0.2-beta.1': 'v0.2.1-beta.1' } }, 'v0.2.0-beta.1'), 'v0.2.1-beta.1');
  assert.equal(newerDocs(undefined, 'v0.1.4'), undefined); // no site yet
  assert.equal(compareVersions('v0.1.4-beta.3', 'v0.1.4') < 0, true);
});
