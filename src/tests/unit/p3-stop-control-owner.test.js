// [guard-drift re-anchor 2026-12-21] CTX-V3 BUG-E — src/renderer/js/index-tail.js touched (send-path contextProfile now reads the Settings source of truth: window._getContextProfileEntry() / localStorage "yoy-context-profile", instead of the removed #context-profile-btn dataset). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [re-anchor 2026-12-20 — David, autoloop dead-code removal] src/renderer/js/index-tail.js touched (Z1 autoloop rich-card family deleted — 0 autoloop refs left in the file; no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// Row: renderer:stop-control-single-owner (2026-11-25, build 4180e08bb)
//
// The Stop control used to have SIX writers across six files, each getting the
// transition slightly different — that is why four patches in two days (#4647,
// #4668, #4669, plus a boot hack in boot-selfcheck.js) each healed one path and
// the class stayed open. This test is the owner's contract:
//
//   1. It EXECUTES src/renderer/js/stop-control.js against a fake element and
//      asserts the exact display/text each phase produces.
//   2. It proves by source extraction that no other renderer file writes
//      #stop-btn's style/text any more — the owner is genuinely single.
//   3. It pins the two structural consequences: index.html ships the control
//      hidden (so a missed hide can only ever cost a MISSING button, never a
//      dead red one) and loads the owner before the scripts that call it.
//
// No model in the loop. No browser. Real source that ships.
import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const RENDERER = path.join(ROOT, "src/renderer");
const OWNER_PATH = path.join(RENDERER, "js/stop-control.js");
const HTML_PATH = path.join(RENDERER, "index.html");

// Load the owner exactly as the renderer does (classic script, global API) without
// polluting this module's own scope with its internals.
function loadOwner() {
  const src = fs.readFileSync(OWNER_PATH, "utf8");
  const factory = new Function(
    `${src}\nreturn (typeof window !== "undefined" && window.StopControl) || globalThis.StopControl;`,
  );
  const api = factory();
  if (!api || typeof api.applyStopState !== "function") {
    throw new Error("stop-control.js did not publish applyStopState");
  }
  return api;
}

// A stand-in for the DOM node: only the two properties the owner is allowed to touch.
function fakeStopEl() {
  return { style: {}, textContent: "" };
}

function walkJs(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "vendor") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

const lineOf = (src, index) => src.slice(0, index).split("\n").length;

