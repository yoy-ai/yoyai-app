/**
 * W126 — sign-in methods reachable while signed in (renderer contract tests).
 *
 * The bug being pinned: the four social buttons live in #acc-auth-view, which
 * loadAccountTab() hides on every signed-in load, and accountManager.signOut() had
 * no caller anywhere in the UI. A user in a restored session could never see a
 * sign-in option and could never sign out.
 *
 * Rules under test (see module header):
 *   1. never silently switch identity (double-tap confirm naming the account)
 *   2. never fake a result (real bridge error surfaces verbatim)
 *   3. never leave an orphan node when the host is absent
 *   4. textContent only — no innerHTML assignment
 *   5. fail-soft — a throw becomes a sentence, never a silent swallow
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const { storeDoc } = require("./helpers/store-doc");
const MOD_PATH = path.resolve(__dirname, "../../renderer/js/account-signin-methods.js");

// ── minimal fake DOM ───────────────────────────────────────────────────────
function makeEl(tag) {
  const el = {
    tagName: String(tag || "").toUpperCase(),
    className: "",
    attributes: {},
    children: [],
    parentNode: null,
    listeners: {},
    style: {},
    disabled: false,
    type: "",
    _text: "",
    get textContent() {
      if (this.children.length) {
        return this.children.map((c) => c.textContent).join("");
      }
      return this._text;
    },
    set textContent(v) {
      this._text = v == null ? "" : String(v);
      if (this._text === "") this.children.length = 0;
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    appendChild(node) {
      if (!node) return node;
      node.parentNode = this;
      this.children.push(node);
      return node;
    },
    addEventListener(ev, fn) {
      (this.listeners[ev] = this.listeners[ev] || []).push(fn);
      return fn;
    },
    querySelector(sel) {
      if (!sel || sel[0] !== ".") return null;
      const cls = sel.slice(1);
      const found = [];
      (function walk(n) {
        n.children.forEach((c) => {
          const cn = String(c.className || "").split(/\s+/);
          if (cn.includes(cls)) found.push(c);
          walk(c);
        });
      })(this);
      return found[0] || null;
    },
    querySelectorAll(sel) {
      if (!sel || sel[0] !== ".") return [];
      const cls = sel.slice(1);
      const found = [];
      (function walk(n) {
        n.children.forEach((c) => {
          const cn = String(c.className || "").split(/\s+/);
          if (cn.includes(cls)) found.push(c);
          walk(c);
        });
      })(this);
      return found;
    },
  };
  return el;
}

const makeDoc = storeDoc(makeEl);

/** Fire the click listeners on an element and await anything they return. */
async function click(node) {
  const list = node.listeners.click || [];
  for (const fn of list) await fn();
}

/** Collect every descendant matching a class. */
function allByClass(node, cls) {
  const out = [];
  (function walk(n) {
    (n.children || []).forEach((c) => {
      if (
        String(c.className || "")
          .split(/\s+/)
          .includes(cls)
      )
        out.push(c);
      walk(c);
    });
  })(node);
  return out;
}

function providerButton(host, id) {
  return allByClass(host, "acc-sm-provider").find((b) => b.getAttribute("data-provider") === id);
}

// ── fresh module + globals per test ────────────────────────────────────────
let mod;
let host;

function boot(opts = {}) {
  delete require.cache[require.resolve(MOD_PATH)];
  delete globalThis.YOYSignedInMethods;

  host = makeEl("div");
  const seed = {};
  if (opts.withHost !== false) seed["acc-signin-methods-host"] = host;
  globalThis.document = makeDoc(seed);
  globalThis.getUiLanguage = opts.lang ? () => opts.lang : () => "en";

  globalThis.YOY = {
    account: Object.assign(
      {
        signOut: opts.signOut || (async () => ({ success: true })),
      },
      opts.account || {},
    ),
  };

  const calls = [];
  globalThis.accGoogleSignIn = async () => {
    calls.push("google");
    return opts.googleResult ? opts.googleResult() : { ok: true };
  };
  globalThis.accAppleSignIn = async () => {
    calls.push("apple");
    return { ok: true };
  };
  globalThis.accMicrosoftSignIn = async () => {
    calls.push("microsoft");
    return { ok: true };
  };
  globalThis.accFacebookSignIn = async () => {
    calls.push("facebook");
    return { ok: true };
  };
  globalThis.loadAccountTab = async () => {
    calls.push("reload");
  };

  mod = require(MOD_PATH);
  mod.state.pendingSwitch = null;
  mod.state.busy = false;
  return { calls };
}

beforeEach(() => {
  boot();
});

