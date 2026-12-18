/**
 * [a5 chat:shapes-table-list-codeblock — contract fix, replaces reverted heuristic #4413]
 *
 * ROOT CAUSE (launch-backlog row 347, doctrine clauses a+c):
 *   default-soul.js (the always-injected soul prompt, assembled at
 *   system-prompt-builder.js:201 via YOY_DEFAULT_SOUL) carries ZERO code-formatting
 *   contract: grep for code|markdown|fence across its 81 lines returns 0 hits. Models
 *   are therefore free to emit code WITHOUT fences, and marked.parse (CommonMark,
 *   renderer/stream-done path) renders a bare `const x = 5;` as a prose paragraph.
 *   The real defect is the upstream contract gap, not the renderer.
 *
 *   The #4413 keyword heuristic guessed prose-vs-code in the renderer and rewrote
 *   model output — rejected as a per-format special case (revert #4416 fa9623894).
 *
 * FIX: a renderer-level OUTPUT CONTRACT in the system prompt: "Wrap every code
 *   snippet in triple-backtick fences." Renderer does zero guessing; contract is
 *   testable without a provider key (pure string assertions on the builder output).
 */
const { buildSystemPrompt } = require("../../runtime/sdk/system-prompt-builder.js");
const { YOY_DEFAULT_SOUL } = require("../../runtime/sdk/default-soul.js");

describe("a5 code-fence output contract", () => {
  it("YOY_DEFAULT_SOUL itself carries no code fence contract (proves the gap lived upstream)", () => {
    expect(/```|code block|code snippet|fence/i.test(YOY_DEFAULT_SOUL)).toBe(false);
  });

  it("contract: assembled system prompt requires fenced code output (ROOT CAUSE fix)", () => {
    const sys = buildSystemPrompt({
      provider: "openai",
      model: "gpt-test",
      userName: "Boss",
      dataDir: "/tmp/a5-fence-contract-does-not-exist",
    });
    expect(typeof sys).toBe("string");
    expect(sys).toMatch(/triple backticks|fenc/i);
    expect(sys).toMatch(/code/i);
    expect(sys).toMatch(/fenc[\s\S]{0,200}code|code[\s\S]{0,200}fenc/i);
  });

  it("renderer heuristic stays deleted — no renderer file guesses prose-vs-code (clause c)", () => {
    const fs = require("fs");
    const path = require("path");
    const streamDone = fs.readFileSync(path.join(__dirname, "../../renderer/js/index-inline-stream-done.js"), "utf8");
    expect(streamDone.includes("_sdFenceUnfencedCode")).toBe(false);
    expect(/SD-HEURISTIC-FENCE|guess.*code|unfencedCode/i.test(streamDone)).toBe(false);
  });
});
