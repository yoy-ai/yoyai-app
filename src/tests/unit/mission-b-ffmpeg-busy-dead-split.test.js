// mission-b-ffmpeg-busy-dead-split.test.js — [MISSION-B 2026-11-12]
// Closes the R1/R4/R5 "voice engine busy" recurrence family at the FFMPEG
// layer (the manager layer has its own state machine pins in
// mission-b-whisper-state-machine.test.js — separate file, no overlap).
//
// Root cause (phase-1 audit, ~/YOY/shared-knowledge/research/mission-B-stt-roots.md):
//   a TIMEOUT-shaped exec failure was indistinguishable from a DEAD binary,
//   so a loaded machine (AME full-gate forks) blacklisted a healthy ffmpeg
//   for 45s → every press toasted "busy" → 5th recurrence.
// The fix: ONE classification authority. Timeout-shape = busy (engine kept,
// honest retry-later, NEVER blacklisted). Positive death evidence only
// (ENOENT / dyld / bad CPU / EACCES / unknown non-timeout exec failure)
// keeps the proven self-heal: mark dead -> re-resolve -> one retry.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const espree = require("espree");

const { classifyFfmpegFailure } = require("../../ipc/ffmpeg-resolver.js");

const REPO = path.resolve(__dirname, "..", "..", "..");
const sttSrc = fs.readFileSync(path.join(REPO, "src", "ipc", "stt-local-transcribe.js"), "utf8");
const resSrc = fs.readFileSync(path.join(REPO, "src", "ipc", "ffmpeg-resolver.js"), "utf8");

// [2026-11-17] Comment-immune call census. espree is ALREADY a repo owner
// (helpers/silent-catch-ast.js) so this introduces no second parser.
// Why: this suite asserted `!/markFfmpegDead\s*\(/.test(src)` over raw text, and the
// 2026-11-09 blame-reversal write-up in stt-local-transcribe.js contains the PROSE
// sentence "the OLD code blamed the ENGINE: markFfmpegDead() on a perfectly healthy
// binary". That sentence satisfied the regex, so a COMMENT changed a guard verdict —
// the same class as #3372's G5 quoted-comment burn. A comment emits no CallExpression
// node, so structure is the only honest place for this invariant to live.
function callSites(src) {
  const ast = espree.parse(src, { ecmaVersion: 2022, sourceType: "script", range: true, loc: true });
  const out = [];
  (function walk(node) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "CallExpression" && node.callee && node.callee.type === "Identifier") {
      out.push({ name: node.callee.name, line: node.loc.start.line, start: node.range[0] });
    }
    for (const k of Object.keys(node)) {
      if (k === "loc" || k === "range" || k === "parent") continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === "string") walk(v);
    }
  })(ast);
  return out;
}

describe("Mission B — classifyFfmpegFailure: timeout shape is busy, never dead", () => {
  it("exec timeout (killed on the window) is busy", () => {
    assert.strictEqual(classifyFfmpegFailure({ killed: true, signal: "SIGTERM", message: "Command failed after 15000ms" }), "busy");
    assert.strictEqual(classifyFfmpegFailure({ killed: true, signal: "SIGKILL", message: "killed" }), "busy");
    assert.strictEqual(classifyFfmpegFailure({ signal: "SIGTERM", message: "" }), "busy");
  });

  it("timeout-word failures are busy", () => {
    assert.strictEqual(classifyFfmpegFailure(new Error("command timed out after 15s")), "busy");
    assert.strictEqual(classifyFfmpegFailure({ code: "", message: "process hit its timeout window" }), "busy");
  });

  it("spawn-level resource exhaustion (loaded machine) is busy", () => {
    assert.strictEqual(classifyFfmpegFailure({ code: "EAGAIN", message: "spawn EAGAIN" }), "busy");
    assert.strictEqual(classifyFfmpegFailure({ code: "EMFILE", message: "EMFILE: too many open files" }), "busy");
    assert.strictEqual(classifyFfmpegFailure({ code: "ENFILE", message: "ENFILE" }), "busy");
    assert.strictEqual(classifyFfmpegFailure({ code: "ETIMEDOUT", message: "spawn ETIMEDOUT" }), "busy");
  });

  it("positive death evidence is dead", () => {
    assert.strictEqual(classifyFfmpegFailure({ code: "ENOENT", message: "spawn ffmpeg ENOENT" }), "dead");
    assert.strictEqual(classifyFfmpegFailure(new Error("dyld[123]: Library not loaded: @rpath/lib.1.dylib")), "dead");
    assert.strictEqual(classifyFfmpegFailure(new Error("bad CPU type in executable")), "dead");
    assert.strictEqual(classifyFfmpegFailure({ code: "EACCES", message: "spawn EACCES" }), "dead");
    assert.strictEqual(classifyFfmpegFailure({ code: "ENOEXEC", message: "ENOEXEC" }), "dead");
  });

  it("unknown non-timeout exec failure stays suspect-dead (pre-existing self-heal default)", () => {
    assert.strictEqual(classifyFfmpegFailure({ code: 1, killed: false, message: "Command failed" }), "dead");
    assert.strictEqual(classifyFfmpegFailure(undefined), "dead");
    assert.strictEqual(classifyFfmpegFailure({}), "dead");
  });
});

