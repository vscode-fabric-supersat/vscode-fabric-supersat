// Shared by the live runners (no `vscode`, no Node APIs: it also runs in the browser, for
// `npm run test:live-web`): a small Fabric REST client for setting up and checking what the
// extension did, independent of the extension's own client (src/fabric/client.ts). Its tokens
// come from a `LiveSignIn`: the Azure CLI on desktop (azureCli.ts), the web runner's token
// server in the browser (src/test/web/live.ts).
import { sleep, waitFor } from './waitFor';

const API = 'https://api.fabric.microsoft.com/v1';
/** A token is fetched again this long before it expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Throttled (429) and passing faults (5xx, network) are retried this many times (faults not for a POST: see `send`). */
const RETRIES = 6;
/** How often a long-running operation is checked. */
const POLL_MS = 2000;

/** A Fabric API access token and when it expires (ms since the epoch). */
export interface LiveToken {
  value: string;
  expiresAt: number;
}

/** Where the live runners' tokens and account come from. */
export interface LiveSignIn {
  /** A new Fabric API token (`LiveFabric` reuses it until shortly before it expires). */
  token(): Promise<LiveToken>;
  /** The signed-in account's name, as the Azure CLI reports it. */
  account(): Promise<string>;
  /** The tenant signed in to. */
  tenant(): Promise<string>;
}

export interface Workspace {
  id: string;
  displayName: string;
  description?: string;
  capacityId?: string;
  /** `Personal` for an account's own "My workspace", else `Workspace`. */
  type?: string;
}
export interface Capacity {
  id: string;
  displayName: string;
  state: string;
}
export interface Item {
  id: string;
  displayName: string;
  type: string;
  description?: string;
  folderId?: string;
}
export interface Folder {
  id: string;
  displayName: string;
  parentFolderId?: string;
}
/** Definition parts by path, decoded as UTF-8 text. */
export type Parts = Record<string, string>;

export class FabricApiError extends Error {
  constructor(
    message: string,
    /** The HTTP status; 0 if Fabric couldn't be reached. */
    readonly status: number,
  ) {
    super(message);
  }
}

/** Whether `err` is a passing fault (Fabric couldn't be reached, or answered 5xx): a request may or may not have been done. */
export function isPassingFault(err: unknown): boolean {
  return err instanceof FabricApiError && (err.status === 0 || err.status >= 500);
}

/** Text as UTF-8, in base64; `fromBase64` the other way. Without `Buffer`, which browsers lack. */
export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
export function fromBase64(base64: string): string {
  const binary = atob(base64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64.length / 4) * 4, '='));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

const encode = (parts: Parts) =>
  Object.entries(parts).map(([path, text]) => ({ path, payload: toBase64(text), payloadType: 'InlineBase64' }));

export class LiveFabric {
  private token?: LiveToken;
  private fetching?: Promise<string>;
  /** Waits for long-running operations give up after this long. */
  readonly operationTimeoutMs: number;
  /** How long a create that met a passing fault is looked for by name (`create`). */
  private readonly lookupTimeoutMs: number;

  constructor(
    private readonly signIn: LiveSignIn,
    options: { operationTimeoutMs?: number; lookupTimeoutMs?: number } = {},
  ) {
    this.operationTimeoutMs = options.operationTimeoutMs ?? 10 * 60_000;
    this.lookupTimeoutMs = options.lookupTimeoutMs ?? 30_000;
  }

  /** The account signed in (as the Azure CLI reports it). */
  account(): Promise<string> {
    return this.signIn.account();
  }

  /** The tenant signed in to. */
  tenant(): Promise<string> {
    return this.signIn.tenant();
  }

