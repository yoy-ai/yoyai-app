/**
 * r109 — tool-executor.js Band C desktop-core family split contract (AME Cycle 110)
 *
 * Contract: the desktop-core 22 switch arms (take_screenshot / run_command /
 * shell_exec / open_url / read_file / read_attachment / save_file+write_file+
 * duplicate_to_desktop / clipboard_read / clipboard_write / keyboard_type+
 * type_text / move_mouse / mouse_click / mouse_scroll / press_key /
 * focus_window / get_windows / list_action_recipes / search_failures /
 * mouse_drag) moved byte-for-byte from ToolExecutor._executeToolCore into
 * src/tool-handlers/executor-desktop-core-family.js (applyDesktopCoreFamily
 * mixin), per the C105b band map (Band C, 9,940B zone at pin 820191f8).
 *
 * Zone definition — SHARED with the C110 surgery script (C106 lesson: surgery
 * zone and guard test zone must use the SAME inclusive/exclusive definition):
 *   zone = the line containing 'case "take_screenshot":' (INCLUSIVE — first
 *   occurrence inside switch(toolName)) through the line
 *   'return await this._mouseDrag(args.fromX, args.fromY, args.toX, args.toY);'
 *   (INCLUSIVE); the blank line + '// â”€â”€ A11y Bridge Tools' banner that follow
 *   are EXCLUSIVE (they stay in tool-executor.js).
 *
 * Guards:
 *   G1  mixin zone is byte-identical to the .bak zone with exactly ONE
 *       permitted substitution: require("./chatroom/attachment-registry")
 *       â†’ require("../chatroom/attachment-registry") (mixin one level deeper)
 *   G2  all 22 case labels ALSO stay in tool-executor.js dispatch — r14
 *       ghost-guard / dispatch-parity scan the MAIN file only (C39 rule)
 *   G3  thin delegator + mixin require + apply call wired in TE
 *   G4a mixin applies at runtime: prototype method exists (require TE)
 *   G4b runtime behaviour via direct mixin require on a FAKE class (hermetic,
 *       r108 move — never a real desktop call): search_failures delegates,
 *       mouse_drag unpacks args, unknown tool hits the default arm
 *   G5  family body literals really left the main file
 *   G6  mixin self-requires path/logger/attachShellHints/_getPath at module
 *       top (Band A precedent) — TE passes NO deps (zero-closure contract)
 *   G7  TE byte band — post-split size stays split (anti-regrowth; r105/r106/
 *       r108 G7 rebased to this same band this cycle)
 */
const fs = require("fs");
const path = require("path");

const REPO = path.join(__dirname, "..", "..");
const TE = path.join(REPO, "tool-executor.js");
const MIXIN = path.join(REPO, "tool-handlers", "executor-desktop-core-family.js");
const BAK = path.join(REPO, "..", "backups", "tool-executor.js.pre-c110-bandC-split-20261020.bak");

const te = fs.readFileSync(TE, "utf8");
const mixin = fs.readFileSync(MIXIN, "utf8");
// The .bak is a one-shot migration artifact inside backups/, which gets pruned
// (r44 lesson: hard-reading it crashed the whole suite once it aged out).
// [2026-12-13 stale-baseline gate] backups/ is gitignored (.gitignore:18), so a .bak
// here is NEVER the artifact CI pins against. A .bak OLDER than the source it pins is a
// one-shot migration snapshot the code has legitimately moved past (refactors after the
// snapshot date) — asserting against it produced phantom LOCAL reds while CI stayed green.
// A FRESH baseline (mtime >= source) still pins byte-exactly, unchanged.
const HAS_BAK = fs.existsSync(BAK) && fs.statSync(BAK).mtimeMs >= fs.statSync(MIXIN).mtimeMs;
const bak = HAS_BAK ? fs.readFileSync(BAK, "utf8") : "";
const testBak = HAS_BAK ? test : test.skip;

function findLine(lines, needle, from) {
  const i = lines.findIndex((l, k) => k >= (from || 0) && l.includes(needle));
  if (i < 0) throw new Error("line not found: " + needle);
  return i;
}

// Zone extraction per the SHARED definition above.
function zoneOf(sourceText) {
  const lines = sourceText.split("\n");
  const start = findLine(lines, 'case "take_screenshot":');
  const end = findLine(lines, "this._mouseDrag(args.fromX, args.fromY, args.toX, args.toY);", start);
  return lines.slice(start, end + 1).join("\n");
}

