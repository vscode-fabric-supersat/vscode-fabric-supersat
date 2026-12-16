[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Releases

Releases are made on `main` by `.github/workflows/release.yml`: a GitHub Release with its `.vsix`, then its docs on the site. Nothing is built for a release: it ships the `.vsix` that the CI build made for `main`'s push of the commit.

1. **Betas are automatic.** Every successful CI build on `main` (its tests passed: see [Tests in CI](tests.md#tests-in-ci)), re-runs included, is released as the next beta of `package.json`'s version, `vX.Y.Z-beta.N`, tagged on that commit: a pre-release (never on a marketplace), its `.vsix` stamped with version `X.Y.Z-beta.N`, its docs at `vX.Y-beta.N/`. So before pushing a new version to `main`, set `version` in `package.json` to `X.Y.Z` and move the CHANGELOG's Unreleased entries under `## [X.Y.Z]`.
2. **Test the beta against Fabric.** CI can't run the [live tests](tests.md#live-tests), so run them, desktop and web, against the beta you mean to release, then upload the results to its release (`npm run test:live-upload`, which also rebuilds its docs' badges). A failing or missing run doesn't stop the final release: its results show on its badges and in its notes.

   ```sh
   git fetch --tags && git checkout vX.Y.Z-beta.N
   export FABRIC_LIVE_RELEASE=vX.Y.Z-beta.N FABRIC_LIVE_DEV="…" FABRIC_LIVE_TEST="…" FABRIC_LIVE_PROD="…"
   xvfb-run -a npm run test:live; npm run test:live-web
   npm run test:live-upload -- vX.Y.Z-beta.N
   ```

3. **The final release is a tag.** When a beta is good, tag its commit `vX.Y.Z` and push the tag: `git tag vX.Y.Z <commit> && git push origin vX.Y.Z`. It is refused unless a beta of `X.Y.Z` was released from that commit, and ships that beta's build, as built. Its docs go to `vX.Y/`, and to `latest/` if it is the newest release (until the first release, `latest/` is a copy of `dev/`).
4. After a final release, raise `version` before the next push to `main`: a released version gets no more betas, and the build's release fails. A new minor version (`X.Y`) also changes the README's test results badges to read `vX.Y/`: the CI build fails until they match.

**Test results.** Each release has its test results as an asset, `test-results-<version>.json` (`scripts/test-badges.mjs`): a beta's from its CI build's test counts, a final release's its beta's (the same `.vsix`), under its own version: results run against that beta name the final release. The manually run results (live tests and fixture updates, recorded by `scripts/live-results.mjs` when `FABRIC_LIVE_RELEASE` is set) carry over from release to release, naming the version and date they were run, until they're run again for a release and uploaded to it, at any time: any release's, a beta's after its final release too (its docs are rebuilt, and stay closed; the final release made from it gets them too), except that a release's docs aren't rebuilt once its folder has a later patch's or beta's (`scripts/docs-versions.mjs`). The release notes give both. Releases before 0.1.4 had theirs written once, from their CI builds' test counts (#16).

**Test results badges.** Each row of the README's [Test Results](../../README.md#test-results) table has a badge per test run, read from `tests-<row>.json` on the docs site and naming the version tested (for example "v0.1.4 · 698 passing · VS Code 1.150.0"), and linking to the releases, whose notes and `test-results-<version>.json` give each release's results. Each release's docs build writes them in the folders it builds, from that release's `test-results-<version>.json`, and its docs' home page reads them there: a beta's docs show the beta's results, `vX.Y/` its minor's newest final release's. The README itself (GitHub, a final `.vsix`, the Marketplace) reads `vX.Y/`; a beta's `.vsix` is stamped to read its beta's folder. A row with no results reads "no results", or "not run" for a manually run row. `vX.Y/tests.json` is one badge for the whole release, which v0.1.0's README shows. `dev`'s own results are in its CI runs.

**Version tags are protected.** The `VersionTagsProtect` tag ruleset (Settings › Rules › Rulesets) stops any `v*` tag from being moved or deleted, so a release always points at the commit it shipped; creating tags is allowed. To delete one, disable the ruleset, delete the tag, and enable it again.

A failed final release can be tried again by deleting its tag (`git push origin :vX.Y.Z`, with the ruleset disabled) and pushing it again; a failed beta, by re-running its release. Tag a final release while its CI build is kept: the repository's artifact retention, 90 days by default. A build can be re-run (making a new beta) only within 30 days, so after that an expired build means a new commit on `main`. To rebuild one version's docs, run the **Build Docs** workflow by hand with its tag.
