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
//                   "betas": { "v0.3-beta.1": "v0.3.0-beta.1" } }
//                 "betas" are the open ones, folder to tag: a final release of a beta's version (or a
//                 newer one) closes it. A closed beta's folder stays, for links to it.
//   index.html    redirects to latest/; 404.html: latest/'s; .nojekyll: no Jekyll on GitHub Pages
//   vX.Y/tests.json  the test results badge's data (README.md: a shields.io endpoint badge), for
//                 package.json's minor version: written by every build, before that minor's release
//                 too (then it's the only file in vX.Y/, and versions.json doesn't list it). Given in
//                 TESTS_BADGE by the Release workflow, for each beta and final release; otherwise the
//                 one there is kept (a build empties the folder it builds), or "pending" if none.
//
// `build` builds the docs in this working tree as the given version: check out the version's tag to
// build it. A version's folder is only written when that version is built, so older folders
// are left as they were built.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  try {
    build(arg);
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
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

function build(version) {
  const versionsFile = path.join(site, 'versions.json');
  const versions = fs.existsSync(versionsFile)
    ? JSON.parse(fs.readFileSync(versionsFile, 'utf8'))
    : { latest: null, versions: [] };
  versions.betas ??= {};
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
      // A beta: vX.Y-beta.N/, unless a newer open beta's docs are there.
      const folder = `v${m[1]}.${m[2]}${m[4]}`;
      const there = versions.betas[folder];
      if (there && compareVersions(version, there) < 0) {
        throw new Error(`${folder}/ has the docs of a newer beta, ${there}: ${version} would replace them.`);
      }
      versions.betas[folder] = version;
      versions.betas = Object.fromEntries(Object.entries(versions.betas)
        .sort(([, a], [, b]) => compareVersions(b, a)));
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

  const badge = testsBadge();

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

  badge.write();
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

/**
 * The test results badge's file, vX.Y/tests.json for package.json's version: read before the build
 * (which may empty vX.Y/), written after it.
 */
function testsBadge() {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const minor = `v${version.split('.').slice(0, 2).join('.')}`;
  const file = path.join(site, minor, 'tests.json');
  const valid = (json) => {
    try {
      const badge = JSON.parse(json);
      return badge?.schemaVersion === 1 && typeof badge.label === 'string' && typeof badge.message === 'string';
    } catch {
      return false;
    }
  };
  // Empty when not given (the workflow sets TESTS_BADGE either way).
  let json = process.env.TESTS_BADGE || undefined;
  if (json !== undefined && !valid(json)) {
    throw new Error(`TESTS_BADGE isn't a shields.io endpoint badge: ${json}`);
  }
  if (json === undefined && fs.existsSync(file)) {
    const kept = fs.readFileSync(file, 'utf8');
    json = valid(kept) ? kept : undefined;
  }
  json ??= JSON.stringify({ schemaVersion: 1, label: `tests · ${minor}`, message: 'pending', color: 'lightgrey' });
  return {
    write() {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, json.trimEnd() + '\n');
      console.log(`Test results badge, ${minor}/tests.json: ${json.trim()}`);
    },
  };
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
