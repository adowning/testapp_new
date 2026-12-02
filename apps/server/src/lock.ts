/**
 * Per-key async critical sections.
 *
 * Every await in the settle path is a window: two legs can both read the same
 * balance, both pass the check, and both debit. Serialising each key through
 * its own promise chain closes that window without a lock object.
 */
export class KeyedLock {
  private readonly chains = new Map<string, Promise<unknown>>();

  /** Runs `fn` after (and never concurrently with) any prior work on `key`. */
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    // Swallow rejections on the stored chain: a failed leg must not poison
    // every later one, but its ordering still holds.
    this.chains.set(key, next.then(noop, noop));
    return next;
  }
}

function noop(): void {}
