// r5-registered-ok-envelope — locks the yoyControl envelope on every control frame.
//
// ROOT CAUSE 2026-10-24 (mission m-chatlink-rnd-20261024, Boss's "掃完碼冇下文"):
//   relay.yoyai.io /api/send rewraps EVERY POST body as
//   {type:'message', from:'desktop', text:<body>}. A BARE {type:'registered_ok'}
//   therefore reaches the phone with type 'message', so chat.js's
//   `if (msg.type === "registered_ok")` branch never fires and the connection
//   gate never opens. token_rotated / topics_snapshot already used the
//   {text: JSON of {yoyControl:true,...}} envelope; registered_ok did not.
//   Live relay probe 2026-10-24: bare POST -> phone flag stays null,
//   enveloped POST -> flag flips to "1".
//
// The envelope is applied inside deliverConfirmed (yoy-link-delivery.js), so the
// byte-pinned split file (r38 G8) keeps its verbatim body.
import { describe, test, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";

const nodeRequire = createRequire(import.meta.url);
const { deliverConfirmed, controlEnvelope } = nodeRequire("../../chatroom/yoy-link-delivery.js");

afterEach(() => vi.restoreAllMocks());

describe("r5 control envelope", () => {
  test("controlEnvelope wraps an object in {text: JSON({yoyControl,...})}", () => {
    const env = JSON.parse(controlEnvelope({ type: "registered_ok", deviceId: "abc" }));
    const ctl = JSON.parse(env.text);
    expect(ctl.yoyControl).toBe(true);
    expect(ctl.type).toBe("registered_ok");
    expect(ctl.deviceId).toBe("abc");
  });

  test("controlEnvelope passes pre-built string envelopes through untouched", () => {
    const pre = JSON.stringify({ text: JSON.stringify({ yoyControl: true, type: "token_rotated" }) });
    expect(controlEnvelope(pre)).toBe(pre);
  });

  test("relay-delivered registered_ok parses to the shape chat.js unwraps", async () => {
    const calls = [];
    global.fetch = vi.fn(async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { json: async () => ({ sent: 1, phones: 1 }) };
    });

    const r = await deliverConfirmed(
      "roomToken",
      { type: "registered_ok", deviceId: "abc123", deviceName: "E2E Phone" },
      "registered_ok",
      { delayMs: 1 },
    );
    expect(r.ok).toBe(true);

    // relay rewrap: {text:"<json>"} becomes {type:'message', text:"<json>"}
    const relayDelivery = { type: "message", from: "desktop", text: calls[0].text };
    expect(relayDelivery.type).toBe("message");
    expect(relayDelivery.text.startsWith("{")).toBe(true);
    expect(relayDelivery.text).toContain('"yoyControl"');

    // chat.js unwrap step
    const ctl = JSON.parse(relayDelivery.text);
    expect(ctl.yoyControl).toBe(true);
    expect(ctl.type).toBe("registered_ok");
    expect(ctl.deviceId).toBe("abc123");
    expect(ctl.deviceName).toBe("E2E Phone");
  });

  test("token_rotated still works (string envelope, no double wrap)", async () => {
    const pre = JSON.stringify({ text: JSON.stringify({ yoyControl: true, type: "token_rotated", newToken: "n1" }) });
    const calls = [];
    global.fetch = vi.fn(async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      return { json: async () => ({ sent: 1, phones: 1 }) };
    });
    const r = await deliverConfirmed("roomToken", pre, "token_rotated", { delayMs: 1 });
    expect(r.ok).toBe(true);
    const ctl = JSON.parse(calls[0].text);
    expect(ctl.yoyControl).toBe(true);
    expect(ctl.type).toBe("token_rotated");
    expect(ctl.newToken).toBe("n1");
  });
});
