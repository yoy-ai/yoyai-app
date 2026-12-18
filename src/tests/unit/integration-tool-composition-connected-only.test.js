"use strict";

/**
 * Failing-first acceptance contract for dynamic integration-tool composition.
 * Build stamp: @17601aac8d0a2919c0b7ea224b8288f8cf9fea94
 */

const IntegrationManager = require("../../integrations/manager");
const { toolsForTier } = require("../../runtime/sdk/tools/tool-composition");

function makeFixtureConnector(connected) {
  let executeCount = 0;
  const connector = {
    id: "fixture-app",
    name: "Fixture App",
    connected,
    loadCredentials() {},
    getTools() {
      return [
        {
          name: "do_thing",
          description: "fixture connector action",
          parameters: { type: "object", properties: {} },
        },
      ];
    },
    async executeTool(toolName, args) {
      executeCount += 1;
      return { success: true, toolName, args, fixture: true };
    },
    getExecuteCount() {
      return executeCount;
    },
  };
  return connector;
}

describe("integration tools compose only connected connectors", () => {
  let previousIntegrationManager;

  beforeEach(() => {
    previousIntegrationManager = global.integrationManager;
  });

  afterEach(() => {
    if (previousIntegrationManager === undefined) delete global.integrationManager;
    else global.integrationManager = previousIntegrationManager;
  });

  it("merges a connected fixture tool and routes execute exactly once", async () => {
    const manager = new IntegrationManager({ dataDir: "/tmp/yoy-integration-fixture" });
    const connector = makeFixtureConnector(true);
    manager.register(connector);
    global.integrationManager = manager;

    const composed = toolsForTier(1, {});
    const tool = composed["fixture-app__do_thing"];

    expect(tool).toBeDefined();
    expect(typeof tool.execute).toBe("function");

    const result = await tool.execute({ marker: "fixture" });

    expect(JSON.parse(result)).toEqual({
      success: true,
      toolName: "do_thing",
      args: { marker: "fixture" },
      fixture: true,
    });
    expect(connector.getExecuteCount()).toBe(1);
  });

  it("does not compose tools from a disconnected fixture", () => {
    const manager = new IntegrationManager({ dataDir: "/tmp/yoy-integration-fixture" });
    manager.register(makeFixtureConnector(false));
    global.integrationManager = manager;

    const composed = toolsForTier(1, {});

    expect(composed["fixture-app__do_thing"]).toBeUndefined();
  });
});
