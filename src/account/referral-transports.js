/**
 * W130 — Referral award DELIVERY (Launch Bible §6 + §8 workstream 8).
 *
 * WHY THIS EXISTS
 * ---------------
 * `referral-notifier.js` already decides WHETHER to tell the referrer and
 * formats the finished card: `notifyAward()` persists the in-app card first,
 * then calls `_fanout()`, which asks `channelPlan()` which channels are live.
 * W124 finished the in-app half — the card reaches the inbox.
 *
 * But `channelPlan()` requires a *function* to exist at
 * `this.transports.email` / `this.transports.telegram`, and the gate builds the
 * notifier with `transports: this.notifyTransports || {}` — and NOTHING in the
 * product ever populated `gate.notifyTransports`. So both external channels
 * were permanently `pending_transport`, and that credential gap was the last
 * word on the whole feature — the exact notice text lives in credentialTodo().
 *
 * The consequence is exactly the failure the Bible forbids. An award fires when
 * the FRIEND completes their FIRST Deep Task — a random moment at which the
 * referrer's app is almost certainly closed. The card was written to disk, and
 * the human it was written for was never told. Bible §6 is explicit:
 *
 *     "B completes FIRST Deep Task → award fires → both +14 days →
 *      YOY notifies A personally"
 *
 * This module supplies the missing adapters. It does NOT decide anything: the
 * price, the day-count and every sentence of copy are already resolved by
 * `buildAwardCopy()` inside the notifier. Here we only carry that finished
 * title/body to a channel.
 *
 * HARD RULES (each pinned by a test)
 * ----------------------------------
 *  1. NEVER throw from attach/build. Delivery is a nicety; a crashed award
 *     path would be a catastrophe. The only place we throw is INSIDE a
 *     transport call, because `_fanout()` interprets throw as "failed" and
 *     "no exception" as "ok" — throwing is how we keep the recorded channel
 *     status honest instead of claiming a delivery that never happened.
 *  2. A missing credential is pending work, never an error (same convention
 *     as referral-notifier / pricing-store). Readiness is reported, not faked.
 *  3. NO new pricing logic. `composeMessage()` reuses the notification's own
 *     `title` / `body` / `ctaLabel`, verbatim.
 *  4. NEVER log or return a token/API key. Errors are redacted.
 *  5. Idempotent attach: attaching twice must not stack adapters or double-send.
 *  6. Time-bounded network calls (AbortSignal) so a hung SMTP/API can never
 *     wedge the award.
 */

const logger = require("../runtime/logger.js");

/** Channel names — must match referral-notifier.js exactly. */
const CHANNEL_EMAIL = "email";
const CHANNEL_TELEGRAM = "telegram";

/**
 * Env interface — the single contract. referral-notifier.js imports these
 * names and delegates its channelPlan() readiness checks to this module, so
 * the copies can never drift again.
 */
const EMAIL_ENV = Object.freeze({ key: "YOY_EMAIL_API_KEY", from: "YOY_EMAIL_FROM" });
const TELEGRAM_ENV = Object.freeze({
  token: "YOY_TELEGRAM_BOT_TOKEN",
  chat: "YOY_TELEGRAM_CHAT_ID",
});

/**
 * Interim recipient for email.
 *
 * OPEN WIRING (unlanded): pass the signed-in account's verified address as
 * `ctx.email` from the gate (AccountManager already holds it). Until that
 * wiring lands, YOY_EMAIL_TO is the single interim recipient so the channel can
 * be proven end-to-end without inventing an address. Once ctx.email is supplied
 * it always wins — see `_resolveRecipient()`.
 */
const EMAIL_TO_ENV = "YOY_EMAIL_TO";

/** Optional SMTP path (nodemailer) — used when a host is configured. */
const SMTP_ENV = Object.freeze({
  host: "YOY_SMTP_HOST",
  port: "YOY_SMTP_PORT",
  user: "YOY_SMTP_USER",
  pass: "YOY_SMTP_PASS",
});

const TELEGRAM_API_BASE = "https://api.telegram.org";
const RESEND_API_URL = "https://api.resend.com/emails";

/** Provider/transport ceilings. Clamp so a long body is not silently dropped. */
const TELEGRAM_MAX_CHARS = 4096;
const SUBJECT_MAX_CHARS = 200;
const DEFAULT_TIMEOUT_MS = 8000;

