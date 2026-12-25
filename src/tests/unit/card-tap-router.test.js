"use strict";
/**
 * card-tap-router.test.js
 * [Boss directive 2026-12-24] The main chatroom rendered interactive cards with
 * `btn.disabled = true` — visible but dead. A tap must resolve through the SAME
 * handler Telegram uses (reply-card.handleCallbackQuery), so the chatroom and
 * Telegram behave identically. These tests pin that routing contract.
 */

const path = require("path");
const router = require(path.join(__dirname, "../../chatroom/card-tap-router.js"));

describe("card-tap-router", () => {
  it("rejects empty / non-string data without throwing", async () => {
    await expect(router.dispatchCardTap("")).resolves.toMatchObject({ ok: false, family: "none" });
    await expect(router.dispatchCardTap(null)).resolves.toMatchObject({ ok: false, family: "none" });
  });

  it("routes a yoye: tap (unknown id) into reply-card and reports the reason", async () => {
    const res = await router.dispatchCardTap("yoye:r:deadbeefdeadbeef");
    expect(res.family).toBe("yoye");
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-found");
    expect(res.toast).toContain("expired");
  });

  it("reports unknown card families instead of throwing", async () => {
    const res = await router.dispatchCardTap("not-a-card:1:2");
    expect(res.ok).toBe(false);
    expect(res.family).toBe("unknown");
    expect(res.reason).toBe("not-a-known-card");
  });

  it("accepts a bare payload (router is data-only, channel-neutral)", async () => {
    const res = await router.dispatchCardTap("yoye:n:0000000000000000");
    expect(res.family).toBe("yoye");
  });
});
