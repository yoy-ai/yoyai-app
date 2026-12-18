/**
 * r42 — relay-context-methods split guard (AME Cycle 36)
 *
 * Split lineage: relay-ai-methods.js (46,633B/1,002 lines, apply-mixin form)
 * carried six proto methods. The context family (generateSessionSummary,
 * _saveContextSnapshot, _autoContextReset — session summary Tier 2, WARRIOR_
 * WAKEUP.md snapshot writer, auto context reset) was extracted byte-verbatim
 * (L364-677 of the 6b4b5e87 blob) to relay-context-methods.js, wired from
 * inside applyAIMethods() — same prototype-mixin house style as C10
 * (creative-media) and C33 (relay-slash-topic). All consumers call via this.*
 * on the ChatroomRelay prototype, so relay.js needs zero changes.
 *
 * Why guards: the r13 text contract still pins BOTH zai-coding clamp sites to
 * relay-ai-methods.js — they live in callAI/callAIWithTools which STAYED in
 * the main file. G5 below locks that decision boundary. The C35 lesson
 * (getFormattedStatus silently dropped by an export rewrite) is why every
 * split now ships with an export + wiring + runtime-triple lock.
 */
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

describe("r42: relay-context-methods split (C36)", () => {
  const mainPath = path.join(__dirname, "../../chatroom/relay-ai-methods.js");
  const partPath = path.join(__dirname, "../../chatroom/relay-context-methods.js");
  const main = fs.readFileSync(mainPath, "utf8");
  const part = fs.readFileSync(partPath, "utf8");

  it("G1: applyAIMethods wires the part (text contract)", () => {
    expect(main).toContain('require("./relay-context-methods").applyContextMethods(proto);');
  });

  it("G2: zone pin — sha256 of the extracted zone [re-based 2026-11-16 onto the fs single-owner conversion (beat 0834, debt 5.0)]", () => {
    // Pin lineage: C768 monolith blob (6b4b5e87 L364-677) -> last-touch git blob
    // 55dbee965 (W1110 comment sweep, 2026-11-11) -> sha256 of the zone text.
    // Re-base reason (measured, not assumed): the 2026-11-14 W1110-A59 sweep replaced
    // the 6 comment-only catches that 55dbee965 had only ANNOTATED with ONE bounded
    // owner (_ctxTrail), and collapsed the two hand-copied history-read blocks into
    // _readHistoryMessages. The zone therefore no longer byte-equals the 55dbee965
    // blob BY DESIGN, so a byte-containment pin would have pinned the debt in place and
    // blocked every future payment — the exact trap the A59 pins documented against
    // themselves. A content digest keeps the property this pin exists for: ANY further
    // drift of the zone fails the build, and re-pinning stays a conscious act that has
    // to write its justification down. Bonus: it needs no git (was a `git show` dep).
    // Re-base 2026-11-16 (beat 0834): 11 detect-non-literal-fs-filename warnings -> 5
    // in-scope fs single owners (_noNul-guarded, #3232 idiom); zone still 298 lines,
    // semantics unchanged (explicit utf8 drops only — it is fs's default).
    const lines = part.split("\n");
    const bi = lines.findIndex((l) => l.includes("Generate session summary (Tier 2)"));
    const mei = lines.findIndex((l) => l.includes("module.exports"));
    let ei = -1;
    for (let i = mei - 1; i > bi; i--)
      if (/^  \}/.test(lines[i])) {
        ei = i;
        break;
      }
    const zone = lines.slice(bi, ei + 1).join("\n");
    expect(zone.startsWith("  // Generate session summary (Tier 2) from older messages")).toBe(true);
    expect(zone.endsWith("  };")).toBe(true);
    expect(zone.split("\n").length).toBe(298);
    expect(crypto.createHash("sha256").update(zone).digest("hex")).toBe(
      "cd2dcd1f20c99ac9d2d03eef61243c80cdfe12dceb2890615a5f443e3e8f0b44",
    );
  });

  it("G3: extraction is real — context family no longer defined in main", () => {
    for (const m of ["proto.generateSessionSummary =", "proto._saveContextSnapshot =", "proto._autoContextReset ="]) {
      expect(main).not.toContain(m);
    }
  });

  it("G4: runtime smoke — both mixins together mount all six methods", () => {
    const { applyAIMethods } = require(mainPath);
    const { applyContextMethods } = require(partPath);
    function Relay() {}
    applyAIMethods(Relay.prototype); // order matters: part is wired from inside applyAIMethods
    applyContextMethods(Relay.prototype);
    for (const m of [
      "callAI",
      "logFailure",
      "callAIWithTools",
      "generateSessionSummary",
      "_saveContextSnapshot",
      "_autoContextReset",
    ]) {
      expect(typeof Relay.prototype[m]).toBe("function");
    }
  });

  it("G5: zai-coding clamp contract boundary — both logger.warn sites stay in main (r13 synergy)", () => {
    // The clamps live in callAI/callAIWithTools which remained in the main file.
    // If a future split moves them, r13-zai-clamp.test.js must be evolved IN THE
    // SAME commit — this guard fires first with a clearer message.
    expect((main.match(/logger\.warn\("\[RELAY(-TOOLS)?\] zai-coding clamp/g) || []).length).toBe(2);
    expect(part).not.toContain("zai-coding clamp");
  });

  it("G6: part export shape (module.exports carries applyContextMethods)", () => {
    const exp = part.match(/module\.exports = \{[\s\S]*?\};/);
    expect(exp).not.toBeNull();
    expect(exp[0]).toContain("applyContextMethods");
  });
});