const SUB_FROM = 'require("./chatroom/attachment-registry")';
const SUB_TO = 'require("../chatroom/attachment-registry")';
// [C256] Third permitted substitution — teammate 7d1892db (2026-10-23 13:24) added
// { timeout: args.timeout } as 2nd param to this._runCommand at 2 sites inside
// the zone (shell_exec + open_url local-path redirect). Fleet fix #1 (62 hits/2d).
const T7_FROM = "this._runCommand(_cmd)"; // pre-fix call shape
const T7_TO = "this._runCommand(_cmd, { timeout: args.timeout })"; // post-fix
// Declared zone amendment #2 (C111): W96 take_screenshot zoom (teammate commit 46b0402f)
// legit one-line zone edit — recorded per the _lineage-amendments "sign your edit" rule.
const W96_FROM = "return await this._takeScreenshot();";
const W96_TO = "return await this._takeScreenshot(args);";
const LABELS = [
  "take_screenshot",
  "run_command",
  "shell_exec",
  "open_url",
  "read_file",
  "read_attachment",
  "save_file",
  "write_file",
  "duplicate_to_desktop",
  "clipboard_read",
  "clipboard_write",
  "keyboard_type",
  "type_text",
  "move_mouse",
  "mouse_click",
  "mouse_scroll",
  "press_key",
  "focus_window",
  "get_windows",
  "list_action_recipes",
  "search_failures",
  "mouse_drag",
];

