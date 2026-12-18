/**
 * Two production guards from the Hugo incident (2026-12-05):
 *
 *  1. z.ai said "7-day usage limit… continue after 2026-12-07 20:51:27"; we parked the key for 6h (api-health) or
 *     15 min (internal router), handed the exhausted plan to the next turn, and it died again mid-task.
 *  2. The degraded completion arrived as gibberish ("⚠️ ⚅ 特幽上漲 ⚅" ×N, "… … …", "-8589934592…") and was shown.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { parseQuotaResetMs } = require_(path.join(ROOT, "src/runtime/sdk/quota-reset-parse.js"));
const { detectDegenerateOutput } = require_(path.join(ROOT, "src/ai/output-degenerate-guard.js"));

describe("quota reset parsing", () => {
  const now = Date.UTC(2026, 11, 5, 7, 0, 0);

  it("reads the exact sentence z.ai sends", () => {
    const body =
      '{"error":{"code":"1310","message":"You have reached the 7-day usage limit. You can continue using it after 2026-12-07 20:51:27. If you believe this is a mistake, contact us."}}';
    const t = parseQuotaResetMs(body, now);
    // ~2 days out, never beyond the 7-day cap
    expect(t).toBeGreaterThan(now + 24 * 3600 * 1000);
    expect(t).toBeLessThanOrEqual(now + 7 * 24 * 3600 * 1000);
  });

  it("reads retry-after seconds", () => {
    expect(parseQuotaResetMs("429 retry after 3600", now)).toBe(now + 3600 * 1000);
  });

  it("reads an ISO instant", () => {
    expect(parseQuotaResetMs('{"resets_at":"2026-12-05T09:00:00Z"}', now)).toBe(Date.parse("2026-12-05T09:00:00Z"));
  });

  it("returns 0 when the provider states nothing (caller keeps its fixed window)", () => {
    expect(parseQuotaResetMs("429 Too Many Requests", now)).toBe(0);
    expect(parseQuotaResetMs("", now)).toBe(0);
  });
});

describe("degenerate output guard", () => {
  it("catches the exact Hugo shapes", () => {
    const hugoLoop = "⚠️ ⚅ 特幽上漲 ⚅\n\n".repeat(30) + "⚅ ⣿⣿⣿⣿ zzz 啊啊 -3-8589934592-8589934592-3-3-3-3";
    expect(detectDegenerateOutput(hugoLoop).degenerate).toBe(true);

    const dots = "… ".repeat(400);
    expect(detectDegenerateOutput(dots).degenerate).toBe(true);
  });

  it("catches a tiled phrase", () => {
    expect(detectDegenerateOutput("abc".repeat(14)).degenerate).toBe(true); // 42 chars, 13+ tiles
  });

  it("never flags a normal answer, even a long technical one", () => {
    const real =
      "我修好了三個問題：第一，快取重建移出 turn；第二，判斷句尾是否未完成；第三，quota 用到 provider 講嘅重設時間。" +
      "\n\n測試：12 個新檢查全部通過，68 個相關測試無回歸。\n\nTASK COMPLETE — summary: three fixes, all tested.";
    expect(detectDegenerateOutput(real).degenerate).toBe(false);
  });

  it("leaves very short replies alone (they may legitimately repeat a word)", () => {
    expect(detectDegenerateOutput("ok ok ok").degenerate).toBe(false);
  });
});