// ── RULE 1: never silently switch identity ─────────────────────────────────
describe("W126 RULE 1 — identity switch needs an explicit second tap", () => {
  it("first tap with an existing identity only warns, never calls the provider", async () => {
    const { calls } = boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));

    expect(calls).toEqual([]); // provider NOT invoked
    expect(mod.state.pendingSwitch).toBe("google");
    expect(host.querySelector(".acc-sm-status").textContent).toContain("boss@liteco.com.au");
    expect(host.querySelector(".acc-sm-status").textContent).toContain("REPLACES");
  });

  it("second tap on the same provider performs the switch", async () => {
    const { calls } = boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));
    await click(providerButton(host, "google"));

    expect(calls[0]).toBe("google");
    expect(mod.state.pendingSwitch).toBe(null);
  });

  it("tapping a DIFFERENT provider re-arms the warning instead of switching", async () => {
    const { calls } = boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));
    await click(providerButton(host, "apple"));

    expect(calls).toEqual([]);
    expect(mod.state.pendingSwitch).toBe("apple");
  });

  it("local mode (no email) signs in on the FIRST tap — nothing to replace", async () => {
    const { calls } = boot();
    mod.mount({ loggedIn: true, email: null, displayName: null });

    await click(providerButton(host, "google"));

    expect(calls[0]).toBe("google");
  });

  it("names the provider that will take over, in the confirm label", async () => {
    boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    await click(providerButton(host, "apple"));

    const btn = providerButton(host, "apple");
    expect(btn.className).toContain("acc-sm-provider--confirm");
    expect(btn.textContent).toContain("Apple");
  });

  it("cancel clears the pending switch without calling any provider", async () => {
    const { calls } = boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    await click(providerButton(host, "google"));

    const cancel = allByClass(host, "acc-sm-cancel")[0];
    expect(cancel).toBeTruthy();
    await click(cancel);

    expect(mod.state.pendingSwitch).toBe(null);
    expect(calls).toEqual([]);
  });
});

// ── RULE 2: never fake a result ────────────────────────────────────────────
describe("W126 RULE 2 — real reasons only", () => {
  it("surfaces the bridge's own error text verbatim", async () => {
    boot({ googleResult: () => ({ ok: false, error: "provider not enabled in Supabase" }) });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));
    await click(providerButton(host, "google"));

    const msg = host.querySelector(".acc-sm-status").textContent;
    expect(msg).toContain("provider not enabled in Supabase");
    expect(msg).toContain("Google");
  });

  it("never answers with a generic 'coming soon' style lie", async () => {
    const src = fs.readFileSync(MOD_PATH, "utf8");
    expect(src.toLowerCase()).not.toContain("coming soon");
  });

  it("a missing reason falls back to an honest 'did not say why'", async () => {
    boot({ googleResult: () => ({ ok: false }) });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    await click(providerButton(host, "google"));
    await click(providerButton(host, "google"));

    expect(host.querySelector(".acc-sm-status").textContent).toContain("did not say why");
  });
});

// ── RULE 3: no orphan nodes ────────────────────────────────────────────────
describe("W126 RULE 3 — no orphan DOM when the host is absent", () => {
  it("mount() reports host-missing and creates nothing", () => {
    boot({ withHost: false });
    const res = mod.mount({ loggedIn: true, email: "x@y.z" });

    expect(res.mounted).toBe(false);
    expect(res.reason).toBe("host-missing");
    expect(globalThis.document.store["acc-signin-methods-host"]).toBe(undefined);
  });
});

// ── RULE 4: no HTML injection surface ─────────────────────────────────────
describe("W126 RULE 4 — textContent only", () => {
  it("never assigns innerHTML / outerHTML / insertAdjacentHTML", () => {
    const src = fs.readFileSync(MOD_PATH, "utf8");
    // Comments are allowed to mention the word; assignments are not.
    expect(/\.innerHTML\s*=/.test(src)).toBe(false);
    expect(/\.outerHTML\s*=/.test(src)).toBe(false);
    expect(/insertAdjacentHTML\s*\(/.test(src)).toBe(false);
  });

  it("escapes nothing and injects nothing — a hostile email stays literal text", async () => {
    boot();
    mod.mount({ loggedIn: true, email: "<img src=x onerror=alert(1)>" });

    const who = allByClass(host, "acc-sm-who")[0];
    expect(who.textContent).toBe("Signed in as <img src=x onerror=alert(1)>");
    expect(who.children.length).toBe(0); // text, not parsed nodes
  });
});

// ── RULE 5: fail-soft ─────────────────────────────────────────────────────
describe("W126 RULE 5 — a throw becomes a sentence", () => {
  it("provider throw is reported, not swallowed", async () => {
    boot({
      googleResult: () => {
        throw new Error("loopback port busy");
      },
    });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));
    await click(providerButton(host, "google"));

    expect(host.querySelector(".acc-sm-status").textContent).toContain("loopback port busy");
    expect(mod.state.busy).toBe(false);
  });

  it("signOut throw is reported", async () => {
    boot({
      signOut: async () => {
        throw new Error("session store locked");
      },
    });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(allByClass(host, "acc-sm-signout")[0]);
    expect(host.querySelector(".acc-sm-status").textContent).toContain("session store locked");
  });

  it("a missing renderer helper says so instead of a dead button", async () => {
    boot();
    delete globalThis.accGoogleSignIn;
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(providerButton(host, "google"));
    await click(providerButton(host, "google"));

    expect(host.querySelector(".acc-sm-status").textContent).toContain("Sign-in is unavailable in this build");
  });

  it("a missing account bridge says so instead of rendering dead buttons", () => {
    boot({ account: null });
    globalThis.YOY = {};
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    const status = host.querySelector(".acc-sm-status");
    expect(status).toBeTruthy();
    expect(status.textContent).toContain("Sign-in is unavailable in this build");
  });
});