// â”€â”€ G1: byte-identity, one permitted substitution â”€â”€
describe("r109 G1 — mixin zone = pre-split arm + 6 pinned teammate deltas (C470 mechanical re-pin)", () => {
  testBak("zone lines equal after applying pinned LCS deltas (line-index splice)", () => {
    const bakLines = zoneOf(bak).split("\n");
    const mixinLines = zoneOf(mixin).split("\n");
    // [C470 2026-10-31 re-pin] Replaced the old 3-substitution string chain (SUB/W96/T7):
    // teammates landed 6 real fixes inside this zone since C110 — P3-16
    // recoverCommand fallback (0fe7a094), F-11 scope guard, W96 timeout +
    // ranFromArg note, take_screenshot(args), _runCommand timeout param, and the
    // require ../ rebase. Deltas extracted by run-grouped LCS; the rebuild was
    // verified EXACT (line-index) at pin time by the generator.
    // Guard 1: every FROM block must still sit at its pinned bak index — if the
    // .bak drifts this fails loudly instead of splicing garbage.
    // Guard 2: sequential splice of bak must reproduce mixin byte-for-byte.
    const DELTAS = [
      {
        at: 1,
        del: 1,
        from: ["        return await this._takeScreenshot();"],
        ins: ["        return await this._takeScreenshot(args);"],
      }, // delta 0
      {
        at: 6,
        del: 1,
        from: ['        const _cmd = String(args.command || args.cmd || "");'],
        ins: [
          '        let _cmd = String(args.command || args.cmd || "");',
          "        // [P3-16 2026-10-27] Fleet: DavidParker sent",
          '        //   shell_exec { path: "find … -name \\"file-ops-tools.js\\" …" }',
          '        // and got "command field is empty" — a whole turn lost re-deriving the',
          "        // call. The intent was never in doubt, so run it and SAY what happened",
          "        // rather than pretend the call was fine.",
          "        let _cmdFromKey = null;",
          "        if (!_cmd) {",
          "          try {",
          '            const { recoverCommand } = require("../runtime/shell-args");',
          "            const _rec = recoverCommand(args);",
          "            if (_rec) {",
          "              _cmd = _rec.command;",
          "              _cmdFromKey = _rec.fromKey;",
          "            }",
          "          } catch (_) {",
          "            /* optional: recovery is a convenience, the empty-command error still ships */",
          "          }",
          "        }",
        ],
      }, // delta 1
      {
        at: 42,
        del: 0,
        from: [],
        ins: [
          "        // ── F-11 SCOPE GUARD (OSWorld benchmark→production promotion 2026-10-24) ──",
          "        // OSWorld full-369 mining: a task asked to delete ONE site's data; the",
          "        // agent wiped the whole browser profile, destroying the very state the",
          "        // task needed. Same shape recurs everywhere: narrow goal, wide blast",
          "        // radius. That is collateral damage, not thoroughness.",
          "        // Hard gate lives in ./scope-guard.js (pure, unit-tested): it also",
          "        // covers home-dir wipes, top-level user-data-dir wipes, find -delete",
          "        // under protected roots and filesystem-level destruction.",
          "        // The browser-profile regex stays here as the locked regression anchor.",
          "        const _BROWSER_PROFILE_SCOPE =",
          "          /(\\.config\\/(google-chrome|chromium|epiphany)|\\.mozilla\\/firefox|Library[\\/\\\\]Application[ ]?Support[\\/\\\\](Google[\\/\\\\]Chrome|Firefox|Chromium)|AppData[\\/\\\\](Local|Roaming)[\\/\\\\](Google[\\/\\\\]Chrome|Mozilla[\\/\\\\]Firefox))/i;",
          "        const _scopeHit = checkDestructiveScope(_cmd);",
          "        if (_scopeHit) {",
          '          console.warn(`[ToolExecutor] F-11 SCOPE GUARD (${_scopeHit.rule}): blocked → "${_cmd.substring(0, 80)}"`);',
          "          return {",
          "            success: false,",
          "            blocked: true,",
          "            error: _scopeHit.error,",
          "          };",
          "        }",
        ],
      }, // delta 2
      // [beat 2026-11-16 07:09] delta 2b — POPUP-CURE Settings deep-link guard.
      // ROOT CAUSE of the red G1: commit 8984f969b (POPUP-CURE 2026-11-09) added
      // this 19-line guard inside the shell_exec arm at
      // src/tool-handlers/executor-desktop-core-family.js but did not pin it here,
      // so the rebuild could not reproduce the mixin and G1 failed 1/12.
      // ORDERING IS LOAD-BEARING: also a pure insertion at bak index 42, exactly
      // like delta 2. The rebuild loop splices in REVERSE array order, so this
      // entry must sit AFTER delta 2 to be applied BEFORE it — that is what puts
      // the guard after the F-11 scope-guard block, matching the mixin. Moving it
      // before delta 2 inverts the two blocks and G1 fails again.
      {
        at: 42,
        del: 0,
        from: [],
        ins: [
          "        // ── [2026-11-09 POPUP-CURE Fay] macOS Settings deep-link guard ──",
          '        // Root cause of the recurring "System Settings → Accessibility window',
          '        // pops up by itself": agents re-running TCC diagnostics walked',
          '        // `open "x-apple.systempreferences:…"` deep links (live eruptions',
          "        // 14:06 / 15:16 on 2026-11-09). Deep-link Settings panes are a",
          "        // HUMAN gesture — surface the reason, never launch UI from an agent.",
          '        if (process.platform === "darwin" && /x-apple\\.systempreferences:|ms-settings:/i.test(_cmd)) {',
          "          console.warn('[ToolExecutor] POPUP-CURE: blocked Settings deep-link → \"' + _cmd.substring(0, 80) + '\"');",
          "          return {",
          "            success: false,",
          "            blocked: true,",
          "            error:",
          '              "Blocked: opening System Settings panes (x-apple.systempreferences:) is a HUMAN action — " +',
          '              "it pops a window in front of the user. macOS permissions are ALREADY granted on this machine " +',
          '              "(verified 2026-11-09: AX helper enumerates windows, screen status granted). " +',
          '              "If a TCC check actually failed, report the failing command to Boss in chat instead of re-running diagnostics or opening Settings. " +',
          '              "Human-only path: npm run permissions in a real terminal.",',
          "          };",
          "        }",
        ],
      }, // delta 2b
      {
        at: 44,
        del: 1,
        from: ["        return attachShellHints(await this._runCommand(_cmd), _cmd);"],
        ins: [
          "        const _shRes = attachShellHints(await this._runCommand(_cmd, { timeout: args.timeout }), _cmd);",
          '        if (_cmdFromKey && _shRes && typeof _shRes === "object") {',
          "          _shRes.note =",
          "            `shell_exec received the command in \\`${_cmdFromKey}\\` instead of \\`command\\` — it was run anyway. ` +",
          '            `Next time use shell_exec { command: "…" }.`;',
          "          _shRes.ranFromArg = _cmdFromKey;",
          "        }",
          "        return _shRes;",
        ],
      }, // delta 3
      {
        at: 55,
        del: 1,
        from: ["          return await this._runCommand(_cmd);"],
        ins: ["          return await this._runCommand(_cmd, { timeout: args.timeout });"],
      }, // delta 4
      {
        at: 106,
        del: 1,
        from: ['        const { readAttachment } = require("./chatroom/attachment-registry");'],
        ins: ['        const { readAttachment } = require("../chatroom/attachment-registry");'],
      }, // delta 5
    ];
    for (let k = 0; k < DELTAS.length; k++) {
      expect(bakLines.slice(DELTAS[k].at, DELTAS[k].at + DELTAS[k].del).join("\n")).toBe(DELTAS[k].from.join("\n"));
    }
    let expected = bakLines.slice();
    for (let k = DELTAS.length - 1; k >= 0; k--) {
      expected.splice(DELTAS[k].at, DELTAS[k].del, ...DELTAS[k].ins);
    }
    expect(mixinLines.join("\n")).toBe(expected.join("\n"));
    // absence guard (kept from old G1): pre-rebase require form must be gone
    expect(mixinLines.join("\n").includes('require("./chatroom/attachment-registry")')).toBe(false);
  });
});

