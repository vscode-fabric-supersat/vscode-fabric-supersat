// The manually run tests' results (the live tests and the fixture updates, which CI can't run), for
// a release's test-results-<version>.json (see scripts/test-badges.mjs and docs/development/releases.md).
//
//   node scripts/live-results.mjs run <suite> <command> [args...]
//     Runs a live runner (package.json's test:live, test:live-web, test:live-update-fixtures and
//     test:live-portal do), passing its output through. With FABRIC_LIVE_RELEASE set, first finds
//     that release and checks the checkout is its commit (src/test/live/releaseDownload.ts), hands
//     the runner the release's tag (so `beta` can't change during the run), and afterwards records
//     the run's row in .vscode-test/live-results/<tag>.json: its counts, VS Code's version, what
//     was turned off, the tag and the date. Without it, nothing is recorded: the local build
//     isn't a release. A run that fails still records its counts; one that never ran its tests
//     records nothing.
//   node scripts/live-results.mjs upload [tag]
//     Adds the rows recorded for the tag (by default FABRIC_LIVE_RELEASE's, or the only one
//     recorded) to that release's test-results-<version>.json on GitHub Releases, replacing any of the same
//     suite, updates its release notes' test lines, and runs the Build Docs workflow for the tag,
//     which makes its badges, unless its docs folder has a newer release's docs (a later patch's
//     or beta's: scripts/docs-versions.mjs), which keep theirs. Any release's results can be
//     updated this way, at any time. A beta's whose final release is out and was made from it
//     go to the final's file too, reading the final's tag (finalResults), and its notes and
//     badges follow; rows uploaded to the final itself (FABRIC_LIVE_RELEASE=latest) stay unless
//     the same suite is uploaded.
//   node scripts/live-results.mjs final <final tag> <beta tag>
//     Makes a final release's results file again from its beta's, as the Release workflow does,
//     replacing it whole (rows uploaded to the final itself too), and uploads it in the same way:
//     a repair, for a final made before its file named its beta (v0.1.4). The two must be the
//     same version, tagged on the same commit.
//
// Both upload commands need the GitHub CLI, signed in with write access.
//
// Needs the compiled tests (out/): the npm scripts' pretest steps compile them.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newerDocs } from './docs-versions.mjs';
import { MANUAL_SUITES, countFixtures, countLog, finalResults, mergeRows, parseResults, releaseNotes, replaceNotes, resultsFile } from './test-badges.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
/** Git-ignored with the rest of .vscode-test/. */
const RESULTS_DIR = path.join(ROOT, '.vscode-test', 'live-results');
/** The live suite's title, with VS Code's version (src/test/live/suite.ts, defineLiveSuite). */
const LIVE_TITLE = /Live \((?:desktop|web), VS Code ([^)\s]+)\)/;
const RELEASE_VARIABLE = 'FABRIC_LIVE_RELEASE';
const TAG = /^v\d+\.\d+\.\d+(-beta\.\d+)?$/;
const BETA = /-beta\.\d+$/;
const OS = { linux: 'linux', darwin: 'macos', win32: 'windows' };

/** What a run turned off, from the variables (docs/development/tests.md, "Live Tests"). */
export function turnedOff(suite, env) {
  if (suite === 'live' || suite === 'live-web') {
    return [
      env.FABRIC_LIVE_PUBLISH?.trim() === '0' && 'Publish Environment',
      env.FABRIC_LIVE_SAME_NAME?.trim() === '0' && 'same-name workspaces',
    ].filter(Boolean);
  }
  if (suite === 'live-portal' && env.FABRIC_LIVE_PORTAL_ONLY?.trim()) {
    return ['other recipes'];
  }
  return [];
}

