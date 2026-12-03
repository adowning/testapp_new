/**
 * Play-shell asset base: document-relative game assets (sprites, fonts,
 * configs) must resolve to the shell's own CDN game directory, not to our
 * `/play/:gameId` URL — otherwise they 404/401 and the preloader stalls.
 */

import { describe, expect, test } from "bun:test";
import { injectBaseTag, injectRoundEventForwarder, ROUND_EVENT_FORWARDER } from "../src/play";

const SHELL = `<!DOCTYPE html><html lang="en"><head>
<meta charset="utf-8"/><title>Esqueleto Explosivo</title>
<link rel="stylesheet" href="https://d10seqx7f7ksi7.cloudfront.net/games/tk-esqueleto-a/2.49.6/html/app.css"/>
<script src="https://d10seqx7f7ksi7.cloudfront.net/games/tk-esqueleto-a/2.49.6/html/libs/requirejs/require.js"></script>
</head><body></body></html>`;

describe("injectBaseTag", () => {
  test("pins relative URLs at the shell's CDN game directory", () => {
    const out = injectBaseTag(SHELL);
    expect(out).toContain(
      '<base href="https://d10seqx7f7ksi7.cloudfront.net/games/tk-esqueleto-a/2.49.6/html/">',
    );
    // Right after <head>, before anything that resolves URLs.
    const headAt = out.indexOf("<head>");
    const baseAt = out.indexOf("<base href=");
    const linkAt = out.indexOf("<link");
    expect(headAt).toBeGreaterThanOrEqual(0);
    expect(baseAt).toBeGreaterThan(headAt);
    expect(baseAt).toBeLessThan(linkAt);
  });

  test("leaves shells without a CDN game URL untouched", () => {
    const plain = "<html><head><title>x</title></head><body></body></html>";
    expect(injectBaseTag(plain)).toBe(plain);
  });

  test("never adds a second base tag", () => {
    const once = injectBaseTag(SHELL);
    expect(injectBaseTag(once)).toBe(once);
  });
});

describe("injectRoundEventForwarder", () => {
  test("appends the forwarder before </body>, exactly once", () => {
    const shell = "<html><head></head><body><canvas></canvas></body></html>";
    const out = injectRoundEventForwarder(shell);
    expect(out).toContain(ROUND_EVENT_FORWARDER);
    expect(out.indexOf(ROUND_EVENT_FORWARDER)).toBeLessThan(out.indexOf("</body>"));
    expect(out.replace(shell.replace("</body>", ""), "")).toContain("bgaming-game-event");
    expect(injectRoundEventForwarder(out)).toBe(out);
  });

  test("forwards round lifecycle timing only, never amounts", () => {
    expect(ROUND_EVENT_FORWARDER).toContain("trackGameEventListeners");
    expect(ROUND_EVENT_FORWARDER).toContain("pre_play");
    expect(ROUND_EVENT_FORWARDER).toContain("finish_round_animations");
    expect(ROUND_EVENT_FORWARDER).toContain("bgaming-game-event");
    expect(ROUND_EVENT_FORWARDER).not.toContain("amount");
    expect(ROUND_EVENT_FORWARDER).not.toContain("balance");
    expect(ROUND_EVENT_FORWARDER).not.toContain("winMinor");
    expect(ROUND_EVENT_FORWARDER).not.toContain('"win"');
  });

  test("shells without a body tag still get the forwarder", () => {
    expect(injectRoundEventForwarder("<html></html>")).toBe(`<html></html>${ROUND_EVENT_FORWARDER}`);
  });
});
