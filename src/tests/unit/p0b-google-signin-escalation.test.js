/**
 * p0b-google-signin-escalation.test.js — P0-B "Sign in with Google" escalation (2026-12-12)
 *
 * Pins the promises the module makes:
 *   1. OFF unless the user opted in and the browser is YOY's own isolated one
 *      (P0-A's gates, reused) AND the site is allowlisted.
 *   2. Never picks between accounts, never touches a password or security page.
 *   3. Types nothing; the only Google-page element it clicks is ONE account row.
 *   4. Never returns an account address — counts only.
 *   5. One attempt per origin; always comes back to the site tab; never throws.
 *
 * The flow runs against a scripted fake browser (no CDP). The page probes are
 * executed for real on jsdom documents, so their DOM logic is tested, not mocked.
 * The last block loads the REAL gate with a stubbed config (house Module._load
 * seam) to prove the wiring to P0-A is live.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const TOOLS = path.join(ROOT, "src/tools");
const MOD = path.join(TOOLS, "google-signin-escalation.js");
const mod = require(MOD);
const { attemptGoogleSignin, decide } = mod;
const { findGoogleButtonInPage, readChooserInPage } = mod._internals;
const SOURCE = readFileSync(MOD, "utf8");

const SITE = "https://app.example.com/login";
const CHOOSER = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
const TARGET = "https://app.example.com/login";

const PASS = { ok: true, onChooser: false };
const RESULT_KEYS = ["attempted", "choseAccount", "ok", "reason", "route"];

/** A scripted browser: what the page probes answer, and what each click does. */
function fakeBrowser(opts = {}) {
  const b = {
    tabs: (opts.tabs || [{ id: "site", url: opts.url || SITE }]).map((t) => ({ ...t })),
    active: opts.active || "site",
    clicks: [],
    switches: [],
    button: "button" in opts ? opts.button : { found: true, x: 10, y: 20, kind: "button" },
    chooser: "chooser" in opts ? opts.chooser : { state: "one-account", count: 1, x: 5, y: 6 },
  };
  const tab = (id) => b.tabs.find((t) => t.id === id);
  const io = {
    page: async (probe) => {
      if (opts.pageThrows) throw new Error("evaluate timed out");
      return probe === findGoogleButtonInPage ? b.button : b.chooser;
    },
    click: async (x, y) => {
      b.clicks.push([x, y]);
      if (opts.onClick) opts.onClick(b, b.clicks.length);
      return opts.clickUnavailable !== true;
    },
    currentUrl: async () => (tab(b.active) ? tab(b.active).url : null),
    listPages: async () => b.tabs.slice(),
    switchTo: async (id) => {
      b.switches.push(id);
      if (!tab(id)) return false;
      b.active = id;
      return true;
    },
    gate: async () => opts.verdict || PASS,
    activeTabId: () => b.active,
    sleep: async () => {},
    waits: { popup: 200, leave: 200, settle: 5, poll: 1 },
  };
  return { b, io };
}

const run = (opts, extra = {}) =>
  attemptGoogleSignin(Object.assign({ targetUrl: TARGET, wallUrl: SITE, io: fakeBrowser(opts).io }, extra));

/** Execute one probe for real inside a jsdom document. */
async function probeInDom(html, probe) {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(html, { url: SITE, runScripts: "outside-only" });
  try {
    dom.window.Element.prototype.getBoundingClientRect = function () {
      const hidden = this.hasAttribute("data-hidden");
      return { left: 10, top: 100, width: hidden ? 0 : 120, height: hidden ? 0 : 40 };
    };
    return dom.window.eval("(" + probe.toString() + ")()");
  } finally {
    dom.window.close();
  }
}

beforeEach(() => mod.resetForTest());
afterEach(() => mod.resetForTest());

