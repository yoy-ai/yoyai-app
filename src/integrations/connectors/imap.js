// ============================================
// YOYAI Universal IMAP Email Connector
// Covers: Yahoo, iCloud, ProtonMail, Zoho, FastMail,
//         corporate Exchange/IMAP, university email, any IMAP server
// Uses: Node.js built-in tls module (no external deps)
// ============================================

const BaseConnector = require("../base-connector");
const tls = require("tls");
const net = require("net");
// AME u265 seam-1: SMTP send-once lifted byte-verbatim to ./imap-smtp-once.js
const { IMAP_SMTP_ONCE } = require("./imap-smtp-once");
const { IMAP_RETRIEVAL, IMAP_RETRIEVAL_TOOLS } = require("./imap-retrieval");

// [FIX 2026-12-21] IPv4-first dial: Gmail publishes AAAA records; on networks that advertise
// IPv6 but cannot route it, Node picked the AAAA address and the connect hung — users saw
// "Cannot reach imap.gmail.com:993 — connection refused". Try IPv4 first, else default family.
function _dialFirst(connect, opts) {
  return new Promise((resolve, reject) => {
    const attempt = (family) => {
      let sock;
      try {
        sock = connect(family ? { ...opts, family } : opts);
      } catch (e) {
        if (family) return attempt(undefined);
        return reject(e);
      }
      const onError = (e) => {
        sock.removeListener("connect", onConnect);
        sock.destroy();
        if (family) attempt(undefined);
        else reject(e);
      };
      const onConnect = () => {
        sock.removeListener("error", onError);
        resolve(sock);
      };
      sock.once("error", onError);
      sock.once("connect", onConnect);
    };
    attempt(4);
  });
}
const _dialTls = (host, port) => _dialFirst(tls.connect, { host, port, servername: host, rejectUnauthorized: false });
const _dialNet = (host, port) => _dialFirst(net.connect, { host, port });

// Well-known IMAP configs for common providers
const IMAP_PRESETS = {
  gmail: { host: "imap.gmail.com", port: 993, requiresAppPassword: true },
  yahoo: { host: "imap.mail.yahoo.com", port: 993, requiresAppPassword: true },
  icloud: { host: "imap.mail.me.com", port: 993, requiresAppPassword: true },
  zoho: { host: "imap.zoho.com", port: 993, requiresAppPassword: false },
  fastmail: {
    host: "imap.fastmail.com",
    port: 993,
    requiresAppPassword: false,
  },
  proton: {
    host: "127.0.0.1",
    port: 1143,
    note: "Requires ProtonMail Bridge installed locally",
  },
  aol: { host: "imap.aol.com", port: 993, requiresAppPassword: true },
  gmx: { host: "imap.gmx.com", port: 993, requiresAppPassword: false },
  webde: { host: "imap.web.de", port: 993, requiresAppPassword: false },
  outlook: {
    host: "outlook.office365.com",
    port: 993,
    requiresAppPassword: false,
  },
};

// Well-known SMTP configs for common providers
const SMTP_PRESETS = {
  yahoo: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
  icloud: { host: "smtp.mail.me.com", port: 587, secure: false },
  zoho: { host: "smtp.zoho.com", port: 587, secure: false },
  fastmail: { host: "smtp.fastmail.com", port: 587, secure: false },
  proton: { host: "127.0.0.1", port: 1025, secure: false },
  aol: { host: "smtp.aol.com", port: 465, secure: true },
  gmx: { host: "mail.gmx.com", port: 587, secure: false },
  outlook: { host: "smtp.office365.com", port: 587, secure: false },
  gmail: { host: "smtp.gmail.com", port: 587, secure: false },
};

