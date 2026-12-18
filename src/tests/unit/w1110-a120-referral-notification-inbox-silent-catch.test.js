// W1110-A120 pin test — src/renderer/js/referral-notification-inbox.js silent-catch sentinels
// Lane: fix/referral-notification-inbox-silent-catch-w1110
// Guards: (1) all three catch sites carry on-vocab intent comments (auditor de-list),
//         (2) no empty catch regresses into the file,
//         (3) module surface unchanged (renderer inbox API with dispatchCta/renderInbox).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.join(__dirname, "../../renderer/js/referral-notification-inbox.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A120 referral-notification-inbox silent-catch pins", () => {
  it("A120-0 file surface: ~541 lines, exposes renderer inbox API via module.exports", () => {
    expect(lines.length).toBeGreaterThan(530);
    expect(lines.length).toBeLessThan(550);
    expect(src).toContain("module.exports = api;");
    expect(src).toContain("YOYReferralInbox");
  });

  it("A120-1 dispatchCta() L219: meter-path catch carries best-effort fall-through sentinel", () => {
    const window = lines.slice(210, 226).join("\n");
    expect(window).toContain("dispatchWallAction");
    expect(window).toMatch(/\/\* best-effort first path: meter dispatch can fail/);
    expect(window).toContain("fall through to the event path");
  });

  it("A120-2 dispatchCta() L230: event-path catch carries intentional non-fatal sentinel", () => {
    const window = lines.slice(222, 236).join("\n");
    expect(window).toContain("dispatchEvent");
    expect(window).toMatch(/intentional, non-fatal/);
    expect(window).toContain("result.dispatched === false");
  });

  it("A120-3 renderInbox() L387: last-resort catch carries intentional best-effort sentinel + regression guard zero empty catches", () => {
    const window = lines.slice(379, 393).join("\n");
    expect(window).toContain("host.appendChild");
    expect(window).toMatch(/intentional, best-effort fallback/);
    expect(window).toContain("rather than half-painted");
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A120-4 module loads under Node and exposes dispatchCta/renderInbox/mount", async () => {
    const mod = await import(FILE);
    expect(typeof mod.dispatchCta).toBe("function");
    expect(typeof mod.renderInbox).toBe("function");
    expect(typeof mod.mount).toBe("function");
  });
});
