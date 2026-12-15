// Builds the documentation site's versions into a folder laid out as the gh-pages branch is, and
// serves that folder as GitHub Pages would, to check it locally. It doesn't commit or push.
//
//   node scripts/docs-site.mjs build <site folder> <dev | vX.Y.Z | vX.Y.Z-beta.N>
//   node scripts/docs-site.mjs serve <site folder> [port]
//
// The site folder holds one folder per version, and files that every version shares:
//   dev/          the dev branch
//   v0.1/, v0.2/  one per minor release (a patch release rebuilds its minor's folder)
//   latest/       a copy of the newest release, or of dev/ until the first release
//   v0.3-beta.1/  one per beta: minor and beta number (a patch's beta rebuilds the same-numbered one)
//   versions.json for the version dropdown:
//                 { "latest": "v0.2" | null, "versions": ["v0.2", "v0.1"],
//                   "betas": { "v0.3-beta.1": "v0.3.0-beta.1" },
//                   "built": { "v0.3-beta.1": "v0.3.0-beta.1", "v0.2-beta.1": "v0.2.0-beta.1" } }
//                 "betas" are the open ones, folder to tag: a final release of a beta's version (or a
//                 newer one) closes it. A closed beta's folder stays, for links to it, and can be
//                 rebuilt (for example for new test results) without opening it again. "built" is
//                 each beta folder's last tag built, open or closed: a beta's build is refused when
//                 its folder has a newer beta's docs.
//   index.html    redirects to latest/; 404.html: latest/'s; .nojekyll: no Jekyll on GitHub Pages
//   <folder>/tests*.json the test results badges' data (README.md's Test Results table: shields.io
//                 endpoint badges, see scripts/test-badges.mjs). A version's build writes them in each
//                 folder it builds, from that release's test-results-<version>.json on GitHub Releases, and the
//                 home page's badges read them there (.vitepress/config.mts): a beta's folder shows the
//                 beta's results, vX.Y/ (and latest/) its newest final release's. README.md itself
//                 reads vX.Y/: before a minor's first final release, a build of dev writes "no results"
//                 (and "not run") there for any badge it shows that's missing.
//
// `build` builds the docs in this working tree as the given version: check out the version's tag to
// build it. A version's folder is only written when that version is built, so older folders
// are left as they were built.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { folderBadges, parseResults, resultsFile } from './test-badges.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '/vscode-fabric-supersat/'; // the GitHub Pages project site's path
const VITEPRESS = path.join(ROOT, 'node_modules', 'vitepress', 'bin', 'vitepress.js');

const [command, siteArg, arg] = process.argv.slice(2);
if (!siteArg || (command !== 'build' && command !== 'serve') || (command === 'build' && !arg)) {
  console.error('Usage: node scripts/docs-site.mjs build <site folder> <dev | vX.Y.Z | vX.Y.Z-beta.N>\n' +
    '       node scripts/docs-site.mjs serve <site folder> [port]');
  process.exit(2);
}
const site = path.resolve(siteArg);
if (command === 'build') {
  build(arg).catch(e => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else {
  serve(Number(arg) || 8080);
}

/** Newest first: v0.10 before v0.9. */
function byVersionDesc(a, b) {
  const [aMajor, aMinor] = a.slice(1).split('.').map(Number);
  const [bMajor, bMinor] = b.slice(1).split('.').map(Number);
  return bMajor - aMajor || bMinor - aMinor;
}

/** Compares version tags, vX.Y.Z or vX.Y.Z-beta.N; a beta comes before its version. */
function compareVersions(a, b) {
  const parse = v => {
    const [, x, y, z, n] = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v);
    return [x, y, z, n ?? Infinity].map(Number);
  };
  const pa = parse(a);
  const pb = parse(b);
  const i = pa.findIndex((p, j) => p !== pb[j]);
  return i < 0 ? 0 : pa[i] - pb[i];
}

async function build(version) {
  const versionsFile = path.join(site, 'versions.json');
  const versions = fs.existsSync(versionsFile)
    ? JSON.parse(fs.readFileSync(versionsFile, 'utf8'))
    : { latest: null, versions: [] };
  versions.betas ??= {};
  versions.built ??= { ...versions.betas };
  delete versions.beta; // the earlier single beta/ folder's entry

  // What to build: [folder, git ref for links to repo files, the version dropdown's title].
  const builds = [];
  if (version === 'dev') {
    builds.push(['dev', 'dev', 'dev']);
    if (!versions.latest) {
      builds.push(['latest', 'dev', 'dev']);
    }
  } else {
    const m = /^v(\d+)\.(\d+)\.(\d+)(-beta\.[1-9]\d*)?$/.exec(version);
    if (!m) {
      throw new Error(`Not a version: ${version}. Give dev or a version tag such as v0.1.0 or v0.1.0-beta.1.`);
    }
    if (m[4]) {
      // A beta: vX.Y-beta.N/, unless a newer beta's docs are there. Built again once closed
      // (its tag already built there, and no longer open), it stays closed.
      const folder = `v${m[1]}.${m[2]}${m[4]}`;
      const there = versions.built[folder] ?? versions.betas[folder];
      if (there && compareVersions(version, there) < 0) {
        throw new Error(`${folder}/ has the docs of a newer beta, ${there}: ${version} would replace them.`);
      }
      if (!(there === version && !(folder in versions.betas))) {
        versions.betas[folder] = version;
        versions.betas = Object.fromEntries(Object.entries(versions.betas)
          .sort(([, a], [, b]) => compareVersions(b, a)));
      }
      versions.built[folder] = version;
      builds.push([folder, version, version]);
    } else {
      // A final release: its minor's folder, and latest/ if it's the newest. Its betas are done.
      const folder = `v${m[1]}.${m[2]}`;
      if (!versions.versions.includes(folder)) {
        versions.versions.push(folder);
      }
      versions.versions.sort(byVersionDesc);
      versions.latest = versions.versions[0];
      for (const [betaFolder, tag] of Object.entries(versions.betas)) {
        if (compareVersions(tag, version) < 0) {
          delete versions.betas[betaFolder];
        }
      }
      builds.push([folder, version, folder]);
      if (versions.latest === folder) {
        builds.push(['latest', version, `${folder} (latest)`]);
      }
    }
  }

  const results = version === 'dev' ? undefined : await releaseResults(version);

  fs.mkdirSync(site, { recursive: true });
  for (const [folder, ref, label] of builds) {
    // VitePress empties the folder it builds into.
    const outDir = path.join(site, folder);
    console.log(`Building ${folder}/ (links to ${ref})`);
    const result = spawnSync(process.execPath, [VITEPRESS, 'build', '--outDir', outDir], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, DOCS_VERSION: folder, DOCS_REF: ref, DOCS_LABEL: label },
    });
    if (result.status !== 0) {
      throw new Error(`Building ${folder}/ failed`);
    }
  }

  writeBadges(builds.map(([folder]) => folder), version, results);
  fs.writeFileSync(versionsFile, JSON.stringify(versions, null, 2) + '\n');
  fs.writeFileSync(path.join(site, 'index.html'), [
    '<!DOCTYPE html>',
    '<meta charset="utf-8">',
    '<title>Fabric Supersat</title>',
    '<link rel="canonical" href="latest/">',
    '<meta http-equiv="refresh" content="0; url=latest/">',
    "<script>location.replace('latest/' + location.hash)</script>",
    '<a href="latest/">Fabric Supersat documentation</a>',
    '',
  ].join('\n'));
  fs.copyFileSync(path.join(site, 'latest', '404.html'), path.join(site, '404.html'));
  fs.writeFileSync(path.join(site, '.nojekyll'), '');
  console.log(`Built ${builds.map(([folder]) => folder + '/').join(' and ')} in ${site}; ` +
    `latest release: ${versions.latest ?? 'none yet'}`);
}

