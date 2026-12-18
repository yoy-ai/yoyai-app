// ============================================
// iCloud connector — tool routing tests (vitest format)
// icloud.js is a thin facade over two engines (IMAP mail + CalDAV calendar).
// u311 covers credential pinning + exception safety; this file pins the
// DISPATCH contract: every one of the 9 tools must reach the correct engine,
// nothing may silently fall through, and an unknown tool must be rejected.
// Engines are stubbed — no network, no Keychain.
// ============================================
const { describe, it, expect, beforeEach } = global;

const IcloudConnector = require("../../integrations/connectors/icloud");

const EMAIL_TOOLS = ["read_inbox", "search_emails", "send_email", "reply_to_email"];
const CAL_TOOLS = ["list_events", "create_event", "update_event", "delete_event", "find_event"];

function facadeWithStubEngines() {
  const c = new IcloudConnector();
  // Put the facade in a "connected" state without touching credentials.
  c.connected = true;
  c._mappedCreds = () => ({ email: "boss@icloud.com", password: "app-pass" });

  c._imap = {
    calls: [],
    executeTool: async (name, args) => {
      c._imap.calls.push([name, args]);
      return { via: "imap", name };
    },
  };
  c._caldav = {
    calls: [],
    executeTool: async (name, args) => {
      c._caldav.calls.push([name, args]);
      return { via: "caldav", name };
    },
  };
  return c;
}

describe("iCloud connector — tool routing", () => {
  let c;
  beforeEach(() => {
    c = facadeWithStubEngines();
  });

  it("declares exactly the 9 mail+calendar tools", () => {
    const names = c.toolDefinitions.map((t) => t.name).sort();
    expect(names).toEqual([...EMAIL_TOOLS, ...CAL_TOOLS].sort());
  });

  it.each(EMAIL_TOOLS)("%s is routed to the IMAP engine", async (tool) => {
    const r = await c.executeTool(tool, {});
    expect(r.via).toBe("imap");
    expect(c._imap.calls.at(-1)[0]).toBe(tool);
    expect(c._caldav.calls).toHaveLength(0);
  });

  it.each(CAL_TOOLS)("%s is routed to the CalDAV engine", async (tool) => {
    const r = await c.executeTool(tool, {});
    expect(r.via).toBe("caldav");
    expect(c._caldav.calls.at(-1)[0]).toBe(tool);
    expect(c._imap.calls).toHaveLength(0);
  });

  it("passes args through untouched", async () => {
    const args = { query: "invoice", limit: 7 };
    await c.executeTool("search_emails", args);
    expect(c._imap.calls.at(-1)[1]).toEqual(args);
  });

  it("defaults args to {} when omitted", async () => {
    await c.executeTool("read_inbox");
    expect(c._imap.calls.at(-1)[1]).toEqual({});
  });

  it("rejects an unknown tool instead of falling through", async () => {
    const r = await c.executeTool("delete_everything", {});
    expect(r.error).toMatch(/Unknown iCloud tool/);
    expect(c._imap.calls).toHaveLength(0);
    expect(c._caldav.calls).toHaveLength(0);
  });

  it("refuses every tool when not connected", async () => {
    c.connected = false;
    for (const tool of [...EMAIL_TOOLS, ...CAL_TOOLS]) {
      const r = await c.executeTool(tool, {});
      expect(r.error).toMatch(/not connected/i);
    }
    expect(c._imap.calls).toHaveLength(0);
    expect(c._caldav.calls).toHaveLength(0);
  });

  it("refuses when connected flag is set but credentials are missing", async () => {
    c._mappedCreds = () => null;
    const r = await c.executeTool("read_inbox", {});
    expect(r.error).toMatch(/not connected/i);
  });

  it("an engine exception is caught and tagged with the tool name", async () => {
    c._imap.executeTool = async () => {
      throw new Error("IMAP auth failed");
    };
    const r = await c.executeTool("read_inbox", {});
    expect(r.error).toBe("iCloud read_inbox failed: IMAP auth failed");
  });
});
