[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Releases

Releases are made on `main` by `.github/workflows/release.yml`: a GitHub Release with its `.vsix`, then its docs on the site. Nothing is built for a release: it ships the `.vsix` that the CI build made for `main`'s push of the commit.

1. **Betas are automatic.** Every successful CI build on `main` (its tests passed: see [Tests in CI](tests.md#tests-in-ci)), re-runs included, is released as the next beta of `package.json`'s version, `vX.Y.Z-beta.N`, tagged on that commit: a pre-release (never on a marketplace), its `.vsix` stamped with version `X.Y.Z-beta.N`, its docs at `vX.Y-beta.N/`. So before pushing a new version to `main`, set `version` in `package.json` to `X.Y.Z` and move the CHANGELOG's Unreleased entries under `## [X.Y.Z]`.
2. **The final release is a tag.** When a beta is good, tag its commit `vX.Y.Z` and push the tag: `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`. It is refused unless a beta of `X.Y.Z` was released from that commit, and ships that beta's build, as built. Its docs go to `vX.Y/`, and to `latest/` if it is the newest release (until the first release, `latest/` is a copy of `dev/`).
3. After a final release, raise `version` before the next push to `main`: a released version gets no more betas, and the build's release fails. A new minor version (`X.Y`) also changes the README's test results badge to read `vX.Y/tests.json`: the CI build fails until they match.

**Test results badge.** The README's badge shows the test counts of the newest beta or final release of its minor version, read from `vX.Y/tests.json` on the docs site, and names that version (for example "tests · v0.1.0-beta.3 · 667 passing"). The README is the same everywhere it's shown (GitHub, each `.vsix`, the Marketplace, each docs folder), so each shows its own minor's results. Each release writes the file from its CI build's test counts, and adds a line with them to its release notes; until the first release of a minor, the docs build writes "pending". `dev`'s own results are in its CI runs.

A failed final release can be tried again by deleting its tag (`git push origin :vX.Y.Z`) and pushing it again; a failed beta, by re-running its release. Tag a final release while its CI build is kept: the repository's artifact retention, 90 days by default. A build can be re-run (making a new beta) only within 30 days, so after that an expired build means a new commit on `main`. To rebuild one version's docs, run the **Build Docs** workflow by hand with its tag.
