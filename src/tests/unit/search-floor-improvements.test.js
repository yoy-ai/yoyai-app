/**
 * Search floor improvements #1–#4 — Unit Tests
 *
 * Covers the four improvements made 2026-09-16 on top of the junk-filter /
 * Brave-promotion commit (49771e28):
 *
 *   #1 Provider health cache   — 401/403/429 keys parked for 10 minutes
 *   #2 Brave throttle          — shared ~1s gap (429 prevention)
 *   #3 UI language → backend   — langToScript mapping + engine gating input
 *   #4 Same-host collapse      — reorder (never drop) when one host dominates
 *
 * Pure-logic tests; no network. The single timing test (#2) is bounded to ~1s.
 */
const { describe, it, expect, beforeEach } = global;
const path = require("path");

const q = require(path.join(__dirname, "../../tools/search-quality"));
const st = require(path.join(__dirname, "../../tools/search-tiered"));

// ── #1 Provider health cache ────────────────────────────────────────────────
describe("#1 provider health cache", () => {
  beforeEach(() => st._resetKeyHealth());

  it("starts empty", () => {
    expect(st._keyHealthSnapshot()).toHaveLength(0);
  });

  it("parks a key after an auth failure and reports it as cooling down", () => {
    st._coolKey("openai", "sk-deadkey1234", 401);
    const snap = st._keyHealthSnapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0].reason).toBe(401);
    expect(st._isKeyCoolingDown("openai", "sk-deadkey1234")).toBe(true);
  });

  it("parks on 429 too (rate limits are not retried immediately)", () => {
    st._coolKey("brave", "brave-key-9876", 429);
    expect(st._isKeyCoolingDown("brave", "brave-key-9876")).toBe(true);
  });

  it("does NOT park a different key of the same provider", () => {
    st._coolKey("openai", "sk-deadkey1234", 401);
    expect(st._isKeyCoolingDown("openai", "sk-otherkey9999")).toBe(false);
  });

  it("identifies by provider + key suffix (no cross-provider bleed)", () => {
    st._coolKey("openai", "sk-abcdefgh1234", 401);
    expect(st._isKeyCoolingDown("gemini", "sk-abcdefgh1234")).toBe(false);
  });
});

// ── #2 Brave throttle ───────────────────────────────────────────────────────
describe("#2 Brave throttle", () => {
  it("spaces two consecutive Brave calls at least ~1s apart", async () => {
    q._resetBraveThrottle();
    const t0 = Date.now();
    await q.throttleBrave(); // first call — no wait
    await q.throttleBrave(); // second call — must wait ~1000ms
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(950);
  });
});

// ── #3 UI language → script mapping ─────────────────────────────────────────
describe("#3 langToScript", () => {
  it("maps Cantonese/Mandarin/Japanese/Korean to cjk", () => {
    expect(q.langToScript("zh-HK")).toBe("cjk");
    expect(q.langToScript("zh-CN")).toBe("cjk");
    expect(q.langToScript("ja")).toBe("cjk");
    expect(q.langToScript("ko")).toBe("cjk");
  });

  it("maps Russian-family to cyrillic", () => {
    expect(q.langToScript("ru")).toBe("cyrillic");
    expect(q.langToScript("uk")).toBe("cyrillic");
  });

  it("maps Arabic-family to arabic", () => {
    expect(q.langToScript("ar")).toBe("arabic");
    expect(q.langToScript("fa")).toBe("arabic");
  });

  it("defaults to latin for English and unknown tags", () => {
    expect(q.langToScript("en-AU")).toBe("latin");
    expect(q.langToScript("")).toBe("latin");
    expect(q.langToScript(undefined)).toBe("latin");
  });
});

// ── #4 Same-host collapse ───────────────────────────────────────────────────
describe("#4 collapseSameHost", () => {
  const mk = (host, path_) => ({ title: `T ${host}`, url: `https://${host}/${path_}`, snippet: "" });

  it("does not trigger below threshold", () => {
    const r = [mk("a.com", 1), mk("b.com", 2), mk("a.com", 3), mk("c.com", 4), mk("d.com", 5)];
    const out = q.collapseSameHost(r);
    expect(out.triggered).toBe(false);
    expect(out.results).toHaveLength(5);
  });

  it("triggers when one host occupies 3 of the top 4", () => {
    const r = [mk("dup.com", 1), mk("dup.com", 2), mk("dup.com", 3), mk("other.com", 4), mk("x.com", 5)];
    const out = q.collapseSameHost(r);
    expect(out.triggered).toBe(true);
    expect(out.dominantHost).toBe("dup.com");
  });

  it("never drops results — only reorders", () => {
    const r = [mk("dup.com", 1), mk("dup.com", 2), mk("dup.com", 3), mk("other.com", 4), mk("x.com", 5)];
    const out = q.collapseSameHost(r);
    expect(out.results).toHaveLength(5);
    expect(new Set(out.results.map((x) => x.url)).size).toBe(5);
  });

  it("interleaves a non-dominant host into the top window", () => {
    const r = [mk("dup.com", 1), mk("dup.com", 2), mk("dup.com", 3), mk("other.com", 4), mk("x.com", 5)];
    const out = q.collapseSameHost(r);
    // position 1 (2nd) must no longer be the dominant host
    expect(q.hostnameOf(out.results[1].url)).not.toBe("dup.com");
  });

  it("handles empty / non-array input safely", () => {
    expect(q.collapseSameHost([]).triggered).toBe(false);
    expect(q.collapseSameHost(null).results).toHaveLength(0);
  });
});
