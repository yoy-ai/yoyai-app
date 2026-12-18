// ============================================
// YOYAI LinkedIn Connector
// Auth: Access Token (OAuth2)
// Tools: get_profile, share_post, list_connections
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class LinkedInConnector extends BaseConnector {
  constructor() {
    super("linkedin", {
      name: "LinkedIn",
      category: "social",
      authType: "oauth2",
      description: "Get profile info, share posts, and manage LinkedIn connections.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "AQXi...",
          help: "LinkedIn OAuth2 access token with r_liteprofile, w_member_social, r_network scopes",
        },
      ],
      tools: [
        {
          name: "get_profile",
          description: "Get current user LinkedIn profile.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
        {
          name: "share_post",
          description: "Share a new post on LinkedIn.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string", description: "Post content/text" },
              url: { type: "string", description: "Optional URL to share" },
            },
            required: ["text"],
          },
        },
        {
          name: "list_connections",
          description: "List LinkedIn connections (first-degree connections).",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of connections to return", default: 20 },
            },
            required: [],
          },
        },
      ],
    });
  }

  // LinkedIn API v2 helper
  _apiRequest(method, endpoint, data = null) {
    const postData = data ? JSON.stringify(data) : "";

    const options = {
      hostname: "api.linkedin.com",
      path: `/v2/${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Restli-Protocol-Version": "2.0.0",
      },
    };

    return this._requestJson(options, {
      payload: postData,
      invalidMsg: "Invalid LinkedIn API response",
      timeoutMsg: "LinkedIn API timeout",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "LinkedIn access token is required." };
      }
      const profile = await this._apiRequest("GET", "me");
      return { success: true, message: `Connected as ${profile.localizedFirstName} ${profile.localizedLastName}` };
    } catch (e) {
      return { success: false, message: `LinkedIn connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "LinkedIn is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "get_profile":
          return await this._getProfile();
        case "share_post":
          return await this._sharePost(args);
        case "list_connections":
          return await this._listConnections(args.limit || 20);
        default:
          return { error: `Unknown LinkedIn tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `LinkedIn error: ${e.message}` };
    }
  }

  async _getProfile() {
    const profile = await this._apiRequest("GET", "me");
    return {
      success: true,
      profile: {
        id: profile.id,
        firstName: profile.localizedFirstName,
        lastName: profile.localizedLastName,
        name: `${profile.localizedFirstName} ${profile.localizedLastName}`,
      },
    };
  }

  async _sharePost(args) {
    const payload = {
      author: `urn:li:person:${(await this._apiRequest("GET", "me")).id}`,
      lifecycleState: "PUBLISHED",
      specificContent: {
        "com.linkedin.ugc.ShareContent": {
          shareCommentary: { text: args.text },
          shareMediaCategory: args.url ? "ARTICLE" : "NONE",
          media: args.url ? [{ status: "READY", originalUrl: args.url }] : [],
        },
      },
      visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
    };
    const result = await this._apiRequest("POST", "ugcPosts", payload);
    return { success: true, postId: result.id, message: "Post shared successfully." };
  }

  async _listConnections(limit) {
    const data = await this._apiRequest("GET", `connections?q=viewer&start=0&count=${Math.min(limit, 50)}`);
    const connections = data.elements.map((c) => ({
      id: c.id,
      firstName: c.firstName,
      lastName: c.lastName,
      name: `${c.firstName} ${c.lastName}`,
      headline: c.headline,
    }));
    return { success: true, connections, total: connections.length };
  }
}

module.exports = LinkedInConnector;
