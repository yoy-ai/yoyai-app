"use strict";
/**
 * YOY SDK Runtime — Agent tool-schema data zone (split from tools.js, AME Cycle 42).
 * Pure wiring data: EMAIL_AGENT_TOOLS + CALENDAR_AGENT_TOOLS, byte-verbatim
 * L487-926 @ pin 01ed812f. Sole module dep: jsonSchema (require "ai").
 * Consumers: agent.js (via tools.js facade re-export) + dynamic inject paths.
 */
const { jsonSchema } = require("ai");

// ── EMAIL ASSISTANT TOOLS (injected on demand via email_assistant meta-tool) ─
// Chatroom-first: LLM reads emails, drafts replies in chat, asks user to confirm.
// Single email_send replaces the old submit/approve/reject flow.
const EMAIL_AGENT_TOOLS = {
  email_get_summary: {
    description:
      "Get a prioritised smart summary of recent emails. Shows urgent, action-needed, and FYI groups with counts.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        since: { type: "string", description: "ISO date string — only emails after this time" },
        limit: { type: "number", description: "Max emails to summarise (default 20)" },
      },
    }),
    execute: async (args) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available. Email may not be connected." };
      return await mod.getSmartSummary(args || {});
    },
  },
  email_read: {
    description: "Read a specific email by ID. Returns full subject, body, from, to, date, and thread info.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailId: { type: "string", description: "The email ID to read" },
      },
      required: ["emailId"],
    }),
    execute: async ({ emailId }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      const results = await mod.searchEmails({ query: emailId, limit: 1 });
      if (!results?.emails?.length) return { success: false, error: `Email ${emailId} not found.` };
      return { success: true, email: results.emails[0] };
    },
  },
  email_followup_list: {
    description:
      "List sent emails awaiting reply (sent >=3 days ago, no response yet). Shows follow-up candidates with days-sent.",
    inputSchema: jsonSchema({ type: "object", properties: {} }),
    execute: async () => {
      const fe = global.__emailFollowupEngine;
      if (!fe) return { success: false, error: "Follow-up engine not available." };
      return fe.scanFollowups();
    },
  },
  email_followup_done: {
    description:
      "Mark a follow-up as handled (done). Use after user confirms they followed up or the matter is closed.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailId: { type: "string", description: "Email ID from email_followup_list" },
        snoozeDays: { type: "number", description: "Optional: snooze instead of done (re-appear in N days)" },
      },
      required: ["emailId"],
    }),
    execute: async ({ emailId, snoozeDays }) => {
      const fe = global.__emailFollowupEngine;
      if (!fe) return { success: false, error: "Follow-up engine not available." };
      return snoozeDays ? fe.snooze(emailId, snoozeDays) : fe.markDone(emailId);
    },
  },
  email_cleanup_scan: {
    description:
      "Scan inbox for cleanup opportunities: unsubscribe candidates (grouped by sender with List-Unsubscribe links) and newsletter/promotional bulk-archive groups. Plan-only — never executes.",
    inputSchema: jsonSchema({
      type: "object",
      properties: { mode: { type: "string", description: '"unsubscribes" (default) or "bulkArchive"' } },
    }),
    execute: async ({ mode }) => {
      const ce = global.__emailCleanupEngine;
      if (!ce) return { success: false, error: "Cleanup engine not available." };
      return mode === "bulkArchive" ? ce.planBulkArchive() : ce.scanUnsubscribes();
    },
  },
  email_vip_manage: {
    description:
      "Add/remove VIP senders. VIP emails are pinned to the top of digests and pushed to chat instantly on arrival.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        action: { type: "string", description: '"add" or "remove" or "list"' },
        sender: { type: "string", description: "Email address (for add/remove)" },
      },
      required: ["action"],
    }),
    execute: async ({ action, sender }) => {
      const de = global.__emailDigestEngine;
      if (!de) return { success: false, error: "Digest engine not available." };
      const s = de.getSettings ? de.getSettings() : de.settings;
      const list = Array.isArray(s.vipSenders) ? s.vipSenders : [];
      const norm = String(sender || "")
        .toLowerCase()
        .trim();
      if (action === "list") return { success: true, vipSenders: list };
      if (!norm) return { success: false, error: "sender required for add/remove" };
      const idx = list.findIndex((v) => String(v).toLowerCase() === norm);
      if (action === "add") {
        if (idx >= 0) return { success: true, already: true, vipSenders: list };
        list.push(norm);
      } else if (action === "remove") {
        if (idx < 0) return { success: true, notFound: true, vipSenders: list };
        list.splice(idx, 1);
      } else return { success: false, error: "action must be add/remove/list" };
      if (de.saveSettings) de.saveSettings({ vipSenders: list });
      else if (de.settings) {
        de.settings.vipSenders = list;
        de._saveSettings && de._saveSettings();
      }
      return { success: true, vipSenders: list };
    },
  },
  email_search: {
    description: "Search emails by query string. Searches subjects, bodies, senders, and recipients.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        query: { type: "string", description: "Search query — sender name, subject keyword, etc." },
        limit: { type: "number", description: "Max results (default 10)" },
      },
      required: ["query"],
    }),
    execute: async ({ query, limit }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      return await mod.searchEmails({ query, limit: limit || 10 });
    },
  },
  email_classify: {
    description: "Classify an email by urgency and category. Returns classification label and reasoning.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailId: { type: "string", description: "The email ID to classify" },
      },
      required: ["emailId"],
    }),
    execute: async ({ emailId }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      const results = await mod.searchEmails({ query: emailId, limit: 1 });
      if (!results?.emails?.length) return { success: false, error: `Email ${emailId} not found.` };
      return await mod.classifyEmail(results.emails[0]);
    },
  },
  email_extract_actions: {
    description:
      "Extract action items from one or more emails. Returns a list of tasks, deadlines, and who's responsible.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailIds: {
          type: "array",
          items: { type: "string" },
          description: "Array of email IDs to extract actions from",
        },
      },
      required: ["emailIds"],
    }),
    execute: async ({ emailIds }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      const emails = [];
      for (const id of emailIds) {
        const r = await mod.searchEmails({ query: id, limit: 1 });
        if (r?.emails?.[0]) emails.push(r.emails[0]);
      }
      if (!emails.length) return { success: false, error: "No emails found for given IDs." };
      return await mod.extractActionItems(emails);
    },
  },
  email_contact_insights: {
    description: "Get insights about contacts — communication frequency, last contact date, topics discussed.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailAddresses: {
          type: "array",
          items: { type: "string" },
          description: "Email addresses to get insights for",
        },
      },
      required: ["emailAddresses"],
    }),
    execute: async ({ emailAddresses }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      return await mod.getContactInsights(emailAddresses);
    },
  },
  email_draft_reply: {
    description:
      "Draft a reply to an existing email. The draft is shown to the user in chat for review. DO NOT send automatically.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        emailId: { type: "string", description: "The email ID to reply to" },
        tone: { type: "string", description: "Tone: professional, friendly, formal, casual (default: professional)" },
        additionalInstructions: {
          type: "string",
          description: "Extra instructions for the draft (e.g., 'keep it brief', 'mention the deadline')",
        },
      },
      required: ["emailId"],
    }),
    execute: async ({ emailId, tone, additionalInstructions }) => {
      const mod = global.draftEngine;
      if (!mod) return { success: false, error: "Draft Engine not available." };
      return await mod.draftReply({ emailId, tone, additionalInstructions });
    },
  },
  email_draft_new: {
    description:
      "Draft a new email (not a reply). The draft is shown to the user in chat for review. DO NOT send automatically.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address" },
        subject: { type: "string", description: "Email subject" },
        context: { type: "string", description: "What the email should say — key points, purpose, etc." },
        tone: { type: "string", description: "Tone: professional, friendly, formal, casual (default: professional)" },
      },
      required: ["to", "subject", "context"],
    }),
    execute: async ({ to, subject, context, tone }) => {
      const mod = global.draftEngine;
      if (!mod) return { success: false, error: "Draft Engine not available." };
      return await mod.draftNew({ to, subject, context, tone });
    },
  },
  email_refine_draft: {
    description:
      "Refine an existing draft based on user feedback. E.g., 'make it shorter', 'more formal', 'add the meeting time'.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        draftId: { type: "string", description: "The draft ID to refine" },
        feedback: { type: "string", description: "What to change about the draft" },
      },
      required: ["draftId", "feedback"],
    }),
    execute: async ({ draftId, feedback }) => {
      const mod = global.draftEngine;
      if (!mod) return { success: false, error: "Draft Engine not available." };
      return await mod.refineDraft({ draftId, feedback });
    },
  },
  email_send: {
    description:
      "Send a previously drafted email. ONLY call this after the user has explicitly confirmed they want to send. " +
      "The typical flow is: draft → show user → user approves → call email_send.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        draftId: { type: "string", description: "The draft ID to send" },
      },
      required: ["draftId"],
    }),
    execute: async ({ draftId }) => {
      const mod = global.approvalGateway;
      if (!mod) return { success: false, error: "Approval Gateway not available." };
      return await mod.approveDraft({ draftId });
    },
  },
  email_list_recent: {
    description:
      "List recent emails with basic info (subject, from, date, preview). Lighter than get_summary when you just need a quick list.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        limit: { type: "number", description: "Number of recent emails to list (default 10)" },
      },
    }),
    execute: async ({ limit }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      return await mod.getSmartSummary({ limit: limit || 10 });
    },
  },
  email_get_thread: {
    description: "Get the full thread/conversation for a given email. Returns all emails in the conversation chain.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        threadId: { type: "string", description: "The thread/conversation ID" },
      },
      required: ["threadId"],
    }),
    execute: async ({ threadId }) => {
      const mod = global.emailIntelligence;
      if (!mod) return { success: false, error: "Email Intelligence not available." };
      return await mod.searchEmails({ query: `thread:${threadId}`, limit: 50 });
    },
  },
};

