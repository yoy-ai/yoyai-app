// [guard-drift re-anchor 2026-12-22 — PR #5417] src/ipc/email-handlers.js touched (invalidateSafe() call added after calendar-set-ics-url — one added line; no assertion target in this file moved; suite re-run green).
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/ipc/email-handlers.js + src/preload.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [re-anchor 2026-12-20 — Hugo, email digest persist] src/ipc/email-handlers.js touched (persistDigest hand-off line only — no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// guard-drift re-anchor 2026-12-19 (digest calendar hand-off): src/ipc/email-handlers.js touched (calendarIntelligence ctx key only — one added hand-off line, no assertion target changed); guard re-run locally and still green — assertions unchanged.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/ipc/email-handlers.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * Settings bridge parity — renderer window.YOY calls must exist on the REAL bridge
 *
 * WHY (AME C582, SET-11 settings audit): ipc-channel-parity.test.js compares
 * `window.YOY.invoke("channel")` literals against ipcMain registrations. It cannot
 * see the OTHER half of the surface: the named bridge methods the settings tabs call
 * (`window.YOY.emailMemory.vipAdd(...)`, `window.YOY.registry.getAuthUrl(...)`).
 * Those fail differently and worse — calling a method that does not exist throws
 * `Cannot read properties of undefined` INSIDE an async handler whose catch shows a
 * toast or just console.warn, so the control looks wired, is clickable, and silently
 * does nothing.
 *
 * TWO REAL DEFECTS THIS WOULD HAVE CAUGHT (both shipped, both verified in the
 * deployed tree C:\Users\mr173\YOY\window\src before the fix):
 *   1. connect-tail.js markAccountVip() called `window.YOY.email.vipAdd(domain)`.
 *      The preload bridge has NO `email` namespace — the live method is
 *      `emailMemory.vipAdd` (→ channel email:vip-add). Every click on the ✦
 *      "mark sender domain VIP" button threw and toasted "VIP add failed".
 *   2. api-keys.js `updateProviderCardLinksForRegion()` awaited
 *      `window.YOY.registry.getAuthUrl(pid)`; the preload `registry` namespace only
 *      ever exposed getAllVisible/getModelsByProvider, and the DOM it patched
 *      (a[data-provider-key]) is never rendered. Function had no caller: removed.
 *
 * HOW THE BRIDGE IS OBTAINED: preload.js calls contextBridge.exposeInMainWorld at
 * module scope, so the test runs the real file in a jsdom window with a stub
 * `electron` module (recording ipcRenderer) and reads the object back off
 * window.YOY. No Electron, no CDP, no mocks of our own bridge code.
 *
 * FALSE POSITIVES HANDLED: feature-detection calls
 * (`window.YOY.renderMarkdown ? window.YOY.renderMarkdown(x) : fallback`) are
 * legitimate — the code explicitly asks whether the method exists. Any candidate
 * whose path is tested with ?/===/!==/&&/|| nearby is skipped, as is `window.YOY?.x`.
 *
 * FLOORS: if the preload or renderer layout moves, the scan would return ~0 methods
 * and a bare "no mismatches" assertion would pass vacuously. The floor test fails
 * loudly instead (same anti-vacuity rule as ipc-channel-parity.test.js).
 */

const fs = require("fs");
const path = require("path");
const Module = require("module");

const ROOT = path.resolve(__dirname, "../../..");
const SRC = path.join(ROOT, "src");
const RENDERER = path.join(SRC, "renderer");

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

/** Build the real preload bridge: jsdom window + stub electron, then read window.YOY. */
function buildBridge() {
  const { JSDOM } = require(require.resolve("jsdom", { paths: [ROOT] }));
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const win = dom.window;

  const ipc = {
    invoke: () => Promise.resolve(null),
    send: () => {},
    sendSync: () => null,
    on: () => {},
    once: () => {},
    postMessage: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
    off: () => {},
    getPathForFile: () => null,
  };
  const electronStub = {
    contextBridge: {
      exposeInMainWorld: (key, value) => {
        win[key] = value;
      },
      exposeInIsolatedWorld: () => {},
    },
    ipcRenderer: ipc,
    webUtils: { getPathForFile: () => null },
    shell: { openExternal: () => Promise.resolve() },
    app: { getVersion: () => "0.0.0-test", isPackaged: false },
  };

  const errors = [];
  const origLoad = Module._load;
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return electronStub;
    return origLoad.call(this, request, parent, isMain);
  };
  globalThis.window = win;
  globalThis.document = win.document;
  try {
    // preload.js is the whole bridge; the memory/account namespaces live in a
    // sibling part file (AME Cycle 18 split) and are merged in from there.
    // [U-B1 re-anchor 2026-11-10] deliberate bridge guard refresh after account close exposure.
    for (const rel of ["src/preload.js", "src/preload-parts/memory-account.js"]) {
      const abs = path.join(ROOT, rel);
      if (!fs.existsSync(abs)) {
        errors.push(`${rel}: missing`);
        continue;
      }
      try {
        require(abs);
      } catch (e) {
        errors.push(`${rel}: ${e.message}`);
      }
    }
  } finally {
    Module._load = origLoad;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }

  const flatten = (obj, prefix = "", depth = 0, out = []) => {
    for (const [k, v] of Object.entries(obj || {})) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (typeof v === "function") out.push(p);
      else if (v && typeof v === "object" && depth < 4) flatten(v, p, depth + 1, out);
    }
    return out;
  };

  const yoy = flatten(win.YOY);
  return { yoy, yoySet: new Set(yoy), namespaces: Object.keys(win.YOY || {}), errors };
}

