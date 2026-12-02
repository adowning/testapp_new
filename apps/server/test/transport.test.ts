/**
 * Transport header hygiene.
 *
 * `fetch` transparently decodes gzip/deflate/br, so the bytes `forward`
 * returns are already plaintext. Forwarding the upstream `content-encoding`
 * describes bytes we no longer hold — browsers fail such responses with
 * ERR_CONTENT_DECODING_FAILED (observed live on settled /tk legs). These
 * tests pin the strip with a stubbed fetch: no network.
 */

import { describe, expect, test } from "bun:test";
import { forward, TransportError } from "../src/transport";
import type { UpstreamRequest } from "@rgs/shared";

function req(): UpstreamRequest {
  return { url: "https://forfun.thunderkick.com/monolith", method: "POST", headers: {}, body: null, singleAttempt: true };
}

function stubFetch(headers: Record<string, string>, body: string): typeof fetch {
  return (async () => ({
    status: 200,
    headers: new Headers(headers),
    arrayBuffer: async () => new TextEncoder().encode(body).buffer as ArrayBuffer,
  })) as unknown as typeof fetch;
}

describe("forward", () => {
  test("strips stale content-encoding + server, keeps the rest", async () => {
    const res = await forward(req(), {
      fetchImpl: stubFetch(
        {
          "content-type": "application/json",
          "content-encoding": "gzip",
          server: "Thunderkick",
          "content-length": "2307",
        },
        '{"ok":true}',
      ),
    });
    expect(res.headers["content-type"]).toBe("application/json");
    expect("content-encoding" in res.headers).toBe(false);
    expect("server" in res.headers).toBe(false);
    expect("content-length" in res.headers).toBe(false);
    expect(new TextDecoder().decode(res.body ?? new Uint8Array())).toBe('{"ok":true}');
  });

  test("preserves an encoding fetch cannot decode", async () => {
    const res = await forward(req(), {
      fetchImpl: stubFetch({ "content-encoding": "x-custom" }, "bytes"),
    });
    expect(res.headers["content-encoding"]).toBe("x-custom");
  });

  test("strips each fetch-decoded encoding spelling", async () => {
    for (const encoding of ["gzip", "x-gzip", "deflate", "br", "GZip"]) {
      const res = await forward(req(), {
        fetchImpl: stubFetch({ "content-encoding": encoding }, "bytes"),
      });
      expect("content-encoding" in res.headers).toBe(false);
    }
  });

  test("times out with ERR_TIMEOUT", async () => {
    const hanging = ((_: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      })) as unknown as typeof fetch;
    const err = await forward(req(), { timeoutMs: 20, fetchImpl: hanging }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TransportError);
    expect((err as TransportError).code).toBe("ERR_TIMEOUT");
  });
});
