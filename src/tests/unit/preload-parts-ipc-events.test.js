/**
 * Contract: preload.js ⇄ preload-parts/ipc-events.js split (AME C646, 2026-11-06)
 *
 * WHY: preload.js (873 lines) was on the AME queue. A contiguous pure-ipcRenderer
 * zone — 104 keys: on* event listeners (stream/system/relay/tool/update/automation/
 * beta/oauth/scheduled/voice families) + maintenance/invoke bridges (personality,
 * settings, memory V1 index, backups, AI engine, yoy-link admin, gateway, QA,
 * media, window controls, crash/beta reports, scheduler) — 281 lines — was moved
 * BYTE-VERBATIM into src/preload-parts/ipc-events.js. The zone is injected back via
 * a single spread `...ipcEventsBridge(ipcRenderer)` at the original seam,
 * preserving window.YOY key order. Same pattern as the AME Cycle 18
 * memory-account split.
 *
 * RE-PIN LEDGER (L257 long-fn split, 2026-11-20): ipcEventsBridge() was 285 lines
 * (debt queue L257). The SAME 281 zone lines now live verbatim inside 15
 * single-owner family builders (`const _xFamily = (ipcRenderer) => ({ … });`), and the
 * bridge body became an ordered 15-spread (285→19 lines). ZONE_SHA256 is
 * UNCHANGED — the zone bytes are byte-identical; only their wrapper changed
 * (per re-pin policy #3963/#4037: honest declaration, same value because same
 * bytes; key order additionally asserted in G4).
 *
 * RE-PIN LEDGER (autoupdate-audit, 2026-11-20): ZONE_SHA256 / KEY_COUNT / zone
 * line count CHANGED — 104→105 keys, 281→287 zone lines, sha a27d69f2…→dd3f0122…
 * Reason: the update-error bridge key was genuinely ADDED (not moved) so that a
 * failed auto-update check reaches the renderer banner instead of dying as a
 * main-process console.log. Unlike the L257 split (same bytes ⇒ same hash), this
 * re-pin reflects a real byte change and is declared here rather than dodged by
 * parking the key outside the zone. Key order still asserted by G4.
 *
 * RE-PIN AMENDMENT (folder-ingest-progress, 2026-11-25): onFolderIngestProgress was
 * intentionally added to the existing event bridge. This is a named lineage amendment,
 * not a guard relaxation: 104→105 keys and the zone digest is recomputed below.
 *
 * GUARDS:
 *   G1 lineage — the concatenated family-zone bytes hash the pinned sha256
 *      (pin commit 0f70e010b, preload sha 5d978bc0…).
 *   G2 behavior — requiring the part with a mock ipcRenderer yields exactly
 *      104 keys; sample methods route to the right channels (invoke + on).
 *   G3 structure — preload requires the part exactly once, spreads it at the
 *      seam; part never touches require("electron"); onSystemNotice stays
 *      reachable via the part (p3-87 G3 depends on it).
 *   G4 conservation — the ipc channel literals of the zone all live in the
 *      part file; preload retains none of the zone keys; STATIC key order
 *      (family-zone concatenation) equals RUNTIME key order (L257 criterion).
 *   G5 long-fn ceiling — ipcEventsBridge() body stays under 80 lines (the
 *      L257 done criterion, now enforced so the debt cannot regress).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "../../..");
const PRELOAD = path.join(ROOT, "src/preload.js");
const PART = path.join(ROOT, "src/preload-parts/ipc-events.js");

/**
 * RE-PIN LEDGER (components-manager, 2026-11-29): the `components` invoker family
 * (list/install/verify/remove/missingMessage/installDir/onInstallProgress) was
 * genuinely ADDED to _cliToolsFamily so the renderer can reach the on-demand
 * Component Manager. 105→106 keys.
 *
 * WHAT MOVED: exactly one top-level zone key — `components` — inserted at the
 * head of _cliToolsFamily. Nothing was removed and no pre-existing key changed
 * position (verified mechanically: the 105 pre-pin keys are a byte-identical
 * prefix-ordered subsequence of the 106 current keys). The six invoke channels
 * and one progress listener live INSIDE that key, so they add zone lines without
 * adding top-level keys. Channel literals: components.list / .install / .verify /
 * .remove / .missingMessage / .installDir + the components.installProgress event.
 *
 * WHY THE DIGEST MOVED TOO (not just the count): staging this part runs the repo
 * formatter (biome via lint-staged, indentWidth 2), which re-indented the whole
 * file from the legacy 4-space style and dropped the blank separator lines that
 * used to precede each `});`. The KEY SET AND KEY ORDER ARE UNCHANGED — only
 * whitespace moved — so this is the same additive change, re-pinned on the bytes
 * that actually ship. Re-pinned numbers: 293→295 zone lines,
 * sha bd58add0…→d507eeaa49c7ca4601e7c83506fe3f62b894ba5372ab88c46e740b9c47d8975f.
 * G4's key regex follows the same move (4-space → repo-standard 2-space top-level
 * indent) with the count still asserted EXACTLY at 106, and G1 still hashes the
 * real bytes — no assertion was relaxed or deleted to make this pass.
 */
