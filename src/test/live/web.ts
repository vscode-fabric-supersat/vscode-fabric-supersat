// `npm run test:live-web`: the live suite (suite.ts) in VS Code for the Web, in headless
// Chromium with @vscode/test-web and a project folder. Never part of `npm test` or
// `npm run test:web`. See docs/development/tests.md, "Live Tests".
//
// Before the browser starts, this checks the variables and the workspaces as `npm run test:live`
// does, and deletes what an earlier run that stopped early left. The browser can't run the Azure
// CLI, so this serves it what it needs from a server on 127.0.0.1, for this run only: the
// configuration, the account, and the Azure CLI's token (the tests paste it when the extension
// asks, and their own REST client uses it). The token stays in memory: the only file written is
// `SERVER_FILE`, with the server's address and a random key. The test web server serves that
// file to anything that asks, so the key is good once only: the tests trade it for a second
// secret, which they keep in memory, and the file is deleted at once (and when the run ends, if
// it never was). The server answers only the test web server's origins (`allowedOrigin`).
//
// With FABRIC_LIVE_RELEASE, the extension under test is that release's .vsix, unpacked
// (releaseDownload.ts). The test bundle is copied into its folder, and `SERVER_FILE` written
// there: the test web server serves the tests from the extension's folder, and the tests must be
// in it to share the extension's `vscode` API object (see .vscode-test-live.mjs).
import { runTests } from '@vscode/test-web';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import type { ServedConfig } from '../web/live';
import { azureCliSignIn } from './azureCli';
import { readLiveConfig } from './config';
import { LiveFabric } from './fabricRest';
import { prepareRelease } from './releaseDownload';
import { prepareLiveRun } from './safety';

const ROOT = path.resolve(__dirname, '..', '..', '..');
/** The test bundle's folder, in the extension's folder: the bundle reads `SERVER_FILE` there (see src/test/web/live.ts). */
const TEST_DIR = path.join('dist', 'web', 'test');
/** Next to the test bundle. Git-ignored, as dist/ is. */
const SERVER_FILE = 'live-server.json';
const TESTS = 'live.js';
/** Its own project folder, emptied each run (the browser keeps its changes in memory). */
const FOLDER = path.join(ROOT, '.vscode-test-web', 'live-project');
/**
 * The pasted token must outlast the run (about 5 minutes): the extension would ask for a new
 * one, which no rule answers. A long Publish Environment can still outlast it.
 */
const MIN_TOKEN_MINUTES = 20;
/** The test web server's port (@vscode/test-web's default), for the origins the token server answers. */
const TEST_WEB_PORT = 3000;

/**
 * Whether `origin` is the test web server's: the workbench (`http://localhost:3000`) or the
 * web worker extension host, served from a subdomain (`http://<uuid>.localhost:3000`).
 */
export function allowedOrigin(origin: string | undefined, port = TEST_WEB_PORT): boolean {
  return origin !== undefined && new RegExp(`^http://([a-z0-9-]+\\.)?localhost:${port}$`).test(origin);
}

async function main(): Promise<number> {
  const config = readLiveConfig();
  const extension = config.release ? (await prepareRelease(config.release, ROOT)).extensionPath : ROOT;
  const testDir = path.join(extension, TEST_DIR);
  if (extension !== ROOT) {
    fs.mkdirSync(testDir, { recursive: true });
    for (const file of fs.readdirSync(path.join(ROOT, TEST_DIR)).filter((f) => f.startsWith(TESTS))) {
      fs.copyFileSync(path.join(ROOT, TEST_DIR, file), path.join(testDir, file)); // live.js and its source map
    }
  }
  const serverFile = path.join(testDir, SERVER_FILE);
  const signIn = azureCliSignIn();
  const fabric = new LiveFabric(signIn);
  await prepareLiveRun(fabric, config);
  const [account, tenant] = await Promise.all([fabric.account(), fabric.tenant()]);
  const left = Math.floor(((await signIn.token()).expiresAt - Date.now()) / 60_000);
  if (left < MIN_TOKEN_MINUTES) {
    throw new Error(
      `The Azure CLI's Fabric token expires in ${left} minutes; the run needs ${MIN_TOKEN_MINUTES}. ` +
        'Run "az account clear" and "az login" again for a new one, or wait until this one expires.',
    );
  }

  /** Good for one `/session` only. */
  let key: string | undefined = randomUUID();
  /** What `/session` gave the tests, required by `/config` and `/token`. */
  let secret: string | undefined;
  const served: ServedConfig = { config, account, tenant };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const origin = req.headers.origin;
    res.setHeader('Cache-Control', 'no-store');
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!allowedOrigin(origin)) {
      return send(403, { error: 'forbidden' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin!);
    res.setHeader('Vary', 'Origin');
    if (req.method !== 'GET') {
      return send(403, { error: 'forbidden' });
    }
    if (url.pathname === '/session') {
      if (!key || url.searchParams.get('key') !== key) {
        return send(403, { error: 'forbidden' });
      }
      key = undefined;
      fs.rmSync(serverFile, { force: true });
      secret = randomUUID();
      return send(200, { secret });
    }
    if (!secret || url.searchParams.get('secret') !== secret) {
      return send(403, { error: 'forbidden' });
    }
    if (url.pathname === '/config') {
      return send(200, served);
    }
    if (url.pathname === '/token') {
      signIn.token().then(
        (token) => send(200, token),
        (err: Error) => send(500, { error: err.message }),
      );
      return;
    }
    send(404, { error: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  fs.rmSync(FOLDER, { recursive: true, force: true });
  fs.mkdirSync(FOLDER, { recursive: true });
  fs.writeFileSync(serverFile, JSON.stringify({ url: `http://127.0.0.1:${port}`, key }), { mode: 0o600 });
  try {
    await runTests({
      browserType: 'chromium',
      headless: true,
      // The current release, as users run (@vscode/test-web defaults to Insiders), as `npm run test:web` does.
      quality: 'stable',
      port: TEST_WEB_PORT,
      extensionDevelopmentPath: extension,
      extensionTestsPath: path.join(testDir, TESTS),
      folderPath: FOLDER,
    });
    return 0;
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  } finally {
    fs.rmSync(serverFile, { force: true });
    server.close();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (err: Error) => {
      console.error(`\n${err.message}\n`);
      process.exit(1);
    },
  );
}