describe("Mission B — busy verdict never reaches markFfmpegDead (source pins)", () => {
  it("classifier is imported and called in the self-heal path", () => {
    assert.ok(sttSrc.includes("classifyFfmpegFailure"), "classifier wired into stt-local-transcribe");
    assert.ok(resSrc.includes("function classifyFfmpegFailure"), "single authority lives in the resolver");
    assert.ok(resSrc.includes("classifyFfmpegFailure,"), "classifier exported");
  });

  it("[MISSION-B 2026-11-13] blacklist deleted: busy verdict returns before any engine action, zero markFfmpegDead", () => {
    const calls = callSites(sttSrc);
    const verdict = calls.find((c) => c.name === "classifyFfmpegFailure");
    const iBusyTag = sttSrc.indexOf("[STT-BUSY-NOT-DEAD]");
    assert.ok(verdict, "classification CALL present");
    assert.ok(iBusyTag > verdict.start, "busy path returns before any further engine action");
    // Report offending LINES, not a boolean — a bare `false` told nobody where.
    const deadAfterVerdict = calls.filter((c) => c.name === "markFfmpegDead" && c.start > verdict.start);
    assert.deepStrictEqual(
      deadAfterVerdict.map((c) => `L${c.line}`),
      [],
      "no markFfmpegDead CALL after the verdict (busy is never death) — prose comments cannot satisfy this",
    );
  });

  it("busy return is honest: retryable, zero optIn (never nags a download)", () => {
    assert.ok(sttSrc.includes("busy: true"), "busy flag present");
    assert.ok(sttSrc.includes("retryable: true"), "retryable flag present");
    assert.ok(sttSrc.includes("warming up under heavy load"), "honest human message");
  });

  it("existing blame-reversal gates intact (C953 pins still hold)", () => {
    // [2026-11-17 DEDUPE] This line pinned the literal `audioBuffer.length < 200`, which the
    // _isRecordingHusk() extraction MOVED — it now reads `b.length < 200` inside a named owner.
    // stt-busy-storm-fix.test.js S1a/S1b already own these gates BEHAVIOURALLY (husk buffer never
    // touches the engine), so the text pin here was a SECOND owner of one fact: it reds on a pure
    // relocation and teaches nothing. Pin the OWNER and its threshold, which is the level the
    // invariant actually lives at.
    // Threshold captured and compared NUMERICALLY, not grepped as a substring:
    // /b\.length < 200/ also matches "b.length < 20000", so a widened gate passed the
    // first draft of this pin (mutation-tested). 200 vs 20000 must not be the same pin.
    const husk = sttSrc.match(/function _isRecordingHusk\(b\)\s*\{[^}]*b\.length < (\d+)/);
    assert.ok(husk, "husk gate owned once (_isRecordingHusk)");
    assert.strictEqual(Number(husk[1]), 200, "sub-200B husk threshold intact");
    assert.ok(sttSrc.includes("_badRecording"), "blame-reversal gate untouched");
    assert.ok(sttSrc.includes("engine healthy, not blacklisted"), "recording-error path untouched");
  });
});
