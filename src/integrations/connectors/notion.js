// ============================================
// YOYAI Notion Connector
// Auth: Integration Token
// Tools: search_pages, get_page, create_page, list_databases
// ============================================

const BaseConnector = require("../base-connector");

class NotionConnector extends BaseConnector {
  constructor() {
    super("notion", {
      name: "Notion",
      category: "business",
      authType: "apikey",
      description: "Search, read, and create pages and databases in Notion workspace.",
      requiredFields: [
        {
          key: "apiKey",
          label: "Integration Token",
          type: "password",
          placeholder: "secret_xxx",
          help: "Notion Developers → My Integrations → Internal Integration → Secret token",
        },
      ],
      tools: [
        {
          name: "search_pages",
          description: "Search all pages and databases in Notion by title.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Search query (page title)", default: "" },
              limit: { type: "number", description: "Number of results (max 100)", default: 10 },
            },
            required: [],
          },
        },
        {
          name: "get_page",
          description: "Get page content and properties by page ID.",
          parameters: {
            type: "object",
            properties: {
              page_id: { type: "string", description: "Notion page ID (32 chars, with dashes)" },
            },
            required: ["page_id"],
          },
        },
        {
          name: "create_page",
          description: "Create a new page in Notion.",
          parameters: {
            type: "object",
            properties: {
              parent_id: { type: "string", description: "Parent page or database ID" },
              title: { type: "string", description: "Page title" },
              content: { type: "string", description: "Page content (markdown text)" },
            },
            required: ["title"],
          },
        },
        {
          name: "list_databases",
          description: "List all databases the integration has access to.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of databases (max 100)", default: 10 },
            },
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.notion.com",
      path: `/v1/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.apiKey}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
      errorOf: BaseConnector.errorOfEnvelope("message", "code"),
      invalidMsg: "Invalid Notion API response",
      timeoutMsg: "Notion API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.apiKey) {
        return { success: false, message: "Notion API key is required." };
      }
      const result = await this._apiRequest("POST", "search", {
        filter: { value: "page", property: "object" },
        page_size: 1,
      });
      return { success: true, message: `Connected! Found ${result.results?.length || 0} pages.` };
    } catch (e) {
      return { success: false, message: `Notion connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.apiKey) {
      return { error: "Notion is not configured. Please add your API key." };
    }

    try {
      switch (toolName) {
        case "search_pages":
          return await this._searchPages(args);
        case "get_page":
          return await this._getPage(args);
        case "create_page":
          return await this._createPage(args);
        case "list_databases":
          return await this._listDatabases(args);
        default:
          return { error: `Unknown Notion tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Notion error: ${e.message}` };
    }
  }

  async _searchPages(args) {
    const limit = Math.min(args.limit || 10, 100);
    const query = args.query || "";
    const data = { page_size: limit };
    if (query) data.query = query;

    const result = await this._apiRequest("POST", "search", data);
    const pages = (result.results || []).map((p) => ({
      id: p.id,
      object: p.object,
      title: p.title?.title?.[0]?.plain_text || p.properties?.title?.title?.[0]?.plain_text || "(Untitled)",
      createdTime: p.created_time,
      lastEdited: p.last_edited_time,
    }));
    return { success: true, pages, total: pages.length };
  }

  async _getPage(args) {
    if (!args.page_id) return { error: "page_id is required" };

    // Get page properties
    const page = await this._apiRequest("GET", `pages/${args.page_id}`);

    // Get page content (blocks)
    let content = [];
    let contentError = null;
    try {
      const blocks = await this._apiRequest("GET", `blocks/${args.page_id}/children?page_size=50`);
      content = (blocks.results || [])
        .map((b) => {
          if (b.type === "paragraph") return b.paragraph.rich_text?.[0]?.plain_text || "";
          if (b.type === "heading_1") return `# ${b.heading_1.rich_text?.[0]?.plain_text || ""}`;
          if (b.type === "heading_2") return `## ${b.heading_2.rich_text?.[0]?.plain_text || ""}`;
          if (b.type === "heading_3") return `### ${b.heading_3.rich_text?.[0]?.plain_text || ""}`;
          if (b.type === "bulleted_list_item") return `• ${b.bulleted_list_item.rich_text?.[0]?.plain_text || ""}`;
          if (b.type === "numbered_list_item") return `1. ${b.numbered_list_item.rich_text?.[0]?.plain_text || ""}`;
          return "";
        })
        .filter(Boolean);
    } catch (e) {
      // Do NOT disguise a failed content fetch as an empty page: the caller (and the
      // model reading this tool result) must be able to tell the two apart.
      contentError = `Page content could not be loaded: ${e.message}`;
    }

    const title =
      page.properties?.title?.title?.[0]?.plain_text || page.properties?.Name?.title?.[0]?.plain_text || "(Untitled)";

    const result = {
      success: true,
      page: {
        id: page.id,
        title: title,
        created: page.created_time,
        lastEdited: page.last_edited_time,
        content: content.join("\n"),
      },
    };
    if (contentError) {
      result.contentError = contentError;
      result.contentIncomplete = true;
    }
    return result;
  }

  async _createPage(args) {
    const title = args.title || "Untitled";
    const content = args.content || "";

    // Determine parent
    const parent = {};
    if (args.parent_id) {
      // Check if it's a database or page
      if (args.parent_id.includes("-") && args.parent_id.length === 36) {
        parent.database_id = args.parent_id;
      } else {
        parent.page_id = args.parent_id;
      }
    } else {
      return { error: "parent_id is required (page or database ID)" };
    }

    // Build properties (for database) or children (for page)
    const pageData = { parent };

    if (parent.database_id) {
      // Creating in a database - need properties
      pageData.properties = {
        Name: { title: [{ text: { content: title } }] },
      };
    } else {
      // Creating a page - add title as property
      pageData.properties = {
        title: { title: [{ text: { content: title } }] },
      };

      // Add content as children blocks
      if (content) {
        pageData.children = content
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => ({
            object: "block",
            type: "paragraph",
            paragraph: { rich_text: [{ text: { content: line } }] },
          }));
      }
    }

    const result = await this._apiRequest("POST", "pages", pageData);
    return {
      success: true,
      page: { id: result.id },
      message: `Page "${title}" created.`,
    };
  }

  async _listDatabases(args) {
    const limit = Math.min(args.limit || 10, 100);
    const result = await this._apiRequest("POST", "search", {
      filter: { value: "database", property: "object" },
      page_size: limit,
    });

    const databases = (result.results || []).map((db) => ({
      id: db.id,
      title: db.title?.title?.[0]?.plain_text || "(Untitled Database)",
      createdTime: db.created_time,
      lastEdited: db.last_edited_time,
    }));
    return { success: true, databases, total: databases.length };
  }
}

module.exports = NotionConnector;
