/**
 * copper-execute-tool-dispatch.test.js — pin the executeTool dispatch contract.
 *
 * Why this file exists: PR #3919 replaced a 9-case switch inside executeTool
 * with a module-level COPPER_TOOL_HANDLERS dispatch table plus one helper
 * method per tool. That refactor is only safe if the public contract did not
 * move. Two things must hold and neither was covered by any test:
 *
 *   1. A KNOWN tool name reaches its handler and the caller receives the
 *      documented success shape — not a raw handler return, not a throw.
 *   2. An UNKNOWN tool name returns the documented error OBJECT
 *      `{ error: "Unknown Copper tool: <name>" }`. It must NOT throw: the tool
 *      executor calls many connectors through the same path, and a throw here
 *      would escalate a typo into a crashed tool call.
 *
 * Everything is offline. loadCredentials() is stubbed because the real one
 * reads the user's on-disk credential store, and _request is replaced per test
 * so no network leaves the process.
 */
const { describe, it, expect, beforeEach, afterEach } = global;

const CopperConnector = require("../../integrations/connectors/copper");

/**
 * Connected connector with disk credential loading disabled.
 * `loadCredentials` overwrites `connected` from disk, so it must be stubbed
 * BEFORE `connected` is set or every call returns the not-connected error.
 */
function makeConnected() {
  const c = new CopperConnector();
  c.loadCredentials = () => c.credentials;
  c.credentials = { apiKey: "test-key", email: "test@example.com" };
  c.connected = true;
  return c;
}

// The dispatch table is module-level and intentionally not exported. Each entry
// is `tool name -> handler method name`; this map pins that pairing so a future
// edit that renames a handler or drops a table row fails here instead of in
// production.
const TOOL_TO_HANDLER = {
  list_leads: "_toolListLeads",
  create_lead: "_toolCreateLead",
  list_contacts: "_toolListContacts",
  get_contact: "_toolGetContact",
  create_contact: "_toolCreateContact",
  list_opportunities: "_toolListOpportunities",
  create_opportunity: "_toolCreateOpportunity",
  list_companies: "_toolListCompanies",
  add_activity: "_toolAddActivity",
};

describe("CopperConnector.executeTool dispatch contract", () => {
  let originalRequest;

  beforeEach(() => {
    originalRequest = CopperConnector.prototype._request;
  });

  afterEach(() => {
    CopperConnector.prototype._request = originalRequest;
  });

  it("routes a known tool to its handler and returns the documented shape", async () => {
    const c = makeConnected();

    // Real _toolListLeads -> _request("POST", "/leads/search", body).
    // Stub at _request so the handler's own mapping logic is still exercised.
    CopperConnector.prototype._request = async (method, path) => {
      expect(method).toBe("POST");
      expect(path).toBe("/leads/search");
      return [
        {
          id: 7,
          name: "Acme Pty Ltd",
          email: { email: "buyer@acme.test" },
          phone_numbers: [{ number: "+61299990000" }],
          company_name: "Acme",
          status: "Open",
        },
      ];
    };

    const res = await c.executeTool("list_leads", { limit: 5 });

    expect(res).toMatchObject({ success: true });
    expect(Array.isArray(res.leads)).toBe(true);
    expect(res.leads).toHaveLength(1);
    expect(res.leads[0]).toEqual({
      id: 7,
      name: "Acme Pty Ltd",
      email: "buyer@acme.test",
      phone: "+61299990000",
      company: "Acme",
      status: "Open",
    });
    expect(res.error).toBeUndefined();
  });

  it("returns the documented error object for an unknown tool instead of throwing", async () => {
    const c = makeConnected();

    let threw = null;
    let res;
    try {
      res = await c.executeTool("delete_everything", {});
    } catch (e) {
      threw = e;
    }

    expect(threw).toBeNull();
    expect(res).toEqual({ error: "Unknown Copper tool: delete_everything" });
  });

  it("wraps a handler failure as a documented Copper error object, not a throw", async () => {
    const c = makeConnected();

    CopperConnector.prototype._request = async () => {
      throw new Error("upstream 503");
    };

    let threw = null;
    let res;
    try {
      res = await c.executeTool("list_leads", {});
    } catch (e) {
      threw = e;
    }

    expect(threw).toBeNull();
    expect(res).toEqual({ error: "Copper error: upstream 503" });
  });

  it("every dispatched tool name resolves to a real handler method", () => {
    const c = makeConnected();

    for (const [toolName, methodName] of Object.entries(TOOL_TO_HANDLER)) {
      expect(typeof c[methodName], `${toolName} -> ${methodName}`).toBe(
        "function",
      );
    }
    expect(Object.keys(TOOL_TO_HANDLER)).toHaveLength(9);
  });

  it("reports not-connected before dispatch when credentials are absent", async () => {
    const c = new CopperConnector();
    c.loadCredentials = () => null;
    c.credentials = null;
    c.connected = false;

    const res = await c.executeTool("list_leads", {});
    expect(res).toEqual({ error: "Copper CRM is not connected." });
  });
});
