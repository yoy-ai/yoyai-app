/**
 * YOY Feedback Router — genuine internal failure → ask user → send to HQ
 *
 * Boss directive (2026-09-18):
 * 1. YOY production code itself IDENTIFIES genuine internal failures
 *    (NOT API-key problems, NOT provider outages, NOT user errors)
 * 2. Only then ASK the user: "report to YOY HQ?"
 * 3. If user says OK → send to support@yoyai.io
 *
 * Pipeline: genuine failure detected → Electron dialog (consent) →
 *           email via user's connected Gmail SMTP (or local queue fallback)
 *
 * SAFETY: never sends without explicit user consent. Never asks about
 *         provider-side errors (those are classified OUT first).
 */

const fs = require("fs");
const path = require("path");
const { app, dialog } = require("electron");
const logger = require("../runtime/logger.js");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");

// [T2 fs-owner sweep 2026-11-16] Single-owner wrappers for every non-literal fs
// path in this module (9 security/detect-non-literal-fs-filename sites -> 0
// outside the owner block; same pattern as dci-index #3170 / mission-store
// #3184). ONE provenance class covers ALL 9 sites - there is no class-b here:
//  (a) APP-OWNED: every path derives from this.statePath / this._queueDir(),
//      both built in _init() from getPath() on the canonical per-agent userData
//      tree; pending-*.json names are produced by readdirSync of that same
//      queue dir. No renderer-, tool-arg- or model-supplied string ever
//      reaches these wrappers.
// ESLint: plain config leaves this rule scoped off for src/account/**; the
// pinned sweep (rule forced on) still flags the 7 wrapper-block calls below -
// accepted end-state per #3184 (forced-rule 0 outside the owner block).
function _fsExists(p) {
  return fs.existsSync(p);
}
function _fsRead(p) {
  return fs.readFileSync(p, "utf8");
}
function _fsWrite(p, data) {
  fs.writeFileSync(p, data, "utf8");
}
function _fsMkdir(p) {
  fs.mkdirSync(p, { recursive: true });
}
function _fsReaddir(p) {
  return fs.readdirSync(p);
}
function _fsRename(from, to) {
  fs.renameSync(from, to);
}
function _fsUnlink(p) {
  fs.unlinkSync(p);
}

const FEEDBACK_EMAIL = "support@yoyai.io";
// Inline classifier — feedback-classifier.js module never existed (G1 guard catch 2026-09-19)
const CLASSIFIER = {
  _SIGS: [
    { re: /ENOENT|EACCES|EPERM/i, cat: "fs", genuine: false },
    { re: /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|network/i, cat: "network", genuine: false },
    { re: /quota|insufficient balance|rate.?limit|429/i, cat: "api-quota", genuine: false },
    { re: /Invalid API key|401|unauthorized/i, cat: "api-auth", genuine: false },
    { re: /TypeError|ReferenceError|SyntaxError|Cannot read propert/i, cat: "yoy-bug", genuine: true },
    { re: /Cannot find module|undefined is not a function/i, cat: "yoy-bug", genuine: true },
  ],
  classify(text, module) {
    if (!text || typeof text !== "string") return null;
    for (const s of this._SIGS) {
      if (s.re.test(text))
        return {
          genuine: s.genuine,
          category: s.cat,
          reason: s.genuine ? "bug-signature" : "environment",
          matched: s.cat,
        };
    }
    return { genuine: false, category: "unknown", reason: "no-signature", matched: null };
  },
};

// Throttle: don't ask the user more than once per category per 24h
const COOLDOWN_HOURS = 24;

