/**
 * AME W1110 (2026-11-10 04:27): referral-milestone-celebration silent-catch pins.
 *
 * The Class-F census (scripts/audit-silent-catch.cjs) flagged this renderer
 * module at 3 EMPTY catches (947 EMPTY global baseline). All three sit on
 * DISPLAY-ONLY failure paths where a swallowed error meant an invisible cause:
 *
 *   :300 renderCelebration() catch (e2) — the fail-soft fallback paint itself
 *        failed, so the host stayed blank with zero diagnostics.
 *   :312 getBridge() — the bridge probe threw and callers only ever saw null.
 *   :347 boot() — a boot failure silently killed the whole celebration panel.
 *
 * Fix shape (same convention as the W1110 bridge-status lane): console.warn
 * with a [renderer:referral-milestone-celebration:NNN] tag straight into each
 * catch body — zero new catch clauses, zero control-flow change.
 *
 * Guards:
 *   S1–S3 source: each tag exists exactly once, inside a catch, followed by a
 *        message (anti-regression against re-silencing).
 *   S4 source: catch clause count stays 5 (no new catch clauses smuggled in).
 *   S5 source: no EMPTY catch body markers remain (ignore / fail soft / empty).
 *   R1 runtime: when BOTH the render and its fallback paint throw, :300 warns
 *        and renderCelebration still returns null (never throws to caller).
 *   R2 runtime: when the bridge probe throws, refresh() resolves null, :312
 *        warns, and the unavailable copy is painted instead.
 *   R3 runtime: when document access throws during boot, :347 warns and boot
 *        does not throw outwards.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const MOD = "src/renderer/js/referral-milestone-celebration.js";

const source = () => fs.readFileSync(path.join(REPO, MOD), "utf8");

// ── Minimal fake DOM (only what this module touches) ───────────────────────
function makeEl(tag) {
  const el = {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    attrs: {},
    children: [],
    nodeType: 1,
    setAttribute(k, v) {
      el.attrs[k] = String(v);
    },
    appendChild(c) {
      el.children.push(c);
      return c;
    },
    removeChild(c) {
      const i = el.children.indexOf(c);
      if (i >= 0) el.children.splice(i, 1);
      return c;
    },
    get firstChild() {
      return el.children[0] || null;
    },
  };
  return el;
}

function makeFakeDoc({ throwOnCreate = [] } = {}) {
  const host = makeEl("div");
  const byId = new Map();
  byId.set("acc-referral-celebration-host", host);
  return {
    _host: host,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => {
      if (throwOnCreate.includes(tag)) throw new Error(`boom-create:${tag}`);
      return makeEl(tag);
    },
  };
}

// ── Static guards ──────────────────────────────────────────────────────────
describe("W1110 referral-milestone-celebration silent-catch (static)", () => {
  const TAGS = [":300]", ":312]", ":347]"];

  it.each(TAGS)("S1-S3 tag %s exists exactly once in a warn with a message", (tag) => {
    const src = source();
    const needle = `[renderer:referral-milestone-celebration${tag}`;
    expect(src.split(needle).length - 1).toBe(1);
    // The warn must carry a failure message, not be re-silenced to a bare tag.
    const line = src.split("\n").find((l) => l.includes(needle));
    expect(line).toMatch(/failed.*:\s*("|`)/);
  });

  it("S4 catch clause count is still 5 — no new catch clauses", () => {
    expect(source().match(/catch\s*\(/g)?.length ?? 0).toBe(5);
  });

  it("S5 no EMPTY catch bodies remain (census-clean)", () => {
    const src = source();
    // Truly empty body…
    expect(src.match(/catch\s*\([^)]*\)\s*\{\s*\}/g)?.length ?? 0).toBe(0);
    // …or the old marker comments this sweep removed.
    expect(src.includes("/* ignore */")).toBe(false);
    expect(src.includes("/* fail soft */")).toBe(false);
  });
});

// ── Runtime pins ───────────────────────────────────────────────────────────
describe("W1110 referral-milestone-celebration silent-catch (runtime)", () => {
  let warn;
  let api;

  const load = () => {
    // getBridge probes the global `window`, so expose one whose bridge getter
    // throws — that is the exact :312 failure mode.
    if (typeof globalThis.window === "undefined") {
      globalThis.window = {
        get YOY() {
          throw new Error("boom-bridge");
        },
      };
    }
    const modPath = path.join(REPO, MOD);
    delete require.cache[require.resolve(modPath)];
    api = require(modPath);
    return api;
  };

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    load();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    const modPath = path.join(REPO, MOD);
    delete require.cache[require.resolve(modPath)];
    delete globalThis.document;
  });

  const warned = (tag) => warn.mock.calls.some((args) => String(args[0]).includes(tag));

  it("R1 double render failure → :300 warns, caller still gets null", () => {
    // "h4" kills the primary paint, "p" kills the fallback paint.
    const doc = makeFakeDoc({ throwOnCreate: ["h4", "p"] });
    expect(api.renderCelebration(doc, null)).toBeNull();
    expect(warned(":300]")).toBe(true);
    // The host was cleared during the attempted fallback — no half-paint.
    expect(doc._host.children.length).toBe(0);
  });

  it("R2 bridge probe throws → refresh paints unavailable, :312 warns", async () => {
    const doc = makeFakeDoc();
    const out = await api.refresh(doc);
    expect(out).toBeNull();
    expect(warned(":312]")).toBe(true);
    // Fail-soft still painted the unavailable copy — panel never lies blank.
    // (The note lives inside the PANEL section, one level below the host.)
    const section = doc._host.children.find((c) => c.id === api.PANEL_ID);
    expect(section).toBeTruthy();
    const notes = section.children.filter((c) => c.className === "ref-celebration-note tone-warning");
    expect(notes.length).toBeGreaterThanOrEqual(1);
    expect(notes[0].textContent).toBe(api.COPY.unavailable);
  });

  it("R3 boot document access throws → :347 warns, nothing escapes", () => {
    globalThis.document = {
      get readyState() {
        throw new Error("boom-boot");
      },
    };
    expect(() => api.boot()).not.toThrow();
    expect(warned(":347]")).toBe(true);
  });
});
