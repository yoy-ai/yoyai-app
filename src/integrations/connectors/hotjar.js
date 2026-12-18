// ============================================
// YOYAI Hotjar Connector
// Auth: X-Heracles-Api-Key header
// Tools: get_site, list_recordings, get_recording, list_heatmaps, get_heatmap_data,
//        list_feedback, list_surveys, get_site_stats
// ============================================

const BaseConnector = require("../base-connector");

class HotjarConnector extends BaseConnector {
  constructor() {
    super("hotjar", {
      name: "Hotjar",
      category: "analytics",
      authType: "apikey",
      description: "View site analytics, heatmaps, recordings, feedback, and surveys via Hotjar.",
      requiredFields: [
        {
          key: "siteId",
          label: "Site ID",
          type: "text",
          placeholder: "1234567",
          help: "Hotjar → Sites → Your site ID number",
        },
        {
          key: "privateApiKey",
          label: "Private API Key",
          type: "password",
          placeholder: "hjp_xxx",
          help: "Hotjar → Settings → API Keys → Create private API key",
        },
      ],
      tools: [
        {
          name: "get_site",
          description: "Get site details from Hotjar.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_recordings",
          description: "List session recordings for the site.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_recording",
          description: "Get a specific session recording.",
          parameters: {
            type: "object",
            properties: { recording_id: { type: "string" } },
            required: ["recording_id"],
          },
        },
        {
          name: "list_heatmaps",
          description: "List heatmaps for the site.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_heatmap_data",
          description: "Get data for a specific heatmap.",
          parameters: {
            type: "object",
            properties: { heatmap_id: { type: "string" } },
            required: ["heatmap_id"],
          },
        },
        {
          name: "list_feedback",
          description: "List feedback responses for the site.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_surveys",
          description: "List surveys for the site.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_site_stats",
          description: "Get site stats (sessions, pages, conversions).",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _apiRequest(method, path) {
    const options = {
      hostname: "insights.hotjar.com",
      path: `/api/v1${path}`,
      method: method,
      headers: {
        "X-Heracles-Api-Key": this.credentials.privateApiKey,
        Accept: "application/json",
      },
    };
    // Transport lives in exactly one place: BaseConnector._requestJson.
    return this._requestJson(options, {
      invalidMsg: "Invalid Hotjar API response",
      timeoutMsg: "Hotjar API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.siteId || !this.credentials?.privateApiKey) {
        return {
          success: false,
          message: "Site ID and Private API Key are required.",
        };
      }
      const d = await this._apiRequest("GET", `/sites/${this.credentials.siteId}`);
      return {
        success: true,
        message: `Hotjar connected: ${d.name || d.site_url || "Site found"}.`,
      };
    } catch (e) {
      return {
        success: false,
        message: `Hotjar connection failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.siteId || !this.credentials?.privateApiKey) {
      return {
        error: "Hotjar is not configured. Please add your site ID and private API key.",
      };
    }
    const sid = this.credentials.siteId;
    try {
      switch (toolName) {
        case "get_site": {
          const d = await this._apiRequest("GET", `/sites/${sid}`);
          return {
            success: true,
            site: {
              id: d.id,
              name: d.name,
              url: d.site_url,
              type: d.site_type,
              created: d.created,
            },
          };
        }
        case "list_recordings": {
          const d = await this._apiRequest("GET", `/sites/${sid}/recordings?offset=0&limit=10&sort=-created`);
          return {
            success: true,
            recordings: (d.recordings || d || []).slice
              ? (d.recordings || d || []).slice(0, 10).map((r) => ({
                  id: r.id,
                  duration: r.duration,
                  created: r.created,
                  countries: r.countries,
                  pages: r.pages_visited,
                }))
              : [],
            total: d.total_count || 0,
          };
        }
        case "get_recording": {
          const d = await this._apiRequest("GET", `/sites/${sid}/recordings/${args.recording_id}`);
          return { success: true, recording: d };
        }
        case "list_heatmaps": {
          const d = await this._apiRequest("GET", `/sites/${sid}/heatmaps`);
          return {
            success: true,
            heatmaps: (Array.isArray(d) ? d : d.heatmaps || []).map((h) => ({
              id: h.id,
              name: h.name,
              page_url: h.page_url,
              type: h.type,
              created: h.created,
              data_count: h.data_count,
            })),
          };
        }
        case "get_heatmap_data": {
          const d = await this._apiRequest("GET", `/sites/${sid}/heatmaps/${args.heatmap_id}`);
          return { success: true, heatmap: d };
        }
        case "list_feedback": {
          const d = await this._apiRequest("GET", `/sites/${sid}/feedback`);
          return {
            success: true,
            feedback: (Array.isArray(d) ? d : d.feedback || []).slice(0, 20).map((f) => ({
              id: f.id,
              message: f.message,
              rating: f.rating,
              created: f.created,
              page: f.page_url,
            })),
          };
        }
        case "list_surveys": {
          const d = await this._apiRequest("GET", `/sites/${sid}/surveys`);
          return {
            success: true,
            surveys: (Array.isArray(d) ? d : d.surveys || []).map((s) => ({
              id: s.id,
              name: s.name,
              status: s.status,
              responses: s.responses_count,
              created: s.created,
            })),
          };
        }
        case "get_site_stats": {
          const d = await this._apiRequest("GET", `/sites/${sid}/stats`);
          return { success: true, stats: d };
        }
        default:
          return { error: `Unknown Hotjar tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Hotjar error: ${e.message}` };
    }
  }
}

module.exports = HotjarConnector;