const CALL_RE =
  /window\.(?:YOY|yoy)\s*\.\s*([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(|window\.(?:YOY|yoy)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;

/** Every window.YOY[.ns].fn( call site in the renderer, minus feature-detected ones. */
function callSites() {
  const sites = [];
  const skipped = [];
  for (const file of walk(RENDERER)) {
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const rel = path.relative(ROOT, file);
    let m;
    while ((m = CALL_RE.exec(src)) !== null) {
      const bridgePath = m[1] ? `${m[1]}.${m[2]}` : m[3];
      const line = src.slice(0, m.index).split("\n").length;
      // Feature-detection window: `X ? X() : fallback`, `typeof X`, `X === ...`
      const around = src.slice(Math.max(0, m.index - 240), Math.min(src.length, m.index + 240));
      const esc = bridgePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // eslint-disable-next-line no-useless-escape
      const detectedRe = new RegExp(`(?:typeof\\s+)?window\\.(?:YOY|yoy)\\.${esc}\\s*(?:\\?|===|!==|&&|\\|\\|)`);
      if (detectedRe.test(around)) {
        skipped.push(`${bridgePath} @ ${rel}:${line}`);
        continue;
      }
      sites.push({ bridgePath, loc: `${rel}:${line}` });
    }
    CALL_RE.lastIndex = 0;
  }
  return { sites, skipped };
}

/**
 * DECLARED dangling calls — renderer code that still calls a bridge method the
 * AutoLoop deletion (#4324) removed. This is not a silent exemption:
 *   - each key must still appear in the scan (a stale entry fails the suite), and
 *   - each key must still be MISSING from the bridge (an entry that heals fails too),
 * so the list cannot rot into a blanket allowlist.
 *
 * Why the call sites are not simply deleted here: both live in renderer parts that
 * r96/r146 pin byte-exactly (u243 reverse-replay). Removing them is a declared
 * lineage re-base, not a drive-by edit — until then the calls cannot run at all
 * (the card they belong to is only created by an autoloop-progress event, and the
 * relay no longer emits one). Owner: relay/autoloop renderer cleanup.
 */
const KNOWN_DANGLING = {
  // [re-anchor 2026-12-20] autoloopAbort + onAutoLoopProgress call sites were deleted
  // with the dead autoloop rich-card family — both entries removed (no rotten exemption).
};

describe("Settings bridge parity — window.YOY calls vs the real preload bridge", () => {
  const bridge = buildBridge();
  const { sites, skipped } = callSites();

  it("bridge was actually built from source (no vacuous green)", () => {
    expect(bridge.errors, `preload build errors:\n${bridge.errors.join("\n")}`).toEqual([]);
    expect(bridge.yoy.length).toBeGreaterThanOrEqual(450);
    expect(bridge.namespaces.length).toBeGreaterThanOrEqual(100);
  });

  it("scan floors hold", () => {
    expect(walk(RENDERER).length).toBeGreaterThanOrEqual(40);
    expect(sites.length).toBeGreaterThanOrEqual(150);
    expect(skipped.length, "feature-detected calls are expected but not the whole scan").toBeLessThan(sites.length);
  });

  it("every renderer window.YOY method call exists on the bridge", () => {
    const missing = [];
    const seen = new Set();
    for (const s of sites) {
      if (seen.has(s.bridgePath)) continue;
      seen.add(s.bridgePath);
      if (!bridge.yoySet.has(s.bridgePath) && !(s.bridgePath in KNOWN_DANGLING)) {
        missing.push(`${s.bridgePath}  called at ${s.loc}`);
      }
    }
    expect(
      missing,
      [
        "Renderer calls a bridge method the preload does not expose.",
        "This throws inside an async handler and is swallowed — the control reads as wired",
        "but does nothing. Add the method to src/preload.js (or call the real one):",
        ...missing,
      ].join("\n"),
    ).toEqual([]);
  });

  it("declared dangling calls are still real and still dangling (no rotten exemption)", () => {
    const paths = new Set(sites.map((x) => x.bridgePath));
    for (const [k, why] of Object.entries(KNOWN_DANGLING)) {
      expect(paths.has(k), `${k} no longer occurs — delete the KNOWN_DANGLING entry (${why})`).toBe(true);
      expect(bridge.yoySet.has(k), `${k} exists on the bridge again — delete the KNOWN_DANGLING entry`).toBe(false);
    }
  });

  it("SET-11 D1 lock: markAccountVip uses emailMemory.vipAdd (no `email` namespace)", () => {
    // Regression pin for the ✦ mark-VIP button in Connect → email accounts.
    expect(bridge.yoySet.has("emailMemory.vipAdd")).toBe(true);
    expect(bridge.yoySet.has("emailMemory.vipRemove")).toBe(true);
    expect(bridge.yoySet.has("emailMemory.vipList")).toBe(true);
    const tail = fs.readFileSync(path.join(RENDERER, "js/connect-tail.js"), "utf8");
    expect(tail).toContain("window.YOY.emailMemory.vipAdd(");
    // Comments are stripped first: the AME C582 note above the fix quotes the old call.
    const codeOnly = tail
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    expect(codeOnly).not.toMatch(/window\.YOY\.email\s*\./);
    // The channel behind it must stay registered, or the fix above just moves the hang.
    const handlers = fs.readFileSync(path.join(SRC, "ipc/email-handlers.js"), "utf8");
    expect(handlers).toContain('ipcMain.handle("email:vip-add"');
  });

  it("SET-11 D1 lock: the tool-approval answer is sent before its overlay is dismissed", () => {
    // [A6 internal:tool-approval-denied-path 2026-12-10] Structural companion to the behavioural
    // guard in a6-tool-approval-denied-path.test.js. This file already reads connect-tail.js as
    // a lineage pin, so it is where the "answer first, dismiss second" order is pinned at source
    // level: the overlay carries the click handler, so removing it before the bridge call made
    // the answer fire-and-forget.
    const tail = fs.readFileSync(path.join(RENDERER, "js/connect-tail.js"), "utf8");
    const at = tail.indexOf("function respond(approved, remember) {");
    expect(at).toBeGreaterThan(-1);
    // Brace-match the whole function body (it contains nested try/catch and if/else blocks).
    let depth = 0;
    let end = -1;
    for (let i = tail.indexOf("{", at); i < tail.length; i++) {
      if (tail[i] === "{") depth++;
      else if (tail[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    expect(end).toBeGreaterThan(at);
    // Strip comments before measuring: the explanatory comment above the fix quotes the
    // old call order, and a naive indexOf would match the prose instead of the code.
    const body = tail
      .slice(at, end + 1)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((l) => l.replace(/\/\/.*$/, ""))
      .join("\n");
    const bridgeCall = body.indexOf("respondFn.call(");
    const dismiss = body.indexOf("el.remove()");
    expect(bridgeCall).toBeGreaterThan(-1);
    expect(dismiss).toBeGreaterThan(-1);
    expect(bridgeCall).toBeLessThan(dismiss);
    // A failing bridge must be reported, never thrown out of the click handler.
    expect(body).toMatch(/try\s*\{[^}]*respondFn\.call\(/);
  });

  it("SET-11 D2 lock: no renderer awaits registry.getAuthUrl off the bridge", () => {
    // The preload `registry` namespace exposes exactly these two methods; the dead
    // updateProviderCardLinksForRegion() awaited a third one that never existed.
    const preload = fs.readFileSync(path.join(SRC, "preload.js"), "utf8");
    expect(preload).toMatch(/registry:\s*\{[^}]*getAllVisible/);
    expect(preload).toMatch(/registry:\s*\{[^}]*getModelsByProvider/);
    for (const f of walk(RENDERER)) {
      const src = fs.readFileSync(f, "utf8");
      expect(
        src.includes("registry.getAuthUrl("),
        `${path.relative(ROOT, f)} calls registry.getAuthUrl — expose it on the preload registry namespace first`,
      ).toBe(false);
    }
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-19b] connect-tail.js gained the proactive email check
// schedule save (custom `times` list) — pin the new behaviour in the source this guard reads.
describe("connect-tail digest schedule save [2026-12-19]", () => {
  it("reads the custom times field and sends it with the digest settings", () => {
    const tail = fs.readFileSync(path.join(RENDERER, "js/connect-tail.js"), "utf8");
    expect(tail).toContain('document.getElementById("digest-times")');
    expect(tail).toContain("payload.times = rawTimes");
  });
});

// [guard-drift re-anchor 2026-12-20] src/ipc/email-handlers.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.