/** Marks a gate that already carries injected transports (no collisions). */
const ATTACH_FLAG = Symbol.for("yoy.referralTransports.attached");

/**
 * A delivery failure that is safe to surface: `code` is machine-readable and
 * `message` never contains a credential.
 */
class TransportError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "TransportError";
    this.code = code || "transport_error";
  }
}

/* ------------------------------------------------------------------ *
 * small helpers
 * ------------------------------------------------------------------ */

function _env(env) {
  return env && typeof env === "object" ? env : {};
}

/** Trimmed string or "" — never trusts a non-string env value. */
function _str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function _clamp(text, max) {
  const s = typeof text === "string" ? text : "";
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 1))}…`;
}

/** Redact anything that looks like a credential before it reaches a log. */
function _redact(value) {
  const s = typeof value === "string" ? value : "";
  if (!s) return "";
  return s.length <= 4 ? "***" : `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function _resolveFetch(fetchImpl) {
  if (typeof fetchImpl === "function") return fetchImpl;
  if (typeof globalThis.fetch === "function") return globalThis.fetch;
  return null;
}

function _signal(timeoutMs) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
  try {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
  } catch (e) {
    // Bounded log (was a silent catch) — one line, no payload, no stack.
    logger.warn(`[referral-transports] AbortSignal.timeout unavailable (${(e && e.message) || "unknown"})`);
  }
  return undefined;
}

/** Single owner of the non-ok HTTP check — both adapters delegate to it. */
function _requireOk(res, channel) {
  if (res && res.ok === true) return;
  const status = res && Number.isFinite(res.status) ? res.status : 0;
  throw new TransportError(`${channel} rejected (status ${status})`, "api_rejected");
}

/* ------------------------------------------------------------------ *
 * readiness — the single honest answer to "can we actually send?"
 * ------------------------------------------------------------------ */

/** Single owner of email readiness — referral-notifier imports this. */
function canSendEmail(env) {
  const e = _env(env);
  return Boolean(_str(e[EMAIL_ENV.key]) && _str(e[EMAIL_ENV.from]));
}

/** Single owner of Telegram readiness — referral-notifier imports this. */
function canSendTelegram(env) {
  const e = _env(env);
  return Boolean(_str(e[TELEGRAM_ENV.token]) && _str(e[TELEGRAM_ENV.chat]));
}

/**
 * Human/panel-facing readiness. Missing keys are listed so the admin audit can
 * print actionable next steps instead of a silent "pending".
 *
 * @param {{env?:object}} [opts]
 */
function describeReadiness(opts = {}) {
  const env = _env(opts.env);
  const emailMissing = [EMAIL_ENV.key, EMAIL_ENV.from].filter((k) => !_str(env[k]));
  const telegramMissing = [TELEGRAM_ENV.token, TELEGRAM_ENV.chat].filter((k) => !_str(env[k]));

  return {
    email: { ready: canSendEmail(env), missing: emailMissing },
    telegram: { ready: canSendTelegram(env), missing: telegramMissing },
    pending: [...(canSendEmail(env) ? [] : [CHANNEL_EMAIL]), ...(canSendTelegram(env) ? [] : [CHANNEL_TELEGRAM])],
  };
}

/** THE credential-notice vocabulary — single owner; notifier delegates (its hand-copy had drifted). */
function credentialTodo(channel) {
  if (channel === CHANNEL_EMAIL) {
    return `TODO(creds): set ${EMAIL_ENV.key} + ${EMAIL_ENV.from} and inject a transports.email adapter to enable email delivery (Bible §8).`;
  }
  if (channel === CHANNEL_TELEGRAM) {
    return `TODO(creds): set ${TELEGRAM_ENV.token} + ${TELEGRAM_ENV.chat} and inject a transports.telegram adapter to enable Telegram delivery (Bible §8).`;
  }
  return "";
}

/** Actionable TODOs for the admin audit surface. */
function pendingCredentialTodos(opts = {}) {
  return describeReadiness(opts).pending.map(credentialTodo);
}

/* ------------------------------------------------------------------ *
 * message composition — DISPLAY ONLY
 * ------------------------------------------------------------------ */