/** A run's row from its output, or undefined if it ran no tests. */
export function runRow(suite, output, { tag, date, platform, env }) {
  const counts = suite === 'live' || suite === 'live-web' ? countLog(output) : countFixtures(output);
  if (counts.passing + counts.failing === 0) {
    return undefined;
  }
  const vscode = LIVE_TITLE.exec(output)?.[1];
  return {
    suite,
    os: OS[platform] ?? platform,
    // The live runners use the current release of VS Code (and of VS Code for the Web).
    ...(suite === 'live' || suite === 'live-web' ? { channel: 'stable' } : {}),
    ...(vscode ? { vscode } : {}),
    ...counts,
    tested: tag,
    date,
    off: turnedOff(suite, env),
  };
}

const recordedFile = tag => path.join(RESULTS_DIR, `${tag}.json`);

async function run(suite, command, args) {
  if (!(suite in MANUAL_SUITES)) {
    throw new Error(`Not a manually run suite: ${suite} (${Object.keys(MANUAL_SUITES).join(', ')})`);
  }
  const spec = process.env[RELEASE_VARIABLE]?.trim();
  let tag;
  if (spec) {
    const { findRelease } = require(path.join(ROOT, 'out', 'test', 'live', 'releaseDownload.js'));
    ({ tag } = await findRelease(spec, ROOT));
  }
  const child = spawn(command === 'node' ? process.execPath : command, args, {
    cwd: ROOT,
    stdio: ['inherit', 'pipe', 'pipe'],
    env: { ...process.env, ...(tag ? { [RELEASE_VARIABLE]: tag } : {}) },
    shell: process.platform === 'win32',
  });
  let output = '';
  child.stdout.on('data', d => { process.stdout.write(d); output += d; });
  child.stderr.on('data', d => { process.stderr.write(d); output += d; });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });

  if (!tag) {
    console.log(`\nResults not recorded: set ${RELEASE_VARIABLE} to record them for a release.`);
    return code;
  }
  const row = runRow(suite, output, { tag, date: new Date().toISOString().slice(0, 10), platform: process.platform, env: process.env });
  if (!row) {
    console.log(`\nResults not recorded for ${tag}: the run has no test counts.`);
    return code || 1;
  }
  const file = recordedFile(tag);
  const recorded = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).rows : [];
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ tag, rows: mergeRows(recorded, [row]) }, null, 2) + '\n');
  console.log(`\nRecorded for ${tag} in ${path.relative(ROOT, file)}: ${JSON.stringify(row)}\n` +
    `Upload with: npm run test:live-upload -- ${tag}`);
  return code;
}

function gh(...args) {
  return execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

/** The docs site's versions.json (see scripts/docs-site.mjs), or undefined before the first build. */
async function siteVersions() {
  const { repository } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const [, owner, name] = /github\.com\/([^/]+)\/([^/.]+)/.exec(repository.url);
  const url = `https://${owner}.github.io/${name}/versions.json`;
  const response = await fetch(url);
  if (response.status === 404) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`Downloading ${url}: ${response.status}`);
  }
  return response.json();
}

async function upload(tagArg) {
  const env = process.env[RELEASE_VARIABLE]?.trim();
  const recorded = fs.existsSync(RESULTS_DIR) ? fs.readdirSync(RESULTS_DIR).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)) : [];
  const tag = tagArg ?? (env && TAG.test(env) ? env : recorded.length === 1 ? recorded[0] : undefined);
  if (!tag || !TAG.test(tag)) {
    throw new Error(`Give the release's tag: npm run test:live-upload -- <tag>. Recorded: ${recorded.join(', ') || 'none'}.`);
  }
  if (!recorded.includes(tag)) {
    throw new Error(`Nothing recorded for ${tag}: run the live tests with ${RELEASE_VARIABLE}=${tag} first.`);
  }
  const rows = JSON.parse(fs.readFileSync(recordedFile(tag), 'utf8')).rows;
  await inTempDir(async dir => {
    const current = download(tag, dir);
    const results = { ...current, rows: mergeRows(current.rows, rows) };
    await publish(results, dir);
    if (!BETA.test(tag)) {
      return;
    }
    const final = tag.replace(BETA, '');
    if (!released(final)) {
      return;
    }
    const made = download(final, dir);
    if (made.beta === tag) {
      // Only the rows uploaded now: the final's file may have its own (run against the final).
      await publish({ ...made, rows: mergeRows(made.rows, finalResults(final, { tag, rows }).rows) }, dir);
    } else {
      console.log(`${final} isn't updated: its results are ${made.beta ? `${made.beta}'s` : "from before a final's results named its beta"}.`);
    }
  });
}

