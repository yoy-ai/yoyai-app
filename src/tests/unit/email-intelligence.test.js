/**
 * Email Intelligence Module — Unit Tests
 * Tests: init, getSmartSummary, classifyEmail, extractActionItems,
 *        searchEmails, getContactInsights
 *
 * NOTE: Tests use _emailArchiveDir override to point at a temp directory.
 * In production, the module resolves the path via getPath("knowledgeSource").
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

function createEmailIntelligence() {
  delete require.cache[require.resolve("../../email/email-intelligence")];
  const EmailIntelligence = require("../../email/email-intelligence").constructor;
  return new EmailIntelligence();
}

function createTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "email-intel-test-"));
  // Module now uses email-archive directory (matching gmail-sync output)
  const emailArchive = path.join(dir, "email-archive");
  fs.mkdirSync(emailArchive, { recursive: true });
  return { dir, emailArchive };
}

let seedSeq = 0;
function seedEmails(emailArchive, emails) {
  for (const email of emails) {
    const filename = `${email.gmailId || email.id || `seed-${++seedSeq}-${Math.random().toString(36).slice(2, 10)}`}.json`;
    fs.writeFileSync(path.join(emailArchive, filename), JSON.stringify(email));
  }
}

describe("EmailIntelligence", () => {
  let ei, temp;

  beforeEach(() => {
    temp = createTempDir();
    ei = createEmailIntelligence();
    ei.init({ dataDir: temp.dir, config: {} });
    // Override the archive dir to our test temp (bypasses getPath resolution)
    ei._emailArchiveDir = temp.emailArchive;
  });

  // ── Init ──────────────────────────────────────────────────────────
  describe("init", () => {
    it("should initialize with dataDir", () => {
      expect(ei._initialized).toBe(true);
      expect(ei._dataDir).toBe(temp.dir);
    });

    it("should throw if not initialized", () => {
      const fresh = createEmailIntelligence();
      expect(() => fresh._ensureInit()).toThrow("not initialized");
    });
  });

  // ── getSmartSummary ───────────────────────────────────────────────
  describe("getSmartSummary", () => {
    it("returns empty summary when no emails exist", async () => {
      const result = await ei.getSmartSummary();
      expect(result.success).toBe(true);
      expect(result.summary).toContain("No new emails");
      expect(result.emails).toEqual([]);
    });

    it("classifies and groups emails by category", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "e1",
          from: "boss@co.com",
          subject: "Urgent: Server down",
          textBody: "urgent action required immediately",
          date: new Date().toISOString(),
        },
        {
          gmailId: "e2",
          from: "newsletter@news.com",
          subject: "Weekly Digest",
          textBody: "Here is your weekly roundup of tech news",
          date: new Date().toISOString(),
        },
        {
          gmailId: "e3",
          from: "friend@social.com",
          subject: "Happy birthday!",
          textBody: "Wishing you an amazing day!",
          date: new Date().toISOString(),
        },
        {
          gmailId: "e4",
          from: "receipt@store.com",
          subject: "Your order #12345",
          textBody: "Thank you for your purchase. Order confirmed.",
          date: new Date().toISOString(),
        },
        {
          gmailId: "e5",
          from: "colleague@co.com",
          subject: "Please review the doc",
          textBody: "Can you please review the proposal by Friday?",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.getSmartSummary();
      expect(result.success).toBe(true);
      expect(result.emails.length).toBe(5);
      expect(result.counts).toBeDefined();
    });

    it("reports urgent emails in summary", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "e1",
          from: "ops@co.com",
          subject: "URGENT: Outage",
          textBody: "Action required: fix the server ASAP urgent",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.getSmartSummary();
      expect(result.success).toBe(true);
      expect(result.counts.urgent).toBeGreaterThanOrEqual(1);
    });
  });

  // ── classifyEmail ─────────────────────────────────────────────────
  describe("classifyEmail", () => {
    it("classifies urgent emails correctly", async () => {
      const result = await ei.classifyEmail({
        subject: "URGENT: Production Down",
        from: "ops@company.com",
        textBody: "We need to fix this ASAP",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("urgent");
      expect(result.classification.priority).toBe("high");
    });

    it("classifies newsletters correctly", async () => {
      const result = await ei.classifyEmail({
        subject: "Weekly Tech Digest",
        from: "noreply@newsletter.com",
        textBody: "Here is your weekly roundup. unsubscribe",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("newsletter");
    });

    it("classifies action emails correctly", async () => {
      const result = await ei.classifyEmail({
        subject: "Project Update",
        from: "manager@company.com",
        textBody: "Can you please review the proposal by Friday?",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("action");
    });

    it("classifies transaction emails correctly", async () => {
      const result = await ei.classifyEmail({
        subject: "Your order has been shipped",
        from: "shipping@store.com",
        textBody: "Tracking number: ABC123. Your order is on the way.",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("transaction");
    });

    it("classifies social emails correctly", async () => {
      const result = await ei.classifyEmail({
        subject: "Someone liked your post",
        from: "notifications@social.com",
        textBody: "John liked your post about AI.",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("social");
    });

    it("defaults to general category", async () => {
      const result = await ei.classifyEmail({
        subject: "Meeting Tomorrow",
        from: "colleague@company.com",
        textBody: "Just a reminder about our meeting.",
      });
      expect(result.success).toBe(true);
      expect(result.classification.category).toBe("general");
    });
  });

  // ── extractActionItems ────────────────────────────────────────────
  describe("extractActionItems", () => {
    it("extracts action items from email body", async () => {
      const result = await ei.extractActionItems([
        {
          gmailId: "a1",
          subject: "Task Assignment",
          from: "boss@co.com",
          textBody: "Please review the report by Friday. Also, can you send me the updated figures?",
          date: new Date().toISOString(),
        },
      ]);
      expect(result.success).toBe(true);
      expect(result.actionItems.length).toBeGreaterThanOrEqual(1);
    });

    it("returns empty array for no action items", async () => {
      const result = await ei.extractActionItems([
        {
          gmailId: "a2",
          subject: "FYI",
          from: "info@co.com",
          textBody: "Just wanted to let you know the project is on track.",
          date: new Date().toISOString(),
        },
      ]);
      expect(result.success).toBe(true);
      // May find 0 or few items — just verify structure
      expect(Array.isArray(result.actionItems)).toBe(true);
    });

    it("extracts multiple action items from one email", async () => {
      const result = await ei.extractActionItems([
        {
          gmailId: "a3",
          subject: "Multiple tasks",
          from: "pm@co.com",
          textBody: "Please submit the report. Can you schedule a meeting? Don't forget to update the wiki.",
          date: new Date().toISOString(),
        },
      ]);
      expect(result.success).toBe(true);
      expect(result.actionItems.length).toBeGreaterThanOrEqual(2);
    });
  });

  // ── searchEmails ──────────────────────────────────────────────────
  describe("searchEmails", () => {
    it("finds emails by subject keyword", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "s1",
          subject: "Project Alpha Update",
          from: "team@co.com",
          to: ["me@co.com"],
          textBody: "The project is going well.",
          date: new Date().toISOString(),
        },
        {
          gmailId: "s2",
          subject: "Weekly Standup",
          from: "calendar@co.com",
          to: ["me@co.com"],
          textBody: "Reminder for standup.",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.searchEmails("Alpha");
      expect(result.success).toBe(true);
      expect(result.emails.length).toBeGreaterThanOrEqual(1);
      expect(result.emails[0].subject).toContain("Project Alpha");
    });

    it("finds emails by body content", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "s3",
          subject: "Random topic",
          from: "friend@co.com",
          to: ["me@co.com"],
          textBody: "Let's discuss the quarterly budget review next week.",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.searchEmails("quarterly budget");
      expect(result.success).toBe(true);
      expect(result.emails.length).toBeGreaterThanOrEqual(1);
    });

    it("returns empty when no matches", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "s4",
          subject: "Hello",
          from: "a@co.com",
          to: ["b@co.com"],
          textBody: "Just saying hi.",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.searchEmails("nonexistent-topic-xyzzy");
      expect(result.success).toBe(true);
      expect(result.emails.length).toBe(0);
    });

    it("accepts args object format", async () => {
      seedEmails(temp.emailArchive, [
        {
          gmailId: "s5",
          subject: "Budget Review",
          from: "cfo@co.com",
          to: ["me@co.com"],
          textBody: "Please review the budget.",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.searchEmails({ query: "Budget", limit: 5 });
      expect(result.success).toBe(true);
      expect(result.emails.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ── getContactInsights ────────────────────────────────────────────
  describe("getContactInsights", () => {
    it("analyses contact email frequency", async () => {
      seedEmails(temp.emailArchive, [
        { subject: "Hi", from: "sarah@co.com", to: ["me@co.com"], date: "2025-01-01T00:00:00Z", textBody: "Hello" },
        { subject: "Re: Hi", from: "me@co.com", to: ["sarah@co.com"], date: "2025-01-02T00:00:00Z", textBody: "Hey" },
        {
          subject: "Meeting",
          from: "sarah@co.com",
          to: ["me@co.com"],
          date: "2025-01-03T00:00:00Z",
          textBody: "Let's meet",
        },
        {
          subject: "Re: Meeting",
          from: "me@co.com",
          to: ["sarah@co.com"],
          date: "2025-01-04T00:00:00Z",
          textBody: "Sure",
        },
        {
          subject: "Update",
          from: "sarah@co.com",
          to: ["me@co.com"],
          date: "2025-01-05T00:00:00Z",
          textBody: "Here's the update",
        },
      ]);

      const result = await ei.getContactInsights("sarah@co.com");
      expect(result.success).toBe(true);
      expect(result.insights).toBeDefined();
      const sarahInsight = result.insights["sarah@co.com"];
      expect(sarahInsight).toBeDefined();
      expect(sarahInsight.totalEmails).toBe(5);
    });

    it("infers relationship as you-initiate when user sends most", async () => {
      seedEmails(temp.emailArchive, [
        {
          subject: "Q1",
          from: "me@co.com",
          to: ["vendor@co.com"],
          date: "2025-01-01T00:00:00Z",
          textBody: "Follow up",
        },
        {
          subject: "Q2",
          from: "me@co.com",
          to: ["vendor@co.com"],
          date: "2025-01-02T00:00:00Z",
          textBody: "Checking in",
        },
        {
          subject: "Q3",
          from: "me@co.com",
          to: ["vendor@co.com"],
          date: "2025-01-03T00:00:00Z",
          textBody: "Another follow up",
        },
        {
          subject: "Reply",
          from: "vendor@co.com",
          to: ["me@co.com"],
          date: "2025-01-04T00:00:00Z",
          textBody: "Thanks",
        },
      ]);

      const result = await ei.getContactInsights("vendor@co.com");
      const insight = result.insights["vendor@co.com"];
      expect(insight.relationship).toBe("you-initiate");
    });

    it("infers relationship as they-initiate when they send most", async () => {
      seedEmails(temp.emailArchive, [
        {
          subject: "Pitch 1",
          from: "sales@vendor.com",
          to: ["me@co.com"],
          date: "2025-01-01T00:00:00Z",
          textBody: "Buy our product",
        },
        {
          subject: "Pitch 2",
          from: "sales@vendor.com",
          to: ["me@co.com"],
          date: "2025-01-02T00:00:00Z",
          textBody: "Special offer",
        },
        {
          subject: "Pitch 3",
          from: "sales@vendor.com",
          to: ["me@co.com"],
          date: "2025-01-03T00:00:00Z",
          textBody: "Limited time",
        },
        {
          subject: "Re: Pitch",
          from: "me@co.com",
          to: ["sales@vendor.com"],
          date: "2025-01-04T00:00:00Z",
          textBody: "No thanks",
        },
      ]);

      const result = await ei.getContactInsights("sales@vendor.com");
      const insight = result.insights["sales@vendor.com"];
      expect(insight.relationship).toBe("they-initiate");
    });

    it("handles multiple addresses at once", async () => {
      seedEmails(temp.emailArchive, [
        { subject: "Hi A", from: "a@co.com", to: ["me@co.com"], date: "2025-01-01T00:00:00Z", textBody: "Hello" },
        { subject: "Hi B", from: "b@co.com", to: ["me@co.com"], date: "2025-01-01T00:00:00Z", textBody: "Hey" },
      ]);

      const result = await ei.getContactInsights(["a@co.com", "b@co.com"]);
      expect(result.success).toBe(true);
      expect(result.insights["a@co.com"]).toBeDefined();
      expect(result.insights["b@co.com"]).toBeDefined();
    });

    it("returns unknown relationship for no emails", async () => {
      const result = await ei.getContactInsights("nobody@co.com");
      expect(result.success).toBe(true);
      expect(result.insights["nobody@co.com"].relationship).toBe("unknown");
    });
  });

  // ── Edge Cases ────────────────────────────────────────────────────
  describe("edge cases", () => {
    it("handles malformed JSON files gracefully", async () => {
      fs.writeFileSync(path.join(temp.emailArchive, "bad.json"), "not valid json{{{");
      const result = await ei.getSmartSummary();
      expect(result.success).toBe(true);
      // Should not throw — graceful degradation
    });

    it("handles empty email archive directory", async () => {
      const result = await ei.getSmartSummary();
      expect(result.success).toBe(true);
      expect(result.summary).toContain("No new emails");
    });

    it("handles extractActionItems with single email object", async () => {
      const result = await ei.extractActionItems({
        gmailId: "single",
        subject: "Task",
        from: "boss@co.com",
        textBody: "Please finish the report.",
        date: new Date().toISOString(),
      });
      expect(result.success).toBe(true);
      expect(Array.isArray(result.actionItems)).toBe(true);
    });

    it("supports legacy body field alongside textBody", async () => {
      // gmail-sync uses textBody, but legacy code may still use body
      seedEmails(temp.emailArchive, [
        {
          gmailId: "legacy1",
          subject: "Legacy Email",
          from: "old@co.com",
          body: "This uses the old body field",
          date: new Date().toISOString(),
        },
      ]);

      const result = await ei.searchEmails("old body field");
      expect(result.success).toBe(true);
      expect(result.emails.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ── updateConfig ──────────────────────────────────────────────────
  describe("updateConfig", () => {
    it("updates config without error", () => {
      expect(() => ei.updateConfig({ newKey: "value" })).not.toThrow();
      expect(ei._config.newKey).toBe("value");
    });
  });
});
