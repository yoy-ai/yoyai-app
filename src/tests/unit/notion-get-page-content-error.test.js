// Failing-first test for confirmed defect @89b24a7aa:
// NotionConnector._getPage() swallows the blocks/children failure and still returns
// {success:true} with content:"", so a caller (and the model reading the tool result)
// cannot tell "page is empty" from "content fetch failed". The user-visible lie is a
// page that looks empty.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const NotionConnector = require("../../integrations/connectors/notion.js");

function makeConnector({ failChildren }) {
  const c = new NotionConnector();
  c.credentials = { apiKey: "secret_test" };
  c.loadCredentials = () => {};
  const calls = [];
  c._apiRequest = async (method, endpoint) => {
    calls.push(endpoint);
    if (endpoint.startsWith("pages/")) {
      return {
        id: "p1",
        created_time: "t0",
        last_edited_time: "t1",
        properties: { title: { title: [{ plain_text: "My Page" }] } },
      };
    }
    if (endpoint.startsWith("blocks/")) {
      if (failChildren) throw new Error("Notion API timeout");
      return { results: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "hello" }] } }] };
    }
    throw new Error("unexpected endpoint " + endpoint);
  };
  return { c, calls };
}

describe("notion get_page content failure", () => {
  it("does not report an empty page when the content fetch failed", async () => {
    const { c } = makeConnector({ failChildren: true });
    const res = await c.executeTool("get_page", { page_id: "p1" });

    // The failure must be visible to the caller, not disguised as an empty page.
    expect(res.page.content).toBe("");
    expect(res.contentError).toBeTruthy();
    expect(String(res.contentError)).toContain("Notion API timeout");
    expect(res.contentIncomplete).toBe(true);
  });

  it("keeps the page properties when only the content leg failed (no data loss)", async () => {
    const { c } = makeConnector({ failChildren: true });
    const res = await c.executeTool("get_page", { page_id: "p1" });
    expect(res.page.id).toBe("p1");
    expect(res.page.title).toBe("My Page");
  });

  it("reports no contentError when the content fetch succeeded", async () => {
    const { c } = makeConnector({ failChildren: false });
    const res = await c.executeTool("get_page", { page_id: "p1" });
    expect(res.success).toBe(true);
    expect(res.page.content).toBe("hello");
    expect(res.contentError).toBeUndefined();
    expect(res.contentIncomplete).toBeUndefined();
  });
});
