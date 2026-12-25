/**
 * Regression guard — AnyWhere "channel configured" detection parity.
 *
 * ROOT CAUSE (2026-12-23): buildChannelConfigured() read LEGACY key names
 * (token / clientId / homeserver / channelAccessToken / channelId) while the
 * renderer actually saves botToken / homeserverUrl / accessToken / appId.
 * Result: 5 channels registered with { active: false } → silent noop → YOY
 * never replied and showed NO error, so users saw "connected" but got silence.
 *
 * The payload shapes below are copied verbatim from
 * src/renderer/js/channel-save-functions.js (saveDiscord / saveSlack /
 * saveMatrix / saveLINE / saveQQ) so the two sides cannot drift apart again.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildChannelConfigured } = require("../../chatroom-init.js");

describe("buildChannelConfigured — renderer payload parity (5 fixed channels)", () => {
  it("discord: saveDiscord payload {botToken, channelId} counts as configured", () => {
    const out = buildChannelConfigured({
      channels: { discord: { botToken: "MTIz.abc", channelId: "123456", enabled: true } },
    });
    expect(out.discord).toBe(true);
  });

  it("slack: saveSlack payload {botToken, appToken} counts as configured", () => {
    const out = buildChannelConfigured({
      channels: { slack: { botToken: "xoxb-1", appToken: "xapp-1", enabled: true } },
    });
    expect(out.slack).toBe(true);
  });

  it("matrix: saveMatrix payload {homeserverUrl, accessToken} counts as configured", () => {
    const out = buildChannelConfigured({
      channels: {
        matrix: {
          homeserverUrl: "https://matrix.org",
          accessToken: "syt_abc",
          roomId: "!room:matrix.org",
        },
      },
    });
    expect(out.matrix).toBe(true);
  });

  it("line: saveLINE payload {accessToken, channelSecret} counts as configured", () => {
    const out = buildChannelConfigured({
      channels: { line: { accessToken: "tok", channelSecret: "sec", enabled: true } },
    });
    expect(out.line).toBe(true);
  });

  it("qq: saveQQ payload {appId, appSecret, token} counts as configured", () => {
    const out = buildChannelConfigured({
      channels: { qq: { appId: "102", appSecret: "sec", token: "tok", enabled: true } },
    });
    expect(out.qq).toBe(true);
  });
});

describe("buildChannelConfigured — no regression on the 7 already-aligned channels", () => {
  it("dingtalk / messenger / lark / wecom / zalo / weixin / whatsapp still detect", () => {
    const out = buildChannelConfigured({
      channels: {
        dingtalk: { appKey: "k", appSecret: "s" },
        messenger: { pageAccessToken: "p", appSecret: "s" },
        lark: { appId: "a", appSecret: "s" },
        wecom: { corpId: "c", secret: "s" },
        zalo: { appId: "z", accessToken: "t" },
        weixin: { accountId: "acct", token: "t" },
        whatsapp: { accessToken: "t", accountSid: "sid" },
      },
    });
    expect(out.dingtalk).toBe(true);
    expect(out.messenger).toBe(true);
    expect(out.lark).toBe(true);
    expect(out.wecom).toBe(true);
    expect(out.zalo).toBe(true);
    expect(out.weixin).toBe(true);
    expect(out.whatsapp).toBe(true);
  });
});

describe("buildChannelConfigured — legacy keys stay supported (no config migration needed)", () => {
  it("old key names still count as configured", () => {
    const out = buildChannelConfigured({
      channels: {
        discord: { token: "legacy" },
        slack: { token: "legacy" },
        matrix: { homeserver: "https://legacy.org" },
        line: { channelAccessToken: "legacy" },
        qq: { channelId: "legacy" },
      },
    });
    expect(out.discord).toBe(true);
    expect(out.slack).toBe(true);
    expect(out.matrix).toBe(true);
    expect(out.line).toBe(true);
    expect(out.qq).toBe(true);
  });
});

describe("buildChannelConfigured — empty / unconfigured stays false", () => {
  it("no channels → every channel false (silent noop must not become active)", () => {
    const out = buildChannelConfigured({});
    expect(Object.values(out).every((v) => v === false)).toBe(true);

    const out2 = buildChannelConfigured({ channels: { discord: {}, slack: {} } });
    expect(out2.discord).toBe(false);
    expect(out2.slack).toBe(false);
  });
});