// ── sign-out path ─────────────────────────────────────────────────────────
describe("W126 sign-out — the only way back to the email form", () => {
  it("calls the real bridge and reloads the tab", async () => {
    let called = 0;
    const { calls } = boot({
      signOut: async () => {
        called += 1;
        return { success: true };
      },
    });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(allByClass(host, "acc-sm-signout")[0]);

    expect(called).toBe(1);
    expect(calls).toContain("reload");
  });

  it("a missing signOut bridge is reported, not silently ignored", async () => {
    boot();
    globalThis.YOY = { account: {} };
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });

    await click(allByClass(host, "acc-sm-signout")[0]);
    expect(host.querySelector(".acc-sm-status").textContent).toContain("Sign-out is unavailable in this build");
  });
});

// ── provider coverage ─────────────────────────────────────────────────────
describe("W126 providers — all four, wired to the verified chain", () => {
  it("renders exactly the four supported providers", () => {
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    const ids = allByClass(host, "acc-sm-provider").map((b) => b.getAttribute("data-provider"));
    expect(ids).toEqual(["google", "apple", "microsoft", "facebook"]);
  });

  it("each provider maps to the window helper social-signin.js installs", () => {
    for (const p of mod.PROVIDERS) {
      const expected = "acc" + p.id.charAt(0).toUpperCase() + p.id.slice(1) + "SignIn";
      expect(p.fn).toBe(expected);
      expect(typeof globalThis[p.fn]).toBe("function");
    }
  });

  it("reuses the existing bridge — adds no IPC channel of its own", () => {
    const src = fs.readFileSync(MOD_PATH, "utf8");
    expect(src).not.toContain("ipcRenderer");
    expect(src).not.toContain("invoke(");
  });
});

// ── mount hygiene ─────────────────────────────────────────────────────────
describe("W126 mount hygiene", () => {
  it("a fresh mount clears a stale pending switch", async () => {
    boot();
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    await click(providerButton(host, "google"));
    expect(mod.state.pendingSwitch).toBe("google");

    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    expect(mod.state.pendingSwitch).toBe(null);
  });

  it("re-rendering does not duplicate the block", () => {
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    mod.mount({ loggedIn: true, email: "boss@liteco.com.au" });
    expect(allByClass(host, "acc-sm").length).toBe(1);
  });

  it("shows the local-mode line when there is no email", () => {
    mod.mount({ loggedIn: true, email: null });
    expect(allByClass(host, "acc-sm-who")[0].textContent).toContain("Local mode");
  });
});

// ── copy contracts ────────────────────────────────────────────────────────
describe("W126 copy — complete, honest, no invented numbers", () => {
  const KEYS = [
    "title",
    "sub",
    "current",
    "localMode",
    "switchWarn",
    "switchConfirm",
    "cancel",
    "signOut",
    "working",
    "switching",
    "noBridge",
    "noSignOut",
    "failed",
    "signOutFailed",
    "unknownReason",
  ];

  it("every listed language pack is complete", () => {
    for (const lang of Object.keys(mod.COPY)) {
      for (const k of KEYS) {
        expect(typeof mod.COPY[lang][k], lang + "." + k).toBe("string");
        expect(mod.COPY[lang][k].trim().length, lang + "." + k).toBeGreaterThan(0);
      }
    }
  });

  it("covers the four product languages", () => {
    expect(Object.keys(mod.COPY).sort()).toEqual(["en", "zh-CN", "zh-HK", "zh-TW"]);
  });

  it("carries Cantonese copy for zh-HK", () => {
    expect(mod.COPY["zh-HK"].title).toBe("登入方式");
    expect(mod.COPY["zh-HK"].signOut).toBe("登出");
  });

  it("interpolates {who} and {provider} rather than hard-coding them", () => {
    expect(mod.COPY.en.switchWarn).toContain("{who}");
    expect(mod.COPY.en.switchWarn).toContain("{provider}");
    expect(mod.COPY.en.failed).toContain("{reason}");
  });

  it("makes no pricing, trial or quota claim anywhere", () => {
    const flat = JSON.stringify(mod.COPY);
    expect(/\$\d/.test(flat)).toBe(false);
    expect(/\d+\s*(day|month|free trial|deep task)/i.test(flat)).toBe(false);
  });

  it("unknown language falls back to English rather than blanking", () => {
    boot({ lang: "xx-YY" });
    expect(mod.currentLang()).toBe("en");
  });
});
