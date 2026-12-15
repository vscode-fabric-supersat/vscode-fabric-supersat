// The live runners' release build (`FABRIC_LIVE_RELEASE`, see config.ts): before VS Code starts,
// finds the release on GitHub Releases (public: no sign-in), checks that the checkout is that
// release's commit, so the tests are the ones written for that build, then downloads its `.vsix`
// and unpacks the `extension/` folder into `RELEASE_DIR` (emptied each run). The runners start
// VS Code with that folder as the extension under test; the tests still come from the checkout.
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import { RELEASE_VARIABLE } from './config';
import { extensionEntry, type GitHubRelease, pickRelease, ReleaseError, vsixAsset } from './release';

/** Under the repository root; git-ignored with the rest of `.vscode-test/`. */
export const RELEASE_DIR = path.join('.vscode-test', 'live-release', 'extension');

export interface ReleaseBuild {
  tag: string;
  commit: string;
  /** The unpacked extension, for `extensionDevelopmentPath`. */
  extensionPath: string;
}

async function github<T>(api: string): Promise<T> {
  const response = await fetch(`https://api.github.com${api}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'fabric-supersat-live-tests' },
  });
  if (!response.ok) {
    throw new ReleaseError(`GitHub ${api}: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as T;
}

/** `owner/name`, from package.json's repository URL. */
function repository(root: string): string {
  const { repository } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { repository: { url: string } };
  const m = /github\.com\/([^/]+\/[^/.]+)/.exec(repository.url);
  if (!m) {
    throw new ReleaseError(`Not a GitHub repository: ${repository.url}`);
  }
  return m[1];
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

/** Refuses unless `root` is checked out at `commit`, with no change to a tracked file or new file under src/. */
function checkCheckout(root: string, tag: string, commit: string): void {
  const head = git(root, 'rev-parse', 'HEAD');
  if (head !== commit) {
    throw new ReleaseError(
      `${RELEASE_VARIABLE}=${tag} tests that release's build with the tests written for it: check out its commit first ` +
        `(git fetch --tags && git checkout ${tag}). The checkout is at ${head.slice(0, 12)}, ${tag} at ${commit.slice(0, 12)}.`,
    );
  }
  const changed = [git(root, 'status', '--porcelain', '--untracked-files=no'), git(root, 'status', '--porcelain', '--', 'src')].filter(Boolean);
  if (changed.length) {
    throw new ReleaseError(`${RELEASE_VARIABLE}=${tag} needs the checkout as ${tag} has it; changed:\n${[...new Set(changed.join('\n').split('\n'))].join('\n')}`);
  }
}

/** Every release, newest first (GitHub pages them). */
async function releases(repo: string): Promise<GitHubRelease[]> {
  const all: GitHubRelease[] = [];
  for (let page = 1; ; page++) {
    const batch = await github<GitHubRelease[]>(`/repos/${repo}/releases?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) {
      return all;
    }
  }
}

/**
 * The release `spec` names (a tag, `beta` or `latest`), once the checkout is checked to be its
 * commit. Also used by scripts/live-results.mjs, which records a run's results for the tag.
 */
export async function findRelease(spec: string, root: string): Promise<{ tag: string; commit: string; release: GitHubRelease }> {
  const repo = repository(root);
  const release = pickRelease(spec, await releases(repo));
  const tag = release.tag_name;
  const { sha: commit } = await github<{ sha: string }>(`/repos/${repo}/commits/${encodeURIComponent(tag)}`);
  checkCheckout(root, tag, commit);
  return { tag, commit, release };
}

/** Finds the release `spec` names, checks the checkout, and unpacks its `.vsix` (see the top of this file). */
export async function prepareRelease(spec: string, root: string): Promise<ReleaseBuild> {
  const { tag, commit, release } = await findRelease(spec, root);

  const asset = vsixAsset(release);
  const response = await fetch(asset.url);
  if (!response.ok) {
    throw new ReleaseError(`Downloading ${asset.name}: ${response.status}`);
  }
  const zip = await JSZip.loadAsync(await response.arrayBuffer());
  const extensionPath = path.join(root, RELEASE_DIR);
  fs.rmSync(extensionPath, { recursive: true, force: true });
  for (const entry of Object.values(zip.files)) {
    const rest = extensionEntry(entry.name);
    if (rest !== undefined) {
      const file = path.join(extensionPath, ...rest.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, await entry.async('nodebuffer'));
    }
  }
  // The Release workflow stamps each beta's version in its .vsix: the build is the release's.
  const version = (JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8')) as { version: string }).version;
  if (`v${version}` !== tag) {
    throw new ReleaseError(`${asset.name} of ${tag} has version ${version}.`);
  }
  console.log(`\nTesting release ${tag} (${asset.name}, commit ${commit.slice(0, 12)}), unpacked in ${RELEASE_DIR}\n`);
  return { tag, commit, extensionPath };
}
