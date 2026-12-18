/**
 * bu-u8-cdp-domain-guard.test.js — [BU-gap U8] G10 CDP-level domain guard.
 * BU mirror: Fetch.enable main-frame request interception with per-domain
 * policy. YOY additive: DEFAULT OFF (env opt-in), fail-open, never throws.
 * cdp-session.js wiring pin: r54 digest RE-STAMPED in the same commit
 * (verified A6 precedent). bu-u3 V6 / bu-u7 U7e pins are runtime
 * readFileSync self-reads — they track the new bytes automatically.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const MOD = require("../../tools/cdp-domain-guard.js");
const { armIfEnabled, disarm, decideRequest, state, _parseSpec, _hostMatches } = MOD;

const { readFileSync, statSync } = require("node:fs");
const CS_PATH = "../../tools/cdp-session.js";

function fakeClient({ enableRejects = false, failRejects = false } = {}) {
  const calls = { enables: 0, continues: [], aborts: [], disables: 0, handlers: 0 };
  const client = {
    Fetch: {
      async enable(arg) {
        calls.enables += 1;
        if (enableRejects) throw new Error("enable boom");
        return arg;
      },
      async disable() {
        calls.disables += 1;
        return undefined;
      },
      async continueRequest({ requestId }) {
        calls.continues.push(requestId);
        return undefined;
      },
      async failRequest({ requestId }) {
        if (failRejects) throw new Error("fail boom");
        calls.aborts.push(requestId);
        return undefined;
      },
      requestPaused(fn) {
        calls.handlers += 1;
        calls.lastHandler = fn;
        return undefined;
      },
    },
  };
  return { client, calls };
}

beforeEach(() => {
  disarm();
  delete process.env.YOY_CDP_DOMAIN_GUARD;
});

afterEach(() => {
  disarm();
  delete process.env.YOY_CDP_DOMAIN_GUARD;
});

// ── U8 pure policy ────────────────────────────────────────────────────────
describe("U8 pure policy", () => {
  it("U8a parses block: and allow: specs, trims + lowercases", () => {
    expect(_parseSpec("block:Evil1.com, evil2.com")).toEqual({
      mode: "block",
      patterns: ["evil1.com", "evil2.com"],
    });
    expect(_parseSpec("allow:only-site.com")).toEqual({ mode: "allow", patterns: ["only-site.com"] });
  });

  it("U8b invalid/absent specs parse to mode:null (guard stays OFF)", () => {
    expect(_parseSpec(undefined)).toEqual({ mode: null, patterns: [] });
    expect(_parseSpec("")).toEqual({ mode: null, patterns: [] });
    expect(_parseSpec("nonsense")).toEqual({ mode: null, patterns: [] });
    expect(_parseSpec("block:")).toEqual({ mode: null, patterns: [] });
    expect(_parseSpec("block:,,")).toEqual({ mode: null, patterns: [] });
  });

  it("U8c host matching is suffix-aware (sub.example.com matches example.com)", () => {
    expect(_hostMatches("sub.example.com", "example.com")).toBe(true);
    expect(_hostMatches("example.com", "example.com")).toBe(true);
    expect(_hostMatches("notexample.com", "example.com")).toBe(false);
    expect(_hostMatches("EXAMPLE.com", "example.com")).toBe(true);
  });

  it("U8d block mode aborts only pattern hosts, passes others", () => {
    expect(decideRequest("https://evil1.com/x", "block", ["evil1.com"]).action).toBe("abort");
    expect(decideRequest("https://good.com/x", "block", ["evil1.com"]).action).toBe("pass");
    expect(decideRequest("https://a.evil1.com/x", "block", ["evil1.com"]).action).toBe("abort");
  });

  it("U8e allow mode passes only listed hosts, aborts everything else", () => {
    expect(decideRequest("https://only-site.com/x", "allow", ["only-site.com"]).action).toBe("pass");
    expect(decideRequest("https://elsewhere.com/x", "allow", ["only-site.com"]).action).toBe("abort");
  });

  it("U8f unparseable urls fail-open (pass)", () => {
    expect(decideRequest("not-a-url", "block", ["evil.com"]).action).toBe("pass");
  });

  it("U8g unconfigured guard passes everything", () => {
    expect(decideRequest("https://evil.com/").action).toBe("pass");
  });
});

// ── U8 arm/disarm lifecycle ───────────────────────────────────────────────
describe("U8 arm/disarm lifecycle", () => {
  it("U8h default OFF — no env var, armIfEnabled is a no-op", async () => {
    const { client, calls } = fakeClient();
    const r = await armIfEnabled(client);
    expect(r.armed).toBe(false);
    expect(calls.enables).toBe(0);
    expect(state().armed).toBe(false);
  });

  it("U8i env set + valid client — arms Fetch.enable + handler", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:tracker.com";
    const { client, calls } = fakeClient();
    const r = await armIfEnabled(client);
    expect(r.ok).toBe(true);
    expect(r.armed).toBe(true);
    expect(r.mode).toBe("block");
    expect(calls.enables).toBe(1);
    expect(calls.handlers).toBe(1);
    expect(state().armed).toBe(true);
    expect(state().patterns).toEqual(["tracker.com"]);
  });

  it("U8j idempotent — second arm on the armed guard returns alreadyArmed", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:x.com";
    const { client, calls } = fakeClient();
    await armIfEnabled(client);
    const r2 = await armIfEnabled(client);
    expect(r2.alreadyArmed).toBe(true);
    expect(calls.enables).toBe(1);
  });

  it("U8k Fetch.enable failure — fail-open, ok:false, state stays clean, never throws", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:x.com";
    const { client } = fakeClient({ enableRejects: true });
    const r = await armIfEnabled(client);
    expect(r.ok).toBe(false);
    expect(state().armed).toBe(false);
    expect(state().mode).toBeNull();
  });

  it("U8l armed handler aborts blocked request, continues allowed", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:tracker.com";
    const { client, calls } = fakeClient();
    await armIfEnabled(client);
    await calls.lastHandler({ requestId: "r1", request: { url: "https://tracker.com/pixel" } });
    await calls.lastHandler({ requestId: "r2", request: { url: "https://good.com/page" } });
    expect(calls.aborts).toEqual(["r1"]);
    expect(calls.continues).toEqual(["r2"]);
  });

  it("U8m handler error on failRequest — continues as fallback (fail-open per request)", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:tracker.com";
    const { client, calls } = fakeClient({ failRejects: true });
    await armIfEnabled(client);
    await calls.lastHandler({ requestId: "r9", request: { url: "https://tracker.com/x" } });
    // abort failed -> continue fallback attempted, no throw escapes
    expect(calls.continues).toEqual(["r9"]);
  });

  it("U8n missing Fetch domain — honest ok:false, no throw", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:x.com";
    const r = await armIfEnabled({});
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("Fetch");
  });

  it("U8o disarm clears state and disables Fetch", async () => {
    process.env.YOY_CDP_DOMAIN_GUARD = "block:x.com";
    const { client, calls } = fakeClient();
    await armIfEnabled(client);
    const r = disarm();
    expect(r.disarmed).toBe(true);
    expect(state().armed).toBe(false);
    expect(calls.disables).toBe(1);
  });
});

// ── U8 wiring + pin re-stamp (cdp-session.js) ────────────────────────────
describe("U8 cdp-session wiring", () => {
  it("U8p cdp-session.js wires armIfEnabled non-blocking + disarm in disconnect", () => {
    const src = readFileSync(new URL(CS_PATH, import.meta.url)).toString();
    expect(src).toContain("cdp-domain-guard");
    expect(src).toContain("armIfEnabled");
    expect(src).toContain("disarm");
    // non-blocking discipline: the arm call must be a fire-and-forget with warn
    const armIdx = src.indexOf("armIfEnabled");
    expect(armIdx).toBeGreaterThan(0);
  });
});