// ── CALENDAR ASSISTANT TOOLS (injected on demand via calendar_assistant meta-tool) ──
const CALENDAR_AGENT_TOOLS = {
  calendar_today: {
    description:
      "Get today's schedule with all events, times, locations, and attendees. Includes current/upcoming event highlights.",
    inputSchema: jsonSchema({ type: "object", properties: {} }),
    execute: async () => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available. Calendar may not be connected." };
      return await mod.getTodaySummary();
    },
  },
  calendar_upcoming: {
    description: "Get upcoming events. Default: next 7 days. Pass daysAhead to look further ahead.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        daysAhead: { type: "number", description: "Number of days to look ahead (default 7)" },
        limit: { type: "number", description: "Max events to return (default 20)" },
      },
    }),
    execute: async (args) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.getUpcomingEvents(args || {});
    },
  },
  calendar_meeting_prep: {
    description:
      "Generate meeting preparation notes for a specific event. Includes attendee info, recent email context, and suggested talking points.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        eventId: { type: "string", description: "The calendar event ID" },
      },
      required: ["eventId"],
    }),
    execute: async ({ eventId }) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.generateMeetingPrep(eventId);
    },
  },
  calendar_find_free_slots: {
    description: "Find available/free time slots on a given date. Useful for scheduling meetings.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        date: { type: "string", description: "Date in YYYY-MM-DD format" },
        durationMinutes: { type: "number", description: "Required slot duration in minutes (default 60)" },
        workStart: { type: "number", description: "Work day start hour (default 9)" },
        workEnd: { type: "number", description: "Work day end hour (default 17)" },
      },
      required: ["date"],
    }),
    execute: async ({ date, durationMinutes, workStart, workEnd }) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.findAvailableSlots(date, durationMinutes || 60, { start: workStart || 9, end: workEnd || 17 });
    },
  },
  calendar_check_conflicts: {
    description: "Check if a proposed time range conflicts with existing calendar events.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        startTime: { type: "string", description: "Proposed start time (ISO 8601)" },
        endTime: { type: "string", description: "Proposed end time (ISO 8601)" },
      },
      required: ["startTime", "endTime"],
    }),
    execute: async ({ startTime, endTime }) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.checkConflicts(startTime, endTime);
    },
  },
  calendar_create_event: {
    description:
      "Create a new calendar event. ONLY call after the user has confirmed the details in chat. " +
      "Draft the event details in chat first, let user review, then create on confirmation.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        title: { type: "string", description: "Event title" },
        startTime: { type: "string", description: "Start time (ISO 8601)" },
        endTime: { type: "string", description: "End time (ISO 8601)" },
        location: { type: "string", description: "Event location (optional)" },
        description: { type: "string", description: "Event description/notes (optional)" },
        attendees: { type: "array", items: { type: "string" }, description: "Attendee email addresses (optional)" },
      },
      required: ["title", "startTime", "endTime"],
    }),
    execute: async ({ title, startTime, endTime, location, description, attendees }) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.createEvent({ title, startTime, endTime, location, description, attendees });
    },
  },
  calendar_update_event: {
    description:
      "Update an existing calendar event. ONLY call after user has confirmed the changes in chat. " +
      "Draft the updated details in chat first, let user review, then update on confirmation.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        eventId: { type: "string", description: "The calendar event ID to update" },
        title: { type: "string", description: "New event title (optional)" },
        startTime: { type: "string", description: "New start time (ISO 8601) (optional)" },
        endTime: { type: "string", description: "New end time (ISO 8601) (optional)" },
        location: { type: "string", description: "New event location (optional)" },
        description: { type: "string", description: "New event description/notes (optional)" },
        attendees: { type: "array", items: { type: "string" }, description: "New attendee email addresses (optional)" },
      },
      required: ["eventId"],
    }),
    execute: async (args) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      const { eventId, ...updates } = args;
      return await mod.updateEvent(eventId, updates);
    },
  },
  calendar_delete_event: {
    description:
      "Delete a calendar event. ONLY call after user has explicitly confirmed deletion in chat. " +
      "Always show the event details and ask for confirmation before deleting.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        eventId: { type: "string", description: "The calendar event ID to delete" },
      },
      required: ["eventId"],
    }),
    execute: async ({ eventId }) => {
      const mod = global.calendarIntelligence;
      if (!mod) return { success: false, error: "Calendar Intelligence not available." };
      return await mod.deleteEvent(eventId);
    },
  },
};
module.exports = { EMAIL_AGENT_TOOLS, CALENDAR_AGENT_TOOLS };