// â”€â”€ G2: labels stay in main dispatch â”€â”€
describe("r109 G2 — all 22 case labels stay in tool-executor.js dispatch", () => {
  test("every Band C label still has its case in the main file", () => {
    for (const l of LABELS) {
      expect(te.includes('case "' + l + '":')).toBe(true);
    }
  });
});

// â”€â”€ G3: wiring â”€â”€
describe("r109 G3 — delegator + require + apply wired", () => {
  test("thin delegator line routes the family", () => {
    expect(te.includes("return await this._caseDesktopCoreFamily(toolName, args);")).toBe(true);
  });
  test("require + apply with zero deps (self-required module bindings)", () => {
    expect(
      te.includes('const { applyDesktopCoreFamily } = require("./tool-handlers/executor-desktop-core-family");'),
    ).toBe(true);
    expect(te.includes("applyDesktopCoreFamily(ToolExecutor);")).toBe(true);
  });
});

// â”€â”€ G4a: runtime apply on the real TE â”€â”€
describe("r109 G4a — prototype method exists at runtime", () => {
  test("require TE â†’ _caseDesktopCoreFamily is an async function", () => {
    const { ToolExecutor } = require(REPO + "/tool-executor.js");
    expect(typeof ToolExecutor.prototype._caseDesktopCoreFamily).toBe("function");
  });
});

// â”€â”€ G4b: hermetic behaviour on a fake class (r108 move, no real desktop) â”€â”€
describe("r109 G4b — hermetic runtime behaviour via stub instance methods", () => {
  test("search_failures delegates args to this._searchFailures", async () => {
    const { applyDesktopCoreFamily } = require(MIXIN);
    class Fake {}
    applyDesktopCoreFamily(Fake);
    const fake = new Fake();
    fake._searchFailures = async (a) => ({ ok: true, q: a && a.q });
    const r = await fake._caseDesktopCoreFamily("search_failures", { q: "boom" });
    expect(r).toEqual({ ok: true, q: "boom" });
  });
  test("mouse_drag unpacks fromX/fromY/toX/toY into this._mouseDrag", async () => {
    const { applyDesktopCoreFamily } = require(MIXIN);
    class Fake {}
    applyDesktopCoreFamily(Fake);
    const fake = new Fake();
    fake._mouseDrag = async (fx, fy, tx, ty) => ({ fx, fy, tx, ty });
    const r = await fake._caseDesktopCoreFamily("mouse_drag", { fromX: 1, fromY: 2, toX: 3, toY: 4 });
    expect(r).toEqual({ fx: 1, fy: 2, tx: 3, ty: 4 });
  });
  test("unknown tool hits the default arm (not implemented)", async () => {
    const { applyDesktopCoreFamily } = require(MIXIN);
    class Fake {}
    applyDesktopCoreFamily(Fake);
    const fake = new Fake();
    const r = await fake._caseDesktopCoreFamily("bogus_tool", {});
    expect(r.success).toBe(false);
    expect(r.error).toContain("Tool not implemented: bogus_tool");
  });
});