// P0B_GATE_BLOCK_V2
describe("P0-B gate (decide)", () => {
  // P0-A's decideCarry() shape — what the real gate passes in.
  const CARRY = { carry: true, reason: "isolated-profile" };
  const GATE = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
  // One constructor, one rule: every case names the site it is about, and the
  // wall sits on that site unless the case says otherwise.
  const at = (site, extra) =>
    Object.assign({ carry: CARRY, owned: true, config: {}, targetUrl: site, wallUrl: site }, extra);

  it("passes for a wall on the site page and for a wall on the Google chooser", () => {
    expect(decide(at("https://docs.google.com/document"))).toEqual({ ok: true, onChooser: false });
    expect(decide(at("https://docs.google.com/document", { wallUrl: GATE }))).toEqual({ ok: true, onChooser: true });
    expect(
      decide(at("https://app.example.com/login", { config: { carryGoogleIdentitySites: ["example.com"] } })),
    ).toEqual({
      ok: true,
      onChooser: false,
    });
  });

  it("is OFF unless the user opted in, and keeps P0-A's own reason", () => {
    expect(decide(at("https://docs.google.com/", { carry: { carry: false, reason: "disabled" } })).reason).toBe(
      "disabled",
    );
    expect(
      decide(at("https://docs.google.com/", { carry: { carry: false, reason: "real-profile-mode" } })).reason,
    ).toBe("real-profile-mode");
    expect(decide(at("https://docs.google.com/", { carry: undefined })).ok).toBe(false);
  });

  it("refuses a browser YOY did not launch itself (the user's real Chrome)", () => {
    expect(decide(at("https://docs.google.com/", { owned: false })).reason).toBe("unowned-debug-instance");
    expect(decide(at("https://docs.google.com/", { owned: undefined })).ok).toBe(false);
  });

  it("only runs for allowlisted sites; subdomains pass, look-alikes do not", () => {
    const list = { carryGoogleIdentitySites: ["example.com"] };
    expect(decide(at("https://app.example.com/login", { config: list })).ok).toBe(true);
    expect(decide(at("https://app.example.com/login", { config: list, wallUrl: GATE })).ok).toBe(true);
    expect(decide(at("https://mail.example.com/", { config: list })).ok).toBe(true);
    expect(decide(at("https://notexample.com/", { config: list })).reason).toBe("site-not-allowed");
    expect(decide(at("https://example.com.evil.test/", { config: list })).reason).toBe("site-not-allowed");
  });

  it("defaults to Google's own sites, and an explicit empty list allows nothing", () => {
    expect(decide(at("https://docs.google.com/")).ok).toBe(true);
    expect(decide(at("https://mail.google.com/")).ok).toBe(true);
    expect(decide(at("https://www.youtube.com/")).ok).toBe(true);
    expect(decide(at("https://app.example.com/")).reason).toBe("site-not-allowed");
    expect(decide(at("https://docs.google.com/", { config: { carryGoogleIdentitySites: [] } })).reason).toBe(
      "site-not-allowed",
    );
    // A user list replaces the default: Google's own sites are no longer implied.
    expect(
      decide(at("https://docs.google.com/", { config: { carryGoogleIdentitySites: ["example.com"] } })).reason,
    ).toBe("site-not-allowed");
  });

  it("leaves a password, code or security-check page to the user", () => {
    for (const p of [
      "https://accounts.google.com/v3/signin/challenge/pwd",
      "https://accounts.google.com/signin/v2/sl/pwd",
      "https://accounts.google.com/signin/v2/challenge/ipp",
      "https://accounts.google.com/v3/signin/challenge/totp",
    ]) {
      expect(decide(at("https://docs.google.com/", { wallUrl: p })).reason).toBe("needs-human");
    }
  });

  it("does not treat the account chooser as a human-only page", () => {
    expect(decide(at("https://docs.google.com/", { wallUrl: GATE })).ok).toBe(true);
    expect(decide(at("https://docs.google.com/", { wallUrl: "https://accounts.google.com/ServiceLogin" })).ok).toBe(
      true,
    );
  });

  it("ignores a wall that is neither Google nor the target site, and a missing target", () => {
    expect(decide(at("https://docs.google.com/", { wallUrl: "https://other.test/login" })).reason).toBe(
      "not-a-google-wall",
    );
    expect(decide(at("not a url")).reason).toBe("no-target-site");
    // A subdomain of the target is a different site, not the same wall.
    expect(decide(at("https://example.com/", { wallUrl: "https://sub.example.com/login" })).reason).toBe(
      "not-a-google-wall",
    );
  });
});

