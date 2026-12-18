/**
 * Embedding Pipeline — chunking contract tests
 *
 * These tests drive the REAL production chunker
 * (src/runtime/file-agent/chunker.js). The previous version of this file
 * re-implemented the chunking algorithm locally and asserted against that
 * copy, so it could never catch a regression in production code.
 *
 * The pure-JS fallback path is tested directly: it is what runs on every
 * machine without Chonkie installed, and it is deterministic (no Python
 * subprocess), so these assertions can actually bite.
 */

import { describe, it, expect } from "vitest";
import chunker from "../../runtime/file-agent/chunker.js";

const { chunkText, _fallbackChunk, _hardSplit } = chunker;

const MAX = 1500; // explicit char budget used by these tests

describe("chunker — exported API", () => {
  it("exposes the real chunker entry points", () => {
    expect(typeof chunkText).toBe("function");
    expect(typeof _fallbackChunk).toBe("function");
    expect(typeof _hardSplit).toBe("function");
    expect(typeof chunker.warmUp).toBe("function");
  });

  it("chunkText returns no chunks for empty and null input", async () => {
    await expect(chunkText("")).resolves.toEqual({ chunks: [], chunkType: "single" });
    await expect(chunkText(null)).resolves.toEqual({ chunks: [], chunkType: "single" });
  });

  it("chunkText keeps short text as one unsplit chunk", async () => {
    const res = await chunkText("Hello world");
    expect(res.chunkType).toBe("single");
    expect(res.chunks).toEqual(["Hello world"]);
  });
});