/**
 * RE-PIN LEDGER (components-repair-ipc-reachability, 2026-11-30): the
 * components family gained ONE nested key — `repair: (id) => ipcRenderer
 * .invoke("components.repair", { id })` — placed directly after `verify`, so
 * a user who deletes or corrupts a component can recover in one click (the
 * manager's repair() shipped in #4812 but was IPC-unreachable). KEY_COUNT is
 * UNCHANGED at 106 (repair is nested inside the existing `components` key);
 * the zone gained exactly one line: 295→296, sha d507eeaa…→3453bd57…. The new
 * channel is declared in POST_PIN_CHANNELS in preload-parts-memory-account
 * .test.js in the same commit (a hash cannot reference its own commit — see
 * git blame). No assertion was relaxed; G4 still asserts key order and count.
 */
// RE-PIN AMENDMENT (memory paste lane, 2026-12-12): the knowledge family gained ONE key —
// `importMemoryPaste: (text, source, dryRun) => ipcRenderer.invoke("import-memory-paste", …)` —
// placed directly after the five file-lane import bridges, so a user can paste a memory
// snapshot (the Muse / Claude / Gemini copy-prompt flow) without a file. A real byte change,
// declared here: 106→107 keys, 296→297 zone lines, sha 3453bd57…→babb6105…. No assertion was
// relaxed; G4 still asserts key order and count.
const ZONE_SHA256 = "babb6105c58c5575dcd0a9bbb531fa9731b3877a188a38dbea776192ce003d70";
// [2026-11-22 Charles] RE-PIN: AutoLoop engine deleted (#4324) — the
// autoloop-abort + autoloop-stop ipc events left the family zone with the
// surface they served. 106→104 keys, 290→288 zone lines, sha 4a8cf3a0…→
// ff70a88b…. Removal, not loss: the channels' main-process handlers were
// deleted in the same commit, so nothing can call them any more.
const KEY_COUNT = 107;
const ZONE_LINE_COUNT = 297;
const BRIDGE_BODY_CEILING = 80;

function sha256(s) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

/**
 * Extract the C646 zone lines from the family builders (L257 split shape): the
 * 281 zone lines live verbatim inside `const _xFamily = (ipcRenderer) => ({ … });`
 * builders, in the same order as the pre-split single return block. Zone
 * conservation = concatenation of builder bodies, in builder order.
 */
function extractFamilyZones(partSrc) {
  const lines = partSrc.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^const _\w+Family = \(ipcRenderer\) => \(\{$/.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && lines[j] !== "});") {
        out.push(lines[j]);
        j++;
      }
      if (j >= lines.length) return null; // unterminated builder
      i = j;
    }
  }
  return out.length ? out : null;
}

/** Bridge body lines: from the function decl's return to its closing brace. */
function bridgeBodyLines(partSrc) {
  const lines = partSrc.split("\n");
  const fi = lines.indexOf("function ipcEventsBridge(ipcRenderer) {");
  const ri = lines.indexOf("  return {", fi);
  const ci = lines.lastIndexOf("  };");
  if (fi < 0 || ri < 0 || ci <= ri) return null;
  return lines.slice(ri + 1, ci);
}

