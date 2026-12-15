// Which docs folder a release's docs go in, and whether a build of them would replace a newer
// release's: shared by scripts/docs-site.mjs (which refuses such a build) and scripts/live-results.mjs
// (which then uploads results without starting Build Docs). See the top of docs-site.mjs for the folders.

const TAG = /^v(\d+)\.(\d+)\.(\d+)(-beta\.[1-9]\d*)?$/;

/** Compares version tags, vX.Y.Z or vX.Y.Z-beta.N; a beta comes before its version. */
export function compareVersions(a, b) {
  const parse = v => {
    const [, x, y, z, n] = /^v(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v);
    return [x, y, z, n ?? Infinity].map(Number);
  };
  const pa = parse(a);
  const pb = parse(b);
  const i = pa.findIndex((p, j) => p !== pb[j]);
  return i < 0 ? 0 : pa[i] - pb[i];
}

/** A release's docs folder: vX.Y-beta.N/ for a beta, vX.Y/ for a final release; undefined if not a tag. */
export function docsFolder(tag) {
  const m = TAG.exec(tag);
  return m ? `v${m[1]}.${m[2]}${m[4] ?? ''}` : undefined;
}

/**
 * The newer release whose docs are in `tag`'s folder, by versions.json's "built" map (each
 * folder's last release built; for a beta folder before that map, its "betas" entry), or undefined
 * if building `tag` replaces none: a patch's docs never replace a later patch's.
 */
export function newerDocs(versions, tag) {
  const folder = docsFolder(tag);
  const there = versions?.built?.[folder] ?? versions?.betas?.[folder];
  return there && compareVersions(tag, there) < 0 ? there : undefined;
}
