#!/usr/bin/env node
// time-mcp — zero-dependency MCP server (pure Node, JSON-RPC over stdio)
// Current time, timezone conversion, date math. No SDK, no npm install.

const SERVER_INFO = { name: "time", version: "1.0.0" };

const TZ_DESC = "IANA timezone, e.g. Australia/Sydney, Asia/Shanghai, America/New_York, UTC";

const TOOLS = [
  {
    name: "get_current_time",
    title: "Get current time",
    description: "Get the current date/time in a given IANA timezone (e.g. Australia/Sydney). Lists common zones if omitted.",
    inputSchema: {
      type: "object",
      properties: { timezone: { type: "string", description: TZ_DESC } },
    },
  },
  {
    name: "convert_time",
    title: "Convert time between zones",
    description: "Convert a time from one timezone to another ('YYYY-MM-DD HH:MM' in sourceTz, or ISO).",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "string", description: "Time to convert: ISO 8601 or 'YYYY-MM-DD HH:MM'" },
        sourceTz: { type: "string", description: TZ_DESC },
        targetTz: { type: "string", description: TZ_DESC },
      },
      required: ["time", "sourceTz", "targetTz"],
    },
  },
  {
    name: "date_math",
    title: "Date arithmetic",
    description: "Add/subtract days/hours/minutes to a date, or diff two dates.",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", description: "Base date: ISO 8601, 'YYYY-MM-DD HH:MM', or 'now'" },
        op: { type: "string", enum: ["add", "diff"], description: "add: apply offsets; diff: difference to target" },
        days: { type: "number" }, hours: { type: "number" }, minutes: { type: "number" },
        target: { type: "string", description: "For diff: the second date" },
        timezone: { type: "string", description: TZ_DESC },
      },
      required: ["base", "op"],
    },
  },
];

const fmt = (d, tz) => {
  try {
    return new Intl.DateTimeFormat("en-AU", {
      timeZone: tz, weekday: "short", year: "numeric", month: "short", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
      timeZoneName: "shortOffset",
    }).format(d);
  } catch { return d.toISOString() + " (invalid tz, showing UTC)"; }
};
const validTz = (tz) => { try { Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };

function getCurrentTime({ timezone } = {}) {
  const now = new Date();
  if (!timezone) {
    const zones = ["UTC", "Australia/Sydney", "Asia/Shanghai", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles"];
    return `Common timezones right now (UTC ref: ${now.toISOString()}):\n` +
      zones.map((tz) => `${tz.padEnd(22)} ${fmt(now, tz)}`).join("\n") +
      `\n\nTip: pass timezone= for a specific zone.`;
  }
  if (!validTz(timezone)) return `Invalid timezone "${timezone}". Use IANA names like Australia/Sydney, Asia/Shanghai, America/New_York, UTC.`;
  return `Current time in ${timezone}:\n${fmt(now, timezone)}\n(ISO-UTC: ${now.toISOString()})`;
}

function convertTime({ time, sourceTz, targetTz } = {}) {
  if (!validTz(sourceTz) || !validTz(targetTz)) return `Invalid timezone. Use IANA names (e.g. Australia/Sydney, UTC).`;
  let instant;
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(time) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(time)) {
    const naive = new Date(time.replace(" ", "T") + "Z");
    if (isNaN(naive.getTime())) return `Could not parse time "${time}".`;
    const srcFmt = new Intl.DateTimeFormat("en-US", { timeZone: sourceTz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const parts = srcFmt.formatToParts(naive).reduce((a, p) => ((a[p.type] = p.value), a), {});
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
    const offset = asUtc - naive.getTime();
    instant = new Date(naive.getTime() - offset);
  } else {
    instant = new Date(time);
  }
  if (isNaN(instant.getTime())) return `Could not parse time "${time}". Use ISO 8601 or 'YYYY-MM-DD HH:MM'.`;
  return `${time} (${sourceTz}) =\n${fmt(instant, targetTz)} (${targetTz})\nISO-UTC: ${instant.toISOString()}`;
}

function dateMath({ base, op, days = 0, hours = 0, minutes = 0, target, timezone = "UTC" } = {}) {
  const parseInTz = (str) => {
    if (/^now$/i.test(str)) return new Date();
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
  };
  const b = parseInTz(base);
  if (!b) return `Could not parse base date "${base}".`;
  if (op === "add") {
    const r = new Date(b.getTime() + days * 864e5 + hours * 36e5 + minutes * 6e4);
    const sign = (n) => (n < 0 ? `-${n}` : `+${n}`);
    return `${base} ${sign(days)}d ${sign(hours)}h ${sign(minutes)}m =\n${fmt(r, timezone)} (${timezone})\nISO-UTC: ${r.toISOString()}`;
  }
  if (!target) return "diff op requires target date.";
  const t = parseInTz(target);
  if (!t) return `Could not parse target date "${target}".`;
  let ms = t.getTime() - b.getTime();
  const neg = ms < 0;
  ms = Math.abs(ms);
  const totalMin = Math.floor(ms / 6e4);
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  return `${base} → ${target}\nDifference: ${neg ? "-" : ""}${d} days ${h} hours ${m} minutes`;
}

async function callTool(name, args) {
  if (name === "get_current_time") return getCurrentTime(args);
  if (name === "convert_time") return convertTime(args);
  if (name === "date_math") return dateMath(args);
  throw new Error(`Unknown tool: ${name}`);
}

// ---- JSON-RPC stdio loop ----
// Harness is owned by stdio-rpc-server (single owner). This file states only
// what makes it different: SERVER_INFO, TOOLS, callTool.
require("./stdio-rpc-server").serve({ serverInfo: SERVER_INFO, tools: TOOLS, callTool });
