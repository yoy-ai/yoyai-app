// ============================================
// YOYAI Acuity Scheduling Connector
// Appointment scheduling for service businesses
// Auth: User ID + API Key (Basic Auth)
// API: https://developers.acuityscheduling.com/
// ============================================

const BaseConnector = require("../base-connector");
const https = require("https");

class AcuityConnector extends BaseConnector {
  constructor() {
    super("acuity", {
      name: "Acuity Scheduling",
      category: "scheduling",
      authType: "credentials",
      description:
        "View appointments, check availability, create bookings and manage clients via Acuity Scheduling API.",
      requiredFields: [
        {
          key: "userId",
          label: "User ID",
          type: "text",
          placeholder: "12345678",
          help: "acuityscheduling.com → Integrations → API → Your User ID",
        },
        {
          key: "apiKey",
          label: "API Key",
          type: "password",
          placeholder: "your-api-key",
          help: "acuityscheduling.com → Integrations → API → API Key",
        },
      ],
      tools: [
        {
          name: "list_appointments",
          description: "List upcoming appointments.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              minDate: { type: "string", description: "YYYY-MM-DD" },
              maxDate: { type: "string", description: "YYYY-MM-DD" },
            },
            required: [],
          },
        },
        {
          name: "get_appointment",
          description: "Get details of a specific appointment.",
          parameters: {
            type: "object",
            properties: { appointmentId: { type: "number" } },
            required: ["appointmentId"],
          },
        },
        {
          name: "cancel_appointment",
          description: "Cancel an appointment.",
          parameters: {
            type: "object",
            properties: {
              appointmentId: { type: "number" },
              reason: { type: "string" },
            },
            required: ["appointmentId"],
          },
        },
        {
          name: "list_appointment_types",
          description: "List available appointment types.",
          parameters: { type: "object", properties: {}, required: [] },
        },
        {
          name: "get_availability",
          description: "Get available time slots for an appointment type.",
          parameters: {
            type: "object",
            properties: {
              appointmentTypeId: { type: "number" },
              date: { type: "string", description: "YYYY-MM-DD" },
            },
            required: ["appointmentTypeId", "date"],
          },
        },
        {
          name: "create_appointment",
          description: "Book a new appointment.",
          parameters: {
            type: "object",
            properties: {
              appointmentTypeId: { type: "number" },
              datetime: {
                type: "string",
                description: "ISO 8601 e.g. 2026-03-25T14:00:00",
              },
              firstName: { type: "string" },
              lastName: { type: "string" },
              email: { type: "string" },
              phone: { type: "string" },
              notes: { type: "string" },
            },
            required: ["appointmentTypeId", "datetime", "firstName", "lastName", "email"],
          },
        },
        {
          name: "list_clients",
          description: "List clients/customers.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 20 },
              search: { type: "string" },
            },
            required: [],
          },
        },
        {
          name: "get_business_info",
          description: "Get business/calendar info.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      ],
    });
  }

  _request(method, path, body = null) {
    return new Promise((resolve, reject) => {
      const auth = Buffer.from(`${this.credentials?.userId}:${this.credentials?.apiKey}`).toString("base64");
      const qs = path.includes("?") ? "&" : "?";
      const post = body
        ? new URLSearchParams(
            Object.entries(body).flatMap(([k, v]) => (Array.isArray(v) ? v.map((i) => [k + "[]", i]) : [[k, v]])),
          ).toString()
        : "";
      const opts = {
        hostname: "acuityscheduling.com",
        port: 443,
        path: `/api/v1${path}`,
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": method === "GET" ? "application/json" : "application/x-www-form-urlencoded",
          Accept: "application/json",
          "User-Agent": "YOY-AI/1.0",
        },
      };
      const req = https.request(opts, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode === 401) return reject(new Error("Invalid Acuity User ID or API Key."));
            if (res.statusCode === 404) return reject(new Error(`Acuity resource not found: ${path}`));
            if (res.statusCode >= 400)
              return reject(new Error(json.message || json.error || `Acuity error ${res.statusCode}`));
            resolve(json);
          } catch (e) {
            reject(new Error("Invalid Acuity API response"));
          }
        });
      });
      req.on("error", reject);
      req.setTimeout(15000, () => {
        req.destroy();
        reject(new Error("Acuity API timeout"));
      });
      if (method !== "GET" && post) req.write(post);
      req.end();
    });
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.userId) return { success: false, message: "User ID is required." };
      if (!this.credentials?.apiKey) return { success: false, message: "API Key is required." };
      const d = await this._request("GET", "/me");
      this.connected = true;
      this.accountEmail = d.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `Acuity Scheduling connected for ${d.firstName || ""} ${d.lastName || ""} (${d.email})`.trim(),
      };
    } catch (e) {
      return { success: false, message: `Acuity: ${e.message}` };
    }
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected) return { error: "Acuity Scheduling is not connected." };
    try {
      switch (toolName) {
        case "list_appointments": {
          let q = `?max=${args.limit || 20}&direction=ASC`;
          if (args.minDate) q += `&minDate=${args.minDate}`;
          if (args.maxDate) q += `&maxDate=${args.maxDate}`;
          const d = await this._request("GET", `/appointments${q}`);
          return {
            success: true,
            appointments: (Array.isArray(d) ? d : []).map((a) => ({
              id: a.id,
              type: a.type,
              date: a.date,
              time: a.time,
              endTime: a.endTime,
              client: `${a.firstName || ""} ${a.lastName || ""}`.trim(),
              email: a.email,
              phone: a.phone,
              status: a.canceled ? "cancelled" : "booked",
            })),
          };
        }
        case "get_appointment": {
          const d = await this._request("GET", `/appointments/${args.appointmentId}`);
          return {
            success: true,
            appointment: {
              id: d.id,
              type: d.type,
              date: d.date,
              time: d.time,
              endTime: d.endTime,
              client: `${d.firstName || ""} ${d.lastName || ""}`.trim(),
              email: d.email,
              phone: d.phone,
              notes: d.notes,
              confirmationPage: d.confirmationPage,
            },
          };
        }
        case "cancel_appointment": {
          const body = {};
          if (args.reason) body.reason = args.reason;
          await this._request("PUT", `/appointments/${args.appointmentId}/cancel`, body);
          return {
            success: true,
            message: `Appointment ${args.appointmentId} cancelled.`,
          };
        }
        case "list_appointment_types": {
          const d = await this._request("GET", "/appointment-types");
          return {
            success: true,
            appointmentTypes: (Array.isArray(d) ? d : []).map((t) => ({
              id: t.id,
              name: t.name,
              duration: t.duration,
              price: t.price,
              color: t.color,
              description: t.description?.slice(0, 200),
            })),
          };
        }
        case "get_availability": {
          const d = await this._request(
            "GET",
            `/availability/times?appointmentTypeID=${args.appointmentTypeId}&date=${args.date}`,
          );
          return {
            success: true,
            date: args.date,
            availableTimes: (Array.isArray(d) ? d : []).map((t) => t.time),
          };
        }
        case "create_appointment": {
          const body = {
            appointmentTypeID: args.appointmentTypeId,
            datetime: args.datetime,
            firstName: args.firstName,
            lastName: args.lastName,
            email: args.email,
          };
          if (args.phone) body.phone = args.phone;
          if (args.notes) body.notes = args.notes;
          const d = await this._request("POST", "/appointments", body);
          return {
            success: true,
            appointment: {
              id: d.id,
              type: d.type,
              date: d.date,
              time: d.time,
              confirmationPage: d.confirmationPage,
            },
            message: `Appointment booked for ${args.firstName} ${args.lastName} on ${d.date} at ${d.time}.`,
          };
        }
        case "list_clients": {
          let q = `?max=${args.limit || 20}`;
          if (args.search) q += `&search=${encodeURIComponent(args.search)}`;
          const d = await this._request("GET", `/clients${q}`);
          return {
            success: true,
            clients: (Array.isArray(d) ? d : []).map((c) => ({
              id: c.id,
              name: `${c.firstName || ""} ${c.lastName || ""}`.trim(),
              email: c.email,
              phone: c.phone,
              appointments: c.appointments,
            })),
          };
        }
        case "get_business_info": {
          const d = await this._request("GET", "/me");
          return {
            success: true,
            business: {
              id: d.id,
              name: `${d.firstName || ""} ${d.lastName || ""}`.trim(),
              email: d.email,
              businessName: d.businessName,
              timezone: d.timezone,
            },
          };
        }
        default:
          return { error: `Unknown Acuity tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `Acuity error: ${e.message}` };
    }
  }
}

module.exports = AcuityConnector;