describe("P0-B flow (scripted browser)", () => {
  it("same tab: clicks the site button, clicks the one account, reports success", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs[0].url = CHOOSER;
        if (n === 2) x.tabs[0].url = "https://app.example.com/dashboard";
      },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: true, ok: true, route: "same-tab", choseAccount: true });
    expect(b.clicks).toEqual([
      [10, 20],
      [5, 6],
    ]);
  });

  it("popup tab: follows the Google tab, then comes back to the site tab", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs.push({ id: "g", url: CHOOSER });
        if (n === 2) x.tabs.find((t) => t.id === "g").url = "https://app.example.com/complete?code=SECRET";
      },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: true, ok: true, route: "popup-tab", choseAccount: true });
    expect(b.switches).toEqual(["g", "site"]);
    expect(b.active).toBe("site");
  });

  it("a popup that closes itself after the sign-in: done, and back on the site tab", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs.push({ id: "g", url: CHOOSER });
        if (n === 2) x.tabs = x.tabs.filter((t) => t.id !== "g");
      },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: true, ok: true, route: "popup-tab", choseAccount: true });
    expect(b.switches).toEqual(["g", "site"]);
    expect(b.active).toBe("site");
  });

  it("no tab pinned (the session bound a page without pinning it): still comes back to the site tab", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs.push({ id: "g", url: CHOOSER });
        if (n === 2) x.tabs.find((t) => t.id === "g").url = "https://app.example.com/complete";
      },
    });
    io.activeTabId = () => null;
    expect((await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io })).ok).toBe(true);
    expect(b.switches).toEqual(["g", "site"]);
  });

  it("when the site tab cannot be identified it never leaves it for the popup", async () => {
    const { b, io } = fakeBrowser({ onClick: (x) => x.tabs.push({ id: "g", url: CHOOSER }) });
    io.activeTabId = () => null;
    let listed = 0;
    io.listPages = async () =>
      ++listed === 1
        ? [{ id: "x", url: "https://elsewhere.test/" }]
        : [
            { id: "x", url: "https://elsewhere.test/" },
            { id: "g", url: CHOOSER },
          ];
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toMatchObject({ attempted: true, ok: false, reason: "origin-tab-unknown" });
    expect(b.switches).toEqual([]);
    expect(b.active).toBe("site");
  });

  it("a consent page: stops with a reason the agent can act on, never clicks", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x) => (x.tabs[0].url = CHOOSER),
      chooser: { state: "consent", count: 0 },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: true, ok: false, reason: "consent-required", choseAccount: false });
    expect(b.clicks).toHaveLength(1);
  });

  it("chooser already open: no site button is needed (route chooser-only)", async () => {
    const { b, io } = fakeBrowser({
      tabs: [{ id: "site", url: CHOOSER }],
      verdict: { ok: true, onChooser: true },
      onClick: (x) => {
        x.tabs[0].url = "https://app.example.com/dashboard";
      },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: CHOOSER, io });
    expect(out).toEqual({ attempted: true, ok: true, route: "chooser-only", choseAccount: true });
    expect(b.clicks).toEqual([[5, 6]]);
  });

  it("two or more accounts: stops without choosing and leaves the tab where it was", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs.push({ id: "g", url: CHOOSER });
      },
      chooser: { state: "multiple-accounts", count: 2 },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: true, ok: false, reason: "multiple-accounts", choseAccount: false });
    expect(b.clicks).toEqual([[10, 20]]);
    expect(b.active).toBe("site");
  });

  it("password page: stops, never clicks", async () => {
    const opts = { onClick: (x) => (x.tabs[0].url = CHOOSER), chooser: { state: "password", count: 0 } };
    const { b, io } = fakeBrowser(opts);
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out.reason).toBe("password-required");
    expect(b.clicks).toHaveLength(1);
  });

  it("no signed-in Google account: waits for the page to settle, then reports it", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x) => (x.tabs[0].url = CHOOSER),
      chooser: { state: "no-account", count: 0 },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out.reason).toBe("no-google-session");
    expect(b.clicks).toHaveLength(1);
  });

  it("a Google page it cannot read (nothing it may click): times out instead of clicking", async () => {
    const { b, io } = fakeBrowser({
      onClick: (x) => (x.tabs[0].url = CHOOSER),
      chooser: { state: "unknown", count: 0 },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out.reason).toBe("google-page-timeout");
    expect(b.clicks).toHaveLength(1);
  });

  it("no usable Google button: nothing is clicked", async () => {
    const a = fakeBrowser({ button: { found: false } });
    expect((await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io: a.io })).reason).toBe("no-google-button");
    const b = fakeBrowser({ button: { found: true, ambiguous: true, candidates: 2 } });
    expect((await attemptGoogleSignin({ targetUrl: "https://a.example.com/", wallUrl: SITE, io: b.io })).reason).toBe(
      "ambiguous-google-button",
    );
    expect(a.b.clicks).toHaveLength(0);
    expect(b.b.clicks).toHaveLength(0);
  });

  it("technical failures are reported, not thrown", async () => {
    expect((await run({ onClick: () => {} })).reason).toBe("google-tab-not-found");
    expect(
      (
        await run(
          { onClick: (x) => x.tabs.push({ id: "g", url: CHOOSER }), tabs: [{ id: "site", url: SITE }] },
          { targetUrl: "https://b.example.com/" },
        )
      ).reason,
    ).toBe("google-page-timeout");
    expect((await run({ clickUnavailable: true }, { targetUrl: "https://c.example.com/" })).reason).toBe(
      "input-domain-unavailable",
    );
    expect((await run({ pageThrows: true }, { targetUrl: "https://d.example.com/" })).reason).toBe("error");
    const stuck = fakeBrowser({
      onClick: (x) => x.tabs.push({ id: "g", url: CHOOSER }),
      chooser: { state: "unknown" },
    });
    stuck.io.switchTo = async () => false;
    expect(
      (await attemptGoogleSignin({ targetUrl: "https://e.example.com/", wallUrl: SITE, io: stuck.io })).reason,
    ).toBe("could-not-switch-tab");
  });

  it("refuses without touching the browser when the gate says no", async () => {
    const { b, io } = fakeBrowser({ verdict: { ok: false, reason: "site-not-allowed" } });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    expect(out).toEqual({ attempted: false, reason: "site-not-allowed" });
    expect(b.clicks).toHaveLength(0);
    const broken = fakeBrowser({ verdict: { ok: true, onChooser: false } });
    broken.io.gate = async () => {
      throw new Error("config unreadable");
    };
    expect((await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io: broken.io })).reason).toBe("gate-error");
  });

  it("one attempt per origin, and no re-entry while one is running", async () => {
    const { io } = fakeBrowser({ onClick: () => {} });
    expect((await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io })).attempted).toBe(true);
    expect(await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io })).toEqual({
      attempted: false,
      reason: "already-attempted",
    });
    mod.resetForTest();
    let release = () => {};
    let holdFirstSleep = true;
    const slow = Object.assign({}, io, {
      sleep: async () => {
        if (!holdFirstSleep) return;
        holdFirstSleep = false;
        await new Promise((r) => (release = r));
      },
    });
    const first = attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io: slow });
    await new Promise((r) => setTimeout(r, 10));
    expect(await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io: slow })).toEqual({
      attempted: false,
      reason: "re-entrant",
    });
    release();
    await first;
    expect((await attemptGoogleSignin({ targetUrl: "https://f.example.com/", wallUrl: SITE, io })).attempted).toBe(
      true,
    );
  });

  it("the result carries only counts and verdicts — never an account address", async () => {
    const { io } = fakeBrowser({
      onClick: (x, n) => {
        if (n === 1) x.tabs[0].url = CHOOSER;
        if (n === 2) x.tabs[0].url = "https://app.example.com/dashboard";
      },
    });
    const out = await attemptGoogleSignin({ targetUrl: TARGET, wallUrl: SITE, io });
    for (const key of Object.keys(out)) expect(RESULT_KEYS).toContain(key);
    expect(JSON.stringify(out)).not.toMatch(/@|accounts\.google\.com|data-identifier/);
  });
});

