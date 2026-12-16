// The test results of each release, and the badges made from them in README.md's Test Results table.
//
// Every GitHub Release has a test-results-<version>.json asset (resultsFile, e.g. test-results-0.1.3.json): one row per test run, the CI
// runs' (written by the Release workflow from its CI build's counts) and the manually run tests' (the live
// tests and the fixture updates: scripts/live-results.mjs records them for a release and uploads them):
//
//   { "schemaVersion": 1, "tag": "v0.1.4-beta.1", "rows": [
//     { "suite": "desktop", "os": "ubuntu-latest", "channel": "stable", "vscode": "1.150.0",
//       "passing": 698, "skipped": 0, "failing": 0 },
//     { "suite": "live", "os": "linux", "channel": "stable", "vscode": "1.150.0", "passing": 46,
//       "skipped": 0, "failing": 0, "tested": "v0.1.4-beta.1", "date": "2026-12-16", "off": [] } ] }
//
// No link to the CI run: GitHub deletes a workflow run after the repository's Actions retention
// (90 days at most for a public repository), and the counts here are the record.
// schemaVersion is the file's own format version: it goes up only if the format changes, and a
// file with a newer one is refused. A manually run row (it has a date) names the release it was run
// against (tested) and when: a beta's file carries over the previous release's manually run rows, until
// they're run again for it, so each release shows the newest manually run results with their version
// and date. A final release's file is its beta's (the same .vsix), with the final's tag, the beta's
// tag in "beta", and the rows run against that beta reading the final's tag (finalResults).
//
// The docs build (scripts/docs-site.mjs) writes each docs folder's badges from its own release's
// file: shields.io endpoint badges, one tests-<row>.json per row, named <suite>-<os>[-<channel>]
// (tests-desktop-ubuntu-stable.json, tests-live-linux-stable.json, tests-live-fixtures-linux.json),
// and tests.json, one badge for the whole release, which the README of v0.1.0 (released before the
// table had badges) still shows.
//
//   node scripts/test-badges.mjs count <suite> <os> <channel | -> <vscode version | -> <log>...
//     One row's counts from its output (mocha's "N passing" lines, one per run, summed; for the
//     fixture suites, their "Captured"/"Failed" lines), as a JSON row on stdout. The CI test jobs
//     collect their rows in an array, uploaded as an artifact.
//   node scripts/test-badges.mjs release <tag> <previous results | -> <counts file>...
//     A beta's results file from its CI build's counts files and the previous release's file.
//   node scripts/test-badges.mjs final <tag> <beta's results>
//     A final release's results file: its beta's.
//   node scripts/test-badges.mjs notes <results>
//     The release notes' lines for a results file.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** A release's results asset's name: test-results-<version>.json, its tag without the v, as its .vsix is named. */
export function resultsFile(tag) {
  return `test-results-${tag.replace(/^v/, '')}.json`;
}
export const RESULTS_SCHEMA = 1;

const OS_NAMES = { ubuntu: 'Ubuntu', windows: 'Windows', macos: 'macOS', linux: 'Linux' };

/** The manually run suites, run by scripts/live-results.mjs, and their names in the release notes. */
export const MANUAL_SUITES = {
  live: 'desktop',
  'live-web': 'web',
  'live-fixtures': 'fixtures',
  'live-portal': 'portal fixtures',
};
/** The suites that count samples captured, not tests passing. */
const FIXTURE_SUITES = new Set(['live-fixtures', 'live-portal']);

/** The badge files: tests.json, or tests-<row>.json. */
export const BADGE_FILE = /^tests(-[a-z0-9.-]+)?\.json$/;

/** A row's counts from test output: mocha's summary lines, colour codes and all, summed (its "pending" are skipped tests). */
export function countLog(text) {
  const counts = { passing: 0, skipped: 0, failing: 0 };
  for (const line of lines(text)) {
    const m = /^\s*(\d+) (passing|pending|failing)(?: \(.*\))?\s*$/.exec(line);
    if (m) {
      counts[m[2] === 'pending' ? 'skipped' : m[2]] += Number(m[1]);
    }
  }
  return counts;
}

/** A CI counts file's rows: those of builds before `skipped` was named so have mocha's `pending`. */
export function countsRows(rows) {
  return rows.map(({ pending, ...row }) => (pending === undefined ? row : { ...row, skipped: row.skipped ?? pending }));
}

/**
 * A fixture update's counts: its "  Captured <name>" lines (passing), and its "  Failed <name>"
 * and "  Stopped at <name>" lines (failing). See src/test/live/fixtures/ and portal/update.ts.
 */
export function countFixtures(text) {
  const counts = { passing: 0, skipped: 0, failing: 0 };
  for (const line of lines(text)) {
    if (/^\s+Captured \S/.test(line)) {
      counts.passing++;
    } else if (/^\s+(Failed|Stopped at) \S/.test(line)) {
      counts.failing++;
    }
  }
  return counts;
}

