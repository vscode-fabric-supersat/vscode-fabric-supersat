// Shared by the live runners (no `vscode`, no Node APIs: the shared tests run in a browser too):
// choosing the GitHub release that `FABRIC_LIVE_RELEASE` names, and where each file of its `.vsix`
// goes. The download, the unpacking and the check of the checkout are in releaseDownload.ts.

/** A release as GitHub's REST API gives it (only what the runners use). */
export interface GitHubRelease {
  tag_name: string;
  prerelease: boolean;
  draft: boolean;
  assets: { name: string; browser_download_url: string }[];
}

export class ReleaseError extends Error {}

const BETA_TAG = /^v(\d+)\.(\d+)\.(\d+)-beta\.(\d+)$/;
const FINAL_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/** A tag's version as numbers, for sorting: `[X, Y, Z, N]`, N being Infinity for a final release. */
function versionOf(tag: string): number[] | undefined {
  const m = BETA_TAG.exec(tag) ?? FINAL_TAG.exec(tag);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])] : undefined;
}

function newer(a: GitHubRelease, b: GitHubRelease): number {
  const [va, vb] = [versionOf(a.tag_name)!, versionOf(b.tag_name)!];
  const i = va.findIndex((n, j) => n !== vb[j]);
  return i < 0 ? 0 : vb[i] - va[i];
}

/**
 * The release `spec` names among `releases`: its tag, or the newest beta (`beta`) or final
 * release (`latest`) by version. A beta's tag must be a pre-release and a final's not, as the
 * Release workflow makes them; drafts never count.
 */
export function pickRelease(spec: string, releases: GitHubRelease[]): GitHubRelease {
  const published = releases.filter((r) => !r.draft);
  if (spec === 'beta' || spec === 'latest') {
    const beta = spec === 'beta';
    const found = published.filter((r) => r.prerelease === beta && (beta ? BETA_TAG : FINAL_TAG).test(r.tag_name)).sort(newer)[0];
    if (!found) {
      throw new ReleaseError(`No ${beta ? 'beta' : 'final release'} on GitHub Releases yet.`);
    }
    return found;
  }
  const found = published.find((r) => r.tag_name === spec);
  if (!found) {
    throw new ReleaseError(`No release ${spec} on GitHub Releases.`);
  }
  if (found.prerelease !== BETA_TAG.test(spec)) {
    throw new ReleaseError(`Release ${spec} is ${found.prerelease ? 'a pre-release' : 'not a pre-release'}: not one the Release workflow made.`);
  }
  return found;
}

/** The release's one `.vsix` asset. */
export function vsixAsset(release: GitHubRelease): { name: string; url: string } {
  const vsix = release.assets.filter((a) => a.name.endsWith('.vsix'));
  if (vsix.length !== 1) {
    throw new ReleaseError(`Release ${release.tag_name} has ${vsix.length} .vsix files; expected one.`);
  }
  return { name: vsix[0].name, url: vsix[0].browser_download_url };
}

/**
 * Where a `.vsix` entry goes in the unpacked extension: the path under its `extension/` folder,
 * or `undefined` for an entry outside it (the manifest, `[Content_Types].xml`) or a folder.
 * Throws for a path that could leave the folder.
 */
export function extensionEntry(entry: string): string | undefined {
  if (!entry.startsWith('extension/') || entry.endsWith('/')) {
    return undefined;
  }
  const rest = entry.slice('extension/'.length);
  if (rest.includes('\\') || rest.split('/').some((part) => part === '' || part === '.' || part === '..') || /^[a-zA-Z]:/.test(rest)) {
    throw new ReleaseError(`Unsafe path in the .vsix: ${entry}`);
  }
  return rest;
}
