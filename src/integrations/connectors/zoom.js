// ============================================
// YOYAI Zoom Connector
// Auth: Server-to-Server OAuth Access Token
// Tools: list_meetings, create_meeting, get_meeting, list_recordings
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class ZoomConnector extends BaseConnector {
  constructor() {
    super("zoom", {
      name: "Zoom",
      category: "apps",
      authType: "oauth2",
      description: "Manage Zoom meetings, create new meetings, and access meeting recordings.",
      requiredFields: [
        {
          key: "accessToken",
          label: "Server-to-Server OAuth Access Token",
          type: "password",
          placeholder: "access token",
          help: "Zoom → App Marketplace → Server-to-Server OAuth → Generate access token",
        },
      ],
      tools: [
        {
          name: "list_meetings",
          description: "List upcoming and past meetings.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Max meetings to return (max 300)", default: 10 },
              type: {
                type: "string",
                description: "Meeting type: upcoming, live, upcoming_meetings",
                default: "upcoming",
              },
            },
            required: [],
          },
        },
        {
          name: "create_meeting",
          description: "Create a new Zoom meeting.",
          parameters: {
            type: "object",
            properties: {
              topic: { type: "string", description: "Meeting topic/title" },
              startTime: { type: "string", description: "Start time in ISO 8601 format (e.g., 2024-01-15T10:00:00Z)" },
              duration: { type: "number", description: "Duration in minutes", default: 60 },
              timezone: { type: "string", description: "Timezone (e.g., Australia/Sydney)", default: "UTC" },
              agenda: { type: "string", description: "Meeting description/agenda" },
            },
            required: ["topic", "startTime"],
          },
        },
        {
          name: "get_meeting",
          description: "Get details of a specific meeting by ID.",
          parameters: {
            type: "object",
            properties: {
              meetingId: { type: "string", description: "Zoom Meeting ID" },
            },
            required: ["meetingId"],
          },
        },
        {
          name: "list_recordings",
          description: "List cloud recordings from your Zoom account.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", description: "Max recordings to return", default: 10 },
              meetingId: { type: "string", description: "Optional: Filter by meeting ID" },
            },
            required: [],
          },
        },
      ],
    });
  }

  _apiRequest(method, endpoint, data = null) {
    const options = {
      hostname: "api.zoom.us",
      path: `/v2${endpoint}`,
      method: method,
      headers: {
        Authorization: `Bearer ${this.credentials.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
    };

    return this._requestJson(options, {
      payload: data ? JSON.stringify(data) : "",
    });
  }

  async testConnection() {
    try {
      if (!this.credentials?.accessToken) {
        return { success: false, message: "Access token is required." };
      }
      const result = await this._apiRequest("GET", "/users/me");
      return { success: true, message: `Connected! User: ${result.first_name} ${result.last_name}` };
    } catch (e) {
      return { success: false, message: `Zoom connection failed: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.credentials?.accessToken) {
      return { error: "Zoom is not configured. Please add your access token." };
    }

    try {
      switch (toolName) {
        case "list_meetings":
          return await this._listMeetings(args.limit || 10, args.type || "upcoming");
        case "create_meeting":
          return await this._createMeeting(args);
        case "get_meeting":
          return await this._getMeeting(args.meetingId);
        case "list_recordings":
          return await this._listRecordings(args.limit || 10, args.meetingId);
        default:
          return { error: `Unknown Zoom tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Zoom error: ${e.message}` };
    }
  }

  async _listMeetings(limit, type) {
    const result = await this._apiRequest("GET", `/users/me/meetings?type=${type}&page_count=${Math.min(limit, 300)}`);
    const meetings = (result.meetings || []).map((m) => ({
      id: m.id,
      topic: m.topic,
      startTime: m.start_time,
      duration: m.duration,
      timezone: m.timezone,
      status: m.status,
    }));
    return { success: true, meetings, total: meetings.length };
  }

  async _createMeeting(args) {
    const meetingData = {
      topic: args.topic,
      type: 2, // Scheduled meeting
      start_time: args.startTime,
      duration: args.duration || 60,
      timezone: args.timezone || "UTC",
    };
    if (args.agenda) meetingData.agenda = args.agenda;

    const result = await this._apiRequest("POST", "/users/me/meetings", meetingData);
    return {
      success: true,
      meeting: {
        id: result.id,
        joinUrl: result.join_url,
        startUrl: result.start_url,
        password: result.password,
      },
      message: `Meeting "${args.topic}" created.`,
    };
  }

  async _getMeeting(meetingId) {
    const result = await this._apiRequest("GET", `/meetings/${meetingId}`);
    return {
      success: true,
      meeting: {
        id: result.id,
        topic: result.topic,
        startTime: result.start_time,
        duration: result.duration,
        joinUrl: result.join_url,
        password: result.password,
        status: result.status,
      },
    };
  }

  async _listRecordings(limit, meetingId) {
    let endpoint = `/users/me/recordings?page_count=${Math.min(limit, 300)}`;
    if (meetingId) {
      endpoint = `/meetings/${meetingId}/recordings`;
    }
    const result = await this._apiRequest("GET", endpoint);
    const recordings = (result.meetings || []).flatMap((m) =>
      (m.recording_files || []).map((f) => ({
        meetingId: m.id,
        meetingTopic: m.topic,
        fileType: f.file_type,
        fileSize: f.file_size,
        playUrl: f.play_url,
        downloadUrl: f.download_url,
      })),
    );
    return { success: true, recordings, total: recordings.length };
  }
}

module.exports = ZoomConnector;
