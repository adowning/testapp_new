/**
 * Adapter registry. Providers register themselves here; the gateway looks
 * them up by host and request shape. Adding a provider touches only its own
 * adapter file plus one `register()` call — never shared routing code.
 */

import type { CapturedRequest, ProviderAdapter, ProviderId } from "../types";
import { hostOf } from "./common/url";

export class AdapterRegistry {
  private readonly adapters: ProviderAdapter[] = [];

  register(adapter: ProviderAdapter): this {
    if (this.adapters.some((a) => a.id === adapter.id)) {
      throw new Error(`AdapterRegistry: duplicate adapter id "${adapter.id}"`);
    }
    this.adapters.push(adapter);
    return this;
  }

  get(id: ProviderId): ProviderAdapter | undefined {
    return this.adapters.find((a) => a.id === id);
  }

  all(): readonly ProviderAdapter[] {
    return this.adapters;
  }

  ids(): ProviderId[] {
    return this.adapters.map((a) => a.id);
  }

  /** First adapter whose host allow-list covers this request's host. */
  byHost(req: CapturedRequest): ProviderAdapter | undefined {
    const host = hostOf(req.url);
    if (!host) return undefined;
    return this.adapters.find((a) => a.hosts.includes(host));
  }

  /**
   * Claim a request: returns the adapter and its `RouteMatch`, or null when
   * no provider wants it (forward verbatim, book nothing).
   */
  match(req: CapturedRequest): { adapter: ProviderAdapter; match: NonNullable<ReturnType<ProviderAdapter["match"]>> } | null {
    const candidates = this.byHost(req) ? [this.byHost(req)!] : this.adapters;
    for (const adapter of candidates) {
      const match = adapter.match(req);
      if (match) return { adapter, match };
    }
    return null;
  }
}

/**
 * URL helpers, re-exported from the shared provider base: this module stays
 * their single provider onto the `@rgs/shared` surface (see
 * `providers/common/url` for why `common/index` does not star-export them).
 */
export { hostOf, pathOf, queryOf } from "./common/url";

/** Shared registry instance — adapters self-register on import. */
export const registry = new AdapterRegistry();
