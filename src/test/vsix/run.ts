// `npm run test:vsix -- <file.vsix>`: the smoke test of a packaged .vsix, run by the Build VSIX
// workflow after Package and before the upload. Installs the .vsix into the current release of
// desktop VS Code, in its own extensions folder and user data (emptied each run, so it never
// reaches `npm test`), then runs smoke.test.ts there. The other tests run the development build
// from source; this catches what only the package can get wrong: a file the extension needs that
// .vscodeignore leaves out, or a problem in the minified production build.
// See docs/development/tests.md.
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } from '@vscode/test-electron';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function main(): Promise<void> {
  const vsix = process.argv[2];
  if (!vsix || !fs.existsSync(vsix)) {
    throw new Error('Usage: npm run test:vsix -- <file.vsix>');
  }
  const root = path.resolve(__dirname, '../../..');
  const extensionsDir = path.join(root, '.vscode-test/vsix-extensions');
  const userDataDir = path.join(root, '.vscode-test/vsix-user-data');
  for (const dir of [extensionsDir, userDataDir]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const dirs = [`--extensions-dir=${extensionsDir}`, `--user-data-dir=${userDataDir}`];

  const vscodeExecutablePath = await downloadAndUnzipVSCode('stable');
  // reuseMachineInstall: no default folders added, only ours.
  const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath, { reuseMachineInstall: true });
  // Without VSCODE_IPC_HOOK_CLI: in a VS Code terminal, the CLI would hand the install to that
  // VS Code (ignoring our folders) and install the .vsix there.
  const env = { ...process.env };
  delete env.VSCODE_IPC_HOOK_CLI;
  const install = spawnSync(cli, [...cliArgs, ...dirs, '--install-extension', path.resolve(vsix)], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env,
  });
  if (install.status !== 0) {
    throw new Error(`Couldn't install ${vsix} (exit code ${install.status})`);
  }

  const { publisher, name, version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Record<string, string>;
  await runTests({
    vscodeExecutablePath,
    // A stand-in with no code: VS Code needs a development extension to run tests from, and the
    // extension itself must be the installed one.
    extensionDevelopmentPath: path.join(root, 'src/test/vsix/host'),
    extensionTestsPath: path.join(__dirname, 'index.js'),
    extensionTestsEnv: { SMOKE_EXTENSION_ID: `${publisher}.${name}`, SMOKE_EXTENSION_VERSION: version, SMOKE_EXTENSIONS_DIR: extensionsDir },
    launchArgs: [...dirs, '--disable-workspace-trust'],
  });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
