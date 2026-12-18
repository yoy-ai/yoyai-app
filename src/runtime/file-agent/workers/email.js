/**
 * FileAgent EmailWorker
 * Handles: .email.json — emails downloaded by YOY Gmail/IMAP sync
 *
 * Extracts: subject, from, to, date, body text, thread ID
 * Feeds into the same Knowledge Base ingestion pipeline as files.
 *
 * Field compatibility: gmail-sync.js outputs `textBody` (Gmail API + IMAP).
 * Both `textBody` and `body` are accepted for backward compatibility.
 */

const path = require("path");
const boundary = require("../../util/boundary-fs");

function supports(filePath) {
  const base = path.basename(filePath);
  return base.startsWith("email_gapi_") || base.startsWith("email_imap_") || filePath.endsWith(".email.json");
}

/**
 * Address headers arrive either as an array (gmail-sync output) or as a single
 * RFC-822 string on older exports. Calling .join() on a string throws a
 * TypeError, and that throw used to escape past the parse try/catch and abort
 * the whole ingestion of the file. Normalise to an array of strings.
 */
function toAddressList(value) {
  if (Array.isArray(value)) return value.filter((v) => v != null && v !== "").map(String);
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

/**
 * Extract email content for KB ingestion.
 * Email JSON format (from gmail-sync.js):
 *   { type, source, gmailId, threadId, subject, from, to, cc, date, textBody, snippet }
 *   Legacy format may use `body` — both are accepted.
 */
async function extract(filePath, baseRecord) {
  let emailData;
  try {
    const raw = boundary.read(filePath, "utf8");
    emailData = JSON.parse(raw);
  } catch (e) {
    return { ...baseRecord, error: "email parse error: " + e.message, status: "error" };
  }

  // Body field: accept both `textBody` (gmail-sync output) and `body` (legacy)
  const bodyText = emailData.textBody || emailData.body || "";
  const toList = toAddressList(emailData.to);
  const ccList = toAddressList(emailData.cc);

  // Build readable text for embedding + LLM extraction
  const parts = [];

  if (emailData.subject) parts.push("Subject: " + emailData.subject);
  if (emailData.from) parts.push("From: " + emailData.from);
  if (toList.length) parts.push("To: " + toList.join(", "));
  if (ccList.length) parts.push("CC: " + ccList.join(", "));
  if (emailData.date) parts.push("Date: " + emailData.date);
  if (emailData.threadId) parts.push("Thread: " + emailData.threadId);
  if (emailData.messageId) parts.push("Message-ID: " + emailData.messageId);
  parts.push(""); // blank line before body
  if (bodyText) parts.push(bodyText);

  const rawText = parts.join("\n");

  return {
    ...baseRecord,
    rawText,
    charCount: rawText.length,
    workerType: "email",
    // Email-specific metadata used for search filtering
    emailMeta: {
      subject: emailData.subject || "",
      from: emailData.from || "",
      to: toList,
      date: emailData.date || "",
      threadId: emailData.threadId || "",
      gmailId: emailData.gmailId || "",
      messageId: emailData.messageId || "",
      snippet: emailData.snippet || (bodyText ? bodyText.slice(0, 200) : ""),
    },
  };
}

module.exports = { supports, extract };