/** `final <final tag> <beta tag>`: the final's results made again from the beta's, and uploaded. */
async function remakeFinal(final, beta) {
  if (!TAG.test(final) || BETA.test(final) || !BETA.test(beta) || beta.replace(BETA, '') !== final) {
    throw new Error(`Give a final release's tag and one of its betas' (v0.1.4 v0.1.4-beta.1), not ${final} ${beta}.`);
  }
  const commit = tag => gh('api', `repos/{owner}/{repo}/commits/${tag}`, '--jq', '.sha').trim();
  if (commit(final) !== commit(beta)) {
    throw new Error(`${final} isn't tagged on ${beta}'s commit, so it doesn't ship ${beta}'s build.`);
  }
  await inTempDir(dir => publish(finalResults(final, download(beta, dir)), dir));
}

async function inTempDir(work) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const dir = fs.mkdtempSync(path.join(RESULTS_DIR, 'upload-'));
  try {
    return await work(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function released(tag) {
  try {
    execFileSync('gh', ['release', 'view', tag, '--json', 'tagName'], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** A release's results file, from GitHub Releases. */
function download(tag, dir) {
  const name = resultsFile(tag);
  const into = fs.mkdtempSync(path.join(dir, 'download-'));
  try {
    gh('release', 'download', tag, '--pattern', name, '--dir', into);
  } catch {
    throw new Error(`${tag} has no ${name} on GitHub Releases.`);
  }
  return parseResults(fs.readFileSync(path.join(into, name), 'utf8'), name);
}

/**
 * Uploads a release's results file (replacing its asset), updates its release notes' test lines,
 * and runs Build Docs for it, unless its docs folder has a newer release's docs (a later patch's
 * or beta's), which its build would replace (docs-site.mjs refuses it): then its badges stay.
 */
async function publish(results, dir) {
  const { tag } = results;
  const name = resultsFile(tag);
  const file = path.join(fs.mkdtempSync(path.join(dir, 'upload-')), name);
  fs.writeFileSync(file, JSON.stringify(results, null, 2) + '\n');
  gh('release', 'upload', tag, file, '--clobber');
  const notes = path.join(path.dirname(file), 'notes.md');
  fs.writeFileSync(notes, replaceNotes(gh('release', 'view', tag, '--json', 'body', '--jq', '.body'), releaseNotes(results)));
  gh('release', 'edit', tag, '--notes-file', notes);
  console.log(`Uploaded ${name} to ${tag} and updated its release notes:\n${releaseNotes(results)}`);
  const newer = newerDocs(await siteVersions(), tag);
  if (newer) {
    console.log(`Build Docs not run: ${tag}'s docs folder has ${newer}'s docs, which keep their badges.`);
  } else {
    gh('workflow', 'run', 'build-docs.yml', '-f', `version=${tag}`);
    console.log(`Build Docs is running for ${tag}, to update its badges.`);
  }
}

async function main([command, ...rest]) {
  if (command === 'run' && rest.length >= 2) {
    return run(rest[0], rest[1], rest.slice(2));
  }
  if (command === 'upload' && rest.length <= 1) {
    await upload(rest[0]);
    return 0;
  }
  if (command === 'final' && rest.length === 2) {
    await remakeFinal(rest[0], rest[1]);
    return 0;
  }
  throw new Error('Usage: node scripts/live-results.mjs run <suite> <command> [args...]\n' +
    '       node scripts/live-results.mjs upload [tag]\n' +
    '       node scripts/live-results.mjs final <final tag> <beta tag>');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    e => {
      console.error(`\n${e instanceof Error ? e.message : e}\n`);
      process.exit(1);
    },
  );
}