describe("preload-parts/ipc-events split (AME C646)", () => {
  const preloadSrc = fs.readFileSync(PRELOAD, "utf8");
  const partSrc = fs.readFileSync(PART, "utf8");

  it("G1: family zones are byte-verbatim from the pin (sha256-locked, value unchanged across L257 split)", () => {
    const zone = extractFamilyZones(partSrc);
    expect(zone, "family zone anchors must resolve").not.toBeNull();
    expect(sha256(zone.join("\n") + "\n")).toBe(ZONE_SHA256);
    expect(zone.length).toBe(ZONE_LINE_COUNT);
  });

  it("G2: part behaves — 104 keys, sample routing invoke + on", () => {
    const calls = [];
    const mock = {
      invoke: (...a) => {
        calls.push(["invoke", ...a]);
        return Promise.resolve("ok");
      },
      send: (...a) => {
        calls.push(["send", ...a]);
      },
      on: (...a) => {
        calls.push(["on", ...a]);
      },
      removeAllListeners: () => {},
    };
    const bridge = require(PART);
    expect(typeof bridge).toBe("function");
    const ns = bridge(mock);
    const keys = Object.keys(ns);
    expect(keys.length).toBe(KEY_COUNT);
    // sample invoke bridge
    ns.getAIStatus();
    expect(calls.some((c) => c[0] === "invoke" && c[1] === "get-ai-status")).toBe(true);
    // sample on-listener family
    ns.onStreamChunk(() => {});
    expect(calls.some((c) => c[0] === "on" && c[1] === "stream-chunk")).toBe(true);
    ns.onSystemNotice(() => {});
    expect(calls.some((c) => c[0] === "on" && c[1] === "system-notice")).toBe(true);
  });

  it("G3: structure — require once, spread at seam, no electron in part", () => {
    expect(preloadSrc).toContain('require("./preload-parts/ipc-events.js")');
    expect(preloadSrc.match(/require\("\.\/preload-parts\/ipc-events\.js"\)/g).length).toBe(1);
    expect(preloadSrc).toContain("...ipcEventsBridge(ipcRenderer),");
    expect(partSrc).not.toContain('require("electron")');
    expect(partSrc).not.toContain("contextBridge");
  });

  it("G4: conservation — zone channel literals live in the part, key order static == runtime", () => {
    const zone = extractFamilyZones(partSrc);
    // Zone top-level keys sit at the repo-standard 2-space indent (biome).
    // Still exact: nested keys are deeper, so this counts one line per key.
    const keyRe = /^ {2}([A-Za-z_$][\w$]*):/;
    const keys = zone.filter((l) => keyRe.test(l)).map((l) => l.match(keyRe)[1]);
    expect(keys.length).toBe(KEY_COUNT);
    // none of the zone keys remain as top-level keys in preload.js
    for (const k of keys) {
      expect(new RegExp("^    " + k + ":", "m").test(preloadSrc)).toBe(false);
    }
    // spot-check channels still dispatched exactly once across the two files
    for (const ch of ["system-notice", "stream-chunk", "voice-toggle", "scheduled-task"]) {
      const inPart = (partSrc.match(new RegExp('"' + ch + '"', "g")) || []).length;
      const inPreload = (preloadSrc.match(new RegExp('"' + ch + '"', "g")) || []).length;
      expect(inPart).toBeGreaterThan(0);
      expect(inPreload).toBe(0); // zone moved wholesale
    }
    // L257: static key order (zone concatenation) === runtime key order (spread)
    const ns = require(PART)({
      invoke: () => Promise.resolve("ok"),
      send: () => {},
      on: () => {},
      removeAllListeners: () => {},
    });
    expect(Object.keys(ns)).toEqual(keys);
  });

  it("G5: long-fn ceiling — ipcEventsBridge body under 80 lines (L257 done criterion)", () => {
    const body = bridgeBodyLines(partSrc);
    expect(body, "bridge anchors must resolve").not.toBeNull();
    expect(body.length).toBeLessThan(BRIDGE_BODY_CEILING);
    // bridge is pure ordered spread — every body line spreads exactly one family
    for (const l of body) expect(l).toMatch(/^    \.\.\._\w+Family\(ipcRenderer\),$/);
  });
});
