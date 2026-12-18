// ============================================
// YOYAI RingCentral Connector
// Auth: Bearer token
// Tools: get_account_info, list_extensions, send_sms, list_call_log,
//        get_message_store, list_meetings, get_voicemail, get_presence
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class RingCentralConnector extends BaseConnector {
  constructor() {
    super("ringcentral", {
      name: "RingCentral",
      category: "communication",
      authType: "oauth2",
      description: "Unified communications: SMS, call logs, meetings, voicemail, and presence via RingCentral.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Access Token",
          type: "password",
          placeholder: "Bearer access token",
          help: "RingCentral Developer Console → OAuth → Generate access token",
        },
        {
          key: "accountId",
          label: "Account ID",
          type: "text",
          placeholder: "~",
          help: "Use ~ for the current account, or provide your account ID",
        },
      ],
      tools: [
        {
          name: "get_account_info",
          description: "Get RingCentral account details.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_extensions",
          description: "List enabled extensions on the account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "send_sms",
          description: "Send an SMS from the account.",
          parameters: {
            type: "object",
            properties: {
              to_number: {
                type: "string",
                description: "Recipient phone number",
              },
              from_number: {
                type: "string",
                description: "Sender phone number on this account",
              },
              message: { type: "string" },
            },
            required: ["to_number", "from_number", "message"],
          },
        },
        {
          name: "list_call_log",
          description: "List recent calls on the account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_message_store",
          description: "Get SMS messages from the message store.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "list_meetings",
          description: "List scheduled meetings on the account.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_voicemail",
          description: "Get recent voicemail messages.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_presence",
          description: "Get presence (availability) status of the extension.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _apiRequest(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const postData = body ? JSON.stringify(body) : "";
      const options = {
        hostname: "platform.ringcentral.com",
        path: `/restapi/v1.0${path}`,
        method: method,
        headers: {
          Authorization: `Bearer ${this.credentials.accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      };
      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.errorCode || `HTTP ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            if (res.statusCode === 204) resolve({ success: true });
            else reject(new Error("Invalid RingCentral API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("RingCentral API timeout"));
      });
      if (method !== "GET" && postData) req.write(postData);
      req.end();
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) return { success: false, message: "Access token is required." };
      const acct = this.credentials.accountId || "~";
      const d = await this._apiRequest("GET", `/account/${acct}`);
      return {
        success: true,
        message: `RingCentral connected: ${d.name || d.mainNumber || "Account found"}.`,
      };
    } catch (e) {
      return {
        success: false,
        message: `RingCentral connection failed: ${e.message}`,
      };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return {
        error: "RingCentral is not configured. Please add your access token.",
      };
    }
    const acct = this.credentials.accountId || "~";
    try {
      switch (toolName) {
        case "get_account_info": {
          const d = await this._apiRequest("GET", `/account/${acct}`);
          return {
            success: true,
            account: {
              id: d.id,
              name: d.name,
              mainNumber: d.mainNumber,
              type: d.type,
              status: d.status,
              serviceInfo: d.serviceInfo?.brand?.name,
            },
          };
        }
        case "list_extensions": {
          const d = await this._apiRequest("GET", `/account/${acct}/extension?status=Enabled`);
          return {
            success: true,
            extensions: (d.records || []).map((e) => ({
              id: e.id,
              extensionNumber: e.extensionNumber,
              name: e.name,
              type: e.type,
              status: e.status,
              email: e.contact?.email,
            })),
            total: d.paging?.totalElements,
          };
        }
        case "send_sms": {
          const body = {
            from: { phoneNumber: args.from_number },
            to: [{ phoneNumber: args.to_number }],
            text: args.message,
          };
          const d = await this._apiRequest("POST", `/account/${acct}/extension/~/sms`, body);
          return {
            success: true,
            messageId: d.id,
            status: d.messageStatus,
            created: d.creationTime,
            message: `SMS sent to ${args.to_number}.`,
          };
        }
        case "list_call_log": {
          const d = await this._apiRequest("GET", `/account/${acct}/call-log?perPage=50`);
          return {
            success: true,
            calls: (d.records || []).map((c) => ({
              id: c.id,
              direction: c.direction,
              type: c.type,
              from: c.from?.phoneNumber,
              to: c.to?.phoneNumber,
              duration: c.duration,
              startTime: c.startTime,
              result: c.result,
            })),
            total: d.paging?.totalElements,
          };
        }
        case "get_message_store": {
          const d = await this._apiRequest(
            "GET",
            `/account/${acct}/extension/~/message-store?messageType=SMS&perPage=20`,
          );
          return {
            success: true,
            messages: (d.records || []).map((m) => ({
              id: m.id,
              direction: m.direction,
              from: m.from?.phoneNumber || m.from?.name,
              to: (m.to || []).map((t) => t.phoneNumber || t.name).join(", "),
              subject: m.subject,
              status: m.readStatus,
              created: m.creationTime,
            })),
          };
        }
        case "list_meetings": {
          const d = await this._apiRequest("GET", `/account/${acct}/extension/~/meeting`);
          return {
            success: true,
            meetings: (d.records || []).map((m) => ({
              id: m.id,
              topic: m.topic,
              type: m.meetingType,
              start: m.schedule?.startTime,
              duration: m.schedule?.durationInMinutes,
              status: m.status,
            })),
          };
        }
        case "get_voicemail": {
          const d = await this._apiRequest(
            "GET",
            `/account/${acct}/extension/~/message-store?messageType=VoiceMail&perPage=10`,
          );
          return {
            success: true,
            voicemails: (d.records || []).map((v) => ({
              id: v.id,
              from: v.from?.phoneNumber || v.from?.name,
              duration: v.vmDuration,
              status: v.readStatus,
              created: v.creationTime,
            })),
          };
        }
        case "get_presence": {
          const d = await this._apiRequest("GET", `/account/${acct}/extension/~/presence`);
          return {
            success: true,
            presence: {
              extensionId: d.extension?.id,
              presenceStatus: d.presenceStatus,
              availabilityStatus: d.availabilityStatus,
              dndStatus: d.dndStatus,
              telephonyStatus: d.telephonyStatus,
            },
          };
        }
        default:
          return { error: `Unknown RingCentral tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `RingCentral error: ${e.message}` };
    }
  }
}

module.exports = RingCentralConnector;
