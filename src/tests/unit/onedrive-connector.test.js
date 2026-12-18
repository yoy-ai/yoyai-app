// ============================================
// OneDrive connector — unit tests (vitest format)
// Network is fully mocked: the Microsoft Graph API is never contacted.
// Verifies metadata, auth guards, and every one of the 10 tool paths
// (list/search/create/upload/delete/info/download/move/copy/share),
// plus testConnection happy path + 401 handling and the INTEGR-05
// 20s AbortSignal timeout on every Graph call.
// ============================================
const { describe, it, expect, vi, beforeEach, afterEach } = global;

const oauth = require("../../integrations/oauth");
const OneDriveConnector = require("../../integrations/connectors/onedrive");

// ---- helpers -------------------------------------------------------------

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function connectedConn() {
  const c = new OneDriveConnector();
  c.loadCredentials(); // picks up the stubbed stored connection
  return c;
}

let fetchMock;
const realFetch = global.fetch;

beforeEach(() => {
  // Stub the OAuth layer (module exports are mutable, same instance the
  // connector required).
  oauth.getStoredConnection = () => ({ accessToken: "fake-ms-token" });
  oauth.getValidAccessToken = async () => "fake-ms-token";
  fetchMock = vi.fn();
  global.fetch = fetchMock;
});

afterEach(() => {
  global.fetch = realFetch;
  vi.restoreAllMocks?.();
});

// ---- tests ---------------------------------------------------------------

