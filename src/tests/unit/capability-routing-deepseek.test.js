/**
 * Capability routing vs what the provider actually documents.
 *
 * The Boss asked for DeepSeek "video/photo generation" to be wired into the Capabilities tab. It
 * cannot be: DeepSeek's official Models & Pricing page lists no image or video GENERATION endpoint
 * — output is text. What it does provide, and what these tests pin, is:
 *   vision (image INPUT, flash only), Search & Fetch APIs, TTS, ASR.
 *
 * The risk this guards against is the opposite of a missing feature: adding a provider to a
 * capability it cannot serve. That produces a toggle the user can enable and a call that always
 * fails — worse than an honest gap.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const DATA = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-data.js"), "utf8");

/** Pull one capability's provider list out of the source without executing the renderer file. */
function listFor(cap) {
  const m = new RegExp(`${cap}:\\s*\\[([^\\]]*)\\]`).exec(DATA);
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    : [];
}

describe("capability routing — DeepSeek is where it can actually work", () => {
  it("routes DeepSeek for vision (image input is documented on deepseek-flash)", () => {
    expect(listFor("vision")).toContain("deepseek");
  });

  it("does NOT route DeepSeek for search — measured 404 on both candidate paths (T2-BI)", () => {
    // The pricing page lists Search & Fetch with per-use prices, so I wired it. Eric's real call
    // returned 404, and /v1/models lists only the two text/vision models. The price list advertises
    // a service this endpoint does not expose.
    expect(listFor("search")).not.toContain("deepseek");
  });

  it("does NOT route DeepSeek for TTS or ASR — measured 404 on both paths (T2-BI)", () => {
    expect(listFor("tts")).not.toContain("deepseek");
    expect(listFor("stt")).not.toContain("deepseek");
  });

  it("does NOT route DeepSeek for image generation — the API does not offer it", () => {
    expect(listFor("imagegen")).not.toContain("deepseek");
    expect(listFor("imageedit")).not.toContain("deepseek");
  });

  it("does NOT route DeepSeek for video generation — no native endpoint exists", () => {
    expect(listFor("videogen")).not.toContain("deepseek");
  });

  it("keeps video generation manual-only, so it never silently falls back to a chat key", () => {
    expect(DATA).toMatch(/SK_MANUAL_CAPS\s*=\s*new Set\(\[[^\]]*"videogen"/);
  });
});