/**
 * Turn an already-formatted award card into transport-ready text.
 *
 * The notifier's `buildAwardCopy()` owns every sentence and every number. This
 * function only concatenates what it produced, so a channel can never emit a
 * price or a day-count that the product did not author.
 *
 * @param {object} notification finished card
 * @returns {{subject:string, text:string}}
 */
function composeMessage(notification) {
  const n = notification && typeof notification === "object" ? notification : {};
  const title = _str(n.title);
  const body = _str(n.body);
  const cta = _str(n.ctaLabel);

  const text = [body, cta].filter(Boolean).join("\n\n");
  // Never send an empty message: fall back to whichever half exists, then to a
  // neutral label. (Bible §5 — the product may not go quiet.)
  const finalText = text || title || "YOY";
  return {
    subject: _clamp(title || body || "YOY", SUBJECT_MAX_CHARS),
    text: _clamp(finalText, TELEGRAM_MAX_CHARS),
  };
}

/**
 * Who receives this? `ctx.email` (the account's verified address) always wins;
 * the env default is the documented interim so the channel is provable today.
 */
function _resolveRecipient(ctx, env) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  return _str(c.email) || _str(_env(env)[EMAIL_TO_ENV]);
}

/* ------------------------------------------------------------------ *
 * transports
 * ------------------------------------------------------------------ */

/**
 * Email adapter.
 *
 * Two paths, chosen by configuration:
 *   - SMTP (nodemailer) when YOY_SMTP_HOST is set;
 *   - HTTPS API (Resend-compatible) otherwise, using YOY_EMAIL_API_KEY.
 *
 * Throws (`TransportError`) when it genuinely could not deliver, because
 * `_fanout()` records "ok" for a resolved promise and "failed" for a rejection.
 * Claiming a delivery that never happened is the exact dishonesty this repo's
 * referral code is written to prevent.
 *
 * @param {{env?:object, fetchImpl?:Function, mailerFactory?:Function, timeoutMs?:number, apiUrl?:string}} [opts]
 * @returns {(notification:object, ctx?:object) => Promise<object>}
 */
function createEmailTransport(opts = {}) {
  const env = _env(opts.env);
  const apiUrl = _str(opts.apiUrl) || RESEND_API_URL;

  return async function sendEmail(notification, ctx = {}) {
    // Credentials FIRST: with no way to send, a recipient is meaningless, and
    // "no_credentials" is the more actionable message for whoever wires this up.
    const from = _str(env[EMAIL_ENV.from]);
    if (!from) throw new TransportError(`missing ${EMAIL_ENV.from}`, "no_credentials");

    const smtpHost = _str(env[SMTP_ENV.host]);
    const apiKeyEarly = _str(env[EMAIL_ENV.key]);
    if (!smtpHost && !apiKeyEarly) {
      throw new TransportError(`missing ${EMAIL_ENV.key}`, "no_credentials");
    }

    const to = _resolveRecipient(ctx, env);
    if (!to) {
      throw new TransportError(`no recipient (set ${EMAIL_TO_ENV} or pass ctx.email)`, "no_recipient");
    }

    const { subject, text } = composeMessage(notification);

    // ---- SMTP path -------------------------------------------------------
    if (smtpHost) {
      const factory = typeof opts.mailerFactory === "function" ? opts.mailerFactory : null;
      if (!factory) {
        throw new TransportError("SMTP configured but no mailer factory injected", "no_mailer");
      }
      const port = Number(_str(env[SMTP_ENV.port])) || 465;
      const user = _str(env[SMTP_ENV.user]) || from;
      const pass = _str(env[SMTP_ENV.pass]) || _str(env[EMAIL_ENV.key]);
      let transporter;
      try {
        transporter = factory({
          host: smtpHost,
          port,
          secure: port === 465,
          auth: user ? { user, pass } : undefined,
          connectionTimeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
        });
      } catch (e) {
        throw new TransportError(`smtp init failed: ${_redact(e.message)}`, "smtp_init_failed");
      }
      try {
        await transporter.sendMail({ from, to, subject, text });
      } catch (e) {
        throw new TransportError(`smtp send failed: ${_redact(e.message)}`, "smtp_failed");
      }
      return { ok: true, via: "smtp", to };
    }

    // ---- HTTPS API path --------------------------------------------------
    const apiKey = apiKeyEarly;
    const doFetch = _resolveFetch(opts.fetchImpl);
    if (!doFetch) throw new TransportError("fetch unavailable", "no_fetch");

    let res;
    try {
      res = await doFetch(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from, to: [to], subject, text }),
        signal: _signal(opts.timeoutMs),
      });
    } catch (e) {
      throw new TransportError(`email transport error: ${_redact(e.message)}`, "network_error");
    }

    _requireOk(res, "email api");
    return { ok: true, via: "api", to };
  };
}

