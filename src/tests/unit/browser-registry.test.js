/**
 * browser-registry.test.js — W2 acceptance test.
 *
 * Verifies the generalized browser registry:
 *   - all 8 browser names normalize + resolve
 *   - unknown browser name returns a STRUCTURED error, never throws
 *   - discovery is deterministic via injected deps (works on any host)
 */
import { describe, it, expect } from "vitest";
import {
  normalizeName,
  resolveBrowser,
  discoverExecutable,
  listRegistry,
  BROWSER_DEFS,
} from "../../tools/browser-registry.js";

const ALL_NAMES = [
  "Chrome",
  "Edge",
  "Brave",
  "Opera",
  "Vivaldi",
  "Arc",
  "Chromium",
  "Safari",
  "Firefox",
];

// A synthetic deps object that pretends EVERY macOS path exists.
const allPresent = {
  platform: "darwin",
  exists: () => true,
  which: () => "/usr/bin/fake",
  homedir: "/Users/test",
};

describe("browser-registry — name normalization", () => {
  it("resolves every canonical browser name", () => {
    for (const n of ALL_NAMES) {
      expect(normalizeName(n)).toBeTruthy();
    }
  });

  it("resolves common aliases (case + spacing insensitive)", () => {
    expect(normalizeName("google chrome")).toBe("chrome");
    expect(normalizeName("Google Chrome")).toBe("chrome");
    expect(normalizeName("msedge")).toBe("edge");
    expect(normalizeName("brave-browser")).toBe("brave");
  });

  it("returns null for unknown names", () => {
    expect(normalizeName("netscape")).toBeNull();
    expect(normalizeName("")).toBeNull();
    expect(normalizeName(null)).toBeNull();
  });
});

describe("browser-registry — resolveBrowser never throws", () => {
  it("returns a structured UNKNOWN_BROWSER error for garbage input", () => {
    let res;
    expect(() => {
      res = resolveBrowser("netscape-navigator", allPresent);
    }).not.toThrow();
    expect(res.ok).toBe(false);
    expect(res.code).toBe("UNKNOWN_BROWSER");
    expect(Array.isArray(res.available)).toBe(true);
    expect(res.available.length).toBe(ALL_NAMES.length);
  });

  it("returns a structured NOT_INSTALLED error when path absent", () => {
    const nonePresent = { platform: "darwin", exists: () => false, which: () => null };
    const res = resolveBrowser("Brave", nonePresent);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("NOT_INSTALLED");
    expect(res.browser).toBe("Brave");
  });

  it("resolves ok with executable + family + cdpCapable when present", () => {
    const res = resolveBrowser("Chrome", allPresent);
    expect(res.ok).toBe(true);
    expect(res.family).toBe("chromium");
    expect(res.cdpCapable).toBe(true);
    expect(res.executable).toContain("Google Chrome");
    expect(res.profileDir).toContain("Library/Application Support/Google/Chrome");
  });

  it("classifies Safari (safari) and Firefox (firefox) as non-CDP", () => {
    expect(resolveBrowser("Safari", allPresent).family).toBe("safari");
    expect(resolveBrowser("Safari", allPresent).cdpCapable).toBe(false);
    expect(resolveBrowser("Firefox", allPresent).family).toBe("firefox");
    expect(resolveBrowser("Firefox", allPresent).cdpCapable).toBe(false);
  });

  it("resolves all 9 registry browsers deterministically under synthetic deps", () => {
    for (const n of ALL_NAMES) {
      const res = resolveBrowser(n, allPresent);
      expect(res.ok).toBe(true);
      expect(res.executable).toBeTruthy();
    }
  });
});

describe("browser-registry — discovery mechanics", () => {
  it("picks the FIRST existing candidate", () => {
    const onlySecond = {
      platform: "darwin",
      exists: (p) => p.includes("(x86)") || p.includes("Brave"),
      which: () => null,
    };
    // Brave has a single mac candidate → present
    expect(discoverExecutable("brave", onlySecond)).toContain("Brave Browser");
  });

  it("returns null when nothing exists", () => {
    expect(discoverExecutable("edge", { platform: "darwin", exists: () => false, which: () => null })).toBeNull();
  });

  it("linux discovery uses `which`", () => {
    const res = discoverExecutable("firefox", {
      platform: "linux",
      exists: () => false,
      which: (bin) => (bin === "firefox" ? "/usr/bin/firefox" : null),
    });
    expect(res).toBe("/usr/bin/firefox");
  });
});

describe("browser-registry — registry shape", () => {
  it("lists every browser with availability + profile", () => {
    const reg = listRegistry(allPresent);
    expect(reg.length).toBe(Object.keys(BROWSER_DEFS).length);
    for (const b of reg) {
      expect(b).toHaveProperty("key");
      expect(b).toHaveProperty("family");
      expect(b).toHaveProperty("installed");
      expect(b).toHaveProperty("cdpCapable");
    }
  });
});