function lines(text) {
  return text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
}

/** Whether a row is a manually run test's (live tests, fixture updates): it has the date it was run. */
export function isManual(row) {
  return typeof row.date === 'string';
}

/** A shields.io endpoint badge for one row: label (the version tested), counts, and detail. */
export function rowBadge({ label, suite, passing, skipped = 0, failing = 0, detail }) {
  const parts = [`${passing} ${FIXTURE_SUITES.has(suite) ? 'captured' : 'passing'}`];
  if (failing > 0) {
    parts.push(`${failing} failing`);
  }
  if (skipped > 0) {
    parts.push(`${skipped} skipped`);
  }
  return {
    schemaVersion: 1,
    label,
    message: parts.join(', ') + (detail ? ` · ${detail}` : ''),
    color: failing > 0 ? 'red' : 'brightgreen',
  };
}

/** A grey badge for a CI row with no counts (no release of the minor yet, or a row added since). */
export function noResultsBadge(label) {
  return { schemaVersion: 1, label, message: 'no results', color: 'lightgrey' };
}

/** A grey badge for a manually run row never run against this release or one before it. */
export function notRunBadge(label) {
  return { schemaVersion: 1, label, message: 'not run', color: 'lightgrey' };
}

export function isEndpointBadge(badge) {
  return badge?.schemaVersion === 1 && typeof badge.label === 'string' && typeof badge.message === 'string';
}

/** The row's file name, without tests- and .json: <suite>-<os>[-<channel>]. */
export function rowName(row) {
  return [row.suite, row.os.split('-')[0], row.channel].filter(Boolean).join('-');
}

/** Whether a badge file is a manually run row's (README.md's Live rows). */
function isManualFile(file) {
  return file.startsWith('tests-live-');
}

/** `rows`, each replacing any row of `into` with the same name; sorted by name. */
export function mergeRows(into, rows) {
  const byName = new Map(into.map(r => [rowName(r), r]));
  for (const row of rows) {
    byName.set(rowName(row), row);
  }
  return [...byName.values()].sort((a, b) => rowName(a).localeCompare(rowName(b)));
}

/** Parses a results file, refusing one that isn't, or is of a newer format. */
export function parseResults(json, from = 'the test results') {
  const results = typeof json === 'string' ? JSON.parse(json) : json;
  if (!Number.isInteger(results?.schemaVersion) || typeof results.tag !== 'string' || !Array.isArray(results.rows)) {
    throw new Error(`${from} isn't a test results file.`);
  }
  if (results.schemaVersion > RESULTS_SCHEMA) {
    throw new Error(`${from} has schemaVersion ${results.schemaVersion}; this script reads up to ${RESULTS_SCHEMA}.`);
  }
  return results;
}

/** A beta's results: its CI build's rows, and the previous release's manually run rows, carried over. */
export function releaseResults(tag, ciRows, previous) {
  if (!ciRows.some(r => r.suite === 'desktop')) {
    throw new Error('No desktop test counts');
  }
  return {
    schemaVersion: RESULTS_SCHEMA,
    tag,
    rows: mergeRows(previous?.rows.filter(isManual) ?? [], ciRows.filter(r => !isManual(r))),
  };
}

/**
 * A final release's results: its beta's, as the same .vsix. The manually run rows run against
 * that beta are the final's results too, so they read the final's tag; those carried over from
 * an older release keep theirs (another build). `beta` names the beta, for later uploads to it.
 */
export function finalResults(tag, beta) {
  const rows = beta.rows.map(row => (isManual(row) && row.tested === beta.tag ? { ...row, tested: tag } : row));
  return { schemaVersion: RESULTS_SCHEMA, tag, beta: beta.tag, rows };
}

/** What a manually run row adds after its counts: VS Code's version and what was turned off. */
function manualDetail(row) {
  return [row.vscode && `VS Code ${row.vscode}`, row.off?.length && `${row.off.join(', ')} off`].filter(Boolean);
}

/**
 * A docs folder's badges, from its release's results (or none, before a release): one per row,
 * and tests.json; then, for each file `shown` (README.md's badges) that has no row, "no results" (CI)
 * or "not run" (manually run), labelled `label`.
 */
export function folderBadges(results, shown, label) {
  const badges = {};
  const rows = results?.rows ?? [];
  for (const row of rows) {
    const detail = isManual(row) ? [...manualDetail(row), row.date] : [row.vscode && `VS Code ${row.vscode}`];
    badges[`tests-${rowName(row)}.json`] = rowBadge({
      ...row,
      label: isManual(row) ? row.tested : results.tag,
      detail: detail.filter(Boolean).join(' · ') || undefined,
    });
  }
  const desktop = rows.filter(r => r.suite === 'desktop');
  if (desktop.length) {
    // Distinct tests: the most any desktop job ran (the other jobs run the same tests again).
    const max = (list, key) => Math.max(...list.map(r => r[key] ?? 0));
    badges['tests.json'] = rowBadge({
      label: `tests · ${results.tag}`,
      passing: max(desktop, 'passing'),
      skipped: max(desktop, 'skipped'),
      failing: max(rows.filter(r => !isManual(r)), 'failing'),
    });
  }
  for (const file of ['tests.json', ...shown]) {
    badges[file] ??= isManualFile(file) ? notRunBadge(label) : noResultsBadge(file === 'tests.json' ? `tests · ${label}` : label);
  }
  return badges;
}

