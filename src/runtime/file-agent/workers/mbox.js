/**
 * FileAgent MBOX / EML / MSG Worker
 * ─────────────────────────────────────────────────────────────────────────────
 * Handles: .mbox (mailbox archive), .eml (single email), .msg (Outlook email)
 *
 * MBOX: Stream-parses standard Unix mbox "From " separator format.
 *       Extracts up to 500 messages per file, with subject/from/to/date/body.
 * EML:  Single RFC-822 email — reads whole file, parses headers + body.
 * MSG:  Outlook binary email (OLE2/CFB) — extracts readable text segments.
 *
 * Returns combined rawText with metadata for KB ingestion.
 */

const path = require("path");
const boundary = require("../../util/boundary-fs");

const MAX_MESSAGES = 500;
const MAX_BODY_CHARS = 4000;
const MAX_RAW_CHARS = 12000;

const MBOX_EXTS = new Set(["mbox", "eml", "msg"]);

function supports(filePath) {
  const ext = path.extname(filePath).toLowerCase().replace(".", "");
  return MBOX_EXTS.has(ext);
}

// ── Parse raw RFC-822 email text ──────────────────────────────────────────

function parseRawEmail(rawText, index) {
  const headerEndIdx = rawText.indexOf("\r\n\r\n");
  const altHeaderEndIdx = rawText.indexOf("\n\n");
  const headerEnd = headerEndIdx > 0 ? headerEndIdx : altHeaderEndIdx > 0 ? altHeaderEndIdx : 200;

  const headerSection = rawText.slice(0, headerEnd);
  const bodySection = rawText.slice(headerEnd + 2);

  const headers = {};
  let lastKey = "";
  const headerLines = headerSection.split(/\r?\n/);
  for (let i = 0; i < headerLines.length; i++) {
    const line = headerLines[i];
    if (/^\s/.test(line) && lastKey) {
      headers[lastKey] += " " + line.trim();
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx > 0) {
      const key = line.slice(0, colonIdx).trim().toLowerCase();
      const val = line.slice(colonIdx + 1).trim();
      lastKey = key;
      if (!headers[key]) {
        headers[key] = val;
      }
    }
  }

  let body = bodySection
    .replace(/=\r?\n/g, "")
    // eslint-disable-next-line security/detect-unsafe-regex -- bounded, measured: each iteration consumes exactly 3 fixed chars ("=" + 2 hex), so atoms cannot overlap and backtracking is constant per start offset. 5 adversarial shapes ("=41" runs, hex-then-break, half-valid "=4", "=" flood, mixed), best-of-3, 4KB->32KB: worst doubling ratio 2.09 (quadratic = 4.00), worst 0.273ms @32KB.
    .replace(/(?:=[0-9A-Fa-f]{2})+/g, (m) => Buffer.from(m.replace(/=/g, ""), "hex").toString("utf8"))
    .replace(/--[^\n]*\n?/g, "")
    .replace(/Content-[Tt]ransfer-Encoding:.*\n?/gi, "")
    .replace(/Content-[Tt]ype:.*\n?/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (body.length > MAX_BODY_CHARS) {
    body = body.slice(0, MAX_BODY_CHARS) + "...[truncated]";
  }

  return {
    index: index,
    subject: headers.subject || "",
    from: headers.from || "",
    to: headers.to || "",
    cc: headers.cc || "",
    date: headers.date || "",
    messageId: headers["message-id"] || "",
    body: body,
  };
}

// ── Stream-parse MBOX ────────────────────────────────────────────────────

function parseMbox(filePath) {
  return new Promise((resolve, reject) => {
    const emails = [];
    let currentLines = [];
    let messageCount = 0;
    const stream = boundary.createReadStream(filePath, { encoding: "utf8" });
    let remainder = "";

    stream.on("data", (chunk) => {
      remainder += chunk;
      const lines = remainder.split(/\r?\n/);
      remainder = lines.pop() || "";

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^From /.test(line) && currentLines.length > 0) {
          messageCount++;
          if (messageCount <= MAX_MESSAGES) {
            const rawEmail = currentLines.join("\n");
            emails.push(parseRawEmail(rawEmail, messageCount));
          }
          currentLines = [];
          continue;
        }
        currentLines.push(line);
      }
    });

    stream.on("end", () => {
      if (remainder) currentLines.push(remainder);
      if (currentLines.length > 0) {
        messageCount++;
        if (messageCount <= MAX_MESSAGES) {
          const rawEmail = currentLines.join("\n");
          emails.push(parseRawEmail(rawEmail, messageCount));
        }
      }
      resolve(buildCombinedRawText(emails, messageCount));
    });

    stream.on("error", (err) => {
      reject(err);
    });
  });
}

// ── Parse single EML ────────────────────────────────────────────────────

async function parseEml(filePath) {
  const raw = boundary.read(filePath, "utf8");
  if (!raw || raw.trim().length === 0) {
    return { rawText: "", messageCount: 0 };
  }
  const email = parseRawEmail(raw, 1);
  return {
    rawText:
      "Subject: " +
      email.subject +
      "\nFrom: " +
      email.from +
      "\nTo: " +
      email.to +
      (email.cc ? "\nCC: " + email.cc : "") +
      "\nDate: " +
      email.date +
      "\n\n" +
      email.body,
    messageCount: 1,
    emailMeta: {
      source: "eml",
      totalCount: 1,
      extractedCount: 1,
      subjects: email.subject ? [email.subject] : [],
      dateRange: email.date || "",
    },
  };
}

// ── Extract text from Outlook MSG (OLE2/CFB binary) ────────────────────

