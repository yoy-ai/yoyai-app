import { describe, test, expect } from "vitest";
const { YoyLinkRoomHealth } = require("../../chatroom/yoy-link-room-health.js");

describe("[#1249] YOY-Link dead-room circuit breaker", () => {
  test("requires consecutive confirmed delivery failures before marking a room dead", () => {
    const health = new YoyLinkRoomHealth({ failureThreshold: 3 });
    expect(health.recordDelivery("room-a", false, "sent=0").dead).toBe(false);
    expect(health.recordDelivery("room-a", false, "sent=0").dead).toBe(false);
    const third = health.recordDelivery("room-a", false, "sent=0");
    expect(third.dead).toBe(true);
    expect(third.changed).toBe(true);
    expect(health.isDead("room-a")).toBe(true);
  });

  test("a successful delivery resets failures and re-opens a room", () => {
    const health = new YoyLinkRoomHealth({ failureThreshold: 2 });
    health.recordDelivery("room-a", false);
    expect(health.recordDelivery("room-a", false).dead).toBe(true);
    const recovered = health.recordDelivery("room-a", true, "sent=1");
    expect(recovered.dead).toBe(false);
    expect(recovered.failures).toBe(0);
    expect(health.isDead("room-a")).toBe(false);
  });

  test("phone reconnect clears stale failures even before the next output", () => {
    const health = new YoyLinkRoomHealth({ failureThreshold: 2 });
    health.recordDelivery("room-a", false);
    health.recordDelivery("room-a", false);
    expect(health.markReconnected("room-a")).toBe(true);
    expect(health.get("room-a")).toMatchObject({ failures: 0, dead: false });
    expect(health.markReconnected("room-a")).toBe(false);
  });

  test("empty tokens never create a circuit state", () => {
    const health = new YoyLinkRoomHealth();
    expect(health.recordDelivery("", false)).toMatchObject({ dead: false, failures: 0 });
    expect(health.get("")).toMatchObject({ dead: false, failures: 0 });
  });
});
