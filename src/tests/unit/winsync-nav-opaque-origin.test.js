/**
 * [win-sync w1138a] Node serialises opaque origins (file://, chrome://, about:, data:) as the STRING
 * "null". The old matcher compared origins, so chrome://newtab "matched" a file:// fixture: the tool
 * switched tabs, skipped the navigation, and returned ok:true. The model was told the page loaded while
 * the browser sat on the new-tab page — the worst kind of bug, because it makes a lie look like success.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { __tabReuseMatchForTests: match } = require(path.join(ROOT, "src/tools/cdp-nav.js"));

const tab = (id, url, title = "") => ({ id, url, title });

describe("tab reuse across opaque origins", () => {
  it("chrome://newtab is NOT reused for a file:// target", () => {
    const m = match("file:///tmp/fixture.html", [tab("1", "chrome://newtab/", "New Tab")]);
    expect(m.pick).toBe(null);
  });

  it("about:blank is NOT reused for a file:// target", () => {
    expect(match("file:///tmp/a.html", [tab("1", "about:blank")]).pick).toBe(null);
  });

  it("an identical opaque URL still reuses (exact href)", () => {
    const t = tab("1", "file:///tmp/fixture.html");
    expect(match("file:///tmp/fixture.html", [t]).pick).toBe(t);
  });

  it("opaque target does not same-site match a different opaque page", () => {
    expect(match("file:///tmp/a.html", [tab("1", "file:///tmp/b.html")]).pick).toBe(null);
  });

  it("normal origins still reuse same-site, preferring the exact path", () => {
    const other = tab("1", "https://example.com/other");
    const same = tab("2", "https://example.com/dashboard");
    const m = match("https://example.com/dashboard", [other, same]);
    expect(m.exact).toBe(same);
    expect(m.pick).toBe(same);

    const m2 = match("https://example.com/new-page", [other]);
    expect(m2.exact).toBe(null);
    expect(m2.sameSite).toBe(other);
    expect(m2.pick).toBe(other);
  });

  it("a different site is never reused", () => {
    expect(match("https://example.com/x", [tab("1", "https://evil.test/x")]).pick).toBe(null);
  });

  it("unparseable target disables reuse instead of guessing", () => {
    expect(match("not a url", [tab("1", "https://example.com/x")])).toBe(null);
  });
});
