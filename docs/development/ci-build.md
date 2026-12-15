[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# CI Build

GitHub Actions (`.github/workflows/build-vsix.yml`) run the desktop and web tests on Ubuntu (and, for `main`, the desktop tests on Windows and macOS), then type-check, lint and build a `.vsix`, on every branch push and pull request. The tests are in `.github/workflows/test.yml`, which Build VSIX calls (it can also be run by hand from the Actions tab); the build needs them to pass, so a failing test makes no `.vsix`. The `.vsix` itself is smoke tested before it's uploaded: installed into VS Code, it must activate and register its commands (see [Tests in CI](tests.md#tests-in-ci)). Each test job, and the smoke test, uploads its test counts, which a release puts in its `test-results-<version>.json`, its notes and the README's test results badges (see [Releases](releases.md)); the build runs the release scripts' own tests (`npm run test:scripts`) and checks that the badges read `package.json`'s minor version. Each file is named `<name>-<version>+<commit>.vsix`, so you can tell which commit it was built from.

The documentation site is built and published by `.github/workflows/build-docs.yml`: pull requests that change the docs only build it (a dead link fails the check); pushes to `dev` publish `dev/`, and each release publishes its version (see [Releases](releases.md)). It is served by GitHub Pages from the `gh-pages` branch, which only the workflow writes to.

Download the latest builds from https://github.com/vscode-fabric-supersat/vscode-fabric-supersat/actions. GitHub delivers each inside a zip: unzip it to get the `.vsix`, then install it with `code --install-extension <file>.vsix` (or **Extensions → … → Install from VSIX…**).
