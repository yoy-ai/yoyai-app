import { createRequire } from "node:module";
import { describe, expect, test, beforeEach } from "vitest";
const nodeRequire = createRequire(import.meta.url);
const { EchoGuard, echoGuard } = nodeRequire("../../chatroom/echo-guard.js");
const { YOYLinkHandler } = nodeRequire("../../chatroom/yoy-link.js");

describe("W341 — Chat Link self-echo cannot become a new user turn", () => {
  beforeEach(() => {
    // The production singleton is process-wide; isolate each assertion by replacing
    // its rolling map rather than depending on test order or wall-clock expiry.
    echoGuard._map.clear();
  });

  test("records outbound bytes and recognises the exact echoed bytes", () => {
    const guard = new EchoGuard({ ttlMs: 60_000 });
    const bytes = Buffer.from("desktop-generated-report");
    guard.record(bytes);
    expect(guard.isEcho(Buffer.from(bytes))).toBe(true);
    expect(guard.isEcho(Buffer.from("different-user-upload"))).toBe(false);
  });

  test("desktop-origin frames are rejected before the phone message branch", async () => {
    const h = new YOYLinkHandler();
    let turns = 0;
    h.relay = {
      receiveMessage: async () => {
        turns += 1;
      },
    };
    await h._handleDeviceMessage(
      { type: "message", from: "desktop", text: "our own output", media: { data: "data:text/plain;base64,b3du" } },
      "tok",
      {},
    );
    expect(turns).toBe(0);
  });

  test("duplicate phone message IDs cannot start a second AI turn", async () => {
    const h = new YOYLinkHandler();
    h.registeredDevices = [{ id: "dev", token: "tok", deviceName: "Boss phone" }];
    h._sendPhoneAck = () => {};
    let turns = 0;
    h.relay = {
      receiveMessage: async () => {
        turns += 1;
      },
    };
    h.sendTyping = () => {};
    const session = {};
    const msg = { type: "message", from: "phone", id: "same-id", text: "one question" };
    await h._handleDeviceMessage(msg, "tok", session);
    await h._handleDeviceMessage({ ...msg }, "tok", session);
    expect(turns).toBe(1);
  });

  test("caption-less media is stored but never starts an AI turn", async () => {
    const h = new YOYLinkHandler();
    h.registeredDevices = [{ id: "dev", token: "tok", deviceName: "Boss phone" }];
    h._sendPhoneAck = () => {};
    h._persistPhoneMedia = async () => ({ ok: true, path: "/tmp/input.png", bytes: 3, name: "input.png" });
    let turns = 0;
    h.relay = {
      receiveMessage: async () => {
        turns += 1;
      },
    };
    h.sendTyping = () => {};
    await h._handleDeviceMessage(
      {
        type: "message",
        from: "phone",
        id: "media-only",
        media: { name: "input.png", type: "image", data: "data:image/png;base64,UE5H" },
      },
      "tok",
      {},
    );
    expect(turns).toBe(0);
  });
});
