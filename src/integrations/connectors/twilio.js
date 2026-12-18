// ============================================
// YOYAI Twilio Connector
// Auth: Basic auth (accountSid:authToken)
// Tools: send_sms, list_messages, make_call, get_account_info
// ============================================

const BaseConnector = require("../base-connector");

class TwilioConnector extends BaseConnector {
  constructor() {
    super("twilio", {
      name: "Twilio",
      category: "apps",
      authType: "token",
      description: "Send SMS messages, make phone calls, and manage Twilio communications.",
      requiredFields: [
        {
          key: "accountSid",
          label: "Account SID",
          type: "text",
          placeholder: "ACxxx...",
          help: "Twilio Console → Account SID",
        },
        {
          key: "authToken",
          label: "Auth Token",
          type: "password",
          placeholder: "xxx...",
          help: "Twilio Console → Auth Token",
        },
      ],
      tools: [
        {
          name: "send_sms",
          description: "Send an SMS message to a phone number.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient phone number (e.g., +1234567890)" },
              from: { type: "string", description: "Twilio phone number to send from" },
              body: { type: "string", description: "Message body" },
            },
            required: ["to", "from", "body"],
          },
        },
        {
          name: "list_messages",
          description: "List recent SMS messages.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Number of messages to return", default: 20 },
            },
            required: [],
          },
        },
        {
          name: "make_call",
          description: "Make a phone call to a number.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient phone number" },
              from: { type: "string", description: "Twilio phone number to call from" },
              url: { type: "string", description: "TwimL URL for the call (optional)" },
            },
            required: ["to", "from"],
          },
        },
        {
          name: "get_account_info",
          description: "Get your Twilio account information.",
          parameters: {
            type: "object",
            properties: {},
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const accountSid = this.credentials.accountSid;
    const authToken = this.credentials.authToken;
    const postData = data ? new URLSearchParams(data).toString() : "";

    const options = {
      hostname: "api.twilio.com",
      path: `/2010-04-01/Accounts/${accountSid}/${endpoint}`,
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
    };

    if (method === "GET" && postData) options.path += "?" + postData;

    return this._requestJson(options, {
      payload: postData,
      invalidMsg: "Invalid Twilio response",
      timeoutMsg: "Twilio API timeout",
      errorOf: BaseConnector.errorOfEnvelope("message"),
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accountSid || !this.credentials?.authToken) {
        return { success: false, message: "Account SID and Auth Token are required." };
      }
      const result = await this._apiRequest("GET", "Messages.json?PageSize=1");
      return { success: true, message: `Connected! Account: ${result.account_sid}` };
    } catch (e) {
      return { success: false, message: `Twilio connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accountSid || !this.credentials?.authToken) {
      return { error: "Twilio is not configured. Please add your Account SID and Auth Token." };
    }

    try {
      switch (toolName) {
        case "send_sms":
          return await this._sendSms(args);
        case "list_messages":
          return await this._listMessages(args.limit || 20);
        case "make_call":
          return await this._makeCall(args);
        case "get_account_info":
          return await this._getAccountInfo();
        default:
          return { error: `Unknown Twilio tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Twilio error: ${e.message}` };
    }
  }

  async _sendSms(args) {
    const data = {
      To: args.to,
      From: args.from,
      Body: args.body,
    };
    const result = await this._apiRequest("POST", "Messages.json", data);
    return {
      success: true,
      message_sid: result.sid,
      status: result.status,
      message: `SMS sent to ${args.to}`,
    };
  }

  async _listMessages(limit) {
    const result = await this._apiRequest("GET", `Messages.json?PageSize=${Math.min(limit, 100)}`);
    const messages = result.messages.map((m) => ({
      sid: m.sid,
      to: m.to,
      from: m.from,
      body: m.body,
      status: m.status,
      date_sent: m.date_sent,
    }));
    return { success: true, messages, total: result.messages.length };
  }

  async _makeCall(args) {
    const data = {
      To: args.to,
      From: args.from,
    };
    if (args.url) data.Url = args.url;

    const result = await this._apiRequest("POST", "Calls.json", data);
    return {
      success: true,
      call_sid: result.sid,
      status: result.status,
      message: `Call initiated to ${args.to}`,
    };
  }

  async _getAccountInfo() {
    const result = await this._apiRequest("GET", ".json");
    return {
      success: true,
      account: {
        sid: result.sid,
        name: result.friendly_name,
        status: result.status,
        type: result.type,
        region: result.region,
      },
    };
  }
}

module.exports = TwilioConnector;
