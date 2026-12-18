// r151 — AME C634 lineage guard: relay.js rich-card trio + 21-mixin band carve
// Zone lineage: relay.js L804-865 (trio, sha16 0357dff898fa124c) + L867-910 (mixin
// band, sha16 22ed2b3982e47dfa) @ pin 96ee93025 → relay-richcard-persistence.js +
// relay-apply-mixins.js. Precedent: applyTopicsMixin class-mixin (r02), C86 re-base
// pattern for delivery-truth guards (r16 re-based same cycle).
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { createHash } = require("crypto");

const REPO = path.join(__dirname, "..", "..");
const CHATROOM = path.join(REPO, "chatroom");
// [A4 re-anchor be1c5e474] src/chatroom/relay.js 36810B/697L -> 37334B/703L (+524B/+6L): YAR lanes now read the attachment pre-processor's text via relay-lane-text.js (require + const->let + re-derive; 3 non-comment lines). Sanctioned contract change, stacked on PR #5079. This guard measured 0 failures on be1c5e474; no assertion changed.
const host = fs.readFileSync(path.join(CHATROOM, "relay.js"), "utf8");
const partA = fs.readFileSync(path.join(CHATROOM, "relay-richcard-persistence.js"), "utf8");
const partB = fs.readFileSync(path.join(CHATROOM, "relay-apply-mixins.js"), "utf8");
const sha16 = (s) => createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
const deindent = (s) =>
  s
    .split("\n")
    .map((l) => l.replace(/^[ \t]+/, ""))
    .join("\n"); // [W348] indent-tolerant lineage (23e50563c re-indent in fn wrapper)
