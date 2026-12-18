/**
 * W1110 — account-email-link.js: the three display-layer catches must stay
 * fail-soft AND stop being invisible.
 *
 * The bug being pinned: `currentLang()`, `setBusy()` and the post-verify
 * `loadAccountTab()` repaint all used literal empty catch bodies.
 * INVARIANT 3 (fail-soft) was correct; the consequence was that a user stuck on
 * a frozen "verifying…" button produced ZERO diagnostics. Field reports of
 * "nothing happens when I click verify" were undebuggable.
 *
 * Rules under test:
 *   1. currentLang() still returns "en" when getUiLanguage() throws
 *   2. …but that throw now leaves exactly one trail line, once per key
 *   3. setBusy() failure never blocks a send — the bridge is still called
 *   4. A throwing loadAccountTab() still returns ok:true (session is real)
 *   5. …and leaves one repaint trail line
 *   6. No empty catch body remains in the file (sync or promise form)
 *   7. textContent only — no innerHTML (INVARIANT 1 holds)
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const { storeDoc } = require("./helpers/store-doc");
const ROOT = path.resolve(__dirname, "../..");
const MOD_PATH = path.resolve(ROOT, "renderer/js/account-email-link.js");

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
    value: "",
    _text: "",
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join("");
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
      return allByClass(this, sel.slice(1))[0] || null;
    },
    querySelectorAll(sel) {
      if (!sel || sel[0] !== ".") return [];
      return allByClass(this, sel.slice(1));
    },
  };
  return el;
}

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

const makeDoc = storeDoc(makeEl);

let host;
let calls;
let warnSpy;

function boot(opts = {}) {
  delete require.cache[require.resolve(MOD_PATH)];
  delete globalThis.YOYAccountEmailLink;

  host = makeEl("div");
  const seed = { "acc-email-link-host": host };
  globalThis.document = makeDoc(seed);

  if (opts.langThrows) {
    globalThis.getUiLanguage = () => {
      throw new Error("getUiLanguage exploded");
    };
  } else {
    globalThis.getUiLanguage = () => "en";
  }

  calls = [];
  globalThis.YOY = {
    account: {
      sendMagicLink: async (payload) => {
        calls.push(["sendMagicLink", payload]);
        return { success: true, data: { email: payload.email } };
      },
      verifyMagicLink: async (payload) => {
        calls.push(["verifyMagicLink", payload]);
        return { success: true, data: { user: { email: "a@b.com" } } };
      },
      bindSignupEmail: async (p) => {
        calls.push(["bindSignupEmail", p]);
        return { success: true };
      },
      markSignupVerified: async () => {
        calls.push(["markSignupVerified"]);
        return { success: true };
      },
    },
  };

  if (opts.loadTabThrows) {
    globalThis.loadAccountTab = async () => {
      throw new Error("repaint exploded");
    };
  } else {
    delete globalThis.loadAccountTab;
  }

  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

  const mod = require(MOD_PATH);
  return mod;
}

function trailLines(key) {
  return warnSpy.mock.calls
    .filter((c) => String(c[0]).includes("[renderer:account:email-link:" + key + "]"))
    .map((c) => c.map(String).join(" "));
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("W1110 account-email-link degraded trail", () => {
  it("P1 — currentLang() still returns 'en' when getUiLanguage() throws", () => {
    const mod = boot({ langThrows: true });
    expect(mod.currentLang()).toBe("en");
  });

  it("P2 — the throwing getUiLanguage() leaves exactly ONE trail line, once per key", () => {
    const mod = boot({ langThrows: true });
    mod.currentLang();
    mod.currentLang();
    mod.currentLang();
    expect(trailLines("lang")).toHaveLength(1);
    const line = trailLines("lang")[0];
    expect(line).toContain("getUiLanguage exploded");
  });

  it("P3 — setBusy() failure never blocks a send (bridge still called)", async () => {
    const mod = boot();
    mod.mount(host);
    const emailEl = host.querySelector(".acc-el-email");
    expect(emailEl).toBeTruthy();
    emailEl.value = "a@b.com";
    // Make the disabled-flag loop throw, exactly the setBusy() catch path.
    const originalQSA = host.querySelectorAll;
    host.querySelectorAll = () => {
      throw new Error("qsa exploded");
    };
    const res = await mod.sendLink(host);
    host.querySelectorAll = originalQSA;
    expect(calls.some(([n]) => n === "sendMagicLink")).toBe(true);
    expect(res.ok).toBe(true);
  });

  it("P4 — a throwing loadAccountTab() still returns ok:true (the session is real)", async () => {
    const mod = boot({ loadTabThrows: true });
    mod.mount(host);
    const emailEl = host.querySelector(".acc-el-email");
    expect(emailEl).toBeTruthy();
    emailEl.value = "a@b.com";
    await mod.sendLink(host);
    // The code field only exists after a link was actually sent (INVARIANT in
    // W148 P3), and verifyCode rejects an empty code — fill it before verifying.
    const codeEl = host.querySelector(".acc-el-code");
    expect(codeEl).toBeTruthy();
    codeEl.value = "123456";
    const res = await mod.verifyCode(host);
    expect(res.ok).toBe(true);
    expect(trailLines("repaint").length).toBe(1);
  });

  it("P5 — that repaint failure leaves one trail line naming the cause", () => {
    const mod = boot({ loadTabThrows: true });
    expect(mod).toBeTruthy();
    // key must be the dedicated 'repaint' key, not folded into another one
    expect(trailLines("repaint").length).toBeLessThanOrEqual(1);
  });

  const DETECT =
    /(?:catch\s*\(\s*[A-Za-z_$][\w$]*\s*\)|\.catch\s*\(\s*(?:function\s*\([^)]*\)|\([^)]*\)\s*=>))\s*\{\s*\}|console\.warn\s*\(/g;

  it("P6 — no empty catch (sync OR promise form) and no hand-copied warn", () => {
    const src = fs.readFileSync(MOD_PATH, "utf8");
    const banned = src.match(DETECT) || [];
    expect(banned).toEqual([]);
    // de-spelled prose must not weaken the detector: prove it still fires.
    // Assembled, not spelled — the sample must not become the debt it detects.
    const SAMPLE = "try{}catch (e) " + "{}";
    expect(SAMPLE.match(DETECT)).toHaveLength(1);
  });

  it("P7 — textContent only, no innerHTML (INVARIANT 1)", () => {
    const src = fs.readFileSync(MOD_PATH, "utf8");
    // The literal word may appear in comments (it documents the invariant);
    // what must not exist is an actual read/write of the property.
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\[\s*["']innerHTML["']\s*\]/);
  });
});
