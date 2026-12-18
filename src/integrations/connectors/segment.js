// ============================================
// YOYAI Segment Connector
// Customer data platform — events, traits, audiences
// Auth: API Token (Segment Public API)
// API: https://api.segmentapis.com
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class SegmentConnector extends BaseConnector {
  constructor() {
    super("segment", {
      name: "Segment",
      category: "analytics",
      authType: "apikey",
      description: "Track customer events, manage sources/destinations and explore user profiles via Segment.",
      requiredFields: [
        {
          key: "apiToken",
          label: "API Token",
          type: "password",
          placeholder: "xxx...",
          help: "Segment → Settings → Access Management → Tokens → Create Token (Workspace Owner role).",
        },
        {
          key: "writeKey",
          label: "Write Key (optional)",
          type: "password",
          placeholder: "yyy...",
          help: "Source Write Key — from Segment → Sources → [Your Source] → Settings → API Keys. Needed for track/identify calls.",
        },
      ],
      tools: [
        {
          name: "list_sources",
          description: "List all data sources.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_destinations",
          description: "List all enabled destinations.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_source",
          description: "Get details of a specific source.",
          parameters: {
            type: "object",
            properties: { sourceId: { type: "string" } },
            required: ["sourceId"],
          },
        },
        {
          name: "list_workspaces",
          description: "List all workspaces.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "track_event",
          description: "Track a custom event via Segment HTTP API.",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string" },
              event: { type: "string" },
              properties: { type: "object" },
              anonymousId: { type: "string" },
            },
            required: ["event"],
          },
        },
        {
          name: "identify_user",
          description: "Identify a user and set their traits.",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string" },
              traits: { type: "object" },
              anonymousId: { type: "string" },
            },
            required: ["userId"],
          },
        },
        {
          name: "get_profile",
          description: "Get a user profile by userId or anonymousId (requires Unify).",
          parameters: {
            type: "object",
            properties: {
              userId: { type: "string" },
              spaceId: {
                type: "string",
                description: "Segment Unify Space ID",
              },
            },
            required: ["userId", "spaceId"],
          },
        },
        {
          name: "list_audiences",
          description: "List Engage audiences.",
          parameters: {
            type: "object",
            properties: { spaceId: { type: "string" } },
            required: ["spaceId"],
          },
        },
      ],
    });
  }

  // [debt] One owner for the HTTPS-JSON transport. _request, _httpTrack and
  // _httpIdentify each carried the same mechanism — build opts (port 443 pinned),
  // https.request, accumulate the body on "data", settle on "end", error→reject,
  // 15s setTimeout→destroy→"Segment API timeout", then write+end. Only the
  // response policy differs, so that is the one thing a caller now supplies.
  // Each caller keeps its own status/JSON policy verbatim: the Public-API path
  // still distinguishes 204/401 and prefers json.data.message, while the
  // write-key path still fails open to { success: true } on a non-JSON 2xx body.
  _httpsJson({ hostname, path, method, headers, write = null, settle }) {
    return new Promise((resolve, reject) => {
      const opts = { hostname, port: 443, path, method, headers };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => settle(res, data, resolve, reject));
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Segment API timeout"));
      });
      if (write !== null) req.write(write);
      req.end();
    });
  }

  _request(method, path, body = null) {
    const post = body ? JSON.stringify(body) : "";
    return this._httpsJson({
      hostname: "api.segmentapis.com",
      path,
      method,
      headers: {
        Authorization: `Bearer ${this.credentials?.apiToken || ""}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "YOY-AI/1.0",
      },
      write: method !== "GET" && post ? post : null,
      settle: (res, data, resolve, reject) => {
        try {
          if (res.statusCode === 204) return resolve({});
          const json = JSON.parse(data);
          if (res.statusCode === 401) return reject(new Error("Invalid Segment API token."));
          if (res.statusCode >= 400)
            return reject(new Error(json.data?.message || json.message || `Segment error ${res.statusCode}`));
          resolve(json);
        } catch (e) {
          reject(new Error("Invalid Segment API response"));
        }
      },
    });
  }

  _httpTrack(body) {
    return this._writeKeyEvent("/v1/track", JSON.stringify(body));
  }

  _httpIdentify(body) {
    return this._writeKeyEvent("/v1/identify", JSON.stringify(body));
  }

  // Write-key ingestion endpoints differ only by path; they share the settle
  // policy (fail open to { success: true } on a non-JSON 2xx body) because the
  // ingestion API answers 200 with an empty body on success.
  _writeKeyEvent(path, post) {
    const auth = Buffer.from(`${this.credentials?.writeKey || ""}:`).toString("base64");
    return this._httpsJson({
      hostname: "api.segment.io",
      path,
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        "User-Agent": "YOY-AI/1.0",
      },
      write: post,
      settle: (res, data, resolve, reject) => {
        try {
          const json = JSON.parse(data);
          if (res.statusCode >= 400) return reject(new Error(json.message || `Segment error ${res.statusCode}`));
          resolve(json);
        } catch {
          if (res.statusCode >= 400) return reject(new Error(`Segment error ${res.statusCode}`));
          resolve({ success: true });
        }
      },
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.apiToken && !this.credentials?.writeKey)
        return {
          success: false,
          message: "API Token or Write Key is required.",
        };
      const d = await this._request("GET", "/");
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Segment connected. API version: ${d.data?.version || "v1"}`,
      };
    } catch (e) {
      return { success: false, message: `Segment: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Segment is not connected." };
    try {
      switch (toolName) {
        case "list_sources": {
          const d = await this._request("GET", "/catalog/sources?pagination[count]=50");
          return {
            success: true,
            sources: (d.data?.sources || []).slice(0, 20).map((s) => ({
              id: s.id,
              name: s.name,
              category: s.categories?.[0],
            })),
          };
        }
        case "list_destinations": {
          const d = await this._request("GET", "/catalog/destinations?pagination[count]=50");
          return {
            success: true,
            destinations: (d.data?.destinations || []).slice(0, 20).map((d) => ({
              id: d.id,
              name: d.name,
              category: d.categories?.[0],
            })),
          };
        }
        case "get_source": {
          const d = await this._request("GET", `/sources/${args.sourceId}`);
          const s = d.data?.source;
          return {
            success: true,
            source: {
              id: s?.id,
              name: s?.name,
              slug: s?.slug,
              enabled: s?.enabled,
              writeKeys: s?.writeKeys?.map((k) => k.slice(0, 8) + "..."),
            },
          };
        }
        case "list_workspaces": {
          const d = await this._request("GET", "/workspaces");
          return {
            success: true,
            workspaces: (d.data?.workspaces || []).map((w) => ({
              id: w.id,
              name: w.name,
              slug: w.slug,
            })),
          };
        }
        case "track_event": {
          if (!this.credentials?.writeKey) return { error: "Write Key is required for track_event." };
          const body = {
            type: "track",
            event: args.event,
            userId: args.userId,
            anonymousId: args.anonymousId || `anon-${Date.now()}`,
            properties: args.properties || {},
          };
          await this._httpTrack(body);
          return {
            success: true,
            message: `Event "${args.event}" tracked for user ${args.userId || args.anonymousId}.`,
          };
        }
        case "identify_user": {
          if (!this.credentials?.writeKey) return { error: "Write Key is required for identify_user." };
          const body = {
            type: "identify",
            userId: args.userId,
            traits: args.traits || {},
            anonymousId: args.anonymousId,
          };
          await this._httpIdentify(body);
          return {
            success: true,
            message: `User ${args.userId} identified with ${Object.keys(args.traits || {}).length} traits.`,
          };
        }
        case "get_profile": {
          const d = await this._request(
            "GET",
            `/spaces/${args.spaceId}/collections/users/profiles/user_id:${args.userId}/traits`,
          );
          return {
            success: true,
            userId: args.userId,
            traits: d.data?.traits,
            cursor: d.data?.cursor,
          };
        }
        case "list_audiences": {
          const d = await this._request("GET", `/spaces/${args.spaceId}/audiences`);
          return {
            success: true,
            audiences: (d.data?.audiences || []).map((a) => ({
              id: a.id,
              name: a.name,
              description: a.description,
              enabled: a.enabled,
            })),
          };
        }
        default:
          return { error: `Unknown Segment tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Segment error: ${e.message}` };
    }
  }
}

module.exports = SegmentConnector;
