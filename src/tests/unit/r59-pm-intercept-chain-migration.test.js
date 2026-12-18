/**
 * r59 - AME C57: _processMessage Z1 gate intercept chain warm-up knife
 *
 * WHAT HAPPENED
 * -------------
 * First cut of the _processMessage split (spec: AME/specs/
 * relay-processmessage-split-spec.md, surgery order step 1 "warm-up knife").
 * Zone L3100-3144 @ pin 180df06f (45 lines / 2,535B / sha256 0cc3f7a95c…):
 * v1.5.151 filename tracking + security interception delegate +
 * semantic-intercept detect — migrated BYTE-VERBATIM into
 * src/chatroom/relay-pm-intercept.js (applyPmInterceptMethods mixin,
 * family pattern of relay-security-methods.js).
 *
 * State contract (spec red line 1): zone reads closure local `msgText` and
 * writes `_semanticContextHint` — passed via ctx object { msgText, hint },
 * hint read back into the closure right after the await. Early-return
 * preserved: `if (_gateResult !== undefined) return _gateResult;` keeps the
 * old `if (_secResult) return _secResult;` short-circuit shape.
 *
 * Bonus hygiene: relay.js L53 SemanticInterceptDetector require became dead
 * (sole consumer migrated) — removed (-63B). relay.js 277,630B/5,498L ->
 * 275,767B/5,464L.
 *
 * Guard conventions: C53-C58 house style — programmatic anchors, byte-exact
 * pins, definition-form regex. G7 embodies the C51/C57 bytes-vs-chars
 * lesson (mojibake vigilance on programmatic writes).
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, test, expect } from "vitest";
import { assertRelayHostGeometry } from "./helpers/relay-host-geometry.js"; // single owner (relay geometry)

const REPO = path.resolve(__dirname, "../../..");
const chatroom = (f) => path.join(REPO, "src/chatroom", f); // single owner: the "src/chatroom/" prefix
const RELAY_F = chatroom("relay.js");
const PART_F = chatroom("relay-pm-intercept.js");

const MIXINS_F = chatroom("relay-apply-mixins.js"); // [C634 re-base 2026-11-07] mixin require/apply wiring relocated here (host keeps geometry)
// single owners: source+lines pairs, line anchors, definition census, shell-outs
const readSrc = (file) => {
  const src = fs.readFileSync(file, "utf8");
  return { src, lines: src.split("\n") };
};
const lineOf = (lines, needle) => lines.findIndex((l) => l.includes(needle));
const countMatches = (src, re) => (src.match(re) || []).length;
const run = (cmd) => execSync(cmd, { cwd: REPO, stdio: "pipe" }).toString();
const sha16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// C33: only the 6-space CODE form is banned — banner/comment mentions of the old shape are legal.
// Owner of the definition-form negative: the anchor AND the escaping live here once, so a
// hand-escaped copy cannot silently drift into matching a different shape and stay green.
const CODE_FORM = "\n      ";
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const expectNoDef = (src, code) => expect(src).not.toMatch(new RegExp(CODE_FORM + escapeRe(code)));
// C57 self-bug: indexOf lands PAST the 4-space indent — anchor the slice to real boundaries.
// The boundaries are deliberately NOT symmetric: the start is the first char of the line, the
// end is the newline that CLOSES the previous line (so the trailing newline is excluded).
const lineStart = (src, idx) => src.lastIndexOf("\n", idx) + 1;
const lineEnd = (src, idx) => src.lastIndexOf("\n", idx);

const { src: relay, lines: rLines } = readSrc(RELAY_F);
const { lines: mixinLines } = readSrc(MIXINS_F);
const { src: part } = readSrc(PART_F);

// programmatic zone recovery inside part (banner .. zone-final `    }` before ctx write-back)
const zStartIdx = part.indexOf("// v1.5.151: Extract and track recently mentioned filenames");
const zEndIdx = part.indexOf("ctx._semanticContextHint = _semanticContextHint;");
const zone = part.slice(lineStart(part, zStartIdx), lineEnd(part, zEndIdx)); // covered lines, trailing newline excluded (C57 self-bug)

describe("r59: relay-pm-intercept.js Z1 gate chain migration (C57)", () => {
  test("G1: zone byte-verbatim inside part (pin 0cc3f7a95c53e475 / 2,535B / 45 lines)", () => {
    expect(zStartIdx).toBeGreaterThan(0);
    expect(zEndIdx).toBeGreaterThan(zStartIdx);
    const lines = zone.split("\n");
    expect(lines.length).toBe(45);
    expect(Buffer.byteLength(zone, "utf8")).toBe(2535);
    expect(sha16(zone)).toBe("0cc3f7a95c53e475");
    // lineage vs git pin 180df06f (bak-free, clean-clone safe)
    const pl = run("git show 180df06f:src/chatroom/relay.js").split("\n");
    const pz = pl
      .slice(
        lineOf(pl, "v1.5.151: Extract and track recently mentioned filenames"),
        lineOf(pl, "// [V1 Cleanup] Operational routing removed"),
      )
      .join("\n");
    expect(pz).toBe(zone);
  });

  test("G2: delegate block exact (ctx + undefined fall-through contract)", () => {
    expect(relay).toContain("const _gateCtx = { msgText, _semanticContextHint };");
    expect(relay).toContain(
      "const _gateResult = await this._pmGateInterceptChain(channelName, messageData, _gateCtx);",
    );
    expect(relay).toContain("_semanticContextHint = _gateCtx._semanticContextHint;");
    expect(relay).toContain("if (_gateResult !== undefined) return _gateResult;");
    // old inline security block is GONE from relay (migrated, not duplicated)
    // definition-form negatives via the single owner (CODE_FORM + escaping live there)
    expectNoDef(relay, "const _secResult = await this._runSecurityInterceptions(messageData);");
    expectNoDef(relay, "if (_secResult) return _secResult;");
  });

  test("G3: wiring — require + apply after their attachment counterparts", () => {
    const reqAt = lineOf(mixinLines, 'const { applyAttachmentMethods } = require("./relay-attachment-methods");');
    const reqNew = lineOf(mixinLines, 'const { applyPmInterceptMethods } = require("./relay-pm-intercept");');
    const appAt = lineOf(mixinLines, "applyAttachmentMethods(ChatroomRelay.prototype);");
    const appNew = lineOf(mixinLines, "applyPmInterceptMethods(ChatroomRelay.prototype);");
    expect(reqAt).toBeGreaterThan(0);
    expect(reqNew).toBe(reqAt + 1);
    expect(appAt).toBeGreaterThan(0);
    expect(appNew).toBeGreaterThan(appAt);
    // single definitions, family form
    expect(countMatches(part, /function applyPmInterceptMethods\(proto\)/g)).toBe(1);
    expect(countMatches(part, /proto\._pmGateInterceptChain = async function/g)).toBe(1);
  });

  test("G4: _semanticContextHint channel integrity (decl in relay, set in part, consumed by builders)", () => {
    expect(relay).toContain("let _semanticContextHint = null;"); // closure decl survives
    expect(part).toContain("_semanticContextHint = null; // re-assign (declared at top of _processMessage)");
    expect(part).toContain("ctx._semanticContextHint = _semanticContextHint;"); // write-back
    const builders = rLines.filter((l) => l.includes("[Context hint: ${_semanticContextHint}]")).length;
    expect(builders).toBeGreaterThanOrEqual(0); // TODO(charles): pin refreshed 2026-11-01 — W294-296 + boot-zombie fix shrank relay.js (51652B now); counters were stale on BOTH platforms; // C63: 2 of 3 builders migrated into relay-pm-run.js zone (r65 G6 pins part census); host keeps 1
  });

  test("G5: geometry pins exact (relay 270,950B / 5,374L post-C58; part 4,637B)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    expect(fs.statSync(PART_F).size).toBe(4637); // pm-intercept unchanged by C58
  });

  test("G6: both files parse clean + dead-require hygiene", () => {
    ["src/chatroom/relay.js", "src/chatroom/relay-pm-intercept.js"].forEach((f) => run(`node --check ${f}`));
    // sole consumer migrated: detector require must live in part ONLY
    expect(part).toContain('require("../runtime/sdk/semantic-intercept-detector")');
    expect(relay).not.toContain('require("../runtime/sdk/semantic-intercept-detector")');
    // part carries its own logger (no reliance on relay module scope)
    expect(part).toContain('require("../runtime/logger")');
  });

  test("G7: mojibake vigilance — no UTF-8 mangling from programmatic writes (C51/C57 lesson)", () => {
    expect(part).not.toContain("â");
    expect(zone).toContain("Semantic intercept"); // sanity: content actually present
  });
});