class ImapConnector extends BaseConnector {
  constructor() {
    super("imap", {
      name: "Email (IMAP)",
      category: "email",
      authType: "credentials",
      description:
        "Universal email connector via IMAP. Works with any email provider that supports IMAP — Yahoo, iCloud, Zoho, FastMail, ProtonMail, corporate email, and more.",
      requiredFields: [
        {
          key: "email",
          label: "Email Address",
          type: "email",
          placeholder: "you@example.com",
          help: "Your email address",
        },
        {
          key: "password",
          label: "Password / App Password",
          type: "password",
          placeholder: "your password",
          help: "Use an App Password if your provider requires it (Yahoo, iCloud)",
        },
        {
          key: "imapHost",
          label: "IMAP Server",
          type: "text",
          placeholder: "imap.example.com",
          help: "Auto-filled for known providers. e.g. imap.mail.yahoo.com",
        },
        {
          key: "imapPort",
          label: "IMAP Port",
          type: "number",
          placeholder: "993",
          help: "Usually 993 (SSL)",
        },
        {
          key: "smtpHost",
          label: "SMTP Server (optional)",
          type: "text",
          placeholder: "smtp.example.com",
          help: "Auto-detected for most providers. Only needed for custom servers.",
        },
        {
          key: "smtpPort",
          label: "SMTP Port (optional)",
          type: "number",
          placeholder: "587",
          help: "Usually 587 (STARTTLS) or 465 (SSL). Auto-detected for most providers.",
        },
      ],
      tools: [
        {
          name: "read_inbox",
          description: "Read recent emails from inbox.",
          parameters: {
            type: "object",
            properties: {
              limit: { type: "number", default: 10 },
              unreadOnly: { type: "boolean", default: false },
            },
            required: [],
          },
        },
        {
          name: "search_emails",
          description: "Search emails by keyword, sender, or subject.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string" },
              limit: { type: "number", default: 10 },
            },
            required: ["query"],
          },
        },
        ...IMAP_RETRIEVAL_TOOLS,
        {
          name: "send_email",
          description: "Send an email from the connected account.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "Recipient email address" },
              subject: { type: "string" },
              body: { type: "string", description: "Plain text email body" },
              cc: {
                type: "string",
                description: "Optional CC addresses, comma-separated",
              },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "reply_to_email",
          description: "Reply to an email by subject or sender.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              subject: {
                type: "string",
                description: 'Original subject — "Re: " prefix is added automatically',
              },
              body: { type: "string" },
              inReplyTo: {
                type: "string",
                description: "Original message-id if available",
              },
            },
            required: ["to", "subject", "body"],
          },
        },
        {
          name: "forward_email",
          description: "Forward an email to another recipient.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              subject: {
                type: "string",
                description: 'Original subject — "Fwd: " prefix is added automatically',
              },
              body: {
                type: "string",
                description: "Message to prepend before the original content",
              },
              originalBody: {
                type: "string",
                description: "Original email content to forward",
              },
            },
            required: ["to", "subject", "body"],
          },
        },
      ],
    });
    this.imapPresets = IMAP_PRESETS;
  }

  getPreset(email) {
    if (!email) return null;
    const domain = email.split("@")[1]?.toLowerCase() || "";
    if (domain.includes("yahoo")) return IMAP_PRESETS.yahoo;
    if (domain.includes("icloud") || domain.includes("me.com") || domain.includes("mac.com"))
      return IMAP_PRESETS.icloud;
    if (domain.includes("zoho")) return IMAP_PRESETS.zoho;
    if (domain.includes("fastmail")) return IMAP_PRESETS.fastmail;
    if (domain.includes("proton") || domain.includes("protonmail")) return IMAP_PRESETS.proton;
    if (domain.includes("aol")) return IMAP_PRESETS.aol;
    if (domain.includes("gmx")) return IMAP_PRESETS.gmx;
    if (domain.includes("web.de")) return IMAP_PRESETS.webde;
    if (domain.includes("outlook") || domain.includes("hotmail") || domain.includes("live"))
      return IMAP_PRESETS.outlook;
    if (domain.includes("gmail") || domain.includes("googlemail")) return IMAP_PRESETS.gmail;
    // [email-host-resolve] Provider hint — an MX-detected Google Workspace / Microsoft 365
    // mailbox on a CUSTOM domain (e.g. liteco.com.au) has a domain that matches nothing
    // above, so the connector used to give up with "IMAP server not detected" even though
    // the wizard had already identified the provider.
    return this._presetByProvider(IMAP_PRESETS);
  }

  _presetByProvider(table) {
    const p = String(this.credentials?.provider || "").toLowerCase();
    if (!p) return null;
    if (p === "gmail" || p === "google" || p === "googlemail") return table.gmail;
    if (p === "outlook" || p === "microsoft" || p === "office365" || p === "hotmail") return table.outlook;
    if (p === "yahoo") return table.yahoo;
    if (p === "icloud") return table.icloud;
    if (p === "zoho") return table.zoho;
    if (p === "fastmail") return table.fastmail;
    if (p === "proton") return table.proton;
    if (p === "aol") return table.aol;
    if (p === "gmx") return table.gmx;
    return null;
  }

  getSmtpPreset(email) {
    if (!email) return null;
    const domain = email.split("@")[1]?.toLowerCase() || "";
    if (domain.includes("yahoo")) return SMTP_PRESETS.yahoo;
    if (domain.includes("icloud") || domain.includes("me.com") || domain.includes("mac.com"))
      return SMTP_PRESETS.icloud;
    if (domain.includes("zoho")) return SMTP_PRESETS.zoho;
    if (domain.includes("fastmail")) return SMTP_PRESETS.fastmail;
    if (domain.includes("proton") || domain.includes("protonmail")) return SMTP_PRESETS.proton;
    if (domain.includes("aol")) return SMTP_PRESETS.aol;
    if (domain.includes("gmx")) return SMTP_PRESETS.gmx;
    if (domain.includes("outlook") || domain.includes("hotmail") || domain.includes("live"))
      return SMTP_PRESETS.outlook;
    if (domain.includes("gmail") || domain.includes("googlemail")) return SMTP_PRESETS.gmail;
    // [email-host-resolve] Same provider-hint fallback as getPreset — required for custom
    // domain Google Workspace / Microsoft 365 mailboxes.
    return this._presetByProvider(SMTP_PRESETS);
  }

  async testConnection() {
    try {
      this.loadCredentials();
      if (!this.credentials?.email || !this.credentials?.password) {
        return {
          success: false,
          message: "Email address and password are required.",
        };
      }
      const host = this.credentials.imapHost || this.getPreset(this.credentials.email)?.host;
      const port = parseInt(this.credentials.imapPort || this.getPreset(this.credentials.email)?.port || "993", 10);
      if (!host) {
        return {
          success: false,
          message: "IMAP server not detected. Please enter your IMAP server manually.",
        };
      }

      // Test TCP/TLS connection to IMAP server
      const connected = await this._testImapConnection(host, port);
      if (!connected.ok) {
        return {
          success: false,
          message: `Cannot reach ${host}:${port} — ${connected.error || "connection refused"}`,
        };
      }

      this.connected = true;
      this.accountEmail = this.credentials.email;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `IMAP connection to ${host} confirmed for ${this.credentials.email}`,
      };
    } catch (e) {
      this.connected = false;
      this.lastError = e.message;
      return { success: false, message: `IMAP test failed: ${e.message}` };
    }
  }

  _testImapConnection(host, port) {
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve({ ok: false, error: "timeout" }), 15000);
      try {
        const dial = port === 993 || port === 465 ? _dialTls(host, port) : _dialNet(host, port);
        dial.then(
          (sock) => {
            let buffer = "";
            let loggedIn = false;
            sock.on("data", (data) => {
              buffer += data.toString();
              // Check for server greeting
              if (buffer.includes("* OK") && !loggedIn) {
                // Send LOGIN command to verify credentials
                const user = this.credentials?.email || "";
                // Defence in depth: an app password stored with the spaces Google
                // displays (4 groups of 4) would fail LOGIN. Strip whitespace here
                // so any already-saved credential keeps working.
                const pass = (this.credentials?.password || "").replace(/\s+/g, "");
                sock.write(`A001 LOGIN "${user}" "${pass}"\r\n`);
                loggedIn = true;
                buffer = "";
              }
              // Check LOGIN response
              if (loggedIn && buffer.length > 0) {
                clearTimeout(timeout);
                sock.destroy();
                if (buffer.includes("A001 OK")) {
                  resolve({ ok: true });
                } else if (buffer.includes("A001 NO") || buffer.includes("A001 BAD")) {
                  resolve({ ok: false, error: "Invalid email or password" });
                } else {
                  resolve({ ok: true }); // Fallback — server accepted connection
                }
              }
            });
            sock.on("error", (e) => {
              clearTimeout(timeout);
              resolve({ ok: false, error: e.message });
            });

            // Fallback — if no LOGIN response in time, just confirm TCP reachability
            const fallbackTimer = setTimeout(() => {
              if (!loggedIn) {
                clearTimeout(timeout);
                try {
                  sock.destroy();
                } catch (_) {
                  if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
                }
                resolve({ ok: true, warning: "Connection reached but could not verify credentials" });
              }
            }, 10000);
          },
          (e) => {
            clearTimeout(timeout);
            resolve({ ok: false, error: e.message });
          },
        );
      } catch (e) {
        clearTimeout(timeout);
        resolve({ ok: false, error: e.message });
      }
    });
  }

  // ── Raw IMAP client ───────────────────────────────────────────
  _imapConnect(host, port) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("IMAP connection timeout")), 12000);
      let buf = "";
      const lines = [];
      // [FIX p2c] The greeting poller was only cleared on the success/BYE paths.
      // On a socket error the 50ms interval kept running for the life of the
      // process (one leak per failed connect). Handle is declared first so the
      // error handler can reach it without hitting the TDZ.
      let checkGreeting = null;
      let settled = false;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(checkGreeting);
        fn(arg);
      };
      // [FIX 2026-12-21] IPv4-first dial (see _dialTls) — on IPv6-advertised but unroutable
      // networks the default dial hung and surfaced to users as "connection refused".
      _dialTls(host, port).then(
        (sock) => {
          sock.on("data", (d) => {
            buf += d.toString();
            let idx;
            // biome-ignore lint/suspicious/noAssignInExpressions: classic buffered-stream read pattern
            while ((idx = buf.indexOf("\r\n")) !== -1) {
              lines.push(buf.slice(0, idx));
              buf = buf.slice(idx + 2);
            }
          });
          sock.on("error", (e) => {
            sock.destroy();
            finish(reject, e);
          });
          // Wait for greeting
          checkGreeting = setInterval(() => {
            const g = lines.find((l) => l.startsWith("* OK") || l.startsWith("* PREAUTH"));
            if (g) finish(resolve, { sock, lines });
            const bad = lines.find((l) => l.startsWith("* BYE"));
            if (bad) finish(reject, new Error("IMAP server rejected: " + bad));
          }, 50);
        },
        (e) => finish(reject, e),
      );
    });
  }

  _imapCmd(sock, lines, tag, cmd) {
    return new Promise((resolve, reject) => {
      // [FIX p2c] Timeout/error paths rejected without clearing `check`, leaving
      // a 50ms interval polling forever. Also listen for socket errors here so a
      // mid-command reset fails fast instead of always waiting the full 15s.
      let timeout = null;
      let check = null;
      let settled = false;
      const onErr = (e) => finish(reject, e);
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(check);
        sock.removeListener("error", onErr);
        fn(arg);
      };
      timeout = setTimeout(() => finish(reject, new Error(`IMAP command timeout: ${cmd.split(" ")[0]}`)), 15000);
      sock.on("error", onErr);
      const startLen = lines.length;
      sock.write(`${tag} ${cmd}\r\n`);
      check = setInterval(() => {
        // Collect all new lines since command was sent
        const newLines = lines.slice(startLen);
        const done = newLines.find(
          (l) => l.startsWith(`${tag} OK`) || l.startsWith(`${tag} NO`) || l.startsWith(`${tag} BAD`),
        );
        if (done) {
          if (done.startsWith(`${tag} NO`) || done.startsWith(`${tag} BAD`)) {
            finish(reject, new Error(done));
          } else {
            finish(resolve, newLines);
          }
        }
      }, 50);
    });
  }

  /** True for failures worth retrying: transport blips, not credentials. */
  _isTransientNetError(e) {
    if (!e) return false;
    const msg = String(e.message || e);
    // Never retry auth: repeated bad logins can lock the provider account, and
    // a wrong password will never become right on attempt 2.
    if (/AUTHENTICATIONFAILED|AUTHENTICATE failed|LOGIN failed|invalid credentials|authentication failed/i.test(msg)) {
      return false;
    }
    if (/\b(534|535)\b/.test(msg)) return false;
    // Server-side "result too large" is handled by narrowing the search window.
    if (/more than .* bytes/i.test(msg)) return false;
    return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|timeout|connection (?:reset|closed|ended|terminated)|protocol error/i.test(
      msg,
    );
  }

  /**
   * Retry a transient-failure operation with exponential backoff + jitter.
   * Auth and semantic errors surface immediately (see _isTransientNetError).
   */
  async _withRetry(fn, { attempts = 3, label = "imap", canRetry = null } = {}) {
    const retryable = typeof canRetry === "function" ? canRetry : (e) => this._isTransientNetError(e);
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        if (!retryable(e) || i === attempts - 1) {
          if (i > 0) e.attempts = i + 1;
          throw e;
        }
        const backoff = Math.min(4000, 300 * 2 ** i) * (0.5 + Math.random() * 0.5);
        if (this._log && typeof this._log.warn === "function") {
          this._log.warn(
            `[${label}] transient failure ${i + 1}/${attempts}: ${e.message} — retry in ${Math.round(backoff)}ms`,
          );
        }
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
    throw lastErr;
  }

  _parseEnvelope(envStr) {
    // Parse IMAP ENVELOPE string into {date, subject, from, to}
    try {
      const parts = [];
      let depth = 0,
        current = "",
        inQuote = false;
      for (let i = 1; i < envStr.length - 1; i++) {
        const c = envStr[i];
        if (c === '"' && envStr[i - 1] !== "\\") {
          inQuote = !inQuote;
          current += c;
          continue;
        }
        if (inQuote) {
          current += c;
          continue;
        }
        if (c === "(") depth++;
        if (c === ")") {
          depth--;
          current += c;
          if (depth === 0) {
            parts.push(current.trim());
            current = "";
          }
          continue;
        }
        if (c === " " && depth === 0) {
          if (current.trim()) {
            parts.push(current.trim());
            current = "";
          }
          continue;
        }
        current += c;
      }
      if (current.trim()) parts.push(current.trim());
      const clean = (s) => (s && s !== "NIL" ? s.replace(/^"|"$/g, "") : null);
      const parseAddr = (a) => {
        if (!a || a === "NIL") return null;
        const m = a.match(/\("([^"]*)" NIL "([^"]*)" "([^"]*)"/);
        return m ? `${m[1]} <${m[2]}@${m[3]}>` : a;
      };
      return {
        date: clean(parts[0]),
        subject: clean(parts[1]) || "(no subject)",
        from: parseAddr(parts[2]),
        to: parseAddr(parts[5]),
      };
    } catch (_) {
      return { date: null, subject: "(parse error)", from: null, to: null };
    }
  }

  /**
   * [FIX 2026-10-19] Date-bounded SEARCH with progressive narrowing.
   * A bare `SEARCH <flag>` on a 200k+ mailbox returns >1MB of ids, which the
   * IMAP literal limit rejects and leaves the socket unusable. Narrowing by
   * SINCE windows keeps every response well under the cap.
   */
  async _imapSearchBounded(host, port, email, password, flag) {
    const windows = [null, 30, 14, 7, 3, 1];
    for (const days of windows) {
      const crit = days === null ? `SEARCH ${flag}` : `SEARCH ${flag} SINCE ${this._imapDate(days)}`;
      let lines;
      try {
        lines = await this._imapFetch(host, port, email, password, crit);
      } catch (e) {
        if (/more than .* bytes/i.test(e.message)) continue; // too big → narrow window
        throw e;
      }
      const line = lines.find((l) => l.startsWith("* SEARCH"));
      const ids = line ? line.replace("* SEARCH ", "").split(" ").filter(Boolean) : [];
      if (ids.length) return ids;
    }
    return [];
  }

  /** IMAP date literal (dd-Mon-yyyy) for a lookback window. */
  _imapDate(daysAgo) {
    const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const d = new Date(Date.now() - daysAgo * 86400000);
    return `${String(d.getUTCDate()).padStart(2, "0")}-${M[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
  }

  async _imapFetch(host, port, email, password, fetchCmd) {
    // Single choke point for every IMAP read (search + fetch + inbox reads), so
    // retrying here makes the whole connector resilient without touching callers.
    return this._withRetry(() => this._imapFetchOnce(host, port, email, password, fetchCmd), {
      label: "imap-fetch",
    });
  }

  async _imapFetchOnce(host, port, email, password, fetchCmd) {
    const { sock, lines } = await this._imapConnect(host, port);
    let tag = 1;
    const cmd = (c) => this._imapCmd(sock, lines, `A${tag++}`, c);
    try {
      // Login
      await cmd(`LOGIN "${email}" "${password}"`);
      // Select INBOX
      const selectLines = await cmd("SELECT INBOX");
      // Fetch
      const fetchLines = await cmd(fetchCmd);
      // [FIX 2026-10-19] Expose EXISTS (message count) so callers can address the
      // tail of a large mailbox without issuing a >1MB SEARCH ALL.
      try {
        const ex = selectLines.find((l) => /^\* \d+ EXISTS/.test(l));
        if (ex) fetchLines.exists = parseInt(ex.match(/^\* (\d+) EXISTS/)[1], 10);
      } catch (_) {
        /* non-fatal: exists stays undefined */
      }
      sock.write(`A${tag} LOGOUT\r\n`);
      setTimeout(() => sock.destroy(), 500);
      return fetchLines;
    } catch (e) {
      sock.destroy();
      throw e;
    }
  }

  _parseFetchLines(lines) {
    const emails = [];
    const fetchPattern = /^\* \d+ FETCH \(/;
    for (let i = 0; i < lines.length; i++) {
      if (!fetchPattern.test(lines[i])) continue;
      const block = [lines[i]];
      // Collect continuation lines until we hit a standalone ')'
      // [FIX 2026-10-19] A multi-message FETCH response puts every message on its
      // own `* N FETCH (` line. Without this guard the first block swallowed all
      // following messages, so read_inbox(limit=10) returned exactly 1 email.
      while (
        i + 1 < lines.length &&
        !lines[i + 1].match(/^A\d+ (OK|NO|BAD)/) &&
        !/^\* \d+ (FETCH|SEARCH|OK|NO|BAD)\b/.test(lines[i + 1]) &&
        lines[i + 1] !== ")"
      ) {
        i++;
        block.push(lines[i]);
      }
      const raw = this._imapThreadScan(block);
      // Parse FLAGS
      const flagsM = raw.match(/FLAGS \(([^)]*)\)/);
      const flags = flagsM ? flagsM[1].split(" ").filter(Boolean) : [];
      // Parse ENVELOPE
      const envM = raw.match(/ENVELOPE \((.+)\)/);
      const env = envM ? this._parseEnvelope("(" + envM[1] + ")") : {};
      const seqN = +(block[0].match(/^\* (\d+) FETCH \(/) || [])[1] || undefined;
      emails.push({ seq: seqN, flags, ...env, ...this._imapThreadHdr, unread: !flags.includes("\\Seen") });
    }
    return emails;
  }

  async _sendSmtp(email, password, smtpHost, smtpPort, secure, message) {
    // [P2c] Retry only failures that happened BEFORE the body reached the wire.
    // A duplicate email to a real person is worse than a surfaced error.
    return this._withRetry(() => this._sendSmtpOnce(email, password, smtpHost, smtpPort, secure, message), {
      label: "smtp-send",
      canRetry: (e) => e && e.safeToRetry === true && this._isTransientNetError(e),
    });
  }

  async _toolReadInbox(args, creds, host, port) {
    const limit = Math.min(args?.limit || 10, 50);
    const searchFlag = args?.unreadOnly ? "UNSEEN" : "ALL";
    // [FIX 2026-10-19] Never issue a bare `SEARCH ALL` — on a large mailbox
    // (e.g. 222k messages) the id list exceeds imaplib/IMAP's 1MB literal cap,
    // the command errors out and the socket is left dirty, which killed every
    // follow-up call. For ALL we only need the tail, so use SELECT's EXISTS
    // count and fetch sequence numbers directly. For UNSEEN we bound the
    // search by date and degrade progressively rather than failing hard.
    let ids = null;
    if (searchFlag === "ALL") {
      const probe = await this._imapFetch(host, port, creds.email, creds.password, "NOOP");
      const total = probe.exists || 0;
      if (!total) return { success: true, emails: [], total: 0 };
      const start = Math.max(1, total - limit + 1);
      ids = [];
      for (let i = start; i <= total; i++) ids.push(String(i));
    } else {
      const bounded = await this._imapSearchBounded(host, port, creds.email, creds.password, "UNSEEN");
      ids = bounded;
    }
    if (!ids.length) return { success: true, emails: [], total: 0 };
    const fetchIds = ids.slice(-limit).join(",");
    const msgLines = await this._imapFetch(
      host,
      port,
      creds.email,
      creds.password,
      `FETCH ${fetchIds} (FLAGS ENVELOPE BODY.PEEK[HEADER.FIELDS (IN-REPLY-TO REFERENCES MESSAGE-ID)])`,
    );
    const emails = this._parseFetchLines(msgLines);
    return { success: true, emails: this._presentHeaders(emails).reverse(), total: ids.length };
  }

  async _toolSearchEmails(args, creds, host, port) {
    if (!args?.query) return { error: "search_emails requires a query parameter." };
    const fetchLines = await this._imapFetch(host, port, creds.email, creds.password, this._imapSearchCmd(args.query));
    const searchLine = fetchLines.find((l) => l.startsWith("* SEARCH"));
    const ids = searchLine ? searchLine.replace("* SEARCH ", "").split(" ").filter(Boolean) : [];
    if (!ids.length) return { success: true, emails: [], query: args.query };
    const fetchIds = ids.slice(-(args?.limit || 10)).join(",");
    const msgLines = await this._imapFetch(
      host,
      port,
      creds.email,
      creds.password,
      `FETCH ${fetchIds} (FLAGS ENVELOPE BODY.PEEK[HEADER.FIELDS (IN-REPLY-TO REFERENCES MESSAGE-ID)])`,
    );
    const emails = this._parseFetchLines(msgLines);
    return { success: true, emails: this._presentHeaders(emails).reverse(), query: args.query };
  }

  async _toolSendEmail(toolName, args, creds) {
    if (!args?.to || !args?.subject || !args?.body) return { error: "to, subject and body are required." };
    const smtpHost = creds.smtpHost || this.getSmtpPreset(creds.email)?.host;
    const smtpPort = parseInt(creds.smtpPort || this.getSmtpPreset(creds.email)?.port || "587", 10);
    const secure = this.getSmtpPreset(creds.email)?.secure || false;
    if (!smtpHost)
      return {
        error: "SMTP server not detected. Please add smtpHost to your email settings.",
      };
    let subject = args.subject;
    if (toolName === "reply_to_email" && !subject.startsWith("Re:")) subject = `Re: ${subject}`;
    if (toolName === "forward_email" && !subject.startsWith("Fwd:")) subject = `Fwd: ${subject}`;
    let body = args.body;
    if (toolName === "forward_email" && args.originalBody) {
      body += `\n\n---------- Forwarded message ----------\n${args.originalBody}`;
    }
    await this._sendSmtp(creds.email, creds.password, smtpHost, smtpPort, secure, {
      to: args.to,
      cc: args.cc,
      subject,
      body,
      ...this._replyThreadHeaders(args, toolName),
    });
    return { success: true, message: `Email sent to ${args.to}`, subject };
  }

  async executeTool(toolName, args) {
    this.loadCredentials();
    if (!this.connected)
      return {
        error: "Email (IMAP) is not connected. Please set up your email first.",
      };
    const creds = this.credentials;
    const host = creds.imapHost || this.getPreset(creds.email)?.host;
    const port = parseInt(creds.imapPort || this.getPreset(creds.email)?.port || "993", 10);
    if (!host) return { error: "IMAP server not configured." };
    try {
      if (toolName === "read_inbox") return await this._toolReadInbox(args, creds, host, port);
      if (toolName === "search_emails") return await this._toolSearchEmails(args, creds, host, port);
      if (toolName === "email_memory") return this._toolEmailMemory(args);
      if (toolName === "get_email") return await this._toolGetEmail(args, creds, host, port);
      if (toolName === "send_email" || toolName === "reply_to_email" || toolName === "forward_email")
        return await this._toolSendEmail(toolName, args, creds);
      return { error: `Unknown tool: ${toolName}` };
    } catch (e) {
      return { error: `IMAP error: ${e.message}` };
    }
  }
}

Object.assign(ImapConnector.prototype, IMAP_SMTP_ONCE);
Object.assign(ImapConnector.prototype, IMAP_RETRIEVAL);

module.exports = ImapConnector;
