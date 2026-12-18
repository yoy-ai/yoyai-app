// [W17 2026-10-17] listTabs enrichment — favicon + authHint contract
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const fs = require("fs");

const SRC = path.resolve(__dirname, "../../tools/cdp-browser.js");
const src =
  fs.readFileSync(SRC, "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-nav.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-registry.js"), "utf8") +
  fs.readFileSync(SRC.replace("cdp-browser.js", "cdp-interact.js"), "utf8"); // [AME C52] head+nav concat

describe("W17 — listTabs enrichment (favicon + authHint)", () => {
  test("favicon derived from origin (zero CDP cost)", () => {
    expect(src).toMatch(/favicon:\s*origin\s*\?\s*origin\s*\+\s*"\/favicon\.ico"\s*:\s*""/);
  });

  test("authHint URL heuristic classifies auth pages", () => {
    expect(src).toMatch(/likely-auth-page/);
    expect(src).toMatch(/\(\?i\)\\?\/login|login\|signin/);
  });

  test("authHint classifies likely-authed areas (dashboard/app/etc)", () => {
    expect(src).toMatch(/likely-authed/);
    expect(src).toMatch(/dashboard\|inbox\|home\|app/);
  });

  test("origin derivation is try/catch guarded (bad URLs do not throw)", () => {
    expect(src).toMatch(/try\s*\{\s*const u17 = new URL\(url\);[\s\S]*?origin = u17\.origin;\s*\} catch/);
  });

  test("marker present for future archaeology", () => {
    expect(src).toMatch(/\[W17 2026-10-17 TAB-ENRICH\]/);
  });
});
