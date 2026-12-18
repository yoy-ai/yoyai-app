/**
 * [LaneB 2026-11-09] Pin tests — reader-tail silent-catch fixes (Bible §5).
 *
 *   1. social-readers.js:201 — YouTube transcript fetch/parse blowup used to
 *      render "(No captions available)" — indistinguishable from a genuinely
 *      caption-less video. Now counted + warned once; fail-open pinned
 *      (metadata markdown still returned, transcript stage never aborts).
 *      Genuine caption ABSENCE (no captionTracks in page data) must NOT count
 *      as a failure — absence ≠ failure is pinned too.
 *   2. web-browser-readonly.js:308 — page-representation builder crash used to
 *      silently null the 6x token-saving layer. Now counted + warned once;
 *      navigation itself still returns ok:true (fail-open pinned).
 *
 * I/O boundaries hermetic via the module's __setLaneBNavForTest seam (batch 4-9
 * family convention): vi.mock cannot intercept these CJS require() calls, and
 * an un-mocked fetch silently hit the real network (status 404) — the exact
 * non-hermetic failure mode PR #1454 fixed for docimages pins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── helpers ────────────────────────────────────────────────────────────────
function ytPageHtml({ withTracks } = {}) {
  const tracks = withTracks
    ? '"captionTracks":' + JSON.stringify([{ languageCode: "en", baseUrl: "https://cap.example/t.xml" }])
    : "";
  return (
    "<html><head><title>Test Vid - YouTube</title></head><body>" + '"author":"TestChan"' + tracks + "</body></html>"
  );
}
function capXmlResponse() {
  return {
    ok: true,
    status: 200,
    url: "https://cap.example/t.xml",
    text: async () => '<transcript><text start="0" dur="5">hello caption text</text></transcript>',
  };
}

const NAV_HTML =
  "<html><head><title>Docs</title></head><body><h1>Hello</h1><p>This is enough visible text for the test page content rendering scenario.</p></body></html>";

// ── 1. social-readers ──────────────────────────────────────────────────────
describe("[LaneB §5] social-readers YouTube transcript accounting", () => {
  let mod, warnSpy;
  beforeEach(async () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mod = await import("../../tools/social-readers.js");
  });
  afterEach(() => warnSpy.mockRestore());

  it("happy path: transcript extracted, zero counters, zero warns (no visibility tax)", async () => {
    const q = [{ ok: true, status: 200, text: async () => ytPageHtml({ withTracks: true }) }, capXmlResponse()];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => q[call++]),
    );
    try {
      const r = await mod.readSocial("https://www.youtube.com/watch?v=abc123");
      expect(r.platform).toBe("youtube");
      expect(r.content).toContain("Test Vid");
      expect(r.content).toContain("TestChan");
      expect(r.content).toContain("hello caption text");
      expect(mod.__laneBCounters.transcriptFetchFailed).toBe(0);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("transcript fetch throw: fail-open pinned (markdown + 'No captions' note), counter counts, warn exactly once", async () => {
    // two failing videos — counter must reach 2, warn must stay at 1
    for (let i = 0; i < 2; i++) {
      let call = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          if (call++ === 0) return { ok: true, status: 200, text: async () => ytPageHtml({ withTracks: true }) };
          throw new Error("cap fetch died");
        }),
      );
      try {
        const r = await mod.readSocial("https://www.youtube.com/watch?v=abc123");
        expect(r.platform).toBe("youtube");
        expect(r.content).toContain("(No captions available for this video)");
        expect(r.content).toContain("TestChan"); // metadata markdown still returned
      } finally {
        vi.unstubAllGlobals();
      }
    }
    expect(mod.__laneBCounters.transcriptFetchFailed).toBe(2);
    const msgs = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(msgs.filter((m) => m.includes("[SocialReader]")).length).toBe(1);
  });

  it("genuine caption absence (no captionTracks): no failure counted — absence ≠ failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, text: async () => ytPageHtml({ withTracks: false }) })),
    );
    try {
      const r = await mod.readSocial("https://www.youtube.com/watch?v=abc123");
      expect(r.content).toContain("(No captions available for this video)");
      expect(mod.__laneBCounters.transcriptFetchFailed).toBe(2); // unchanged
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ── 2. web-browser-readonly ────────────────────────────────────────────────
describe("[LaneB §5] web-browser-readonly page-rep builder accounting", () => {
  let mod, warnSpy, nav;
  beforeEach(async () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mod = await import("../../tools/web-browser-readonly.js");
    nav = mod.TOOLS.web_navigate.bind(mod.TOOLS);
  });
  afterEach(() => {
    mod.__setLaneBNavForTest(null);
    warnSpy.mockRestore();
  });

  function seam({ repThrow } = {}) {
    mod.__setLaneBNavForTest({
      fetch: async () => ({ ok: true, status: 200, url: "https://example.com/docs", text: async () => NAV_HTML }),
      pageRep: () => {
        if (repThrow) throw new Error("rep boom");
        return { text: "REP_OK" };
      },
    });
  }

  it("happy path: rep built, zero counters, no warns (no visibility tax)", async () => {
    seam({ repThrow: false });
    const r = await nav({ url: "https://example.com/docs" });
    expect(r.ok).toBe(true);
    expect(r.message).toContain("Navigated");
    expect(mod.__laneBCounters.pageRepBuildFailed).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("builder throw: navigation still ok:true (fail-open pinned), counter counts, warn exactly once", async () => {
    seam({ repThrow: true });
    for (let i = 0; i < 2; i++) {
      const r = await nav({ url: "https://example.com/docs" });
      expect(r.ok).toBe(true); // the pin: rep failure must NOT fail navigation
      expect(r.message).toContain("Navigated");
    }
    expect(mod.__laneBCounters.pageRepBuildFailed).toBe(2);
    const msgs = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(msgs.filter((m) => m.includes("[web-browser-readonly]")).length).toBe(1);
  });
});
