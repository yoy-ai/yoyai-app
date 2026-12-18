/**
 * [LOCKIN 2026-12-13] Pins for the desktop browser inventory.
 *
 * These tests drive the PURE functions only (parser + matcher + summariser).
 * `inventory()` shells out to osascript and would raise a macOS Automation
 * prompt inside CI — it stays out of the unit lane by design.
 */
const {
  findUserTab,
  focusTab,
  summarise,
  _parseRows,
  CHROMIUM_APPS,
  SAFARI_APP,
} = require("../../tools/desktop-browser-inventory");

const ROW = (w, t, title, url) => `${w}\t${t}\t${title}\t${url}`;

describe("desktop-browser-inventory :: _parseRows", () => {
  it("parses window/tab/title/url rows", () => {
    const out = [ROW(1, 1, "Inbox", "https://mail.google.com/mail/u/0/"), ROW(2, 3, "Client", "https://client.example.com/x")].join("\n");
    const rows = _parseRows(out, "Google Chrome");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      id: "app:Google Chrome:1:1",
      browser: "Google Chrome",
      windowIndex: 1,
      tabIndex: 1,
      title: "Inbox",
      url: "https://mail.google.com/mail/u/0/",
      source: "user-applescript",
    });
    expect(rows[1]).toMatchObject({ windowIndex: 2, tabIndex: 3 });
  });

  it("keeps internal pages out of the reuse pool", () => {
    const out = [ROW(1, 1, "New Tab", "chrome://newtab/"), ROW(1, 2, "About", "about:blank"), ROW(1, 3, "Ok", "https://ok.example/")].join("\n");
    const rows = _parseRows(out, "Google Chrome");
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe("https://ok.example/");
  });

  it("ignores malformed rows instead of throwing", () => {
    const rows = _parseRows("garbage\n\n1\tonly-two-fields\n", "Safari");
    expect(rows).toEqual([]);
  });

  it("keeps a URL containing a tab-separated-looking title intact", () => {
    const rows = _parseRows(ROW(1, 1, "a b c", "https://x.example/path?q=1"), "Safari");
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe("https://x.example/path?q=1");
  });
});

describe("desktop-browser-inventory :: findUserTab", () => {
  const tabs = [
    { id: "a", browser: "Google Chrome", windowIndex: 2, tabIndex: 1, url: "https://liteco.com.au/about" },
    { id: "b", browser: "Google Chrome", windowIndex: 1, tabIndex: 4, url: "https://liteco.com.au/" },
    { id: "c", browser: "Safari", windowIndex: 1, tabIndex: 1, url: "https://other.example/" },
  ];

  it("prefers an exact URL match over a same-origin one", () => {
    const r = findUserTab(tabs, "https://liteco.com.au/about");
    expect(r.exact).toBe(true);
    expect(r.hit.id).toBe("a");
  });

  it("falls back to same-origin when no exact tab exists", () => {
    const r = findUserTab(tabs, "https://liteco.com.au/contact");
    expect(r.exact).toBe(false);
    expect(r.hit.id).toBe("b"); // window 1 wins the tie — the front-most browser
  });

  it("returns null for an unrelated origin", () => {
    expect(findUserTab(tabs, "https://nowhere.example/")).toBeNull();
  });

  it("returns null for a missing or unparsable URL", () => {
    expect(findUserTab(tabs, "")).toBeNull();
    expect(findUserTab(tabs, "not a url")).toBeNull();
    expect(findUserTab(null, "https://liteco.com.au/")).toBeNull();
  });

  it("never matches a different protocol host pair", () => {
    expect(findUserTab(tabs, "ftp://liteco.com.au/")).toBeNull();
  });
});

describe("desktop-browser-inventory :: summarise", () => {
  it("counts tabs per browser", () => {
    const inv = {
      tabs: [
        { browser: "Google Chrome", url: "https://a/" },
        { browser: "Google Chrome", url: "https://b/" },
        { browser: "Safari", url: "https://c/" },
      ],
    };
    expect(summarise(inv)).toEqual([
      { browser: "Google Chrome", tabCount: 2 },
      { browser: "Safari", tabCount: 1 },
    ]);
  });

  it("is empty-safe", () => {
    expect(summarise(null)).toEqual([]);
    expect(summarise({ tabs: [] })).toEqual([]);
  });
});

describe("desktop-browser-inventory :: focusTab guard", () => {
  it("rejects an incomplete tab instead of shelling out", async () => {
    for (const bad of [null, {}, { browser: "Google Chrome" }, { browser: "Google Chrome", windowIndex: 1 }]) {
      const r = await focusTab(bad);
      expect(r.ok).toBe(false);
      expect(r.error).toBe("bad-tab");
    }
  });

  it("rejects a tab with no tab index", async () => {
    const r = await focusTab({ browser: "Safari", windowIndex: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("bad-tab");
  });
});

describe("desktop-browser-inventory :: app list", () => {
  it("covers the Chromium family plus Safari", () => {
    expect(CHROMIUM_APPS).toContain("Google Chrome");
    expect(CHROMIUM_APPS).toContain("Microsoft Edge");
    expect(SAFARI_APP).toBe("Safari");
  });
});