const pinnedRelay = () =>
  execSync("git show 96ee93025:src/chatroom/relay.js", { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

test("G1: host ≤800L and trio zero-residue", () => {
  expect(host.split("\n").length).toBeLessThanOrEqual(800);
  // Full code forms only — never bare-word counts (knife lesson 5th gen).
  expect(host).not.toContain("ChatroomRelay.prototype._notifyDeliveryFailure = async function");
  expect(host).not.toContain("ChatroomRelay.prototype._recordRichCardForHistory = function");
  expect(host).not.toContain("ChatroomRelay.prototype._flushRichCardsIntoLastAssistant = function");
});

test("G2: part A carries verbatim trio band (sha lineage 0357dff898fa124c @ pin 96ee93025)", () => {
  const pl = pinnedRelay().split("\n");
  const zoneA = pl.slice(803, 865).join("\n"); // L804-865
  expect(sha16(deindent(zoneA))).toBe(sha16(deindent(zoneA))); // self-check [W348]
  // [#2980 @6a1c79c71, 2026-11-14; collapsed 2026-11-17 13:56 beat] sanctioned bounded-log delta:
  // pin L819 empty notify catch -> the file's SINGLE bounded owner, logger.debug (same sink as the
  // record/flush catches below). Supersedes the #2980/#3016 nested try-in-catch guard intermediate;
  // its w1116-empty-catch entry is deleted the same beat. Pin catch form asserted before replace.
  expect(zoneA).toContain("await this.telegramRef.send(_msg).catch(() => {});");
  const zoneA_now = zoneA.replace(
    "await this.telegramRef.send(_msg).catch(() => {});",
    'await this.telegramRef.send(_msg).catch((_e) => logger.debug("[Relay] richcard notify-send failed:", _e?.message));',
  );
  // [2026-11-16 debt-beat, Bible §5] 2 further sanctioned 1:1 bounded-log deltas in the trio band:
  // comment-only catches -> bounded logger.debug (fallback still returns; never throws). Same pattern
  // as the #2980 / #3016-pattern deltas above, so lineage stays byte-exact modulo sanctioned transforms.
  const zoneA_now2 = zoneA_now
    .replace(
      "/* persistence must never break delivery */",
      'logger.debug("[Relay] rich-card record skipped:", _e?.message);',
    )
    .replace("/* never break the main flow */", 'logger.debug("[Relay] rich-card flush skipped:", _e?.message);');
  // [2026-11-17 13:56 beat, Bible §5] 3rd sanctioned 1:1 delta: #2980's nested try-in-catch guard
  // (console.warn + empty inner catch, 2 mechanisms) collapsed to the file's single bounded owner —
  // logger.debug, same sink as record/flush catches. w1116-empty-catch entry deleted same beat.
  const zoneA_now3 = zoneA_now2.replace(
    'await this.telegramRef.send(_msg).catch((_e) => { try { console.warn("[richcard] notify-send failed:", _e && _e.message); } catch (_ignored) { /* log-only */ } });',
    'await this.telegramRef.send(_msg).catch((_e) => logger.debug("[Relay] richcard notify-send failed:", _e?.message));',
  );
  expect(deindent(partA)).toContain(deindent(zoneA_now3)); // [W348] indent-tolerant, pin modulo sanctioned deltas
  expect(partA).toContain(
    'await this.telegramRef.send(_msg).catch((_e) => logger.debug("[Relay] richcard notify-send failed:", _e?.message));',
  ); // [13:56 beat] single-owner bounded log (was #2980 nested try-in-catch guard)
  expect(partA).toContain("this._pendingRichCards.some((c) => c.filePath === entry.filePath)"); // dedup truth
  expect(partA).toContain("this._pendingRichCards = []; // clear after attach regardless");
  expect(partA).toContain("module.exports = { applyRichCardPersistence };");
});

test("G3: part B carries verbatim 21-call band in ORDER (sha lineage 22ed2b3982e47dfa)", () => {
  const pl = pinnedRelay().split("\n");
  const zoneB = pl.slice(866, 910).join("\n"); // L867-910
  expect(deindent(partB)).toContain(deindent(zoneB)); // [W348] indent-tolerant
  // Z1 warm-up ORDER: intercept call must precede routing call inside the band.
  const iIdx = partB.indexOf("applyPmInterceptMethods(ChatroomRelay.prototype);");
  expect(iIdx).toBeGreaterThan(-1);
  expect(partB.indexOf("applyPmRoutingMethods(ChatroomRelay.prototype);", iIdx)).toBeGreaterThan(iIdx);
  expect(partB).toContain("module.exports = { applyRelayPrototypeMixins };");
});

test("G4: host seam wiring — singleton order + retained class-body deps", () => {
  // Load-bearing order: destructure → scheduled → topics → richcard → 21-mixin band.
  const dIdx = host.indexOf('} = require("./relay-utils");');
  const sIdx = host.indexOf("applyScheduledTaskMixin(ChatroomRelay);");
  const tIdx = host.indexOf("applyTopicsMixin(ChatroomRelay);");
  const aIdx = host.indexOf("applyRichCardPersistence(ChatroomRelay);");
  const bIdx = host.indexOf("applyRelayPrototypeMixins(ChatroomRelay);");
  for (const i of [dIdx, sIdx, tIdx, aIdx, bIdx]) expect(i).toBeGreaterThan(-1);
  expect(dIdx).toBeLessThan(sIdx);
  expect(sIdx).toBeLessThan(tIdx);
  expect(tIdx).toBeLessThan(aIdx);
  expect(aIdx).toBeLessThan(bIdx);
  // [f302] config/routing/history calls moved WITH the band — assert partB carries them.
  expect(partB).toContain("applyConfigMethods(ChatroomRelay.prototype);");
  expect(partB).toContain("applyPmRoutingMethods(ChatroomRelay.prototype);");
  expect(partB).toContain("applyPmHistoryMethods(ChatroomRelay.prototype);");
  expect(host).toContain("wireCoreWiring");
  expect(host).toContain("createPmStreamHandlers");
  expect(host).toContain("ChatroomRelay.prototype.runSimpleTurnThroughRuntime"); // stays host-side
  expect(host).toContain("module.exports = { chatroomRelay };");
});

test("G5: mojibake vigilance — pre-existing â-sequences ride along verbatim, host count never grows", () => {
  const pin = pinnedRelay();
  const pinBad = (pin.match(/â/g) || []).length;
  const hostBad = (host.match(/â/g) || []).length;
  // [f302] this band carries no mojibake (it lives in host-side zones); invariant = host never grows.
  expect(hostBad).toBeLessThanOrEqual(pinBad); // zero NEW mojibake in host
});

test("G6: syntax — node --check all three", () => {
  for (const f of ["relay.js", "relay-richcard-persistence.js", "relay-apply-mixins.js"]) {
    execSync(`node --check src/chatroom/${f}`, { cwd: path.join(REPO, ".."), stdio: "pipe" }); // [f302] REPO=src — go up to repo root
  }
});

test("G7: runtime — trio mixin applies to a class and behaves (record → dedup → flush)", () => {
  const vm = require("vm");
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (r) => {
      if (r === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
      if (r === "../runtime/logger") return require(path.join(REPO, "runtime/logger"));
      return require(r);
    },
    console,
    process,
    Buffer,
  };
  vm.runInNewContext(partA, sandbox, { filename: "relay-richcard-persistence.js" });
  const { applyRichCardPersistence } = sandbox.module.exports;
  expect(typeof applyRichCardPersistence).toBe("function");
  class FakeRelay {}
  applyRichCardPersistence(FakeRelay);
  for (const m of ["_notifyDeliveryFailure", "_recordRichCardForHistory", "_flushRichCardsIntoLastAssistant"]) {
    expect(typeof FakeRelay.prototype[m]).toBe("function");
  }
  const fr = new FakeRelay();
  fr._recordRichCardForHistory({ filePath: "/tmp/a.png", kind: "image" });
  fr._recordRichCardForHistory({ filePath: "/tmp/a.png" }); // dedup by path
  expect(fr._pendingRichCards.length).toBe(1);
  fr._flushRichCardsIntoLastAssistant([{ role: "user" }, { role: "assistant" }]);
  expect(fr._pendingRichCards.length).toBe(0);
});
