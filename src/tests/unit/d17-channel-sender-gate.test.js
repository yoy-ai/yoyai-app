/**
 * D17 — central sender-gate for the 10 ungated channels.
 * Fail-first guard: before the fix, relay.receiveMessage had NO central gate
 * for slack/line/wecom/weixin/dingtalk/lark/matrix/qq/messenger/zalo →
 * any sender on those platforms could inject messages. After the fix they
 * are fail-closed.
 */
const fs = require("fs");
const path = require("path");

const REPO_ROOT = path.resolve(__dirname, "../../..");
const RELAY = path.join(REPO_ROOT, "src/chatroom/relay.js");
// C85 re-base: receiveMessage family (incl. the D17 gate) migrated byte-verbatim
// into relay-receivemessage-methods.js — guard follows the code (C50/C60 precedent).
const RELAY_RECV_PART = path.join(REPO_ROOT, "src/chatroom/relay-receivemessage-methods.js");
const CHANNELS = ["slack", "line", "wecom", "weixin", "dingtalk", "lark", "matrix", "qq", "messenger", "zalo"];

describe("D17 central sender-gate for ungated channels", () => {
  let src;
  beforeAll(() => {
    src = fs.readFileSync(RELAY, "utf8") + "\n" + fs.readFileSync(RELAY_RECV_PART, "utf8");
  });

  test("relay.receiveMessage has the D17 sender-gate", () => {
    expect(src).toMatch(/D17 SENDER-GATE/);
  });

  test("all 10 ungated channels are in the gate list", () => {
    const m = src.match(/_D17_GATED_CHANNELS\s*=\s*\[([^\]]*)\]/);
    expect(m).toBeTruthy();
    for (const c of CHANNELS) expect(m[1]).toContain(`"${c}"`);
  });

  test("gate is fail-closed (empty allowlist rejects)", () => {
    expect(src).toMatch(/_allow\.length\s*===\s*0/);
  });

  test("gate drops by returning before processing", () => {
    const idx = src.indexOf("D17 SENDER-GATE");
    expect(idx).toBeGreaterThan(-1);
    expect(src.slice(idx, idx + 1500)).toMatch(/return;/);
  });

  test("gate reads allowlist from channel config", () => {
    expect(src).toMatch(/this\.config\.channels\[channelName\]/);
  });
});
