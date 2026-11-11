// The live runners' sign-in on desktop (Node.js only): the Azure CLI, found on PATH as the
// extension finds it. Kept apart from fabricRest.ts, which also runs in the browser.
import { execFile } from 'node:child_process';
import { findExecutable } from '../../node/azureCli';
import type { LiveSignIn, LiveToken } from './fabricRest';

const RESOURCE = 'https://api.fabric.microsoft.com';

function run(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 60_000, windowsHide: true, shell: process.platform === 'win32' }, (error, stdout, stderr) =>
      error ? reject(new Error(`${error.message}\n${String(stderr)}`)) : resolve(String(stdout)),
    ),
  );
}

/** Signs in with the Azure CLI (`az login` must have been run). Throws if `az` isn't on PATH. */
export function azureCliSignIn(): LiveSignIn {
  const found = findExecutable('az');
  if (!found) {
    throw new Error('The Azure CLI (az) was not found on PATH. Install it and run "az login" as the test account.');
  }
  const az = process.platform === 'win32' ? `"${found}"` : found;
  return {
    async token(): Promise<LiveToken> {
      const parsed = JSON.parse(await run(az, ['account', 'get-access-token', '--resource', RESOURCE, '-o', 'json'])) as {
        accessToken: string;
        expires_on?: number | string;
        expiresOn?: string;
      };
      const expiresAt = parsed.expires_on !== undefined ? Number(parsed.expires_on) * 1000 : Date.parse(parsed.expiresOn ?? '');
      return { value: parsed.accessToken, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 60_000 };
    },
    account: async () => (await run(az, ['account', 'show', '--query', 'user.name', '-o', 'tsv'])).trim(),
    tenant: async () => (await run(az, ['account', 'show', '--query', 'tenantId', '-o', 'tsv'])).trim(),
  };
}