  /** A Fabric token, reused until shortly before it expires. */
  async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt - REFRESH_MARGIN_MS) {
      return this.token.value;
    }
    this.fetching ??= this.signIn
      .token()
      .then((token) => {
        this.token = token;
        return token.value;
      })
      .finally(() => (this.fetching = undefined));
    return this.fetching;
  }

  /**
   * One request, retried when throttled (429: Fabric didn't do it). Passing faults (5xx, or
   * Fabric couldn't be reached) are retried only if `retryFaults`: not by default for a POST,
   * which Fabric may have done anyway (a create is looked up by name instead: `create`). A
   * network error not retried is thrown as a `FabricApiError` with status 0.
   */
  private async send(method: string, url: string, body?: unknown, retryFaults = method !== 'POST'): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let response: Response | undefined;
      try {
        response = await fetch(url.startsWith('https://') ? url : API + url, {
          method,
          headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (err) {
        if (!retryFaults || attempt >= RETRIES) {
          throw new FabricApiError(`${method} ${url}: ${err instanceof Error ? err.message : String(err)}`, 0);
        }
      }
      if (response && response.status !== 429 && (response.status < 500 || !retryFaults)) {
        return response;
      }
      if (response && attempt >= RETRIES) {
        return response;
      }
      const retryAfter = Number(response?.headers.get('Retry-After'));
      await sleep(1000 * Math.min(Math.max(Number.isFinite(retryAfter) ? retryAfter : 2, 2), 60));
    }
  }

  /**
   * A request, waiting for a long-running operation (202) to end; returns the parsed body or
   * result. `retryFaults`: see `send` (a POST that only reads, or that sets a whole definition,
   * can be sent again safely).
   */
  async api<T = unknown>(method: string, url: string, body?: unknown, { retryFaults }: { retryFaults?: boolean } = {}): Promise<T> {
    const response = await this.send(method, url, body, retryFaults);
    if (response.status === 202) {
      const location = response.headers.get('Location');
      if (!location) {
        return undefined as T;
      }
      const state = await this.operation(`${method} ${url}`, location);
      if (state.status === 'Failed') {
        throw new FabricApiError(`${method} ${url} failed: ${JSON.stringify(state.error ?? state)}`, 200);
      }
      const result = await this.send('GET', `${location}/result`);
      return (result.status === 200 ? await result.json() : undefined) as T;
    }
    const text = await response.text();
    if (!response.ok) {
      throw new FabricApiError(`${method} ${url}: ${response.status} ${text}`, response.status);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /**
   * Checks a long-running operation until it ends (its state). Fails at once if checking it
   * gets a 4xx (e.g. 404: the operation is gone; waiting won't help), and after
   * `operationTimeoutMs` if it hasn't ended.
   */
  private async operation(what: string, location: string): Promise<{ status?: string; error?: unknown }> {
    const deadline = Date.now() + this.operationTimeoutMs;
    for (;;) {
      const poll = await this.send('GET', location);
      if (poll.status >= 400 && poll.status < 500) {
        throw new FabricApiError(`${what}: checking its operation: ${poll.status} ${await poll.text().catch(() => '')}`, poll.status);
      }
      const json = (await poll.json().catch(() => ({}))) as { status?: string; error?: unknown };
      if (json.status === 'Succeeded' || json.status === 'Failed') {
        return json;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out after ${Math.round(this.operationTimeoutMs / 1000)} s waiting for ${what}`);
      }
      await sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
    }
  }

  /**
   * Creates an item (`POST path`). After a passing fault Fabric may have made it anyway, so
   * it's looked up by name rather than sent again (which would fail as a duplicate name, or
   * make a second): found, it's returned; otherwise the fault is thrown.
   */
  private async create(workspaceId: string, type: string, displayName: string, path: string, body: unknown): Promise<Item> {
    try {
      return await this.api<Item>('POST', path, body);
    } catch (err) {
      if (!isPassingFault(err)) {
        throw err;
      }
      const made = await waitFor(() => this.item(workspaceId, type, displayName), { what: `${type} "${displayName}"`, timeoutMs: this.lookupTimeoutMs, intervalMs: 3000 }).catch(
        () => undefined,
      );
      if (made) {
        return made;
      }
      throw err;
    }
  }

  /** Every page of a list. */
  async list<T>(url: string): Promise<T[]> {
    const all: T[] = [];
    for (let next: string | undefined = url; next; ) {
      const page: { value: T[]; continuationUri?: string } = await this.api('GET', next);
      all.push(...page.value);
      next = page.continuationUri;
    }
    return all;
  }

  workspaces = () => this.list<Workspace>('/workspaces');
  workspace = (id: string) => this.api<Workspace>('GET', `/workspaces/${id}`);
  capacities = () => this.list<Capacity>('/capacities');
  items = (workspaceId: string, type?: string) => this.list<Item>(`/workspaces/${workspaceId}/items${type ? `?type=${type}` : ''}`);
  folders = (workspaceId: string) => this.list<Folder>(`/workspaces/${workspaceId}/folders`);

  async item(workspaceId: string, type: string, name: string): Promise<Item | undefined> {
    return (await this.items(workspaceId, type)).find((i) => i.displayName === name);
  }

  /** The signed-in account's display name, from the token (written into a portal run's cell status). */
  async displayName(): Promise<string> {
    const payload = (await this.accessToken()).split('.')[1] ?? '';
    const claims = JSON.parse(fromBase64(payload)) as { name?: string };
    return claims.name ?? '';
  }

  /** An item's definition parts, decoded; `format` as Fabric names it (e.g. `ipynb`), else its default. */
  private async definition(url: string, format?: string): Promise<Parts> {
    const result = await this.api<{ definition: { parts: { path: string; payload: string }[] } }>('POST', `${url}/getDefinition${format ? `?format=${format}` : ''}`, undefined, {
      retryFaults: true,
    });
    return Object.fromEntries(result.definition.parts.map((p) => [p.path, fromBase64(p.payload)]));
  }

  /** A notebook's definition parts (Git format by default), decoded. */
  notebookDefinition(workspaceId: string, id: string, format = 'fabricGitSource'): Promise<Parts> {
    return this.definition(`/workspaces/${workspaceId}/notebooks/${id}`, format);
  }

  /** An environment's definition parts (as last saved, not only published), decoded. */
  environmentDefinition(workspaceId: string, id: string): Promise<Parts> {
    return this.definition(`/workspaces/${workspaceId}/environments/${id}`);
  }

  createNotebook(workspaceId: string, displayName: string, parts: Parts): Promise<Item> {
    return this.create(workspaceId, 'Notebook', displayName, `/workspaces/${workspaceId}/notebooks`, {
      displayName,
      definition: { format: 'fabricGitSource', parts: encode(parts) },
    });
  }

  /** Replaces a notebook's whole definition (so sending it again is safe). */
  async updateNotebook(workspaceId: string, id: string, parts: Parts): Promise<void> {
    await this.api('POST', `/workspaces/${workspaceId}/notebooks/${id}/updateDefinition`, { definition: { format: 'fabricGitSource', parts: encode(parts) } }, { retryFaults: true });
  }

  /** Creates an environment, with definition parts if given (its saved state: not published). */
  createEnvironment(workspaceId: string, displayName: string, parts?: Parts): Promise<Item> {
    return this.create(workspaceId, 'Environment', displayName, `/workspaces/${workspaceId}/environments`, {
      displayName,
      ...(parts ? { definition: { parts: encode(parts) } } : {}),
    });
  }

  /** A dataflow's definition parts (`queryMetadata.json`, `mashup.pq`, …), decoded. */
  dataflowDefinition(workspaceId: string, id: string): Promise<Parts> {
    return this.definition(`/workspaces/${workspaceId}/dataflows/${id}`);
  }

  /** Creates a dataflow, with definition parts if given. */
  createDataflow(workspaceId: string, displayName: string, parts?: Parts): Promise<Item> {
    return this.create(workspaceId, 'Dataflow', displayName, `/workspaces/${workspaceId}/dataflows`, {
      displayName,
      ...(parts ? { definition: { parts: encode(parts) } } : {}),
    });
  }

  /** Replaces a dataflow's whole definition (so sending it again is safe). */
  async updateDataflow(workspaceId: string, id: string, parts: Parts): Promise<void> {
    await this.api('POST', `/workspaces/${workspaceId}/dataflows/${id}/updateDefinition`, { definition: { parts: encode(parts) } }, { retryFaults: true });
  }

  /**
   * A lakehouse's SQL analytics endpoint, once Fabric has made it. From the lakehouse's
   * `sqlEndpointProperties`, or else the workspace's endpoint item of the lakehouse's name (seen
   * 2026-12-08: the endpoint item existed while `sqlEndpointProperties` stayed null).
   */
  async sqlEndpoint(workspaceId: string, lakehouseId: string): Promise<string> {
    return waitFor(
      async () => {
        const lakehouse = await this.api<{ displayName: string; properties?: { sqlEndpointProperties?: { id?: string; provisioningStatus?: string } | null } }>(
          'GET',
          `/workspaces/${workspaceId}/lakehouses/${lakehouseId}`,
        );
        const endpoint = lakehouse.properties?.sqlEndpointProperties;
        if (endpoint?.provisioningStatus === 'Success') {
          return endpoint.id;
        }
        return endpoint ? undefined : (await this.item(workspaceId, 'SQLEndpoint', lakehouse.displayName))?.id;
      },
      { what: "the lakehouse's SQL analytics endpoint", timeoutMs: 5 * 60_000, intervalMs: 5000 },
    );
  }

  createLakehouse(workspaceId: string, displayName: string): Promise<Item> {
    return this.create(workspaceId, 'Lakehouse', displayName, `/workspaces/${workspaceId}/lakehouses`, { displayName });
  }

  createWarehouse(workspaceId: string, displayName: string): Promise<Item> {
    return this.create(workspaceId, 'Warehouse', displayName, `/workspaces/${workspaceId}/warehouses`, { displayName });
  }

  /**
   * Creates a shared workspace on a capacity. After a passing fault Fabric may have made it
   * anyway, so it's looked up by name (as `create` does for items) rather than sent again.
   */
  async createWorkspace(displayName: string, description: string, capacityId: string): Promise<Workspace> {
    try {
      return await this.api<Workspace>('POST', '/workspaces', { displayName, description, capacityId });
    } catch (err) {
      if (!isPassingFault(err)) {
        throw err;
      }
      const made = await waitFor(async () => (await this.workspaces()).find((w) => w.type !== 'Personal' && w.displayName === displayName), {
        what: `workspace "${displayName}"`,
        timeoutMs: this.lookupTimeoutMs,
        intervalMs: 3000,
      }).catch(() => undefined);
      if (made) {
        return made;
      }
      throw err;
    }
  }

  async renameWorkspace(id: string, displayName: string): Promise<void> {
    await this.api('PATCH', `/workspaces/${id}`, { displayName });
  }

  async renameItem(workspaceId: string, id: string, displayName: string): Promise<void> {
    await this.api('PATCH', `/workspaces/${workspaceId}/items/${id}`, { displayName });
  }

  async deleteItem(workspaceId: string, id: string): Promise<void> {
    await this.api('DELETE', `/workspaces/${workspaceId}/items/${id}`);
  }

  async deleteFolder(workspaceId: string, id: string): Promise<void> {
    await this.api('DELETE', `/workspaces/${workspaceId}/folders/${id}`);
  }
}
