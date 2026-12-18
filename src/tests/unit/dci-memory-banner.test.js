const { readFileSync } = require("fs");
const path = require("path");

// ── Source-level guard (2026-09-26; re-pinned [AME C293W] after extraction) ──
// ROOT CAUSE: the DCI memory block is injected as a SEPARATE `role:"user"`
// string (2026-09-26) — never a user message. Every other defence (markers,
// leak-hold, save-path sanitize, renderer guard) only protects the OUTBOUND
// echo direction. Nothing stopped the model from reading the block as a SECOND
// user turn glued to the user's own message — reported live by Boss via Hugo.
// The inbound banner makes attribution unambiguous. This test stops a future
// edit from silently dropping it.
// [AME C293W] construction moved to src/runtime/sdk/dci-mem-block.js —
// content pins now scan the module; structural wiring pin stays on agent.js.
describe("DCI memory inbound-attribution banner (2026-09-26)", () => {
  const agentSrc = readFileSync(path.join(__dirname, "../../runtime/sdk/agent.js"), "utf-8");
  const modSrc = readFileSync(path.join(__dirname, "../../runtime/sdk/dci-mem-block.js"), "utf-8");

  test("banner constant exists", () => {
    expect(agentSrc).toContain("dci-mem-block"); // wiring intact (require + call)
    expect(modSrc).toContain("DCI_MEM_BANNER");
  });

  test("banner states it is system-injected and NOT written by the user", () => {
    expect(modSrc).toMatch(/SYSTEM-INJECTED INTERNAL CONTEXT/);
    expect(modSrc).toMatch(/NOT part of the user's message/);
    expect(modSrc).toMatch(/NOT written by the user/);
  });

  test("banner forbids quoting / echoing / mentioning the block", () => {
    expect(modSrc).toMatch(/Never quote, summarise, echo or mention this block/);
  });

  test("injected content is OPEN + banner + payload + CLOSE", () => {
    // [C293W] behavioural pin — stronger than a source regex: build a real
    // block and verify marker/banner/payload ordering end-to-end.
    const { buildDciMemBlockText, DCI_MEM_OPEN, DCI_MEM_CLOSE } = require("../../runtime/sdk/dci-mem-block");
    const block = buildDciMemBlockText("PAYLOAD-X");
    expect(block.startsWith(DCI_MEM_OPEN + "\n")).toBe(true);
    expect(block).toContain("SYSTEM-INJECTED INTERNAL CONTEXT");
    expect(block).toContain("PAYLOAD-X");
    expect(block.endsWith("\n" + DCI_MEM_CLOSE)).toBe(true);
    const openAt = block.indexOf(DCI_MEM_OPEN);
    const bannerAt = block.indexOf("SYSTEM-INJECTED");
    const payloadAt = block.indexOf("PAYLOAD-X");
    const closeAt = block.indexOf(DCI_MEM_CLOSE);
    expect(openAt).toBeLessThan(bannerAt);
    expect(bannerAt).toBeLessThan(payloadAt);
    expect(payloadAt).toBeLessThan(closeAt);
  });

  test("markers unchanged (must stay in sync with relay sanitizers)", () => {
    expect(modSrc).toContain('const DCI_MEM_OPEN = "[[INTERNAL-MEMORY-CONTEXT]]"');
    expect(modSrc).toContain('const DCI_MEM_CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]"');
  });
});