describe("stop-control.js — single owner of #stop-btn", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const { applyStopState, getStopState } = loadOwner();

  it("idle → off screen, no label", () => {
    const el = fakeStopEl();
    expect(applyStopState(el, { phase: "idle" })).toBe("idle");
    expect(el.style.display).toBe("none");
    expect(el.textContent).toBe("");
    expect(getStopState(el)).toBe("idle");
  });

  it('running → visible with the "⏹ Stop" label', () => {
    const el = fakeStopEl();
    expect(applyStopState(el, { phase: "running" })).toBe("running");
    expect(el.style.display).toBe("flex");
    expect(el.textContent).toBe("\u23f9 Stop");
  });

  it("stopped → hidden and the label is cleared", () => {
    const el = fakeStopEl();
    applyStopState(el, { phase: "running" });
    expect(applyStopState(el, { phase: "stopped" })).toBe("stopped");
    expect(el.style.display).toBe("none");
    expect(el.textContent).toBe("");
  });

  it("a terminal release (rescue / auto-abort) never re-arms later", () => {
    vi.useFakeTimers();
    const el = fakeStopEl();
    applyStopState(el, { phase: "running" });
    applyStopState(el, { phase: "stopped" });
    vi.advanceTimersByTime(60000);
    // The old behaviour re-armed "⏹ Stop" — a dead red button on a finished turn.
    expect(el.style.display).toBe("none");
    expect(el.textContent).toBe("");
    expect(getStopState(el)).toBe("stopped");
  });

  it("stopping → acknowledges, then retires itself to idle", () => {
    vi.useFakeTimers();
    const el = fakeStopEl();
    applyStopState(el, { phase: "running" });

    applyStopState(el, { phase: "stopping" });
    expect(el.style.display).toBe("flex");
    expect(el.textContent).toBe("\u2713 Stopped");

    vi.advanceTimersByTime(1500);
    // The old code re-armed "⏹ Stop" here — a dead red button on a finished turn.
    expect(el.style.display).toBe("none");
    expect(el.textContent).toBe("");
    expect(getStopState(el)).toBe("idle");
  });

  it("a turn that starts inside the acknowledgement window stays running", () => {
    vi.useFakeTimers();
    const el = fakeStopEl();

    applyStopState(el, { phase: "stopping" });
    applyStopState(el, { phase: "running" }); // next turn began < 1500ms later
    vi.advanceTimersByTime(5000);

    expect(el.style.display).toBe("flex");
    expect(el.textContent).toBe("\u23f9 Stop");
    expect(getStopState(el)).toBe("running");
  });

  it("refuses an unknown phase instead of guessing a visual state", () => {
    const el = fakeStopEl();
    applyStopState(el, { phase: "running" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(applyStopState(el, { phase: "exploded" })).toBeNull();
    // untouched by the refusal
    expect(el.style.display).toBe("flex");
    warn.mockRestore();
  });

  it("tolerates a missing element (never throws into the caller)", () => {
    expect(applyStopState(null, { phase: "running" })).toBeNull();
    expect(applyStopState(undefined, { phase: "idle" })).toBeNull();
  });
});

describe("stop-control ownership — no second writer is left in the renderer", () => {
  it("no renderer file other than stop-control.js writes #stop-btn style/text", () => {
    const violations = [];

    for (const file of walkJs(RENDERER)) {
      const rel = path.relative(ROOT, file);
      if (path.resolve(file) === path.resolve(OWNER_PATH)) continue;
      const src = fs.readFileSync(file, "utf8");

      // (a) handle-then-write:  const x = document.getElementById("stop-btn"); ... x.style/.textContent
      const handleRe =
        /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:document\.getElementById|document\.querySelector)\(\s*["'](?:#)?stop-btn["']\s*\)/g;
      let m;
      while ((m = handleRe.exec(src)) !== null) {
        const name = m[1].replace(/\$/g, "\\$");
        const region = src.slice(m.index, m.index + 400);
        if (new RegExp(`${name}\\s*\\.\\s*(?:style\\s*\\.\\s*display|textContent)\\s*=`, "m").test(region)) {
          violations.push(`${rel}:${lineOf(src, m.index)} writes ${m[1]}.style/.textContent`);
        }
      }

      // (b) inline write:  document.getElementById("stop-btn").style.display = ...
      const inlineRe =
        /(?:document\.getElementById|document\.querySelector)\(\s*["'](?:#)?stop-btn["']\s*\)\s*\.\s*(?:style\s*\.\s*display|textContent)\s*=/g;
      while ((m = inlineRe.exec(src)) !== null) {
        violations.push(`${rel}:${lineOf(src, m.index)} writes inline style/textContent`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("the four former writers now name a phase instead", () => {
    const sites = {
      "src/renderer/js/ui-utilities.js": '"running"',
      "src/renderer/js/index-inline-stream-done.js": '"stopped"',
      "src/renderer/js/index-tail.js": '"stopped"',
    };
    for (const [rel, phase] of Object.entries(sites)) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(src, `${rel} must call the owner`).toContain("applyStopState(");
      expect(src, `${rel} must name phase ${phase}`).toContain(`{ phase: ${phase} }`);
    }
    // abort path acknowledges with the stopping phase
    const tail = fs.readFileSync(path.join(ROOT, "src/renderer/js/index-tail.js"), "utf8");
    expect(tail).toContain('{ phase: "stopping" }');
  });

  it("the boot hack in boot-selfcheck.js is gone (no stop-btn left there)", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/boot-selfcheck.js"), "utf8");
    expect(src).not.toContain("stop-btn");
    expect(src).not.toContain("hideIdleStopButton");
  });
});

describe("index.html — fail-safe default + load order", () => {
  const html = fs.readFileSync(HTML_PATH, "utf8");

  function stopButtonMarkup() {
    const at = html.indexOf('id="stop-btn"');
    if (at === -1) throw new Error("index.html no longer ships #stop-btn");
    const end = html.indexOf("</button>", at);
    return html.slice(at, end);
  }

  it("ships the Stop control hidden (a missed hide can only cost a MISSING button)", () => {
    const markup = stopButtonMarkup();
    expect(markup).toContain("display: none;");
    expect(markup).not.toContain("display: flex;");
  });

  it("loads stop-control.js before the scripts that call it", () => {
    const ownerAt = html.indexOf('src="js/stop-control.js"');
    expect(ownerAt, "index.html must load the owner").toBeGreaterThan(-1);
    for (const dependent of [
      'src="js/index-inline-1.js"',
      'src="js/index-inline-stream-done.js"',
      'src="js/index-tail.js"',
    ]) {
      expect(html.indexOf(dependent), `${dependent} must load after the owner`).toBeGreaterThan(ownerAt);
    }
  });
});

describe("terminal remove sites release the Stop control (rescue + auto-abort)", () => {
  // Both files below delete #typing-indicator as the LAST act of a turn but never
  // emit stream-done, so nothing else will ever hide the Stop button. Source
  // extraction proves the owner call travels with every removal.
  const TERMINAL_FILES = ["src/renderer/js/index-inline-stream-done.js", "src/renderer/js/index-tail.js"];

  it("every typing-indicator removal in these files carries an owner call", () => {
    const offenders = [];
    for (const rel of TERMINAL_FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      const re = /getElementById\(\s*"typing-indicator"\s*\)\s*\?\.\s*remove\(\)/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        const before = src.slice(Math.max(0, m.index - 900), m.index);
        const after = src.slice(m.index, m.index + 500);
        if (!before.includes("applyStopState(") && !after.includes("applyStopState(")) {
          offenders.push(`${rel}:${lineOf(src, m.index)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the rescue cold path names the terminal phase explicitly", () => {
    const src = fs.readFileSync(path.join(ROOT, TERMINAL_FILES[0]), "utf8");
    const at = src.indexOf("function _sdRescueNoBubble");
    expect(at, "rescue function must still exist").toBeGreaterThan(-1);
    const body = src.slice(at, at + 2500);
    expect(body).toContain('getElementById("typing-indicator")?.remove()');
    expect(body).toContain('{ phase: "stopped" }');
  });
});