/**
 * Telegram adapter (Bot API sendMessage).
 *
 * @param {{env?:object, fetchImpl?:Function, timeoutMs?:number, apiBase?:string}} [opts]
 * @returns {(notification:object, ctx?:object) => Promise<object>}
 */
function createTelegramTransport(opts = {}) {
  const env = _env(opts.env);
  const apiBase = _str(opts.apiBase) || TELEGRAM_API_BASE;

  return async function sendTelegram(notification, ctx = {}) {
    const c = ctx && typeof ctx === "object" ? ctx : {};
    const token = _str(env[TELEGRAM_ENV.token]);
    if (!token) throw new TransportError(`missing ${TELEGRAM_ENV.token}`, "no_credentials");

    const chatId = _str(c.chatId) || _str(env[TELEGRAM_ENV.chat]);
    if (!chatId) throw new TransportError(`missing ${TELEGRAM_ENV.chat}`, "no_recipient");

    const doFetch = _resolveFetch(opts.fetchImpl);
    if (!doFetch) throw new TransportError("fetch unavailable", "no_fetch");

    const { text } = composeMessage(notification);

    let res;
    try {
      res = await doFetch(`${apiBase}/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: _signal(opts.timeoutMs),
      });
    } catch (e) {
      // Redact: the URL path carries the bot token.
      throw new TransportError(`telegram transport error: ${_redact(e.message)}`, "network_error");
    }

    _requireOk(res, "telegram");

    // Bot API can answer 200 with {ok:false}. Never trust the status alone.
    try {
      if (res && typeof res.json === "function") {
        const payload = await res.json();
        if (payload && payload.ok === false) {
          const desc = _str(payload.description) || "unknown";
          throw new TransportError(`telegram rejected: ${desc}`, "api_rejected");
        }
      }
    } catch (e) {
      if (e instanceof TransportError) throw e;
      /* body already consumed or not JSON — the 200 stands */
    }

    return { ok: true, via: "telegram", chatId };
  };
}

/**
 * Build ONLY the adapters this machine can actually use.
 *
 * Deliberately omits a channel whose credentials are absent, so
 * `channelPlan()` keeps reporting it as `pending_transport` with next steps —
 * readiness stays truthful instead of a function that would always throw.
 *
 * @param {{env?:object, fetchImpl?:Function, mailerFactory?:Function, timeoutMs?:number, apiBase?:string, apiUrl?:string}} [opts]
 */
function buildTransports(opts = {}) {
  const env = _env(opts.env);
  const transports = {};
  if (canSendEmail(env)) {
    transports[CHANNEL_EMAIL] = createEmailTransport({ ...opts, env });
  }
  if (canSendTelegram(env)) {
    transports[CHANNEL_TELEGRAM] = createTelegramTransport({ ...opts, env });
  }
  return {
    transports,
    readiness: describeReadiness({ env }),
    todos: pendingCredentialTodos({ env }),
  };
}

/* ------------------------------------------------------------------ *
 * wiring
 * ------------------------------------------------------------------ */

/**
 * Inject delivery adapters into a live EntitlementGate.
 *
 * Ordering matters: the gate caches its notifier on FIRST use
 * (`_getNotifier()` -> `new ReferralNotifier({ transports: this.notifyTransports || {} })`),
 * so setting `gate.notifyTransports` alone is not enough if a card was already
 * written this session — we also merge into an already-constructed notifier.
 * Without that, the very first award of a run would still be in-app only.
 *
 * Never throws. Never resurrects explicitly-disabled notifications
 * (`notifier: null` means "off", and stays off).
 *
 * @param {object} gate
 * @param {{env?:object, fetchImpl?:Function, mailerFactory?:Function, timeoutMs?:number, apiBase?:string, apiUrl?:string}} [opts]
 * @returns {{ok:boolean, attached:boolean, reason:string, transports:string[], readiness:object, todos:string[], detach:Function}}
 */
function attachReferralTransports(gate, opts = {}) {
  const detachNoop = () => false;

  if (!gate || typeof gate !== "object") {
    return {
      ok: false,
      attached: false,
      reason: "gate_unavailable",
      transports: [],
      readiness: describeReadiness(opts),
      todos: pendingCredentialTodos(opts),
      detach: detachNoop,
    };
  }

  if (gate[ATTACH_FLAG]) {
    return {
      ok: true,
      attached: false,
      reason: "already_attached",
      transports: Array.isArray(gate[ATTACH_FLAG].channels) ? gate[ATTACH_FLAG].channels : [],
      readiness: describeReadiness(opts),
      todos: pendingCredentialTodos(opts),
      detach: typeof gate[ATTACH_FLAG].detach === "function" ? gate[ATTACH_FLAG].detach : detachNoop,
    };
  }

  const built = buildTransports(opts);
  const names = Object.keys(built.transports);

  // Nothing deliverable yet: report the TODOs loudly, attach nothing. The in-app
  // card already carries the message, so nothing is lost while creds wait.
  if (names.length === 0) {
    return {
      ok: true,
      attached: false,
      reason: "no_transports_configured",
      transports: [],
      readiness: built.readiness,
      todos: built.todos,
      detach: detachNoop,
    };
  }

  const previousGateTransports =
    gate.notifyTransports && typeof gate.notifyTransports === "object" ? { ...gate.notifyTransports } : null;

  // Notifier captured before we got here: remember what it held so detach can
  // restore it exactly.
  let liveNotifier = null;
  let previousNotifierTransports = null;

  try {
    gate.notifyTransports = { ...(previousGateTransports || {}), ...built.transports };

    // The gate disables notifications with `_notifier === null` — respect it.
    const notifier = gate._notifier;
    if (notifier && notifier !== null && typeof notifier === "object") {
      liveNotifier = notifier;
      previousNotifierTransports =
        notifier.transports && typeof notifier.transports === "object" ? { ...notifier.transports } : {};
      notifier.transports = { ...previousNotifierTransports, ...built.transports };
    }

    gate[ATTACH_FLAG] = { channels: names, detach: null };
  } catch (e) {
    logger.warn?.(`[ReferralTransports] attach failed: ${e.message}`);
    return {
      ok: false,
      attached: false,
      reason: "attach_failed",
      transports: [],
      readiness: built.readiness,
      todos: built.todos,
      detach: detachNoop,
    };
  }

  const detach = () => {
    try {
      if (!gate[ATTACH_FLAG]) return false;
      // Restore the pre-attach shape, so a test (or an off-switch) can go back.
      if (previousGateTransports === null) delete gate.notifyTransports;
      else gate.notifyTransports = previousGateTransports;

      if (liveNotifier && previousNotifierTransports !== null) {
        liveNotifier.transports = previousNotifierTransports;
      }
      delete gate[ATTACH_FLAG];
      return true;
    } catch (e) {
      logger.warn(`[referral-transports] detach failed: ${(e && e.message) || "unknown"}`);
      return false;
    }
  };

  try {
    gate[ATTACH_FLAG].detach = detach;
  } catch (e) {
    // Bounded log (was a silent catch) — one line, no payload.
    logger.warn(`[referral-transports] detach not storable on attach flag (${(e && e.message) || "unknown"})`);
  }

  return {
    ok: true,
    attached: true,
    reason: "attached",
    transports: names,
    readiness: built.readiness,
    todos: built.todos,
    detach,
  };
}

module.exports = {
  ATTACH_FLAG,
  CHANNEL_EMAIL,
  CHANNEL_TELEGRAM,
  EMAIL_ENV,

  TELEGRAM_ENV,

  TELEGRAM_MAX_CHARS,
  SUBJECT_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
  TransportError,
  canSendEmail,
  canSendTelegram,
  credentialTodo,
  describeReadiness,
  pendingCredentialTodos,
  composeMessage,
  createEmailTransport,
  createTelegramTransport,
  buildTransports,
  attachReferralTransports,
};
