// Browser test runner for `npm run test:live-web`: the live suite (src/test/live/suite.ts) in
// VS Code for the Web. Bundled by esbuild into dist/web/test/live.js; started by
// src/test/live/web.ts, which checked the workspaces and serves the configuration and the
// Azure CLI's token from a local server. The server's address and a key for this run only
// are in `live-server.json` next to this bundle (never the token, which stays in memory). The
// key is good once: it's traded for a secret kept here, in memory, and the runner deletes the file.
import 'mocha/mocha';
import * as vscode from 'vscode';
import type { LiveConfig } from '../live/config';
import { LiveFabric, type LiveSignIn, type LiveToken } from '../live/fabricRest';
import { defineLiveSuite } from '../live/suite';

const EXTENSION_ID = 'vscode-fabric-supersat.vscode-fabric-supersat';
/** Written by the runner next to this bundle (see `SERVER_FILE` in src/test/live/web.ts). */
const SERVER_FILE = 'dist/web/test/live-server.json';

/** What the runner's server answers at `/config`. */
export interface ServedConfig {
  config: LiveConfig;
  account: string;
  tenant: string;
}

async function get<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url.replace(/(key|secret)=[^&]+/, '$1=…')}: ${response.status} ${await response.text()}`);
  }
  return (await response.json()) as T;
}

export async function run(): Promise<void> {
  mocha.setup({ ui: 'tdd', reporter: 'spec', timeout: 10 * 60_000 });

  const extension = vscode.extensions.getExtension(EXTENSION_ID)!;
  const { url, key } = await get<{ url: string; key: string }>(vscode.Uri.joinPath(extension.extensionUri, SERVER_FILE).toString(true));
  const { secret } = await get<{ secret: string }>(`${url}/session?key=${key}`);
  const served = await get<ServedConfig>(`${url}/config?secret=${secret}`);
  const signIn: LiveSignIn = {
    token: () => get<LiveToken>(`${url}/token?secret=${secret}`),
    account: async () => served.account,
    tenant: async () => served.tenant,
  };
  defineLiveSuite({ kind: 'web', config: served.config, fabric: new LiveFabric(signIn) });

  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} tests failed.`));
      } else {
        resolve();
      }
    });
  });
}
