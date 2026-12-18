// AME C599 pin — relay.js _emitTransparency band verbatim cut to
// relay-pm-transparency-family.js (49,498B→49,367B / 993L→984L).
// Pins: family existence+geometry, host zero-residue (shorthand def gone,
// tombstone in place), verbatim band census, wiring (require once / apply
// once, ordered after C598 sibling), sig-only transform form, and live
// silent-catch delegation through the exported chatroomRelay instance.
import { describe, test, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const FAM_F = path.join(REPO, "src/chatroom/relay-pm-transparency-family.js");

const relay = fs.readFileSync(RELAY_F, "utf8");
const relayWiring = relay + fs.readFileSync(path.join(path.dirname(RELAY_F), "relay-apply-mixins.js"), "utf8");
const fam = fs.readFileSync(FAM_F, "utf8");
const rLines = relay.split("\n");
const fLines = fam.split("\n");

// Single owner for the two census mechanisms this pin file used to spell out
// by hand at every site: "how many LINES contain X" (10 hand-rolled
// `.filter(...).length` chains) and "how many MATCHES of R in this string"
// (2 hand-rolled `(s.match(R) || []).length` chains).
const countLines = (lines, needle) =>
  lines.filter((l) => (needle instanceof RegExp ? needle.test(l) : l.includes(needle))).length;
const countMatches = (s, re) => (s.match(re) || []).length;

describe("r145: relay transparency band split (C599)", () => {
  test("G1: family file exists with pinned geometry", () => {
    // re-pinned 2026-11-13 (debt beat): silent catch -> bounded debug log.
    // 1618B/31L -> 1457B/30L (see G3).
    expect(fs.statSync(FAM_F).size).toBe(1457); // C599 exact, re-pin 2026-11-13
    expect(fLines.length - 1).toBe(30); // C599 exact, re-pin 2026-11-13
  });

  test("G2: host zero residue — shorthand def gone, tombstone + L150 doc ref remain", () => {
    expect(countLines(rLines, /^  _emitTransparency\(type, summary\) \{/)).toBe(0); // class-body def GONE
    expect(countLines(rLines, "relay-pm-transparency-family.js (AME C599 verbatim cut)")).toBe(1); // tombstone
    // sole remaining host mentions = architecture comment (~L150) + tombstone line
    expect(countLines(rLines, "_emitTransparency")).toBe(2);
  });

  test("G3: verbatim band census — family carries IPC fan-out + removed-app.emit note", () => {
    expect(
      countLines(fLines, 'win.webContents.send("yoy-learning-event", { type, summary, timestamp: Date.now() });'),
    ).toBe(1);
    expect(
      countLines(fLines, "// [REMOVED 2026-09-12] app.emit forwarding to channels — internal events stay desktop-only"),
    ).toBe(1);
    expect(countLines(fLines, "Phase C: Transparency event emitter — sends toast notifications to renderer.")).toBe(1);
    // re-pinned 2026-11-13 (debt beat): the empty catch is GONE — the Phase C
    // contract is now carried by one bounded debug line through the shared
    // runtime/logger owner (same owner as relay-utils.js / relay-runtime-controllers.js),
    // so failures stay non-fatal but are no longer invisible.
    expect(countLines(fLines, "} catch (_) {}")).toBe(0);
    expect(countLines(fLines, 'logger.debug("[Transparency] emit failed:"')).toBe(1);
    expect(countLines(fLines, 'const logger = require("../runtime/logger");')).toBe(1);
    expect(relay.includes("yoy-learning-event")).toBe(false); // band body gone from host
  });

  test("G4: wiring — require once, apply once, both after C598 sibling", () => {
    expect(
      countMatches(
        relayWiring,
        /const \{ applyPmTransparencyMethods \} = require\("\.\/relay-pm-transparency-family"\);/g,
      ),
    ).toBe(1);
    expect(countMatches(relayWiring, /applyPmTransparencyMethods\(ChatroomRelay\.prototype\); \/\/ AME C599/g)).toBe(1);
    const req98 = relayWiring.indexOf('require("./relay-pm-unifiedprompt-family")');
    const req99 = relayWiring.indexOf('require("./relay-pm-transparency-family")');
    expect(req99).toBeGreaterThan(req98);
    const app98 = relayWiring.indexOf("applyPmUnifiedPromptMethods(ChatroomRelay.prototype); // AME C598");
    const app99 = relayWiring.indexOf("applyPmTransparencyMethods(ChatroomRelay.prototype); // AME C599");
    expect(app99).toBeGreaterThan(app98);
  });

  test("G5: sig-only transform — prototype assignment form (C598 pattern)", () => {
    expect(countLines(fLines, "proto._emitTransparency = function (type, summary) {")).toBe(1);
  });

  test("G6: live delegation — chatroomRelay routes through the family mixin, silent-catch holds", () => {
    // plain-node require (electron resolves to path string outside runtime)
    const mod = require(RELAY_F);
    const inst = mod.chatroomRelay;
    expect(typeof inst._emitTransparency).toBe("function");
    // electron absent under node: getAllWindows throws -> swallowed by design
    expect(() => inst._emitTransparency("pin_test", "r145")).not.toThrow();
  });
});
