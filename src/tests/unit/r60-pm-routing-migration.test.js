/**
 * r60 - AME C58: _processMessage Z1 topic routing zone migration
 *
 * WHAT HAPPENED
 * -------------
 * Split spec step 2/4 (AME/specs/relay-processmessage-split-spec.md):
 * relay.js L2727-2829 @ pin da57c10e (103 lines / 5,630B /
 * sha256 67912c2a3a8f2e7f…) — request topic-id binding, per-topic history
 * load + pre-creation foreign-message sanitize, request-bound topic context
 * snapshot, processing-state registration — migrated BYTE-VERBATIM into
 * src/chatroom/relay-pm-routing.js (applyPmRoutingMethods mixin, C57
 * pm-intercept sibling).
 *
 * State contract (spec red line 1): zone declares the four locals the rest
 * of _processMessage consumes — _requestTopicId, _requestHistoryRef,
 * _requestTopicContext, _p3Topic (the last consumed by the
 * _smartMergeCleanup closure). They cross the seam via ctx write-back;
 * caller destructures immediately after the delegate call. Zone is fully
 * synchronous — delegate returns void, no await at the seam.
 *
 * relay.js 275,767B/5,464L -> 270,950B/5,374L. r56/r57/r58/r59 geometry
 * pins evolved same-session (guards-follow-code, C45/C50 precedent).
 *
 * Guard conventions: r59 house style — programmatic anchors, byte-exact
 * pins, definition-form regex for negations, mojibake vigilance (C51/C57).
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { describe, test, expect } from "vitest";
import { assertRelayHostGeometry, assertPartGeometry, RELAY_PM_ROUTING } from "./helpers/relay-host-geometry.js"; // single owner (relay + routing geometry)
import { applyAmendments } from "./_lineage-amendments.js"; // declared-amendment ledger

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
const PART_F = path.join(REPO, "src/chatroom/relay-pm-routing.js");

const relay = fs.readFileSync(RELAY_F, "utf8");
const MIXINS_F = path.join(REPO, "src/chatroom/relay-apply-mixins.js"); // [C634 re-base 2026-11-07] mixin require/apply wiring relocated here (host keeps geometry)
const mixins = fs.readFileSync(MIXINS_F, "utf8");
const mixinLines = mixins.split("\n");

const rLines = relay.split("\n");
const part = fs.readFileSync(PART_F, "utf8");
const sha16 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

// programmatic zone recovery inside part (banner line-start .. set-line end)
const aStart = part.indexOf("TOPIC ISOLATION: Capture topic context at request start"); // banner = zone line 1 (not the decl — decl is 8 lines in)
const aEnd = part.indexOf("this._processingByTopic.set(_p3Topic,");
const zStart = part.lastIndexOf("\n", aStart) + 1;
const zEndIdx = part.indexOf("\n", aEnd);
const zone = part.slice(zStart, zEndIdx);

describe("r60: relay-pm-routing.js Z1 topic routing migration (C58)", () => {
  test("G1: zone byte-verbatim inside part (pin 67912c2a3a8f2e7f / 5,630B / 103 lines)", () => {
    expect(aStart).toBeGreaterThan(0);
    expect(aEnd).toBeGreaterThan(aStart);
    const lines = zone.split("\n");
    expect(lines.length).toBe(103);
    // 2026-11-17 debt beat: 5,630 -> 5,640 (+10B): #3478 fs-boundary sweep substituted
    // fsMod.->chatroomFs. on the wakeup read (one line, sanctioned, logic identical).
    expect(Buffer.byteLength(zone, "utf8")).toBe(5640);
    expect(sha16(zone)).toBe("9eb74e3f8fd33735"); // #3478 fs-boundary re-pin (see byte note above)
    // lineage vs git pin da57c10e (bak-free, clean-clone safe)
    const pinned = execSync("git show da57c10e:src/chatroom/relay.js", { cwd: REPO }).toString();
    const pl = pinned.split("\n");
    const pz = pl.slice(2727 - 1, 2829).join("\n");
    // #3478 substituted fsMod.->chatroomFs. on ONE zone line. Declared as an amendment
    // instead of loosening the pin: any UNdeclared edit still fails.
    const am = applyAmendments(pz, [
      {
        id: "3478-fs-boundary-wakeup-read",
        from: 'if (fsMod.existsSync(_wp)) _tcWakeup = fsMod.readFileSync(_wp, "utf8");',
        to: 'if (chatroomFs.existsSync(_wp)) _tcWakeup = chatroomFs.readFileSync(_wp, "utf8");',
        why: "#3478: non-literal fs paths routed through the single chatroom-fs boundary",
      },
    ]);
    expect(am.errors).toEqual([]);
    expect(am.text).toBe(zone);
  });

  test("G2: delegate contract in relay.js (call + destructure; zone decls gone from host)", () => {
    expect(relay).toContain("this._pmTopicRouting(_routCtx);");
    expect(relay).toContain(
      "const { _requestTopicId, _requestHistoryRef, _requestTopicContext, _p3Topic } = _routCtx;",
    );
    // definition-form uniqueness: the four zone declarations live ONLY in the part
    expect(relay).not.toMatch(/^    (let|const) _requestTopicId\b/m);
    expect(relay).not.toMatch(/^    let _requestHistoryRef\b/m);
    expect(relay).not.toMatch(/^    const _requestTopicContext\b/m);
    expect(relay).not.toMatch(/^    const _p3Topic\b/m);
    expect(relay).not.toContain("let _requestHistoryRef = this.history;");
    // downstream consumers still read the destructured locals (spot census)
    expect(rLines.filter((l) => l.includes("_requestTopicId")).length).toBeGreaterThanOrEqual(10); // pin refreshed 2026-11-01 — W294-296 + boot-zombie fix shrank relay.js (51652B now); counters were stale on BOTH platforms; // C502: 4 refs moved to relay-pm-stream.js (11 measured; C63: 15)
    // [C66 2026-11-18] CENSUS WINDOW WIDENED to the new owner - same precedent as the d15 fix
    // (widen the scan, never weaken the number). The C63/C64 extractions moved 2 _requestHistoryRef
    // refs out of relay.js with their bands. PROOF of migration, not loss: git grep -c across
    // src/chatroom = 62 on origin/main vs 66 at branch tip (net +4); owners named below.
    // relay.js alone now measures 10. Threshold remains UNCHANGED at 12.
    const _countRefs = (rel) =>
      (fs.readFileSync(path.join(REPO, "src/chatroom", rel), "utf8").match(/_requestHistoryRef/g) || []).length;
    const _histRefCensus =
      _countRefs("relay.js") + _countRefs("relay-pm-run.js") + _countRefs("relay-pm-contextreset.js");
    expect(_histRefCensus).toBeGreaterThanOrEqual(12);
  });

  test("G3: wiring order (require once, apply once, after pm-intercept sibling)", () => {
    expect((mixins.match(/const \{ applyPmRoutingMethods \} = require\("\.\/relay-pm-routing"\);/g) || []).length).toBe(
      1,
    );
    expect((mixins.match(/applyPmRoutingMethods\(ChatroomRelay\.prototype\);/g) || []).length).toBe(1);
    const reqIdx = mixins.indexOf('require("./relay-pm-routing")');
    const applyIdx = mixins.indexOf("applyPmRoutingMethods(ChatroomRelay.prototype);");
    const sibApply = relay.indexOf("applyPmInterceptMethods(ChatroomRelay.prototype);");
    expect(reqIdx).toBeGreaterThan(0);
    expect(applyIdx).toBeGreaterThan(sibApply); // family order: intercept apply first
  });

  test("G4: ctx write-back channel (4 outputs + definition present exactly once)", () => {
    expect((part.match(/proto\._pmTopicRouting = function \(ctx\)/g) || []).length).toBe(1);
    expect(part).toContain("ctx._requestTopicId = _requestTopicId;");
    expect(part).toContain("ctx._requestHistoryRef = _requestHistoryRef;");
    expect(part).toContain("ctx._requestTopicContext = _requestTopicContext;");
    expect(part).toContain("ctx._p3Topic = _p3Topic;");
    // zone is synchronous — no await anywhere in the part body
    expect(part).not.toContain("await ");
  });

  test("G5: geometry pins exact (relay 38,468B / 760L; part 7,575B)", () => {
    assertRelayHostGeometry(RELAY_F, rLines); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
    assertPartGeometry("relay-pm-routing.js", PART_F, RELAY_PM_ROUTING); // single owner: helpers/relay-host-geometry.js — do NOT re-pin per-suite
  });

  test("G6: both files parse clean + hygiene (part self-logger, zone-unique tokens migrated)", () => {
    execSync("node --check src/chatroom/relay.js", { cwd: REPO, stdio: "pipe" });
    execSync("node --check src/chatroom/relay-pm-routing.js", { cwd: REPO, stdio: "pipe" });
    expect(part).toContain('require("../runtime/logger")');
    // zone-unique helpers must be gone from host (definition-form adjacent tokens)
    expect(relay).not.toContain("_isForeign");
  });

  test("G7: mojibake vigilance — no UTF-8 mangling from programmatic writes (C51/C57 lesson)", () => {
    expect(part).not.toContain("â");
    expect(zone).toContain("TOPIC ISOLATION"); // sanity: content actually present
    expect(zone).toContain("_processingByTopic.set(_p3Topic"); // zone end marker intact
  });
});
