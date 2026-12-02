/**
 * Generic per-player session state for provider adapters.
 *
 * Shape (every provider shares it, each fills its own binding fields): the
 * adapter learns provider-minted ids from the bootstrap it brokered, keys them
 * by OUR user id (the bootstrap request carries no player id — the provider
 * mints it and hands it back in the reply — so our user id is the one thing
 * stable across bootstrap and every later leg), and fills only blank fields on
 * later legs. `CappedMap` keeps every such store bounded.
 */

export class CappedMap<K, V> extends Map<K, V> {
  private readonly cap: number;

  constructor(cap: number, entries?: Iterable<readonly [K, V]>) {
    super(entries ?? []);
    this.cap = cap;
  }

  override set(key: K, value: V): this {
    if (!super.has(key) && super.size >= this.cap) {
      const oldest = super.keys().next();
      if (!oldest.done) super.delete(oldest.value);
    }
    super.set(key, value);
    return this;
  }

  /** First write wins — later legs never overwrite what the opener stored. */
  setIfAbsent(key: K, value: V): this {
    if (!super.has(key)) this.set(key, value);
    return this;
  }
}

export const DEFAULT_SESSION_STORE_CAP = 5_000;

export interface SessionStoreOptions<TBinding> {
  cap?: number;
  /** Provider-specific "learned enough to be useful" check. */
  isValid?: (binding: TBinding) => boolean;
}

export class UserSessionStore<TBinding> {
  private readonly bindings: CappedMap<string, TBinding>;
  private readonly isValid: (binding: TBinding) => boolean;

  constructor(options: SessionStoreOptions<TBinding> = {}) {
    this.bindings = new CappedMap<string, TBinding>(options.cap ?? DEFAULT_SESSION_STORE_CAP);
    this.isValid = options.isValid ?? (() => true);
  }

  learn(userId: string, binding: TBinding): void {
    if (!userId || !this.isValid(binding)) return;
    this.bindings.set(userId, binding);
  }

  get(userId: string): TBinding | undefined {
    return this.bindings.get(userId);
  }

  get size(): number {
    return this.bindings.size;
  }
}