/** The repository's `owner/name`, from package.json's repository URL. */
function repository() {
  const { repository } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return /github\.com\/([^/]+\/[^/.]+)/.exec(repository.url)[1];
}

/** A release's test-results-<version>.json from GitHub Releases (public), or undefined if it has none. */
async function releaseResults(tag) {
  const url = `https://github.com/${repository()}/releases/download/${tag}/${resultsFile(tag)}`;
  const response = await fetch(url);
  if (response.status === 404) {
    console.warn(`${tag} has no ${resultsFile(tag)}: its badges read "no results".`);
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`Downloading ${url}: ${response.status}`);
  }
  return parseResults(await response.text(), url);
}

/**
 * The test results badges' files (see the top of this file): in each folder built for a release,
 * from its results; for dev, in README.md's vX.Y/, only those missing.
 */
function writeBadges(folders, version, results) {
  const { version: packageVersion } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const minor = `v${packageVersion.split('.').slice(0, 2).join('.')}`;
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const shown = [...new Set([...readme.matchAll(new RegExp(`/vscode-fabric-supersat/${minor.replace('.', '\\.')}/(tests[a-z0-9.-]*\\.json)`, 'g'))]
    .map(m => m[1]))];
  const write = (folder, badges, keep) => {
    fs.mkdirSync(path.join(site, folder), { recursive: true });
    for (const [file, badge] of Object.entries(badges).sort()) {
      const target = path.join(site, folder, file);
      if (keep && fs.existsSync(target)) {
        continue;
      }
      const json = JSON.stringify(badge);
      fs.writeFileSync(target, json + '\n');
      console.log(`Test results badge, ${folder}/${file}: ${json}`);
    }
  };
  if (version === 'dev') {
    write(minor, folderBadges(undefined, shown, minor), true);
  } else {
    for (const folder of folders) {
      write(folder, folderBadges(results, shown, version), false);
    }
  }
}

function serve(port) {
  const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  };
  http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    if (!url.startsWith(BASE)) {
      res.writeHead(302, { location: BASE });
      return res.end();
    }
    // As GitHub Pages: /x serves x.html, /x/ serves x/index.html, else the site's 404.html.
    const file = path.join(site, url.slice(BASE.length));
    const found = [file, file + '.html', path.join(file, 'index.html')]
      .find(f => (f === site || f.startsWith(site + path.sep)) && fs.statSync(f, { throwIfNoEntry: false })?.isFile());
    if (!found) {
      res.writeHead(404, { 'content-type': types['.html'] });
      return res.end(fs.readFileSync(path.join(site, '404.html')));
    }
    res.writeHead(200, { 'content-type': types[path.extname(found)] ?? 'application/octet-stream' });
    res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(found));
  }).listen(port, () => console.log(`Serving ${site} at http://localhost:${port}${BASE}`));
}
