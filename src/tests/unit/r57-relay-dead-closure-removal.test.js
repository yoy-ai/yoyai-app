/**
 * r57 - AME C55: relay.js dead closure removal (resolveTypeLabelToCanonical)
 *
 * WHAT HAPPENED
 * -------------
 * relay.js carried a never-invoked arrow closure `resolveTypeLabelToCanonical`
 * inside _processMessage (with its "// Helper to resolve type labels" banner).
 * Repo-wide grep count was 1 (definition only) - zero call sites, zero test
 * pins, zero dynamic-string dispatch. Dead since some earlier refactor that
 * removed its caller(s).
 *
 * Surgery @ C55: removed 28 lines / 1,289B (incl. banner comment + one blank).
 * File went 278,919B / 5,526 lines -> 277,630B / 5,498 lines. node --check OK.
 *
 * Recon bonus locked here: the three `.then(ok, retry)` pairs that enqueue
 * `this._processMessage(channelName, X)` are INTENTIONAL retry semantics
 * (Promise .then(onFulfilled, onRejected)) - NOT dead duplicate lines.
 * A naive line-dedupe would corrupt the queue. G4 pins all 6 occurrences.
 *
 * Guard conventions: C53/C54/C56 house style - dead-zone-UNIQUE negative
 * tokens (the helper banner phrase is unique to the dead zone), byte-exact
 * ceiling pins, definition-form regex unaffected by comment mentions.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, test, expect } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
const RELAY_F = path.join(REPO, "src/chatroom/relay.js");
// C85: G4 census spans the receiveMessage family. AME f303: the resolver +
// classifier family moved VERBATIM to relay-config-helpers.js, so the
// anti-deletion floor is host + helper bytes (the relay-only floor dated from a
// 46-49KB relay, red on main since the C508/C598/C601 cuts).
const RECV_PART_F = path.join(REPO, "src/chatroom/relay-receivemessage-methods.js");
const HELPERS_F = path.join(REPO, "src/chatroom/relay-config-helpers.js");

// One owner for read+measure: every ceiling below is only comparable if all
// measure alike (wc -l = no trailing newline). Was 3 readFileSync + 2 statSync
// + 3 hand-spelled split("\n").length - 1 sites. Each pin now measures itself.
const measure = (file) => {
  const text = fs.readFileSync(file, "utf8");
  return { text, bytes: fs.statSync(file).size, lines: text.split("\n").length - 1 };
};
const src = measure(RELAY_F).text;
const familySrc = src + "\n" + measure(RECV_PART_F).text;
describe("r57: relay.js dead closure removal (C55)", () => {
  test("G1: dead closure fully gone (unique dead-zone tokens)", () => {
    expect(src).not.toContain("resolveTypeLabelToCanonical");
    expect(src).not.toContain("// Helper to resolve type labels");
  });

  test("G2: live neighbours survive the cut", () => {
    expect(src).toContain("recentlyMentionedFiles");
    expect(src).toContain("_preprocessAttachments(messageData)");
    expect(src).toContain("this._pmGateInterceptChain(channelName, messageData, _gateCtx);"); // C57: intercept zone migrated to relay-pm-intercept.js (r59 pins verbatim)
  });

  test("G3: byte + line ceiling pins (post-surgery 277,630B / 5,498 lines)", () => {
    expect(measure(RELAY_F).bytes).toBeLessThanOrEqual(173689); // C63 final is new ceiling (C84: 161,661B)
    expect(measure(RELAY_F).bytes + measure(HELPERS_F).bytes).toBeGreaterThan(38329); // [2026-11-22 Charles] AutoLoop surface deleted (#4324, −875B relay.js). Measured combined 38,377B (33,480 + 4,897); floor lowered 38,768→38,329 keeping the same 48B slack. Nothing else moved: helpers untouched, all four G1/G2 dead-zone tokens still absent. Floor still catches a gutted relay. // C66 2026-11-18: THIS SIBLING PIN WAS ALREADY RED BEFORE C66 — combined was 39,448B at ee9482bbb (C65) and 38,816B now, both < the 40,900 floor that C63/C64/C65 migrated in r92 G2 but never migrated here. Delta proven: -632B == relay.js delta exactly, helpers untouched at 4,897B. Floor keeps r92 G2's 48B slack (38,816 measured -> 38,768). // // C603 re-pin 2026-11-06: helper family out; floor = combined (nothing lost) // C601 re-pin 2026-11-03: user-intake band -> relay-pm-userintake-family.js (49,367->46,109B) // C598 re-pin: unified-prompt band -> relay-pm-unifiedprompt-family.js (50,918->49,498B) // TODO(charles): pin refreshed 2026-11-01; // sanity floor - file not gutted (C502 stream-family cut: 65,989->55,612B; C485: 69,369B) // C508 re-pin 2026-11-02: ACO band → relay-pm-aco.js (db0cd414c) — 51,652B→50,918B / 1,033L→1,022L verbatim cut
    expect(measure(RELAY_F).lines).toBeLessThanOrEqual(3537); // C63 final is new ceiling (C84: 3,239L)
    expect(measure(RELAY_F).lines + measure(HELPERS_F).lines).toBeGreaterThan(736); // [2026-11-22 Charles] same #4324 deletion (−18L). Measured combined 748L (649 + 99); floor lowered 749→736 keeping the same 12-line slack. // C66 2026-11-18: second sibling of the same stale family (goes with the byte floor above). Measured combined = 662L + 99L = 761L; floor keeps the pin's original 12-line slack (was 812->800). Delta proven: -12L == relay.js lines delta exactly. // // C603 re-pin 2026-11-06: combined line floor (host 756 + helper 56) // C598 re-pin: unified-prompt band out (1,022->993L) // TODO(charles): pin refreshed 2026-11-01; // sanity line floor (C502 stream-family cut: 1,094L; C491: 1,297L)
  });

  test("G4: the 3 intentional retry pairs are intact (6 enqueue callbacks)", () => {
    const pairs = familySrc.match(/\(\) => this\._processMessage\(channelName, [A-Za-z_$]+\),/g) || []; // C85: family-scope
    expect(pairs.length).toBe(6);
    // each retry pair = onFulfilled + onRejected with identical payload var
    const perVar = {};
    for (const p of pairs) {
      const v = p.match(/this\._processMessage\(channelName, ([A-Za-z_$]+)\)/)[1];
      perVar[v] = (perVar[v] || 0) + 1;
    }
    expect(Object.values(perVar).every((n) => n === 2)).toBe(true);
  });

  test("G5: closure-liveness census stays clean for the removed name", () => {
    // occurrence count must remain 0 (not re-introduced by merge/restore)
    const occurrences = (src.match(/resolveTypeLabelToCanonical/g) || []).length;
    expect(occurrences).toBe(0);
  });
});
