/**
 * One queue per notebook for everything that reads or changes its lakehouse and environment
 * names (`<Name>.yaml`) and its `.py` header together: applying a save of `<Name>.yaml`, the
 * watcher's check, Use Header / Use Names, the check before an upload or sync, and renames a
 * refresh of the items cache saw. Each runs alone, in the order asked for, so a check never sees
 * a half-applied change, and one change never makes another fail because a file "changed
 * meanwhile". Notebooks are keyed by name, ignoring case.
 *
 * **Renames can't simply wait their turn.** A refresh of the items cache waits for its rename
 * listeners before it ends, and a task in the queue may itself be waiting for a refresh (one it
 * started to look a name up, or one under way that `ItemsCache.workspaces()` waits for). If the
 * rename waited for that task, neither would ever finish. So `forRename`:
 *
 * - runs the rename at once, without waiting, if the notebook's task is waiting on the items
 *   cache (it uses the cache only through `unitCache`, so this is known). The task is then at a
 *   point where it changes no files, and when its call to the cache returns, it first waits
 *   for the rename to end. Its notebook's `generation` has moved on, so it knows what it read
 *   before may be out of date (`Unit.changed`) and does its work again (`run`'s `retries`);
 * - runs it in the queue and waits for it, if nothing is queued for the notebook;
 * - otherwise queues it without waiting (`later`): the refresh ends first, and the tasks queued
 *   after the rename see it.
 *
 * No `vscode` dependency.
 */
import { KeyedLock } from '../util/keyedLock';

/** What a task in the queue is told about itself. */
export interface Unit {
  /** Whether a rename changed the notebook's files since the task started (so what it read may be out of date). */
  changed(): boolean;
  /** Whether this is the task's last attempt: `run` won't do it again, whatever `changed` says. */
  readonly final: boolean;
  /** `cache` (any object), with each call to it marked as waiting on the items cache, for `forRename`. */
  cache<C extends object>(cache: C): C;
}

interface NotebookState {
  /** What runs in the queue now, for the log. */
  running?: string;
  /** How many calls to the items cache the running task is waiting on. */
  inCache: number;
  /** Moves on each time a rename runs while a task is waiting on the items cache. */
  generation: number;
  /** Renames running outside the queue (see the top of this file). */
  direct: Set<Promise<unknown>>;
}

export class NotebookQueue {
  private readonly lock = new KeyedLock();
  private readonly states = new Map<string, NotebookState>();
  /** Work queued by `forRename` without waiting, for `settled`. */
  private readonly deferred = new Set<Promise<unknown>>();

  /** `debug` gets a line for each wait and each task done again. */
  constructor(private readonly debug: (line: string) => void = () => undefined) {}

  /**
   * Runs `task` for notebook `name` once nothing else is running or queued for it. `what` names
   * the task in the log. If a rename changed the notebook's files while it ran (`Unit.changed`),
   * it's run again, up to `retries` more times, so its result is from the files as they are.
   */
  run<T>(name: string, what: string, task: (unit: Unit) => Promise<T>, { retries = 2 }: { retries?: number } = {}): Promise<T> {
    const key = name.toLowerCase();
    const state = this.state(key);
    if (this.lock.busy(key)) {
      this.debug(`Notebook "${name}": ${what} waits for ${state.running ?? 'a task'} to end`);
    }
    return this.lock.run(key, async () => {
      state.running = what;
      try {
        for (let attempt = 0; ; attempt++) {
          const started = state.generation;
          const unit: Unit = {
            changed: () => state.generation !== started,
            final: attempt >= retries,
            cache: (cache) => this.unitCache(key, cache),
          };
          let result: T;
          try {
            result = await task(unit);
          } catch (err) {
            if (unit.changed() && attempt < retries) {
              this.debug(`Notebook "${name}": ${what} done again: it was renamed meanwhile (${err instanceof Error ? err.message : String(err)})`);
              continue;
            }
            throw err;
          }
          if (unit.changed() && attempt < retries) {
            this.debug(`Notebook "${name}": ${what} done again: it was renamed meanwhile`);
            continue;
          }
          return result;
        }
      } finally {
        state.running = undefined;
      }
    });
  }

  /**
   * Runs a rename for notebook `name` (see the top of this file): `now` if the caller (a rename
   * listener) should wait for it, `later` if it mustn't.
   */
  forRename<T>(name: string, what: string, task: () => Promise<T>): { now: Promise<T> } | { later: Promise<T> } {
    const key = name.toLowerCase();
    const state = this.state(key);
    if (state.inCache > 0) {
      this.debug(`Notebook "${name}": ${what} runs now: ${state.running ?? 'a task'} is waiting on the items cache`);
      state.generation++;
      const run = task();
      state.direct.add(run);
      const done = () => state.direct.delete(run);
      run.then(done, done);
      return { now: run };
    }
    if (!this.lock.busy(key)) {
      return { now: this.run(name, what, task, { retries: 0 }) };
    }
    this.debug(`Notebook "${name}": ${what} queued after ${state.running ?? 'a task'}, without holding up the refresh`);
    const later = this.run(name, what, task, { retries: 0 });
    this.deferred.add(later);
    const done = () => this.deferred.delete(later);
    later.then(done, done);
    return { later };
  }

  /** Whether anything is running or queued for notebook `name`. */
  busy(name: string): boolean {
    return this.lock.busy(name.toLowerCase());
  }

  /** Resolves once the renames queued without waiting (`forRename`'s `later`) have ended (for tests). */
  async settled(): Promise<void> {
    while (this.deferred.size) {
      await Promise.allSettled([...this.deferred]);
    }
  }

  /** `cache` with each call marked as the running task waiting on the items cache; a call returns only after any rename it let run. */
  private unitCache<C extends object>(key: string, cache: C): C {
    const state = this.state(key);
    return new Proxy(cache, {
      get: (target, property) => {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== 'function') {
          return value;
        }
        return (...args: unknown[]) => {
          state.inCache++;
          let result: unknown;
          try {
            result = (value as (...a: unknown[]) => unknown).apply(target, args);
          } catch (err) {
            state.inCache--;
            throw err;
          }
          if (!isThenable(result)) {
            state.inCache--;
            return result;
          }
          return Promise.resolve(result).finally(async () => {
            state.inCache--;
            while (state.direct.size) {
              await Promise.allSettled([...state.direct]);
            }
          });
        };
      },
    });
  }

  /** A notebook's state: kept for the session (one small entry per notebook), so its generation only moves on. */
  private state(key: string): NotebookState {
    let state = this.states.get(key);
    if (!state) {
      state = { inCache: 0, generation: 0, direct: new Set() };
      this.states.set(key, state);
    }
    return state;
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as PromiseLike<unknown> | undefined)?.then === 'function';
}