function extractMsgText(filePath) {
  var buf = boundary.read(filePath);
  if (buf.length < 512) return null;

  var segments = [];
  var current = [];

  // Decode as UTF-16LE sections (MSG stores body as UTF-16LE)
  for (var i = 0; i < buf.length - 1; i += 2) {
    var code = buf[i] | (buf[i + 1] << 8);
    if (code >= 32 && code < 65535 && code !== 0xfffd) {
      current.push(String.fromCharCode(code));
    } else if (current.length > 5) {
      var segment = current.join("").trim();
      if (segment.length > 10) segments.push(segment);
      current = [];
    } else {
      current = [];
    }
  }
  if (current.length > 5) {
    var seg = current.join("").trim();
    if (seg.length > 10) segments.push(seg);
  }

  // Also extract ASCII text segments
  var asciiCurrent = [];
  for (var j = 0; j < buf.length; j++) {
    var c = buf[j];
    if (c >= 32 && c < 127) {
      asciiCurrent.push(String.fromCharCode(c));
    } else if (asciiCurrent.length > 5) {
      var seg2 = asciiCurrent.join("").trim();
      if (seg2.length > 10) segments.push(seg2);
      asciiCurrent = [];
    } else {
      asciiCurrent = [];
    }
  }
  if (asciiCurrent.length > 5) {
    var seg3 = asciiCurrent.join("").trim();
    if (seg3.length > 10) segments.push(seg3);
  }

  if (segments.length === 0) return null;

  var emailSegments = segments.filter(
    (s) => s.includes("@") || s.includes("Subject") || s.includes("From") || s.includes("Date") || s.length > 50,
  );

  var result = (emailSegments.length > 0 ? emailSegments : segments.slice(0, 5)).join("\n\n").slice(0, MAX_RAW_CHARS);

  return result.length > 20 ? "[MSG email]\n\n" + result : null;
}

// ── Build combined rawText from parsed emails ──────────────────────────

function buildCombinedRawText(emails, totalCount) {
  const parts = [];

  if (totalCount > MAX_MESSAGES) {
    parts.push("[MBOX archive: " + totalCount + " emails, first " + MAX_MESSAGES + " extracted]");
  } else {
    parts.push("[MBOX archive: " + totalCount + " emails]");
  }
  parts.push("");

  for (var i = 0; i < emails.length; i++) {
    var e = emails[i];
    if (e.subject) parts.push("Subject: " + e.subject);
    if (e.from) parts.push("From: " + e.from);
    if (e.to) parts.push("To: " + e.to);
    if (e.cc) parts.push("CC: " + e.cc);
    if (e.date) parts.push("Date: " + e.date);
    parts.push("");
    if (e.body) parts.push(e.body);
    parts.push("---");
    parts.push("");

    if (parts.join("\n").length > MAX_RAW_CHARS) {
      parts.push("...[remaining emails truncated]");
      break;
    }
  }

  var rawText = parts.join("\n").slice(0, MAX_RAW_CHARS);

  var subjects = [];
  for (var j = 0; j < Math.min(emails.length, 20); j++) {
    if (emails[j].subject) subjects.push(emails[j].subject);
  }

  var dates = [];
  for (var k = 0; k < emails.length; k++) {
    if (emails[k].date) dates.push(emails[k].date);
  }
  var dateRange = dates.length > 0 ? dates[0] + " to " + dates[dates.length - 1] : "";

  return {
    rawText: rawText,
    messageCount: totalCount,
    extractedCount: Math.min(totalCount, MAX_MESSAGES),
    emailMeta: {
      source: "mbox",
      totalCount: totalCount,
      extractedCount: Math.min(totalCount, MAX_MESSAGES),
      subjects: subjects,
      dateRange: dateRange,
    },
  };
}

// ── Main extract function ──────────────────────────────────────────────

async function extract(filePath, baseRecord) {
  var ext = path.extname(filePath).toLowerCase().replace(".", "");

  try {
    if (ext === "eml") {
      var result = await parseEml(filePath);
      if (!result.rawText || result.rawText.trim().length === 0) {
        return {
          ...baseRecord,
          error: "eml: no content extracted (empty or corrupted)",
          status: "error",
        };
      }
      return {
        ...baseRecord,
        rawText: result.rawText,
        charCount: result.rawText.length,
        workerType: "mbox",
        documentKind: "email",
        emailMeta: result.emailMeta,
      };
    }

    if (ext === "mbox") {
      var mboxResult = await parseMbox(filePath);
      if (mboxResult.messageCount === 0) {
        return {
          ...baseRecord,
          error: "mbox: no messages found (empty archive)",
          status: "error",
        };
      }
      return {
        ...baseRecord,
        rawText: mboxResult.rawText,
        charCount: mboxResult.rawText.length,
        workerType: "mbox",
        documentKind: "email-archive",
        messageCount: mboxResult.messageCount,
        extractedCount: mboxResult.extractedCount,
        emailMeta: mboxResult.emailMeta,
      };
    }

    // MSG (Outlook binary email)
    if (ext === "msg") {
      var msgText = extractMsgText(filePath);
      if (!msgText || msgText.trim().length === 0) {
        return {
          ...baseRecord,
          error: "msg: no content extracted (empty or corrupted)",
          status: "error",
        };
      }
      return {
        ...baseRecord,
        rawText: msgText,
        charCount: msgText.length,
        workerType: "mbox",
        documentKind: "email",
        emailMeta: { source: "msg", extractedCount: 1 },
      };
    }

    return {
      ...baseRecord,
      error: "unsupported extension: ." + ext,
      status: "error",
    };
  } catch (e) {
    return {
      ...baseRecord,
      error: ext + " parse error: " + e.message,
      status: "error",
    };
  }
}

module.exports = { supports, extract };