describe("chunker — fallback splitting (no Chonkie)", () => {
  it("returns an empty array for empty and null input", () => {
    expect(_fallbackChunk("")).toEqual([]);
    expect(_fallbackChunk(null)).toEqual([]);
  });

  it("returns text unchanged when it fits the budget", () => {
    expect(_fallbackChunk("Hello world", MAX)).toEqual(["Hello world"]);
  });

  it("splits on paragraph boundaries and respects maxChars", () => {
    const paragraphs = Array.from(
      { length: 5 },
      (_, i) => "Paragraph " + (i + 1) + " content. " + "x".repeat(300),
    ).join("\n\n");
    const chunks = _fallbackChunk(paragraphs, MAX);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX);
    }
  });

  it("hard-splits one oversized paragraph with no blank-line boundaries", () => {
    const noBoundaries = "a".repeat(5000);
    const chunks = _fallbackChunk(noBoundaries, MAX);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX);
    }
    // Nothing dropped: every character survives the hard split
    expect(chunks.join("").length).toBe(5000);
  });

  it("hard split never loses non-whitespace characters", () => {
    const text = "word ".repeat(600).trim();
    expect(text.length).toBeGreaterThan(MAX);
    const pieces = _hardSplit(text, MAX);
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(MAX);
    }
    expect(pieces.join(" ").replace(/\s+/g, "")).toBe(text.replace(/\s+/g, ""));
  });

  it("handles David's crash case — 4000+ char security plan", () => {
    const sections = [
      "## Executive Summary\n\n6 key decisions from Boss, all incorporated. This plan transforms the security tab from a flat list of toggles into a clean tiered permission model where Safe Mode equals full YOY power, and each unlock is a separate independent choice. The visual order from top to bottom is Safe Mode toggle, File Access, Desktop Automation, Browser Control with two options, App Control with on-demand scanning, MCP Plugins with per-plugin control, Confirmation and Safety settings, and finally Shell Commands at the very bottom as the most dangerous permission that requires the most deliberate action to enable.",
      "## 1. Security Tab — New UI Layout\n\nVisual Order top to bottom. SAFE MODE ON OFF toggle. Recommended Full YOY power zero PC access. OFF AI Agent Mode Unlock PC access below. WHEN SAFE MODE OFF the following sections appear. FILE ACCESS toggle for reading and writing files outside YOY workspace. DESKTOP AUTOMATION toggle for mouse keyboard screen capture and launching apps. Does NOT include shell commands or app control. Mac and Windows accessibility permission notice shown. BROWSER CONTROL toggle with 2 options when enabled. Option 1 YOY Browser Playwright isolated browser not your browser best for research forms reading. Option 2 Your Browser controls your real Chrome Safari Edge requires Desktop Automation ON best for Gmail Docs logged in sites. APP CONTROL toggle for controlling installed apps via CLI. Requires Desktop Automation ON. When ON shows Scan Available Apps button. Lists CLI capable apps with Enable Disable toggles. Non CLI apps shown as Not controllable.",
      "## 2. Security Config Object New Schema\n\nlockedMode true recommended. fileAccess false default. desktopAutomation false default for mouse keyboard screen only. inputControl false derived equals desktopAutomation. screenCapture false derived equals desktopAutomation. softwareControlApps false default. appControl false derived equals desktopAutomation AND softwareControlApps. shell false INDEPENDENT separate lock not bundled with anything. browserControl false default. browserMode isolated or user string. mcpPlugins false NEW separate MCP lock independent gate for all MCP tools. Derived Rules computed not stored include inputControl equals desktopAutomation and screenCapture equals desktopAutomation and appControl equals desktopAutomation AND softwareControlApps. Shell is fully independent can be ON when DA is OFF and vice versa.",
      "## 3. Tools Gating Matrix\n\nSafe Mode lockedMode true provides 37 plus tools available including Web backend only web search open url fetch mode web search google web get text web get html web extract links web wait for. Files YOY workspace only read file save file list directory. Memory and Knowledge memory read memory write memory query recall context query knowledge list knowledge ingest files copy to works compare files case file. Documents create document create pdf create spreadsheet create chart generate report fill pdf form merge pdfs list pdf fields read spreadsheet update spreadsheet. Creative generate image edit image create diagram drawio create svg create diagram create 3d model. Research and Planning research topic research hub plan project track progress get active plan challenge decision review code manage schedule. System yoy health check local ai check systems. Blocked in Safe Mode includes shell exec mouse keyboard screen tools browser automation Playwright or user browser app control MCP tools voice tools deleted entirely open url works in fetch only mode backend no visible browser window.",
      "## 4. Browser Control 2 Option Architecture\n\nOption 1 YOY Browser Playwright Isolated. How YOY built in Playwright browser completely isolated from user data. Meta tool automate browser which LLM calls and browser tools inject into session. Security No access to user passwords sessions or history. When locked automate browser meta tool removed from tool list entirely so LLM cannot even see it. Option 2 Your Browser App Control. How YOY uses App Control system to drive users real Chrome Safari or Edge browser. Meta tool control user browser which LLM calls and creates CLI harness for detected browser. Detection on demand when user selects Option 2 in security settings. Security YOY can see active tabs use logged in sessions so user is warned explicitly about this capability. Prerequisites Desktop Automation ON and Software Control ON both required before Option 2 becomes available. When locked control user browser meta tool is removed and Option 2 greys out in the UI with a message explaining the prerequisites needed.",
    ];
    const massiveMessage = sections.join("\n\n");
    expect(massiveMessage.length).toBeGreaterThan(2000);

    const chunks = _fallbackChunk(massiveMessage, MAX);

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX);
    }

    // No content silently dropped (whitespace at cut points aside)
    const sourceChars = massiveMessage.replace(/\s+/g, "").length;
    const chunkChars = chunks.reduce((sum, c) => sum + c.replace(/\s+/g, "").length, 0);
    expect(chunkChars).toBe(sourceChars);
  });

  it("preserves content across chunks (no data loss)", () => {
    const text = "First paragraph here. \n\nSecond paragraph here. \n\nThird paragraph here.";
    const chunks = _fallbackChunk(text.repeat(200), MAX);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const reunited = chunks.join(" ");
    expect(reunited).toContain("First paragraph here.");
    expect(reunited).toContain("Third paragraph here.");
  });

  it("handles CJK text with no spaces without exceeding the budget", () => {
    const cjkText = "这是一个测试。".repeat(400); // ~2800 chars, no spaces at all
    expect(cjkText.length).toBeGreaterThan(MAX);
    const chunks = _fallbackChunk(cjkText, MAX);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX);
    }
  });

  it("handles mixed language text", () => {
    const mixed = "Hello world. 这是中文. Japanese テスト. Korean 안녕. ".repeat(60);
    const chunks = _fallbackChunk(mixed, MAX);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX);
    }
  });
});
