/**
 * site-consent-store — behavioural coverage.
 *
 * WHY THIS FILE EXISTS
 * Boss rule (2026-12-13): the user's real Chrome profile carries their
 * logged-in identity, so it may only be used with PER-SITE permission —
 * never silently. The store is the single owner of that permission, and its
 * failure mode is the dangerous one: if a bug ever made a missing/corrupt
 * record read as "allowed", the browser would silently act as the user on
 * every site they are signed into. These tests pin the FAIL-CLOSED contract,
 * not just the happy path.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
import { describe, test, expect, beforeEach, afterEach } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const consent = require(path.join(REPO, "src/tools/site-consent-store.js"));

let dir;
let storeFile;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-consent-"));
  storeFile = path.join(dir, "site-consent.json");
  consent._resetForTests();
  consent._setStorePathForTests(storeFile);
});

afterEach(() => {
  consent._resetForTests();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* best effort — tmp cleanup must never fail a test */
  }
});

describe("originKey — consent is per ORIGIN, nothing finer", () => {
  test("keeps scheme + host, lowercases the host, drops path/query/hash", () => {
    expect(consent.originKey("https://Example.COM/account/login?token=SECRET#x")).toBe("https://example.com");
  });

  test("keeps a non-default port", () => {
    expect(consent.originKey("http://localhost:3000/app")).toBe("http://localhost:3000");
  });

  test("non-HTTP(S) and malformed input yield '' (can never match a grant)", () => {
    expect(consent.originKey("about:blank")).toBe("");
    expect(consent.originKey("chrome://settings")).toBe("");
    expect(consent.originKey("")).toBe("");
    expect(consent.originKey(null)).toBe("");
    expect(consent.originKey("not a url")).toBe("");
  });
});

describe("checkConsent — FAIL CLOSED", () => {
  test("no record means NO permission (absence is not a yes)", () => {
    const r = consent.checkConsent("https://example.com/private");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("needs-consent");
    expect(r.decision).toBeNull();
  });

  test("an unparseable url is never allowed", () => {
    const r = consent.checkConsent("not-a-url");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("bad-url");
  });

  test("a corrupt store falls back to a FRESH store — no implied grant", () => {
    fs.writeFileSync(storeFile, "{ this is not json", "utf8");
    const r = consent.checkConsent("https://example.com/");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("needs-consent");
    expect(consent.__failureStats().corruptLoad).toBeGreaterThan(0);
  });

  test("a store whose origins is not an object also fails closed", () => {
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, origins: "nope" }), "utf8");
    expect(consent.checkConsent("https://example.com/").allowed).toBe(false);
  });
});

describe("always — standing consent, asked once per site", () => {
  test("grants, and every later call is allowed without asking again", () => {
    consent.allowAlways("https://mail.example.com/inbox");
    for (let i = 0; i < 3; i++) {
      const r = consent.checkConsent("https://mail.example.com/inbox");
      expect(r.allowed).toBe(true);
      expect(r.reason).toBe("always");
    }
  });

  test("survives a fresh load from disk (the whole point of 'always')", () => {
    consent.allowAlways("https://example.com/");
    consent._resetForTests(); // drop in-memory path cache
    consent._setStorePathForTests(storeFile);
    expect(consent.checkConsent("https://example.com/").allowed).toBe(true);
  });

  test("does NOT leak to a different origin", () => {
    consent.allowAlways("https://example.com/");
    expect(consent.checkConsent("https://other.com/").allowed).toBe(false);
  });

  test("does NOT leak to a different port on the same host", () => {
    consent.allowAlways("https://example.com/");
    expect(consent.checkConsent("https://example.com:8443/").allowed).toBe(false);
  });
});

describe("once — single use, consumed atomically", () => {
  test("first call allowed, second call needs consent again", () => {
    consent.allowOnce("https://example.com/");
    expect(consent.checkConsent("https://example.com/").allowed).toBe(true);
    const second = consent.checkConsent("https://example.com/");
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe("needs-consent");
  });

  test("is removed from disk when consumed (a restart cannot reuse it)", () => {
    consent.allowOnce("https://example.com/");
    consent.checkConsent("https://example.com/");
    const onDisk = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    expect(onDisk.origins["https://example.com"]).toBeUndefined();
  });

  test("a 'once' grant never silently upgrades to 'always'", () => {
    consent.allowOnce("https://example.com/");
    consent.checkConsent("https://example.com/");
    expect(consent.getDecision("https://example.com/").decision).toBeNull();
    expect(consent.checkConsent("https://example.com/").allowed).toBe(false);
  });
});

describe("deny — remembered refusal", () => {
  test("blocks and reports 'denied' without re-asking", () => {
    consent.deny("https://bank.example/");
    const r = consent.checkConsent("https://bank.example/");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("denied");
    expect(r.decision).toBe("deny");
  });

  test("clearDecision re-opens the question", () => {
    consent.deny("https://bank.example/");
    consent.clearDecision("https://bank.example/");
    expect(consent.checkConsent("https://bank.example/").reason).toBe("needs-consent");
  });
});

describe("storage hygiene", () => {
  test("stores NO secrets — only origin keys, decisions and timestamps", () => {
    consent.allowAlways("https://example.com/account?token=SUPERSECRET#frag");
    const raw = fs.readFileSync(storeFile, "utf8");
    expect(raw).not.toContain("SUPERSECRET");
    expect(raw).not.toContain("/account");
    expect(raw).not.toContain("token=");
    expect(raw).not.toContain("frag");
    const parsed = JSON.parse(raw);
    expect(Object.keys(parsed.origins)).toEqual(["https://example.com"]);
    const rec = parsed.origins["https://example.com"];
    expect(rec.decision).toBe("always");
    expect(typeof rec.at).toBe("number");
  });

  test("rotates the previous good copy to .bak on rewrite", () => {
    consent.allowAlways("https://a.com/");
    consent.allowAlways("https://b.com/");
    expect(fs.existsSync(storeFile + ".bak")).toBe(true);
  });

  test("caps the store at MAX_ORIGINS (bounded file, oldest trimmed)", () => {
    const max = consent._internals.MAX_ORIGINS;
    for (let i = 0; i < max + 5; i++) {
      consent.allowAlways(`https://site${i}.example/`);
      // lastSeen must differ so the trim order is deterministic
      consent._load();
    }
    const all = consent.listDecisions();
    expect(all.length).toBeLessThanOrEqual(max);
  });

  test("listDecisions returns newest-first records for the Security tab", () => {
    consent.allowAlways("https://old.example/");
    consent.deny("https://new.example/");
    consent.noteUse("https://new.example/");
    const all = consent.listDecisions();
    expect(all.length).toBe(2);
    expect(all[0].lastSeen).toBeGreaterThanOrEqual(all[1].lastSeen);
  });
});

describe("bad input never throws (a store must not break navigation)", () => {
  test("every writer returns a structured failure instead of throwing", () => {
    for (const bad of ["", null, undefined, "not-a-url", "about:blank"]) {
      expect(() => consent.allowAlways(bad)).not.toThrow();
      expect(() => consent.allowOnce(bad)).not.toThrow();
      expect(() => consent.deny(bad)).not.toThrow();
      expect(() => consent.clearDecision(bad)).not.toThrow();
      expect(() => consent.consumeOnce(bad)).not.toThrow();
      expect(() => consent.noteUse(bad)).not.toThrow();
      expect(() => consent.getDecision(bad)).not.toThrow();
      expect(consent.allowAlways(bad).ok).toBe(false);
    }
  });
});
