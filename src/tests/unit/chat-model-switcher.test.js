// chat-model-switcher.test.js — A5 chat:model-switch-mid-thread (Charles 2026-11-22).
//
// LEDGER FAIL (line 1091, 22:08+1100): first-time users cannot switch model
// mid-thread — the chat header #model-name (index.html:119) is a display-only
// span with no click handler anywhere in renderer/js; the ONLY switchers live
// outside the chat surface (Settings > API-Keys model-select, api-keys-models.js:391)
// and the MLX picker (hardware settings, index.html:5884).
//
// FIX CONTRACT: chat-model-switcher.js (NEW file only — addMessage zone is
// byte-pinned r102, index-tail lineage r23; header script-tag add follows the
// PR #4367 w83 precedent) must make the header model label a real control:
//
//   1. EXISTENCE   — module exists and exports its API (fails now: file absent).
//   2. BEHAVIOUR   — attachModelSwitcher() on a minimal DOM stub gives the
//                    span button semantics (role/tabindex), wires click AND
//                    keyboard (Enter/Space) to openModelPicker(); openModelPicker()
//                    routes to showTab("api") and focuses #model-select.
//   3. WIRING      — index.html must load js/chat-model-switcher.js (one script
//                    tag, after js/api-keys-models.js so the dropdown exists).

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const _req = createRequire(import.meta.url);
const MODULE_PATH = path.resolve(__dirname, "../../renderer/js/chat-model-switcher.js");
const INDEX_PATH = path.resolve(__dirname, "../../renderer/index.html");

// ── minimal DOM stub (message-time.test.js / w83 idiom, no jsdom in repo) ──
function _el(tag) {
  return {
    tagName: tag,
    className: "",
    textContent: "",
    title: "",
    style: { cssText: "" },
    dataset: {},
    children: [],
    _cls: new Set(),
    _handlers: {},
    _attrs: {},
    setAttribute(k, v) {
      this._attrs[k] = String(v);
    },
    getAttribute(k) {
      return k in this._attrs ? this._attrs[k] : null;
    },
    focus() {
      this._focused = true;
    },
    scrollIntoView() {
      this._scrolled = true;
    },
    get classList() {
      const s = this._cls;
      return {
        add: (c) => s.add(c),
        remove: (c) => s.delete(c),
        contains: (c) => s.has(c),
      };
    },
    addEventListener(type, fn) {
      this._handlers[type] = fn;
    },
    dispatch(type, evt) {
      return this._handlers[type] ? this._handlers[type](evt) : undefined;
    },
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    remove() {
      /* stub */
    },
  };
}

describe("A5 chat:model-switch-mid-thread — module exists", () => {
  it("chat-model-switcher.js exists and exports its API", () => {
    expect(fs.existsSync(MODULE_PATH), `missing: ${MODULE_PATH}`).toBe(true);
    const mod = _req(MODULE_PATH);
    expect(typeof mod.attachModelSwitcher).toBe("function");
    expect(typeof mod.openModelPicker).toBe("function");
    expect(typeof mod.isSwitchable).toBe("function");
  });
});

describe("A5 — behaviour contract", () => {
  function freshEnv() {
    const mod = _req(MODULE_PATH);
    const span = _el("span");
    span.id = "model-name";
    const select = _el("select");
    select.id = "model-select";
    const document = {
      getElementById(id) {
        if (id === "model-name") return span;
        if (id === "model-select") return select;
        return null;
      },
    };
    const calls = [];
    const sandbox = {
      document,
      showTab: (t) => calls.push(["showTab", t]),
    };
    sandbox._picked = () => calls.length;
    return { mod, span, select, calls, sandbox };
  }

  it("attachModelSwitcher gives the header span button semantics + handlers", () => {
    const { mod, span, sandbox } = freshEnv();
    const ok = mod.attachModelSwitcher(span, sandbox);
    expect(ok).toBe(true);
    expect(span.getAttribute("role")).toBe("button");
    expect(span.getAttribute("tabindex")).toBe("0");
    // click and keyboard both route to openModelPicker
    span.dispatch("click", {});
    span.dispatch("keydown", { key: "Enter" });
    span.dispatch("keydown", { key: " " });
    expect(sandbox._picked()).toBe(3);
  });

  it("openModelPicker routes to showTab('api') and focuses #model-select", () => {
    const { mod, select, calls, sandbox } = freshEnv();
    mod.openModelPicker(sandbox);
    expect(calls).toContainEqual(["showTab", "api"]);
    expect(select._focused).toBe(true);
    expect(select._scrolled).toBe(true);
  });

  it("isSwitchable is false when the dropdown is missing (no crash)", () => {
    const { mod } = freshEnv();
    const doc2 = { getElementById: () => null };
    expect(mod.isSwitchable({ document: doc2 })).toBe(false);
  });

  // ── DEFECT FIX 2026-11-23: dead click when #model-select is absent ──
  // Shipped index.html has NO #model-select (only #new-key-model on the
  // add-key form), so the old contract returned false BEFORE showTab("api")
  // and the chat header click did absolutely nothing. Navigation must never
  // depend on a hardcoded dropdown id existing.
  it("routes to showTab('api') even when #model-select is absent", () => {
    const { mod } = freshEnv();
    const calls = [];
    const doc2 = { getElementById: () => null };
    const ok = mod.openModelPicker({
      document: doc2,
      showTab: (t) => calls.push(["showTab", t]),
    });
    expect(calls).toContainEqual(["showTab", "api"]);
    expect(ok).toBe(true);
  });

  it("falls back to #new-key-model (the id that actually ships)", () => {
    const { mod } = freshEnv();
    const calls = [];
    const fallback = { _focused: false, focus() { this._focused = true; } };
    const doc2 = { getElementById: (id) => (id === "new-key-model" ? fallback : null) };
    expect(mod.isSwitchable({ document: doc2 })).toBe(true);
    const ok = mod.openModelPicker({
      document: doc2,
      showTab: (t) => calls.push(["showTab", t]),
    });
    expect(ok).toBe(true);
    expect(calls).toContainEqual(["showTab", "api"]);
    expect(fallback._focused).toBe(true);
  });
});

describe("A5 — index.html wiring", () => {
  it("loads js/chat-model-switcher.js after js/api-keys-models.js", () => {
    const html = fs.readFileSync(INDEX_PATH, "utf8");
    const atSwitcher = html.indexOf('src="js/chat-model-switcher.js"');
    const atModels = html.indexOf('src="js/api-keys-models.js"');
    expect(atSwitcher, "chat-model-switcher.js script tag missing").toBeGreaterThan(-1);
    expect(atModels).toBeGreaterThan(-1);
    expect(atSwitcher).toBeGreaterThan(atModels);
  });
});