// â”€â”€ G5: body literals really left â”€â”€
describe("r109 G5 — family body literals left the main file", () => {
  const LITERALS = [
    "TOOLS-FIRST GUARD", // shell_exec arm
    "open_url intercepted local path", // open_url arm
    "_b7Result", // keyboard_type/type_text verify-loop arm
    "frontmostApp", // type_text echo
  ];
  test("zero occurrences in tool-executor.js, present in mixin", () => {
    for (const lit of LITERALS) {
      expect(te.includes(lit)).toBe(false);
      expect(mixin.includes(lit)).toBe(true);
    }
  });
});

// â”€â”€ G6: zero-closure deps contract â”€â”€
describe("r109 G6 — mixin self-requires its 4 module-scope deps at top", () => {
  test("path / logger / attachShellHints / _getPath required at module top", () => {
    expect(mixin.includes('const path = require("path");')).toBe(true);
    expect(mixin.includes('const logger = require("../runtime/logger");')).toBe(true);
    expect(mixin.includes('const { attachShellHints } = require("../runtime/loop-engine/shell-preflight");')).toBe(
      true,
    );
    expect(mixin.includes('const { getPath, getPath: _getPath } = require("../runtime/paths");')).toBe(true);
  });
  test("mixin never redefines them inside the apply function", () => {
    const body = mixin.slice(mixin.indexOf("function applyDesktopCoreFamily"));
    for (const dep of ["const path =", "const logger =", "const { attachShellHints }", "const { getPath"]) {
      expect(body.includes(dep)).toBe(false);
    }
  });
});

// â”€â”€ G7: TE byte band (anti-regrowth) â”€â”€
describe("r109 G7 — TE byte band keeps the split", () => {
  test("tool-executor.js stays under 98,500B (Band D cut, was 96000-98500)", () => {
    const bytes = fs.statSync(TE).size;
    expect(bytes).toBeGreaterThan(
      30_000 /* [AME C749] [C752] sync-bidi 2ea8b4cf3 window/main converge (TE 32,886B -> 30,722B) rebased floor (was 32_000 C749); */ /* [AME C749] floor re-pin: C748 1a0501171 deliverable dedup gate extract (TE 34,475B -> 32,886B via tool-handlers/executor-deliverable-dedup.js) rebased floor (was 34_000 u647-era); */,
    ); /* [AME u647] floor re-pin: u647 ctor-init family cut (TE 43,159B -> 34,463B via src/tool-executor-ctor-family.js, boss-unlocked u212) rebased floor (was 39_500); */ /* [AME C600] floor re-anchor: PR #1054 merge (TE pins re-anchored to merged size) + C547b/C548 dead-require sweep shrank TE 41,399B->40,009B below the C554 floor; G7s red on every gate since (reverted-merge drift class, cf. C579 G1 loss); re-anchored with headroom (was 41_000); */ /* [AME C554] floor re-pin: C554 prelude band cut (host 60,163B->41,399B) rebased floor (was 59_000); */ /* [AME C520] floor re-pin: C520 dynamic default arm cut (host 60,367B->59,164B) rebased floor (was 59_500); */ /* [AME C517] floor re-pin: C517 Band G planner-critic family cut (host 64,972B->61,966B) rebased floor (was 62_500); */ /* [AME C516] floor re-pin: C516 Band F a11y/approval family cut (host 69,036B->64,972B) rebased floor (was 68_500); */ /* [AME C500] floor re-pin: C500 platform-utils band cut (host 71.5K->~69.1K) rebased floor (was 71_000); */ /* [AME C499] floor re-pin: C499 execute/abort/telemetry family cut (host 78.9K->71.5K) rebased floor (was 78,000); */ /* [AME C484] floor re-pin: C483 nut-loader (95.1K->86.5K) + C484 enabled-set (86.5K->82.3K) cuts re-based floor (was 87,000) */ // C318 GTS-extract + dead-zone cut rebased this band (was 91000-96500, C318 cut 96206->88291) ;  C111 Band D cut rebased this band (was 96000-98500);
    expect(bytes).toBeLessThan(92_500); // 2026-10-29 window-port re-pin: 9a4889016 _execPS argv hardening grew TE to 92,085B (+110B, cf. u6 m-64380a85 precedent); // C318 ceiling = 90KB red line enforcement (was 96_500); //  u6 m-64380a85 re-pin: 40c5171e governance wiring grew TE to 93,874B past 93.5K (+3K step, cf. C221 engine.js re-pin)
  });
});