/** The release notes' lines: the CI tests', and the manually run tests'. */
export function releaseNotes(results) {
  const ci = results.rows.filter(r => !isManual(r));
  const desktop = ci.filter(r => r.suite === 'desktop');
  const web = ci.filter(r => r.suite === 'web');
  const max = (list, key) => Math.max(...list.map(r => r[key] ?? 0));
  const versions = [...new Set(desktop.map(r => r.vscode))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); // oldest first
  // Each operating system's own count (some tests run on one only), the most first.
  const osName = row => OS_NAMES[row.os.split('-')[0]] ?? row.os;
  const byOs = (list) => {
    const counts = new Map();
    for (const row of list) {
      counts.set(osName(row), Math.max(counts.get(osName(row)) ?? 0, row.passing ?? 0));
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
  };
  const desktopCounts = byOs(desktop).map(([os, n], i) => `${n}${i === 0 ? ' passing' : ''} on ${os}`).join(', ');
  const webOses = byOs(web).map(([os]) => os).join(' and ');
  const tests = `**Tests:** desktop VS Code ${versions.join(' and ')}: ${desktopCounts}` +
    (web.length ? `; ${max(web, 'passing')} in VS Code for the Web, on ${webOses}` : '') +
    (ci.some(r => r.suite === 'package') ? '; the packaged `.vsix` installed and smoke tested' : '') +
    '.';

  const manual = results.rows.filter(isManual);
  const live = manual.length === 0 ? '**Live tests:** not run.' : '**Live tests:** ' + manual.map(row => {
    const counts = [`${row.passing} ${FIXTURE_SUITES.has(row.suite) ? 'captured' : 'passing'}`];
    if (row.failing) {
      counts.push(`${row.failing} failing`);
    }
    if (row.skipped) {
      counts.push(`${row.skipped} skipped`);
    }
    const detail = [...manualDetail(row), `${row.tested}, ${row.date}`];
    return `${MANUAL_SUITES[row.suite] ?? row.suite} ${counts.join(', ')} (${detail.join('; ')})`;
  }).join('; ') + '.';
  return `${tests}\n\n${live}`;
}

/** Replaces the **Tests:** and **Live tests:** lines of release notes with `lines`, or adds them. */
export function replaceNotes(body, lines) {
  const kept = body.split(/\r?\n/).filter(l => !/^\*\*(Live tests|Tests):\*\*/.test(l));
  const at = kept.findIndex(l => l.startsWith('**Install:**'));
  const block = [lines, ''];
  if (at < 0) {
    return [...kept, '', lines].join('\n');
  }
  kept.splice(at, 0, ...block);
  return kept.join('\n').replace(/\n{3,}/g, '\n\n');
}

function main(args) {
  const [command, ...rest] = args;
  const read = f => parseResults(fs.readFileSync(f, 'utf8'), f);
  if (command === 'count' && rest.length >= 5) {
    const [suite, os, channel, vscode, ...logs] = rest;
    const text = logs.map(f => fs.readFileSync(f, 'utf8')).join('\n');
    const counts = FIXTURE_SUITES.has(suite) ? countFixtures(text) : countLog(text);
    if (counts.passing + counts.failing === 0) {
      throw new Error(`No counts in ${logs.join(', ')}`);
    }
    console.log(JSON.stringify({ suite, os, ...(channel === '-' ? {} : { channel }), ...(vscode === '-' ? {} : { vscode }), ...counts }));
  } else if (command === 'release' && rest.length >= 3) {
    const [tag, previous, ...files] = rest;
    const rows = countsRows(files.flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8'))));
    console.log(JSON.stringify(releaseResults(tag, rows, previous === '-' ? undefined : read(previous)), null, 2));
  } else if (command === 'final' && rest.length === 2) {
    console.log(JSON.stringify(finalResults(rest[0], read(rest[1])), null, 2));
  } else if (command === 'notes' && rest.length === 1) {
    console.log(releaseNotes(read(rest[0])));
  } else {
    throw new Error('Usage: node scripts/test-badges.mjs count <suite> <os> <channel | -> <vscode version | -> <log>...\n' +
      '       node scripts/test-badges.mjs release <tag> <previous results | -> <counts file>...\n' +
      '       node scripts/test-badges.mjs final <tag> <beta results>\n' +
      '       node scripts/test-badges.mjs notes <results>');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
