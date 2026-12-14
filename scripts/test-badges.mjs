// The test results badges in README.md's Test Results table: shields.io endpoint badges, whose JSON
// files are on the docs site under vX.Y/ for package.json's minor version (see scripts/docs-site.mjs
// and docs/development/releases.md). One file per table row and test run, tests-<row>.json, named
// <suite>-<os>-<channel>, e.g. tests-desktop-ubuntu-stable.json, tests-desktop-ubuntu-1.100.0.json,
// tests-web-ubuntu-stable.json, tests-package-ubuntu-stable.json. And tests.json, one badge for the
// whole release, which the README of v0.1.0 (released before the table had badges) still shows.
//
//   node scripts/test-badges.mjs count <suite> <os> <channel> <vscode version | -> <log>...
//     One row's counts from mocha's output (the sum of its "N passing" lines, one per run), as a
//     JSON row on stdout. The test jobs collect their rows in an array, uploaded as an artifact.
//   node scripts/test-badges.mjs release <tag> <CI run URL> <counts file>...
//     From a CI build's counts files: { badges: { "<file>": <badge> }, notes: "<release notes line>" }.
//
// rowBadge() takes one row's counts, whatever ran them, so the live tests can use it too (#16).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const OS_NAMES = { ubuntu: 'Ubuntu', windows: 'Windows', macos: 'macOS' };

/** The badge files: tests.json, or tests-<row>.json. */
export const BADGE_FILE = /^tests(-[a-z0-9.-]+)?\.json$/;

/** A row's counts from test output: mocha's summary lines, colour codes and all, summed. */
export function countLog(text) {
  const counts = { passing: 0, pending: 0, failing: 0 };
  for (const line of text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    const m = /^\s*(\d+) (passing|pending|failing)(?: \(.*\))?\s*$/.exec(line);
    if (m) {
      counts[m[2]] += Number(m[1]);
    }
  }
  return counts;
}

/** A shields.io endpoint badge for one row: label (the version tested), counts, and detail. */
export function rowBadge({ label, passing, pending = 0, failing = 0, detail }) {
  const parts = [`${passing} passing`];
  if (failing > 0) {
    parts.push(`${failing} failing`);
  }
  if (pending > 0) {
    parts.push(`${pending} skipped`);
  }
  return {
    schemaVersion: 1,
    label,
    message: parts.join(', ') + (detail ? ` · ${detail}` : ''),
    color: failing > 0 ? 'red' : 'brightgreen',
  };
}

/** A grey badge for a row with no counts yet (no release of the minor, or a row added since). */
export function pendingBadge(label) {
  return { schemaVersion: 1, label, message: 'pending', color: 'lightgrey' };
}

export function isEndpointBadge(badge) {
  return badge?.schemaVersion === 1 && typeof badge.label === 'string' && typeof badge.message === 'string';
}

/** The row's file name, without tests- and .json: <suite>-<os>-<channel>. */
export function rowName(row) {
  return `${row.suite}-${row.os.split('-')[0]}-${row.channel}`;
}

/** A release's badges (tests.json and one per row) and its release notes line. */
export function releaseBadges(tag, runUrl, rows) {
  const desktop = rows.filter(r => r.suite === 'desktop');
  const web = rows.filter(r => r.suite === 'web');
  if (desktop.length === 0) {
    throw new Error('No desktop test counts');
  }
  const badges = {};
  for (const row of rows) {
    const detail = row.vscode ? `VS Code ${row.vscode}` : undefined;
    badges[`tests-${rowName(row)}.json`] = rowBadge({ ...row, label: tag, detail });
  }
  // Distinct tests: the most any desktop job ran (the other jobs run the same tests again).
  const max = (list, key) => Math.max(...list.map(r => r[key] ?? 0));
  badges['tests.json'] = rowBadge({
    label: `tests · ${tag}`,
    passing: max(desktop, 'passing'),
    pending: max(desktop, 'pending'),
    failing: max(rows, 'failing'),
  });

  const versions = [...new Set(desktop.map(r => r.vscode))]
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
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
  const notes = `**Tests:** desktop VS Code ${versions.join(' and ')}: ${desktopCounts}` +
    (web.length ? `; ${max(web, 'passing')} in VS Code for the Web, on ${webOses}` : '') +
    (rows.some(r => r.suite === 'package') ? '; the packaged `.vsix` installed and smoke tested' : '') +
    ` ([CI run](${runUrl})).`;
  return { badges, notes };
}

function main(args) {
  const [command, ...rest] = args;
  if (command === 'count' && rest.length >= 5) {
    const [suite, os, channel, vscode, ...logs] = rest;
    const counts = countLog(logs.map(f => fs.readFileSync(f, 'utf8')).join('\n'));
    if (counts.passing === 0) {
      throw new Error(`No "N passing" line in ${logs.join(', ')}`);
    }
    console.log(JSON.stringify({ suite, os, channel, ...(vscode === '-' ? {} : { vscode }), ...counts }));
  } else if (command === 'release' && rest.length >= 3) {
    const [tag, runUrl, ...files] = rest;
    const rows = files.flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8')));
    console.log(JSON.stringify(releaseBadges(tag, runUrl, rows)));
  } else {
    throw new Error('Usage: node scripts/test-badges.mjs count <suite> <os> <channel> <vscode version | -> <log>...\n' +
      '       node scripts/test-badges.mjs release <tag> <CI run URL> <counts file>...');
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
