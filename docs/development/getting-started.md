[Fabric Supersat](../../README.md) › [Development](../../DEVELOPMENT.md)

# Getting Started

Building requires Node.js 22 or later (`@vscode/vsce` 4.x needs it; CI uses 22). The extension itself runs on the Node.js built into VS Code, which is why `@types/node` stays at the version matching the oldest supported VS Code (`engines.vscode` in `package.json`).

```sh
npm install
npm run watch        # type-check + rebuild on change
```

Press **F5** in VS Code and pick a launch config (`.vscode/launch.json`):

- **Run Extension (Desktop)** runs the Node.js extension host using `dist/node/extension.js`.
- **Run Extension (Web Worker)** runs the browser extension host inside desktop VS Code using `dist/web/extension.js`.
- **Extension Tests (Web Worker)** runs the shared tests in the browser extension host inside desktop VS Code, for debugging them.

| Script | What it does |
| --- | --- |
| `npm run watch` | Type-check and rebuild both bundles on change. |
| `npm run compile` | Type-check (`npm run check-types`), lint (`npm run lint`), and build both bundles. |
| `npm run package` | Production (minified) build. |
| `npm run run:web` | Run the extension in Chromium, serving VS Code for the Web at http://localhost:3000. |
| `npm run icon` | Re-render `icon.png` from `images/icon.svg`. Needs `npx playwright install chromium` once. |
| `npm run docs:dev` | Serve the documentation site with live reload, at http://localhost:5173/vscode-fabric-supersat/dev/. |
| `npm run docs:build` | Build the documentation site into `.vitepress/dist/`. Fails on a dead link. |
| `npm run docs:preview` | Serve the built site, as GitHub Pages would. |
| `npm run docs:site -- build <folder> <dev \| vX.Y.Z>` | Build one version of the site into `<folder>`, laid out as the `gh-pages` branch is (one folder per version, `latest/`, `versions.json`). `npm run docs:site -- serve <folder>` serves it at http://localhost:8080/vscode-fabric-supersat/. |
| `npm run vsce:package` | Build `vscode-fabric-supersat-<version>.vsix` (version from `package.json`). Install it with `code --install-extension ./vscode-fabric-supersat-<version>.vsix`. |

The test scripts, and how to run them on headless Linux, are in [Tests](tests.md).
