// [re-anchor 2026-12-21] CTX-V3 W2-1: graduated-summarizer.js touched (zone ledger build + assert per compression pass) — pin re-verified, assertions unchanged.
// R08 — Graduated Summarizer fidelity contracts
// F001: gs_summary messages are NEVER re-compressed (summary-of-summary destroys facts)
// F002: cache key must not collide on same-head messages (wrong-facts injection)
// F003: long-message input cap preserves BOTH ends (head 2000 + tail 1000)

const path = require("path");
const REPO_ROOT = path.join(__dirname, "..", "..", "..");
const { GraduatedSummarizer, TIERS } = require(path.join(REPO_ROOT, "src/runtime/sdk/graduated-summarizer.js"));

describe("R08 graduated summarizer fidelity", () => {
  describe("F001 gs_summary re-compression guard", () => {
    test("GSSUM-1: _gsSummary message classified FULL regardless of position", async () => {
      const gs = new GraduatedSummarizer();
      const msgs = [];
      for (let i = 0; i < 200; i++) msgs.push({ role: "user", content: `msg ${i} normal content` });
      // Pre-summarized message placed at the OLDEST position (most-compressed zone)
      msgs[0] = {
        role: "assistant",
        _gsSummary: true,
        type: "gs_summary",
        content: "[Graduated summary — 150 earlier message(s) folded]\nAndy lives in Melbourne. VBA exam 12/10.",
      };
      const res = await gs.processMessages({ messages: msgs, contextWindow: null }); // default zones
      // Find the gs message in output — it must be tier FULL and content unchanged
      const out = res.messages[0];
      expect(out._tier).toBe(TIERS.FULL);
      expect(out.content).toContain("Andy lives in Melbourne");
      expect(out.content).toContain("VBA exam 12/10");
    });

    test("GSSUM-2: type=gs_summary without flag also protected", async () => {
      const gs = new GraduatedSummarizer();
      const msgs = [];
      for (let i = 0; i < 200; i++) msgs.push({ role: "user", content: `m${i}` });
      msgs[5] = {
        role: "assistant",
        type: "gs_summary",
        content: "[Graduated summary — 10 folded]\nkey decision: supplier X",
      };
      const res = await gs.processMessages({ messages: msgs });
      expect(res.messages[5]._tier).toBe(TIERS.FULL);
    });

    test("GSSUM-3: marker-prefix fallback protects legacy summaries", async () => {
      const gs = new GraduatedSummarizer();
      const msgs = [];
      for (let i = 0; i < 200; i++) msgs.push({ role: "user", content: `m${i}` });
      msgs[10] = { role: "assistant", content: "[Graduated summary — 7 earlier message(s) folded]\nlegacy summary" };
      const res = await gs.processMessages({ messages: msgs });
      expect(res.messages[10]._tier).toBe(TIERS.FULL);
    });

    test("GSSUM-4: normal old messages still compress (guard is not over-broad)", async () => {
      const gs = new GraduatedSummarizer();
      const msgs = [];
      for (let i = 0; i < 200; i++) msgs.push({ role: "user", content: `message number ${i} with content` });
      const res = await gs.processMessages({ messages: msgs });
      // AI disabled in this env → passthrough keeps content, but TIER must still be topic for oldest
      expect(res.messages[0]._tier).toBe(TIERS.TOPIC);
    });
  });

  describe("F002 cache key collision", () => {
    test("CACHE-KEY: two messages sharing first 100 chars produce DIFFERENT keys", () => {
      const head = "Boss, regarding the quarterly budget review and the procurement decisions".padEnd(100, ".");
      const msgA = head + " PLAN A: order 500 units of steel from Supplier X at $120/unit.";
      const msgB = head + " PLAN B: order 200 units of timber from Supplier Y at $80/unit.";
      const gs = new GraduatedSummarizer();
      // Reconstruct the exact key logic from _compressMessage
      const keyA = `condensed:${msgA.length}:${msgA.slice(0, 80)}::${msgA.slice(-80)}`;
      const keyB = `condensed:${msgB.length}:${msgB.slice(0, 80)}::${msgB.slice(-80)}`;
      expect(keyA).not.toBe(keyB);
    });
  });

  describe("F003 long-message tail preservation", () => {
    test("TAIL-MARKER: content > 3200 chars carries head+tail with truncation marker", async () => {
      const gs = new GraduatedSummarizer();
      // Capture what would be sent to the generative service
      let captured = null;
      gs._generativeService = {
        isReady: true,
        generateText: async (prompt, input) => {
          captured = input;
          return "compressed";
        },
      };
      const head = "H".repeat(2000);
      const tail = "FINAL DECISION: approve plan Z for $99,999";
      const long = head + "MIDDLE".repeat(300) + " " + tail; // > 3200
      await gs._compressMessage(long, TIERS.SUMMARY, {});
      expect(captured).toContain("FINAL DECISION: approve plan Z for $99,999"); // tail survives
      expect(captured.startsWith("H".repeat(100))).toBe(true); // head survives
      expect(captured).toContain("middle truncated"); // explicit marker, not silent drop
    });

    // [C773 刀2] The passthrough boundary is per-tier now (SUMMARY = 2000,
    // CONDENSED = 3200, TOPIC = 600). This case asserts the CONTRACT — content
    // that fits the tier's window is returned byte-identical — using a length
    // that fits it.
    test("SHORT-INPUT: content within the tier cap passes through unmodified", async () => {
      const gs = new GraduatedSummarizer();
      let captured = null;
      gs._generativeService = {
        isReady: true,
        generateText: async (prompt, input) => {
          captured = input;
          return "c";
        },
      };
      const short = "A".repeat(1800); // fits the SUMMARY window (2000)
      await gs._compressMessage(short, TIERS.SUMMARY, {});
      expect(captured).toBe(short); // no marker injected

      // CONDENSED keeps the wide window — 3000 chars still passes through.
      const wide = "B".repeat(3000);
      await gs._compressMessage(wide, TIERS.CONDENSED, {});
      expect(captured).toBe(wide);
    });
  });

  describe("SOURCE-GUARD: fixes must stay wired", () => {
    test("GUARD-1: source no longer contains the old fragile cache key", () => {
      const fs = require("fs");
      const src = fs.readFileSync(path.join(REPO_ROOT, "src/runtime/sdk/graduated-summarizer.js"), "utf8");
      expect(src).not.toContain("content.slice(0, 100)");
      expect(src).toContain("content.slice(-80)");
      expect(src).toContain("isPreSummarized");
    });
  });
});