describe("P0-B page probes (executed on jsdom documents)", () => {
  const BUTTON = '<button style="width:120px;height:40px">Sign in with Google</button>';

  it("finds a plain 'Sign in with Google' button and a Google Identity Services frame", async () => {
    const plain = await probeInDom(`<!doctype html><body>${BUTTON}</body>`, findGoogleButtonInPage);
    expect(plain).toMatchObject({ found: true, kind: "button" });
    expect([plain.x, plain.y]).toEqual([70, 120]);
    const gsi = await probeInDom(
      '<!doctype html><body><iframe src="https://accounts.google.com/gsi/button?type=standard"></iframe></body>',
      findGoogleButtonInPage,
    );
    expect(gsi).toMatchObject({ found: true, kind: "iframe" });
  });

  it("refuses to guess between two equally ranked controls", async () => {
    const out = await probeInDom(`<!doctype html><body>${BUTTON}${BUTTON}</body>`, findGoogleButtonInPage);
    expect(out).toMatchObject({ found: true, ambiguous: true, candidates: 2 });
  });

  it("ignores sign-out controls, hidden controls and unrelated frames", async () => {
    const html = `<!doctype html><body>
      <button style="width:120px;height:40px">Sign out of Google</button>
      <button data-hidden>Sign in with Google</button>
      <iframe src="https://other.test/frame"></iframe>
    </body>`;
    expect(await probeInDom(html, findGoogleButtonInPage)).toEqual({ found: false });
  });

  it("reads the chooser: one account, several accounts, password, address entry", async () => {
    const row = '<div data-identifier="someone@example.com" style="width:200px;height:40px"></div>';
    expect(await probeInDom(`<!doctype html><body>${row}</body>`, readChooserInPage)).toMatchObject({
      state: "one-account",
      count: 1,
    });
    expect(await probeInDom(`<!doctype html><body>${row}${row}</body>`, readChooserInPage)).toEqual({
      state: "multiple-accounts",
      count: 2,
    });
    expect(await probeInDom('<!doctype html><body><input type="password"></body>', readChooserInPage)).toEqual({
      state: "password",
      count: 0,
    });
    expect(
      await probeInDom(
        '<!doctype html><body><input type="email" style="width:200px;height:30px"></body>',
        readChooserInPage,
      ),
    ).toEqual({ state: "email-entry", count: 0 });
    expect(await probeInDom("<!doctype html><body><p>Checking…</p></body>", readChooserInPage)).toEqual({
      state: "no-account",
      count: 0,
    });
  });

  it("recognises the consent page by its wording and offers nothing to click", async () => {
    const html =
      '<!doctype html><body><p>Example App wants access to your Google Account</p><div role="button">Continue</div></body>';
    expect(await probeInDom(html, readChooserInPage)).toEqual({ state: "consent", count: 0 });
  });

  it("the probes never write to the page and never read an account address", async () => {
    for (const probe of [findGoogleButtonInPage, readChooserInPage]) {
      const src = probe.toString();
      expect(src).not.toMatch(/\.click\(|setAttribute|\.value\s*=|innerHTML|insertAdjacentHTML|dispatchEvent/);
      expect(src).not.toMatch(/localStorage|document\.cookie/);
    }
    expect(readChooserInPage.toString()).not.toMatch(/getAttribute\(\s*["']data-identifier|dataset\.identifier/);
  });
});

describe("P0-B module promises (source)", () => {
  it("types nothing: no key events and no text insertion anywhere", () => {
    expect(SOURCE).not.toMatch(/insertText|dispatchKeyEvent|Input\.insert|sendCharacter|\.type\(|keyboard/i);
  });

  it("delegates opt-in and ownership to P0-A instead of re-implementing them", () => {
    expect(SOURCE).toMatch(/require\("\.\/oauth-consent-browser"\)/);
    expect(SOURCE).toMatch(/p0a\.decideCarry\(\)/);
    expect(SOURCE).toMatch(/p0a\.isOwnedDebugInstance\(\)/);
  });

  it("keeps the human reasons together, and gives advice for each", async () => {
    for (const reason of mod._internals.HUMAN_REASONS) expect(mod.adviceFor(reason)).toMatch(/\S/);
    expect(mod.adviceFor("google-page-timeout")).toMatch(/\S/);
    expect(mod.adviceFor("error")).toBe("");
  });

  it("requires the browser family at call time only (no load-time cycle)", () => {
    const lazy = /require\("\.\/cdp-(registry|evaluate-guard)"\)|require\("\.\/oauth-consent-browser"\)/g;
    const top = SOURCE.slice(0, SOURCE.indexOf("const GOOGLE_ACCOUNTS_HOST"));
    expect(top.match(lazy)).toBeNull();
    expect(SOURCE.match(lazy)).toHaveLength(4);
  });
});

describe("P0-B wiring to the real gate (P0-A modules, stubbed config)", () => {
  const Module = require("node:module");
  const cdpState = require(path.join(TOOLS, "cdp-state.js"));
  let intercept;

  function stub(parentSuffix, request, exports_) {
    if (!intercept) {
      const real = Module._load;
      intercept = { real, map: new Map() };
      Module._load = function (req, parent, ...rest) {
        const pf = parent?.filename || "";
        for (const [key, fn] of intercept.map) {
          const [suffix, id] = key.split("\u0000");
          if (req === id && pf.endsWith(suffix)) return fn();
        }
        return intercept.real.call(this, req, parent, ...rest);
      };
    }
    intercept.map.set(`${parentSuffix}\u0000${request}`, exports_);
  }

  const ownedChild = () => ({
    pid: 4242,
    killed: false,
    exitCode: null,
    spawnargs: [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "--user-data-dir=/tmp/yoy-chrome-profile",
    ],
  });

  afterEach(() => {
    if (intercept) {
      Module._load = intercept.real;
      intercept = null;
    }
    cdpState.reset();
    delete process.env.YOY_BROWSER_MODE;
  });

  const wired = (security, target = "https://app.example.com/login") => {
    stub("google-signin-escalation.js", "../runtime/runtime-config-reader", () => ({
      readConfig: () => ({ security }),
    }));
    stub("oauth-consent-browser.js", "../runtime/runtime-config-reader", () => ({ readConfig: () => ({ security }) }));
    return attemptGoogleSignin({ targetUrl: target, wallUrl: target });
  };

  it("does nothing while the user has not opted in", async () => {
    expect(await wired({})).toEqual({ attempted: false, reason: "disabled" });
  });

  it("does nothing in a browser YOY did not launch, even when opted in", async () => {
    expect(await wired({ carryGoogleIdentity: true, browserMode: "isolated" })).toEqual({
      attempted: false,
      reason: "unowned-debug-instance",
    });
  });

  it("does nothing in the user's real profile (YOY_BROWSER_MODE=user)", async () => {
    cdpState.set("_chromeProcess", ownedChild());
    process.env.YOY_BROWSER_MODE = "user";
    expect(await wired({ carryGoogleIdentity: true }, "https://docs.google.com/")).toEqual({
      attempted: false,
      reason: "real-profile-mode",
    });
  });

  it("reads the user's site list from security.carryGoogleIdentitySites", async () => {
    cdpState.set("_chromeProcess", ownedChild());
    expect(await wired({ carryGoogleIdentity: true, browserMode: "isolated" })).toEqual({
      attempted: false,
      reason: "site-not-allowed",
    });
    // No browser is bound in this test, so a passed gate can only end at
    // "no-google-button" — which proves the gate opened.
    const out = await wired({
      carryGoogleIdentity: true,
      browserMode: "isolated",
      carryGoogleIdentitySites: ["example.com"],
    });
    expect(out).toEqual({ attempted: true, ok: false, reason: "no-google-button", choseAccount: false });
  });
});

describe("P0-B hook in the login chain (source contract)", () => {
  const NAV = readFileSync(path.join(TOOLS, "cdp-nav.js"), "utf8");
  const hookAt = NAV.indexOf("const google = await _googleSigninOnce(url, finalUrl, auth);");
  const w30At = NAV.indexOf("const escalated = await _w30EscalateOnce(url, finalUrl, _profileModeOverride);");
  const owner = NAV.slice(
    NAV.indexOf("async function _googleSigninOnce("),
    NAV.indexOf("async function _loginWallOutcome("),
  );

  it("runs before the real-profile escalation, and only when no logged-in tab was suggested", () => {
    expect(hookAt).toBeGreaterThan(0);
    expect(hookAt).toBeLessThan(w30At);
    expect(NAV).toContain(
      "if (suggestedTabs.length === 0) {\n    const google = await _googleSigninOnce(url, finalUrl, auth);",
    );
  });

  it("loads the owner lazily, and every failure falls through to the unchanged chain", () => {
    expect(owner).toContain('require("./google-signin-escalation")');
    expect(owner).toMatch(/catch \(e\) \{\s*logger\.warn\(/);
    expect(owner.match(/return null;/g)).toHaveLength(4);
  });

  it("a reason that needs the user is reported with advice instead of escalating", () => {
    expect(owner).toContain("const advice = adviceFor(result.reason);");
    expect(owner).toContain("googleSignIn: result.reason");
    expect(owner).toContain("tabHint: advice");
  });

  it("does not grow the cdp-nav export surface", () => {
    const exportsBlock = NAV.slice(NAV.lastIndexOf("module.exports = {"));
    expect(exportsBlock).not.toContain("_googleSigninOnce");
  });

  it("the old chain is untouched: the W30 trigger line reads exactly as before", () => {
    expect(NAV).toContain("if (suggestedTabs.length === 0 && !_loginEscalated) {");
    expect(NAV).toContain('cdpState.set("_loginEscalated", true);');
  });
});