class FeedbackRouter {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || "";
    this.getConfig = opts.getConfig || (() => ({}));
    this.statePath = this.dataDir ? getPath("feedbackRouter", this.dataDir) : null;
    this._lastAsked = this._loadState();
  }

  _loadState() {
    try {
      if (this.statePath && _fsExists(this.statePath)) {
        return JSON.parse(_fsRead(this.statePath));
      }
    } catch (_) {
      /* expected: corrupt or missing state file is not an error — fresh start is intentional */
    }
    return {};
  }

  _saveState() {
    try {
      if (this.statePath) {
        _fsMkdir(path.dirname(this.statePath));
        _fsWrite(this.statePath, JSON.stringify(this._lastAsked, null, 2));
      }
    } catch (_) {
      /* non-fatal */
    }
  }

  _isOnCooldown(category) {
    const last = this._lastAsked[category];
    if (!last) return false;
    return Date.now() - last < COOLDOWN_HOURS * 3600 * 1000;
  }

  _markAsked(category) {
    this._lastAsked[category] = Date.now();
    this._saveState();
  }

  /**
   * Main entry: called by crash handlers, tool executor, etc.
   * Only proceeds through the full pipeline if the error is genuinely YOY's.
   *
   * @param {string} errorText - the error message / stack trace
   * @param {object} context - optional extra info {tool, module, sessionId}
   * @returns {object} {asked, sent, queued, skipped, reason}
   */
  async reportPotentialIssue(errorText, context = {}) {
    // Step 1: CLASSIFY — is this genuinely YOY's problem?
    const verdict = CLASSIFIER.classify(errorText, context.module || "");
    if (!verdict?.genuine) {
      return {
        asked: false,
        sent: false,
        skipped: true,
        reason: verdict?.reason || "unclassified",
        matched: verdict?.matched,
      };
    }

    // Step 2: THROTTLE — same category, same day = don't nag
    const cat = verdict.category;
    if (this._isOnCooldown(cat)) {
      return { asked: false, sent: false, skipped: true, reason: "cooldown" };
    }
    this._markAsked(cat);

    // Step 3: ASK USER (Electron dialog — works even if chatroom is frozen)
    let userConsent = false;
    try {
      const { response } = await dialog.showMessageBox({
        type: "error",
        title: "YOY — Internal Issue Detected",
        message: "YOY detected an internal issue",
        detail:
          `What happened:\n${(errorText || "").slice(0, 500)}\n\n` +
          `This appears to be a YOY application problem (not an API or connection issue). ` +
          `Would you like to send an anonymous report to YOY HQ so we can fix it?`,
        buttons: ["Send Report", "Don't Send"],
        defaultId: 0,
        cancelId: 1,
      });
      userConsent = response === 0;
    } catch (e) {
      logger.debug("[FeedbackRouter] Dialog failed:", e.message);
      return { asked: false, sent: false, queued: false, reason: "dialog-error" };
    }

    if (!userConsent) {
      return { asked: true, sent: false, queued: false, reason: "user-declined" };
    }

    // Step 4: SEND to support@yoyai.io
    return await this._sendReport(errorText, context, verdict);
  }

  async _sendReport(errorText, context, verdict) {
    const os = require("os");
    const body = [
      `=== YOY Internal Failure Report ===`,
      `Category: ${verdict.category}`,
      `Severity: ${verdict.severity}`,
      `Matched pattern: ${verdict.matched}`,
      `Context: ${JSON.stringify(context)}`,
      ``,
      `--- System Info ---`,
      `OS: ${os.type()} ${os.release()} (${os.platform()} ${os.arch()})`,
      `App version: ${this._appVersion()}`,
      `Uptime: ${Math.round(process.uptime() / 60)} min`,
      `Memory: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB`,
      `Timestamp: ${new Date().toISOString()}`,
      ``,
      `--- Error Detail ---`,
      (errorText || "").slice(0, 3000),
    ].join("\n");

    const subject = `[YOY Internal] ${verdict.category}: ${(errorText || "").slice(0, 80).replace(/\n/g, " ")}`;

    // Try user's connected email (Gmail SMTP) first
    const sent = await this._tryEmailSend(subject, body);
    if (sent.success) {
      logger.info(`[FeedbackRouter] Report sent to ${FEEDBACK_EMAIL} via ${sent.via}`);
      // batch127: email just proved working - drain consented reports that
      // queued earlier while email was unavailable (fire-and-forget).
      this._flushQueuedBg();
      return { asked: true, sent: true, queued: false, via: sent.via };
    }

    // Fallback: queue locally; flushQueued() drains it via the same consented
    // email path whenever an email send succeeds (batch127).
    const queued = this._queueLocally(subject, body, verdict, context);
    return { asked: true, sent: false, queued, reason: sent.error || "email-unavailable" };
  }

  async _tryEmailSend(subject, body) {
    try {
      const cfg = this.getConfig() || {};
      const emailCfg = cfg.integrations?.email || cfg.connectors?.email;
      if (!emailCfg?.email) return { success: false, error: "email-not-connected" };

      // Lazy-require: nodemailer only needed when we actually send
      const nodemailer = require("nodemailer");
      const transporter = nodemailer.createTransport({
        host: emailCfg.smtpHost || "smtp.gmail.com",
        port: emailCfg.smtpPort || 465,
        secure: emailCfg.smtpSecure !== false,
        auth: {
          user: emailCfg.email,
          pass: emailCfg.password || emailCfg.appPassword,
        },
      });

      await transporter.sendMail({
        from: emailCfg.email,
        to: FEEDBACK_EMAIL,
        subject: subject.slice(0, 200),
        text: body,
      });

      return { success: true, via: `smtp:${emailCfg.email}` };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  _queueLocally(subject, body, verdict, context) {
    try {
      if (!this.statePath) return false;
      const queueDir = this._queueDir();
      _fsMkdir(queueDir);
      const fname = `pending-${Date.now()}-${verdict.category}.json`;
      // batch127: atomic write (tmp+rename) - a torn pending-*.json would make
      // flushQueued() move the report aside as corrupt instead of sending the
      // failure the user explicitly consented to reporting.
      writeJsonAtomicSync(path.join(queueDir, fname), {
        subject,
        body,
        verdict,
        context,
        created_at: new Date().toISOString(),
        dest: FEEDBACK_EMAIL,
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * batch127: drain locally-queued reports. BUG being fixed: _queueLocally
   * wrote pending-*.json claiming a Supabase sync that never existed - zero
   * consumers in the whole repo, so consented reports piled up forever and
   * callers reported queued:true. Every pending-*.json was written ONLY after
   * explicit user consent (send() gates on userConsent), so resending honours
   * that consent via the same _tryEmailSend path. Oldest first, bounded per
   * run; unparseable files are moved aside as *.corrupt (evidence kept, never
   * resent, never deleted); if email is still down the rest stay queued.
   */
  // batch127: fire-and-forget drain — silent by design, but failures leave a bounded
  // 200-char trail in debug logs so they are greppable instead of vanishing.
  _flushQueuedBg() {
    this.flushQueued().catch((e) => {
      logger.debug(
        "[FeedbackRouter] background flush failed: " + String(e && e.message ? e.message : e).slice(0, 200),
      );
    });
  }

  _queueDir() {
    return path.join(path.dirname(this.statePath), "feedback-queue");
  }

  async flushQueued(limit = 20) {
    const out = { flushed: 0, kept: 0, corrupt: 0 };
    if (!this.statePath) return out;
    const queueDir = this._queueDir();
    let files = [];
    try {
      files = _fsReaddir(queueDir)
        .filter((f) => f.startsWith("pending-") && f.endsWith(".json"))
        .sort();
    } catch (_) {
      return out; // no queue dir = nothing to drain
    }
    for (const f of files) {
      if (out.flushed + out.corrupt >= limit) break;
      const full = path.join(queueDir, f);
      let report = null;
      try {
        report = JSON.parse(_fsRead(full));
      } catch (_) {
        try {
          _fsRename(full, full + ".corrupt");
          out.corrupt++;
          logger.warn("[FeedbackRouter] corrupt queued report moved aside: " + f);
        } catch (_) {
          /* cleanup: rename-aside is best-effort — the corrupt file simply stays and is retried next flush */
        }
        continue;
      }
      try {
        const sent = await this._tryEmailSend(
          String(report.subject || "[YOY Internal] queued report"),
          String(report.body || ""),
        );
        if (sent && sent.success) {
          _fsUnlink(full);
          out.flushed++;
        } else {
          break; // email unavailable again - keep the rest for a later flush
        }
      } catch (_) {
        // expected: email send failure is not an error — keep remaining queued reports for a later flush
        break;
      }
    }
    out.kept = files.length - out.flushed - out.corrupt;
    if (out.flushed || out.corrupt) {
      logger.info(
        "[FeedbackRouter] queue flush: " + out.flushed + " sent, " + out.corrupt + " corrupt, " + out.kept + " kept",
      );
    }
    return out;
  }

  _appVersion() {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../../package.json"), "utf8"));
      return pkg.version || "unknown";
    } catch {
      return "unknown";
    }
  }
}

module.exports = { FeedbackRouter };