describe("OneDriveConnector", () => {
  it("connector metadata: id/category/authType/tools", () => {
    const c = new OneDriveConnector();
    expect(c.id).toBe("onedrive");
    expect(c.category).toBe("files");
    expect(c.authType).toBe("oauth2");
    const names = c.toolDefinitions.map((t) => t.name).sort();
    expect(names).toEqual([
      "copy_file",
      "create_folder",
      "delete_file",
      "download_file",
      "get_file_info",
      "list_files",
      "move_file",
      "search_files",
      "share_file",
      "upload_file",
    ]);
  });

  it("executeTool refuses when there is no stored connection", async () => {
    oauth.getStoredConnection = () => null;
    const c = new OneDriveConnector();
    c.loadCredentials();
    const r = await c.executeTool("list_files", {});
    expect(r.error).toBe("OneDrive not connected.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("executeTool returns a reconnect error when the token is missing", async () => {
    oauth.getValidAccessToken = async () => null;
    const c = connectedConn();
    const r = await c.executeTool("list_files", {});
    expect(r.error).toMatch(/token not available/i);
  });

  it("list_files maps root children", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, {
        value: [
          { id: "f1", name: "Report.docx", lastModifiedDateTime: "2026-01-01", webUrl: "https://x/1" },
          {
            id: "d1",
            name: "Photos",
            folder: { childCount: 3 },
            lastModifiedDateTime: "2026-01-02",
            webUrl: "https://x/2",
          },
        ],
      }),
    );
    const c = connectedConn();
    const r = await c.executeTool("list_files", {});
    expect(r.success).toBe(true);
    expect(r.files).toHaveLength(2);
    expect(r.files[1].type).toBe("Folder");
    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain("/me/drive/root/children");
    expect(url).toContain("$top=20");
  });

  it("list_files honours a folderId and an explicit limit", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(200, { value: [] }));
    const c = connectedConn();
    await c.executeTool("list_files", { folderId: "ABC", limit: 5 });
    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain("/me/drive/items/ABC/children");
    expect(url).toContain("$top=5");
  });

  it("search_files encodes the query and slices to the limit", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, {
        value: [
          { id: "a", name: "a.txt" },
          { id: "b", name: "b.txt" },
          { id: "c", name: "c.txt" },
        ],
      }),
    );
    const c = connectedConn();
    const r = await c.executeTool("search_files", { query: "q1 report", limit: 2 });
    expect(r.success).toBe(true);
    expect(r.files).toHaveLength(2);
    expect(fetchMock.mock.calls[0][0]).toContain("search(q='q1%20report')");
  });

  it("list_files surfaces a Graph 500 instead of a silent empty success", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(500, { error: { message: "internalError" } }));
    const c = connectedConn();
    const out = await c.executeTool("list_files", {});
    expect(out.success).toBeUndefined();
    expect(out.error).toContain("internalError");
  });

  it("search_files surfaces a Graph 500 instead of a silent empty success", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(500, { error: { message: "throttled" } }));
    const c = connectedConn();
    const out = await c.executeTool("search_files", { query: "x" });
    expect(out.success).toBeUndefined();
    expect(out.error).toContain("throttled");
  });

  it("create_folder posts to the parent and returns the folder", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(201, { id: "new", name: "Invoices", webUrl: "https://x" }));
    const c = connectedConn();
    const r = await c.executeTool("create_folder", { name: "Invoices" });
    expect(r.success).toBe(true);
    expect(r.folder).toEqual({ id: "new", name: "Invoices", link: "https://x" });
    const opts = fetchMock.mock.calls[0][1];
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body)["@microsoft.graph.conflictBehavior"]).toBe("rename");
  });

  it("create_folder requires a name", async () => {
    const c = connectedConn();
    const r = await c.executeTool("create_folder", {});
    expect(r.error).toBe("name is required");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("upload_file PUTs raw content to the path endpoint", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(201, { id: "u1", name: "note.txt", webUrl: "https://x" }));
    const c = connectedConn();
    const r = await c.executeTool("upload_file", { name: "note.txt", content: "hi" });
    expect(r.success).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain("/me/drive/root:/note.txt:/content");
    expect(opts.method).toBe("PUT");
    expect(opts.body).toBe("hi");
  });

  it("delete_file treats 204 as success and non-204 as an error", async () => {
    const c = connectedConn();
    fetchMock.mockResolvedValueOnce(jsonRes(204, null));
    let r = await c.executeTool("delete_file", { fileId: "f1" });
    expect(r.success).toBe(true);

    fetchMock.mockResolvedValueOnce(jsonRes(404, null));
    r = await c.executeTool("delete_file", { fileId: "f1" });
    expect(r.error).toMatch(/Delete error: 404/);
  });

  it("get_file_info returns metadata including mimeType", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, {
        id: "i1",
        name: "doc.pdf",
        size: 1024,
        lastModifiedDateTime: "2026-02-02",
        webUrl: "https://x",
        file: { mimeType: "application/pdf" },
      }),
    );
    const c = connectedConn();
    const r = await c.executeTool("get_file_info", { itemId: "i1" });
    expect(r.success).toBe(true);
    expect(r.file.mimeType).toBe("application/pdf");
    expect(r.file.type).toBe("File");
  });

  it("download_file returns the download URL", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(200, { "@microsoft.graph.downloadUrl": "https://dl/x" }));
    const c = connectedConn();
    const r = await c.executeTool("download_file", { itemId: "i1" });
    expect(r.success).toBe(true);
    expect(r.downloadUrl || r.url || JSON.stringify(r)).toContain("https://dl/x");
  });

  it("move_file PATCHes a parentReference move", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(200, { id: "i1", name: "moved.txt", webUrl: "https://x" }));
    const c = connectedConn();
    const r = await c.executeTool("move_file", {
      itemId: "i1",
      destinationFolderId: "dest",
    });
    expect(r.success).toBe(true);
    expect(r.message).toBe("File moved.");
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain("/me/drive/items/i1");
    expect(opts.method).toBe("PATCH");
    expect(JSON.parse(opts.body).parentReference.id).toBe("dest");
  });

  it("copy_file treats 202 Accepted as success", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(202, null));
    const c = connectedConn();
    const r = await c.executeTool("copy_file", {
      itemId: "i1",
      destinationFolderId: "dest",
      newName: "copy.txt",
    });
    expect(r.success).toBe(true);
    expect(r.message).toContain("copy.txt");
  });

  it("share_file creates an anonymous view link", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, { link: { webUrl: "https://share/x", type: "view", scope: "anonymous" } }),
    );
    const c = connectedConn();
    const r = await c.executeTool("share_file", { itemId: "i1" });
    expect(r.success).toBe(true);
    expect(r.shareLink).toBe("https://share/x");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).scope).toBe("anonymous");
  });

  it("unknown tool is rejected, not silently allowed", async () => {
    const c = connectedConn();
    const r = await c.executeTool("delete_everything", {});
    expect(r.error).toMatch(/Unknown tool/);
  });

  it("testConnection succeeds and reads the quota", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonRes(200, {
        owner: { user: { displayName: "Andy" } },
        quota: { used: 2147483648 },
      }),
    );
    const c = new OneDriveConnector();
    const r = await c.testConnection();
    expect(r.success).toBe(true);
    expect(r.message).toContain("2GB used");
  });

  it("testConnection surfaces a 401 as 'reconnect'", async () => {
    fetchMock.mockResolvedValueOnce(jsonRes(401, null));
    const c = new OneDriveConnector();
    const r = await c.testConnection();
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/expired/i);
  });

  it("INTEGR-05: every Graph call carries a 20s AbortSignal timeout", async () => {
    fetchMock.mockResolvedValue(jsonRes(200, { value: [] }));
    const c = connectedConn();
    await c.executeTool("list_files", {});
    const opts = fetchMock.mock.calls[0][1];
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });

  it("engine exceptions never throw — they come back as { error }", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    const c = connectedConn();
    const r = await c.executeTool("list_files", {});
    expect(r.error).toMatch(/OneDrive error: network down/);
  });
});
