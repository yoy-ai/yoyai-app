"use strict";
/**
 * IdentityCard tests (Wave 2 2026-10-23)
 * Contract: probe source builds; cards persist via session-store extras;
 * confidence ladder; identity-aware tab pick beats origin-only;
 * user-asserted = highest confidence; graceful degrade to store boolean.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");

// isolate session-store file per run (identity-card rides it)
process.env.YOY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "idcard-test-"));

const card = require("../../tools/identity-card");
const store = require("../../tools/cdp-session-store");

const TABS = [
  { id: "t1", url: "https://github.com/org1/repo", type: "page" },
  { id: "t2", url: "https://github.com/other/repo", type: "page" },
  { id: "t3", url: "https://example.com/", type: "page" },
];

describe("IdentityCard (Login identity card — Wave 2)", () => {
  test("buildPageProbe: returns evaluable source with site markers + cookie probe", () => {
    const src = card.buildPageProbe("https://github.com");
    expect(src).toContain("user-login");
    expect(src).toContain('input[type="password"]'); // login-wall heuristic
    expect(src).toContain("document.cookie");
    expect(src.startsWith("(function")).toBe(true);
    // smoke-execute in a DOM-less context: markers all fail-open
    const fn = eval(src);
    expect(fn && typeof fn).toBe("object");
  });

  test("recordCard: dom-marker card → high confidence, persisted to session-store", () => {
    const c = card.recordCard("https://github.com/dashboard", {
      loginOk: true,
      account: "mr173andy",
      markers: ["meta[user-login]"],
    });
    expect(c.origin).toBe("https://github.com");
    expect(c.account).toBe("mr173andy");
    expect(c.confidence).toBe("high");
    expect(c.method).toBe("dom-marker");
    // store memory got the extras (account rides via extras)
    const hist = store.getOriginHistory("https://github.com/x");
    expect(hist.loginOk).toBe(true);
    expect(hist.account).toBe("mr173andy");
  });

  test("cookie-detected account → method cookie, medium+ confidence", () => {
    const c = card.recordCard("https://shop.example.com/", {
      loginOk: true,
      account: "boss@liteco.com.au",
      markers: ["cookie:email"],
    });
    expect(c.method).toBe("cookie");
    expect(c.confidence).toBe("high"); // markers present → high
  });

  test("boolean-only degrade: cardFor falls back to store memory with low confidence", () => {
    card.clearMemory();
    // store still has github loginOk=true from earlier test
    const c = card.cardFor("https://github.com/anything");
    expect(c).not.toBeNull();
    expect(c.loginOk).toBe(true);
    expect(c.confidence).toBe("low");
  });

  test("pickTabWithIdentity: identity match beats origin-only", () => {
    card.clearMemory();
    card.recordCard("https://github.com/a", { loginOk: true, account: "alice", markers: ["meta[user-login]"] });
    card.recordCard("https://github.com/b", { loginOk: true, account: "bob", markers: ["meta[user-login]"] });
    // want alice → tab with alice's card… both t1/t2 same origin; pick returns SOME
    // identity-verified tab (not origin-only) and honors requested account
    const hit = card.pickTabWithIdentity(TABS, "https://github.com/anything", "alice");
    expect(hit).not.toBeNull();
    expect(hit.why).toBe("identity:alice");
    const any = card.pickTabWithIdentity(TABS, "https://github.com/anything", null);
    expect(["identity:any", "identity:alice", "identity:bob"]).toContain(any.why);
    // no card at all → origin-only fallback
    card.clearMemory();
    const plain = card.pickTabWithIdentity(TABS, "https://example.com/x", null);
    expect(plain.why).toBe("origin-only");
    expect(plain.tabId).toBe("t3");
  });

  test("assertAccount: user-asserted is highest confidence and wins pick", () => {
    card.clearMemory();
    card.recordCard("https://github.com/a", { loginOk: true, account: "alice", markers: ["m"] });
    card.assertAccount("https://github.com/b", "boss-account");
    const hit = card.pickTabWithIdentity(TABS, "https://github.com/x", "boss-account");
    expect(hit.why).toBe("identity:boss-account");
    const c = card.cardFor("https://github.com/b", { account: "boss-account" });
    expect(c.method).toBe("user-asserted");
    expect(c.confidence).toBe("high");
  });

  test("bad input: probe on garbage origin, recordCard on garbage url → null-safe", () => {
    expect(card.buildPageProbe("not-a-url")).toContain("document.cookie"); // host="" → generic probe
    expect(card.recordCard("::::", { loginOk: true })).toBeNull();
    expect(card.cardFor("::::")).toBeNull();
    expect(card.pickTabWithIdentity(null, "https://x.com", null)).toBeNull();
  });
});
