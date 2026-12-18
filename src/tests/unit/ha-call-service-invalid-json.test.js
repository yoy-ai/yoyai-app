/**
 * ha-call-service-invalid-json.test.js — acceptance owner for PR #4520.
 *
 * WHY THIS EXISTS (2026-11-24 00:47 merge gate, measured not assumed)
 * ---------------------------------------------------------------
 * homeassistant.js _callService used to silently ignore a JSON.parse
 * failure on args.data and call the service anyway with the entity_id
 * only — light.turn_on silently lost brightness and returned success.
 * PR #4520 turns that into a real failure. This test drives _callService
 * DIRECTLY with a stubbed _apiRequest so the verdict needs no Home
 * Assistant server, no credentials, and no network.
 *
 * ASSERTIONS (read-back values, not intent):
 *   1. invalid JSON  -> success:false, code 'SERVICE_DATA_INVALID_JSON', _apiRequest NOT invoked
 *   2. valid JSON    -> _apiRequest invoked exactly once with the merged payload, success
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import HomeAssistantConnector from "../../integrations/connectors/homeassistant.js";

function makeConnector() {
  const c = new HomeAssistantConnector();
  c._apiRequest = vi.fn(async () => ({ ok: true }));
  return c;
}

describe("homeassistant call_service data parsing (PR #4520)", () => {
  let c;
  beforeEach(() => {
    c = makeConnector();
  });

  it("invalid JSON -> success:false code SERVICE_DATA_INVALID_JSON, service NOT invoked", async () => {
    const res = await c._callService({
      domain: "light",
      service: "turn_on",
      entity_id: "light.living_room",
      data: "{brightness: 200", // not valid JSON
    });
    expect(res.success).toBe(false);
    expect(res.code).toBe("SERVICE_DATA_INVALID_JSON");
    expect(res.error).toMatch(/not valid JSON/i);
    expect(c._apiRequest).not.toHaveBeenCalled();
  });

  it("valid JSON -> payload parsed and merged, service invoked once, success", async () => {
    const res = await c._callService({
      domain: "light",
      service: "turn_on",
      entity_id: "light.living_room",
      data: '{"brightness": 200}',
    });
    expect(c._apiRequest).toHaveBeenCalledTimes(1);
    expect(c._apiRequest).toHaveBeenCalledWith("POST", "services/light/turn_on", {
      entity_id: "light.living_room",
      brightness: 200,
    });
    expect(res.success).toBe(true);
  });

  it("no data arg -> entity_id-only payload, service invoked, success", async () => {
    const res = await c._callService({
      domain: "switch",
      service: "toggle",
      entity_id: "switch.fan",
    });
    expect(c._apiRequest).toHaveBeenCalledTimes(1);
    expect(c._apiRequest).toHaveBeenCalledWith("POST", "services/switch/toggle", {
      entity_id: "switch.fan",
    });
    expect(res.success).toBe(true);
  });
});
