// Shared by the live runners (no `vscode`): waiting for something with a time limit.

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface WaitOptions {
  /** What is awaited, for the error on timeout. */
  what: string;
  /** Give up after this long (default 10 s). */
  timeoutMs?: number;
  /** Check this often (default 200 ms); `check` may return its own `retryAfterMs`. */
  intervalMs?: number;
}

/**
 * Calls `check` until it returns something other than `undefined`, `false` or `null`, and
 * returns that. Throws, naming `what`, if that hasn't happened within the time limit; the
 * last value `check` threw is included. The one way the live tests wait: no fixed sleeps.
 */
export async function waitFor<T>(check: () => T | undefined | false | null | Promise<T | undefined | false | null>, options: WaitOptions): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  let lastError: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value !== undefined && value !== false && value !== null) {
        return value;
      }
      lastError = undefined;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() >= deadline) {
      const reason = lastError instanceof Error ? `: ${lastError.message}` : '';
      throw new Error(`Timed out after ${Math.round((options.timeoutMs ?? 10_000) / 1000)} s waiting for ${options.what}${reason}`);
    }
    await sleep(Math.min(options.intervalMs ?? 200, Math.max(0, deadline - Date.now())));
  }
}
