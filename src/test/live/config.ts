// Shared by the live runners (no `vscode`): their configuration, from environment variables.
// Read by the runner's config file before VS Code starts, and again by the tests.

/** The variables, and what each is for (shown when one is missing). */
export const LIVE_VARIABLES = {
  dev: ['FABRIC_LIVE_DEV', 'name of the Dev workspace'],
  test: ['FABRIC_LIVE_TEST', 'name of the Test workspace'],
  prod: ['FABRIC_LIVE_PROD', 'name of the Prod workspace'],
} as const;
/** Set to 0 to leave out Publish Environment, which can take many minutes. On by default. */
export const PUBLISH_VARIABLE = 'FABRIC_LIVE_PUBLISH';
/**
 * Set to 0 to leave out the tests of two workspaces with one name: the account's personal
 * "My workspace" and a shared one of that name (see `sameNamePair` in safety.ts). On by default:
 * without the personal workspace on an active capacity, they fail, saying why.
 */
export const SAME_NAME_VARIABLE = 'FABRIC_LIVE_SAME_NAME';
/**
 * Set to test a released `.vsix` from GitHub Releases in place of the local build: a release's
 * tag (`v0.1.0-beta.1`, `v0.1.0`), `beta` for the newest beta, or `latest` for the newest final
 * release. See release.ts.
 */
export const RELEASE_VARIABLE = 'FABRIC_LIVE_RELEASE';
/** What `RELEASE_VARIABLE` may be: a beta's or a final release's tag, `beta` or `latest`. */
export const RELEASE_SPEC = /^(beta|latest|v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-beta\.[1-9]\d*)?)$/;

export interface LiveConfig {
  /** The three workspaces' names. */
  dev: string;
  test: string;
  prod: string;
  /** Whether to run Publish Environment. */
  publish: boolean;
  /** Whether to run the tests of two workspaces with one name. */
  sameName: boolean;
  /** The release to test (`RELEASE_VARIABLE`), or none for the local build. */
  release?: string;
}

export class LiveConfigError extends Error {}

/**
 * The live tests' configuration. Throws, saying what to set, if a workspace name is missing
 * or two are the same: the suite then stops before anything else.
 */
export function readLiveConfig(env: Record<string, string | undefined> = process.env): LiveConfig {
  const missing = Object.values(LIVE_VARIABLES).filter(([name]) => !env[name]?.trim());
  if (missing.length) {
    throw new LiveConfigError(
      'The live tests need three dedicated Fabric workspaces (see docs/development/tests.md, "Live Tests"). Set:\n' +
        missing.map(([name, what]) => `  ${name}: ${what}`).join('\n'),
    );
  }
  const [dev, test, prod] = (['dev', 'test', 'prod'] as const).map((key) => env[LIVE_VARIABLES[key][0]]!.trim());
  if (new Set([dev, test, prod].map((n) => n.toLowerCase())).size !== 3) {
    throw new LiveConfigError(`${Object.values(LIVE_VARIABLES).map(([name]) => name).join(', ')} must name three different workspaces.`);
  }
  /** A switch on unless set to 0; any other value but 1 or blank is refused, so "false" can't mean on. */
  const on = (name: string) => {
    const value = env[name]?.trim() ?? '';
    if (!['', '0', '1'].includes(value)) {
      throw new LiveConfigError(`${name} must be 0 (off) or 1 (on, the default), not "${value}".`);
    }
    return value !== '0';
  };
  const release = env[RELEASE_VARIABLE]?.trim();
  if (release && !RELEASE_SPEC.test(release)) {
    throw new LiveConfigError(`${RELEASE_VARIABLE} must be a release's tag (v0.1.0-beta.1, v0.1.0), beta or latest, not "${release}".`);
  }
  return { dev, test, prod, publish: on(PUBLISH_VARIABLE), sameName: on(SAME_NAME_VARIABLE), ...(release ? { release } : {}) };
}

/** The portal runner's own variables (`npm run test:live-portal`), all optional. */
export const PORTAL_VARIABLES = {
  state: 'FABRIC_LIVE_PORTAL_STATE',
  user: 'FABRIC_LIVE_PORTAL_USER',
  password: 'FABRIC_LIVE_PORTAL_PASSWORD',
  headed: 'FABRIC_LIVE_PORTAL_HEADED',
  only: 'FABRIC_LIVE_PORTAL_ONLY',
} as const;

export interface PortalConfig {
  /** The signed-in browser state: outside the repo, by default in the user's cache folder. */
  stateFile: string;
  /** An account to sign in with when the saved state has expired (no MFA); else sign in by hand, headed. */
  user?: string;
  password?: string;
  /** Show the browser. */
  headed: boolean;
  /** Only these recipes (comma-separated names); all if empty. */
  only: string[];
}

/** The portal runner's configuration; `home` is the user's home folder. */
export function readPortalConfig(home: string, env: Record<string, string | undefined> = process.env): PortalConfig {
  const v = PORTAL_VARIABLES;
  const user = env[v.user]?.trim();
  const password = env[v.password];
  if (Boolean(user) !== Boolean(password)) {
    throw new LiveConfigError(`Set both ${v.user} and ${v.password}, or neither.`);
  }
  return {
    stateFile: env[v.state]?.trim() || `${home}/.cache/fabric-supersat/portal-state.json`,
    ...(user && password ? { user, password } : {}),
    headed: env[v.headed] === '1',
    only: (env[v.only] ?? '').split(',').map((n) => n.trim()).filter(Boolean),
  };
}
