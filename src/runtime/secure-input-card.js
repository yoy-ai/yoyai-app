"use strict";
/**
 * Secure Input Card — login credentials the AGENT NEVER SEES.
 *
 * WHY [Boss directive 2026-12-23]: a user will not type a website password
 * into chat, because whatever they type lands in the model's context first.
 * This module fixes that: the user taps a card, a ONE-TIME form opens on
 * 127.0.0.1 (this machine only), they type the login THERE, and the values go
 * straight into the encrypted credential vault. The secret never touches the
 * LLM context, the chat transcript, or any tool result.
 *
 * FLOW
 *   1. LLM calls request_secure_login({ site, account, url })
 *   2. createSession() → ephemeral localhost server + one-time token (10 min)
 *   3. Card in chat:  "🔐 Enter <site> login — I can't see it"
 *      [ 🔐 Open secure form ]   [ ✖ Cancel ]
 *   4. User submits → vault.captureCredential() → "Saved ✓"
 *   5. Later the agent types it into the site from the vault (lookupCredential)
 *
 * SECURITY
 *   • binds 127.0.0.1 only, random port (never 0.0.0.0)
 *   • token = 16 random bytes, constant-time compared, ONE use, 10-min TTL
 *   • request bodies are NEVER logged — not on success, not on failure
 *   • page CSP: default-src 'none' (no external fetch, no third-party JS)
 *   • server closed on submit, on cancel, and on TTL sweep
 */

const http = require("http");
const crypto = require("crypto");

const CALLBACK_PREFIX = "yoyv";
const TTL_MS = 10 * 60 * 1000;
const MAX_SESSIONS = 20;
const MAX_BODY = 8192;

/** @type {Map<string, object>} */
const _sessions = new Map();

function _rid(bytes) {
  return crypto.randomBytes(bytes).toString("hex");
}

function _esc(s) {
  return String(s == null ? "" : s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}

function _tokenOk(a, b) {
  const A = Buffer.from(String(a || ""));
  const B = Buffer.from(String(b || ""));
  if (!A.length || A.length !== B.length) return false;
  try {
    return crypto.timingSafeEqual(A, B);
  } catch (e) {
    return false;
  }
}

/* ── pages ─────────────────────────────────────────────────────────────── */

function _page(session, error) {
  if (session && session.kind === "otp") return _otpPage(session, error);
  if (session && session.kind === "detail") return _detailPage(session, error);
  const site = _esc(session.site);
  const account = _esc(session.account || "");
  const err = error ? `<p class="err">${_esc(error)}</p>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Secure login entry — ${site}</title>
<style>
:root{color-scheme:dark}
body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0e1116;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{width:min(420px,92vw);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:24px}
h1{font-size:17px;margin:0 0 4px}
.sub{color:#8b949e;font-size:13px;margin:0 0 18px}
label{display:block;font-size:12px;color:#8b949e;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em}
input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:9px;border:1px solid #30363d;background:#0d1117;color:#e6edf3;font-size:15px}
input:focus{outline:none;border-color:#2f81f7}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:9px;background:#238636;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#2ea043}
.err{color:#f85149;font-size:13px}
.note{margin-top:16px;font-size:12px;color:#8b949e}
</style></head>
<body><div class="card">
<h1>🔐 Secure login entry</h1>
<p class="sub">${site}${session.account ? " · " + account : ""}</p>
${err}
<form method="POST" action="/s/${_esc(session.token)}" autocomplete="off">
<label for="account">Account / email</label>
<input id="account" name="account" type="text" value="${account}" autocapitalize="off" spellcheck="false">
<label for="secret">Password</label>
<input id="secret" name="secret" type="password" required autofocus>
<button type="submit">Save to vault</button>
</form>
<p class="note">This page runs only on this machine. What you type goes straight into your encrypted vault — YOY never sees it.</p>
</div></body></html>`;
}

function _otpPage(session, error) {
  const site = _esc(session.site);
  const account = _esc(session.account || "");
  const err = error ? `<p class="err">${_esc(error)}</p>` : "";
  const hint = _esc(session.purpose || "");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verification code — ${site}</title>
<style>
:root{color-scheme:dark}
body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0e1116;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{width:min(420px,92vw);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:24px}
h1{font-size:17px;margin:0 0 4px}
.sub{color:#8b949e;font-size:13px;margin:0 0 18px}
label{display:block;font-size:12px;color:#8b949e;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em}
input{width:100%;box-sizing:border-box;padding:14px 12px;border-radius:9px;border:1px solid #30363d;background:#0d1117;color:#e6edf3;font-size:24px;letter-spacing:.22em;text-align:center}
input:focus{outline:none;border-color:#2f81f7}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:9px;background:#238636;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#2ea043}
.err{color:#f85149;font-size:13px}
.note{margin-top:16px;font-size:12px;color:#8b949e}
</style></head>
<body><div class="card">
<h1>🔐 Verification code</h1>
<p class="sub">${site}${account ? " · " + account : ""}</p>
${hint ? `<p class="note">${hint}</p>` : ""}
${err}
<form method="POST" action="/s/${_esc(session.token)}" autocomplete="off">
<label for="code">One-time code</label>
<input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" required autofocus>
<button type="submit">Send to YOY</button>
</form>
<p class="note">This page runs only on this machine. The code goes into your encrypted vault — YOY never sees it in chat.</p>
</div></body></html>`;
}

const DETAIL_TYPES = new Set(["text", "tel", "email"]);
const DEFAULT_DETAIL_FIELDS = [
  { key: "full_name", label: "Full name" },
  { key: "phone", label: "Phone" },
  { key: "email", label: "Email" },
  { key: "address", label: "Address" },
  { key: "company", label: "Company / ABN" },
];

/** Sanitise a field spec list for the secure DETAILS form (max 8 fields). */
function _normFields(fields) {
  if (!Array.isArray(fields)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of fields.slice(0, 8)) {
    const f = typeof raw === "string" ? { label: raw } : raw || {};
    const label = String(f.label || f.key || "")
      .trim()
      .slice(0, 60);
    if (!label) continue;
    let key = String(f.key || "")
      .trim()
      .toLowerCase();
    if (!/^[a-z][a-z0-9_]{0,28}$/.test(key)) {
      key =
        label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 28) || "field";
      if (/^[0-9]/.test(key)) key = "f_" + key;
    }
    if (seen.has(key)) key = key.slice(0, 24) + "_" + (out.length + 1);
    seen.add(key);
    out.push({ key, label, type: DETAIL_TYPES.has(f.type) ? f.type : "text" });
  }
  return out;
}

function _detailPage(session, error) {
  const site = _esc(session.site);
  const err = error ? `<p class="err">${_esc(error)}</p>` : "";
  const hint = _esc(session.purpose || "");
  const rows = (session.fields || [])
    .map((f) => {
      const t = f.type === "tel" ? "tel" : f.type === "email" ? "email" : "text";
      return `<label for="${_esc(f.key)}">${_esc(f.label)}</label>
<input id="${_esc(f.key)}" name="${_esc(f.key)}" type="${t}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Secure details — ${site}</title>
<style>
:root{color-scheme:dark}
body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0e1116;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{width:min(420px,92vw);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:24px}
h1{font-size:17px;margin:0 0 4px}
.sub{color:#8b949e;font-size:13px;margin:0 0 18px}
label{display:block;font-size:12px;color:#8b949e;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.04em}
input{width:100%;box-sizing:border-box;padding:11px 12px;border-radius:9px;border:1px solid #30363d;background:#0d1117;color:#e6edf3;font-size:15px}
input:focus{outline:none;border-color:#2f81f7}
button{margin-top:20px;width:100%;padding:12px;border:0;border-radius:9px;background:#238636;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
button:hover{background:#2ea043}
.err{color:#f85149;font-size:13px}
.note{margin-top:16px;font-size:12px;color:#8b949e}
</style></head>
<body><div class="card">
<h1>🔐 Secure details</h1>
<p class="sub">${site}</p>
${hint ? `<p class="note">${hint}</p>` : ""}
${err}
<form method="POST" action="/s/${_esc(session.token)}" autocomplete="off">
${rows}
<button type="submit">Save to vault</button>
</form>
<p class="note">This page runs only on this machine. What you type goes straight into your encrypted vault — YOY never sees it.</p>
</div></body></html>`;
}

function _donePage(site) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saved</title>
<style>body{margin:0;font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;background:#0e1116;color:#e6edf3;display:flex;min-height:100vh;align-items:center;justify-content:center}
.c{width:min(420px,92vw);background:#161b22;border:1px solid #30363d;border-radius:14px;padding:28px;text-align:center}
h1{font-size:18px;margin:0 0 8px}p{color:#8b949e;margin:0}</style></head>
<body><div class="c"><h1>✅ Saved to your vault</h1><p>${_esc(site)} — you can close this tab.</p></div></body></html>`;
}

/* ── server ────────────────────────────────────────────────────────────── */

function _respond(res, status, body, type) {
  try {
    res.writeHead(status, {
      "content-type": type || "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
    });
    res.end(body);
  } catch (e) {
    console.debug("[secure-input-card] respond skipped:", (e && e.message) || e);
  }
}

function _readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    let tooBig = false;
    req.on("data", (c) => {
      if (tooBig) return;
      raw += c;
      if (raw.length > MAX_BODY) {
        tooBig = true;
        raw = "";
      }
    });
    req.on("end", () => resolve(tooBig ? "" : raw));
    req.on("error", () => resolve(""));
  });
}

function _handleRequest(session, req, res) {
  let pathname = "/";
  try {
    pathname = new URL(req.url, "http://127.0.0.1").pathname;
  } catch (e) {
    return _respond(res, 400, "bad request", "text/plain");
  }
  const parts = pathname.split("/").filter(Boolean);
  const kind = parts[0];
  const token = parts[1] || "";

  if (!_tokenOk(token, session.token) || session.used || session.cancelled) {
    return _respond(res, 404, "not found", "text/plain");
  }

  if (kind === "f" && req.method === "GET") {
    return _respond(res, 200, _page(session, ""));
  }

  if (kind === "s" && req.method === "POST") {
    return _readBody(req).then((raw) => {
      let form;
      try {
        form = new URLSearchParams(raw);
      } catch (e) {
        return _respond(res, 400, _page(session, "Could not read the form."));
      }
      if (session.kind === "detail") {
        const values = {};
        for (const f of session.fields || []) {
          const v = String(form.get(f.key) || "").trim();
          if (v) values[f.key] = v.slice(0, 400);
        }
        const keys = Object.keys(values);
        if (!keys.length) {
          return _respond(res, 400, _page(session, "Fill in at least one field."));
        }
        let result;
        try {
          const vault = require("./credential-vault");
          result = vault.captureCredential({
            site: session.site,
            account: (form.get("account") || session.account || "").trim(),
            secret: JSON.stringify(values),
            secretType: "detail",
            platform: session.platform || "other",
            url: session.url || "",
            tags: ["secure-detail-card"],
          });
        } catch (e) {
          console.debug("[secure-input-card] vault capture threw:", (e && e.message) || e);
          result = { ok: false, error: "vault error" };
        }
        if (!result || !result.ok) {
          return _respond(
            res,
            500,
            _page(session, "Could not save (" + ((result && result.error) || "unknown") + ")."),
          );
        }
        session.used = true;
        _close(session);
        if (typeof session.onSaved === "function") {
          try {
            session.onSaved({ site: session.site, account: session.account || "", fields: keys });
          } catch (e) {
            console.debug("[secure-input-card] onSaved hook threw:", (e && e.message) || e);
          }
        }
        return _respond(res, 200, _donePage(session.site));
      }
      const isOtp = session.kind === "otp";
      const secret = isOtp ? form.get("code") || "" : form.get("secret") || "";
      const account = (form.get("account") || session.account || "").trim();
      if (!secret) {
        return _respond(res, 400, _page(session, isOtp ? "Code is required." : "Password is required."));
      }

      let result;
      try {
        const vault = require("./credential-vault");
        result = vault.captureCredential({
          site: session.site,
          account,
          secret,
          secretType: isOtp ? "token" : "password",
          platform: session.platform || "other",
          url: session.url || "",
          tags: [isOtp ? "secure-otp-card" : "secure-input-card"],
        });
      } catch (e) {
        console.debug("[secure-input-card] vault capture threw:", (e && e.message) || e);
        result = { ok: false, error: "vault error" };
      }

      if (!result || !result.ok) {
        return _respond(res, 500, _page(session, "Could not save (" + ((result && result.error) || "unknown") + ")."));
      }

      session.used = true;
      _close(session);
      if (typeof session.onSaved === "function") {
        try {
          session.onSaved({ site: session.site, account });
        } catch (e) {
          console.debug("[secure-input-card] onSaved hook threw:", (e && e.message) || e);
        }
      }
      return _respond(res, 200, _donePage(session.site));
    });
  }

  return _respond(res, 404, "not found", "text/plain");
}

function _close(session) {
  try {
    if (session && session.server) {
      session.server.removeAllListeners();
      session.server.close();
      session.server = null;
    }
  } catch (e) {
    console.debug("[secure-input-card] close skipped:", (e && e.message) || e);
  }
}

/* ── public API ────────────────────────────────────────────────────────── */

function _sweep(now) {
  const t = now || Date.now();
  for (const [id, s] of _sessions) {
    if (!s || (s.expiresAt && s.expiresAt <= t)) {
      _close(s);
      _sessions.delete(id);
    }
  }
}

/**
 * Start a one-time secure input session.
 * @param {object} opts — { site, account, url, platform, purpose, onSaved }
 * @returns {Promise<object>} { ok, id, url, expiresAt } — never contains a secret
 */
function createSession(opts = {}) {
  return new Promise((resolve) => {
    try {
      _sweep();
      const site = String(opts.site || "").trim();
      if (!site) return resolve({ ok: false, error: "site required" });
      if (_sessions.size >= MAX_SESSIONS) {
        return resolve({ ok: false, error: "too many open sessions" });
      }

      const now = Date.now();
      const session = {
        id: _rid(4),
        token: _rid(16),
        site: site.slice(0, 200),
        account: String(opts.account || "").slice(0, 200),
        url: String(opts.url || "").slice(0, 400),
        platform: String(opts.platform || "other").slice(0, 40),
        purpose: String(opts.purpose || "").slice(0, 300),
        kind: String(opts.kind || "login").slice(0, 20),
        fields: _normFields(
          opts.fields && opts.fields.length ? opts.fields : opts.kind === "detail" ? DEFAULT_DETAIL_FIELDS : [],
        ),
        createdAt: now,
        expiresAt: now + TTL_MS,
        used: false,
        cancelled: false,
        port: 0,
        publicUrl: "",
        server: null,
        onSaved: typeof opts.onSaved === "function" ? opts.onSaved : null,
      };

      const server = http.createServer((req, res) => _handleRequest(session, req, res));
      server.on("error", () => {
        _close(session);
        _sessions.delete(session.id);
        resolve({ ok: false, error: "could not open local form" });
      });

      server.listen(0, "127.0.0.1", () => {
        try {
          session.port = server.address().port;
        } catch (e) {
          console.debug("[secure-input-card] port read failed:", (e && e.message) || e);
          session.port = 0;
        }
        session.server = server;
        session.publicUrl = `http://127.0.0.1:${session.port}/f/${session.token}`;
        _sessions.set(session.id, session);
        resolve({
          ok: true,
          id: session.id,
          url: session.publicUrl,
          expiresAt: session.expiresAt,
        });
      });
    } catch (e) {
      resolve({ ok: false, error: (e && e.message) || "createSession failed" });
    }
  });
}

/** @returns {object|null} public view — never includes the token */
function getSession(id) {
  const s = _sessions.get(String(id || ""));
  if (!s) return null;
  return {
    id: s.id,
    site: s.site,
    account: s.account,
    url: s.publicUrl,
    expiresAt: s.expiresAt,
    kind: s.kind,
    fields: (s.fields || []).map((f) => ({ key: f.key, label: f.label })),
    used: s.used,
    cancelled: s.cancelled,
  };
}

function cancelSession(id) {
  const s = _sessions.get(String(id || ""));
  if (!s) return false;
  s.cancelled = true;
  _close(s);
  _sessions.delete(s.id);
  return true;
}

function closeAll() {
  for (const [, s] of _sessions) _close(s);
  _sessions.clear();
}

/* ── card rendering ────────────────────────────────────────────────────── */

/**
 * Plain-text card + inline keyboard for Telegram.
 * Never contains a secret — only the site label and the one-time URL.
 */
function buildCard(session) {
  const s = session || {};
  const isOtp = s.kind === "otp";
  const isDetail = s.kind === "detail";
  const mins = Math.max(1, Math.round((s.expiresAt - Date.now()) / 60000));
  const lines = [
    isOtp ? "🔐 Secure verification code" : isDetail ? "🔐 Secure details" : "🔐 Secure login entry",
    "",
    `Site: ${s.site || "?"}`,
  ];
  if (isDetail && Array.isArray(s.fields) && s.fields.length) {
    lines.push(`Fields: ${s.fields.map((f) => f.label).join(", ")}`);
  }
  if (s.account) lines.push(`Account: ${s.account}`);
  if (s.purpose) lines.push(s.purpose);
  lines.push(
    "",
    isOtp
      ? "Tap below to open a one-time form on this Mac and type the code. It goes straight into your encrypted vault — I never see it."
      : isDetail
        ? "Tap below to open a one-time form on this Mac and fill in the details. They go straight into your encrypted vault — I never see them, and I can reuse them later."
        : "Tap below to open a one-time form on this Mac. What you type goes straight into your encrypted vault — I never see it.",
    `Link valid for ${mins} min, one use only.`,
  );

  const keyboard = {
    inline_keyboard: [
      [{ text: isOtp ? "🔐 Enter code" : isDetail ? "🔐 Enter details" : "🔐 Open secure form", url: s.url }],
      [{ text: "✖ Cancel", callback_data: `${CALLBACK_PREFIX}:c:${s.id}` }],
    ],
  };
  return { text: lines.join("\n"), keyboard };
}

/* ── delivery (Telegram) ───────────────────────────────────────────────── */

let _sender = null; // adapter with sendWithKeyboard(text, keyboard, opts)

function setSender(sender) {
  _sender = sender || null;
  return !!_sender;
}

/**
 * Build the card and push it into the chat. Returns true when delivered.
 */
async function deliver(session, sender) {
  const s = session || null;
  if (!s) return false;
  const senderObj = sender || _sender;
  if (!senderObj || typeof senderObj.sendWithKeyboard !== "function") return false;
  try {
    const card = buildCard(s);
    const res = await senderObj.sendWithKeyboard(card.text, card.keyboard, { plain: true });
    return !(res && res.ok === false);
  } catch (e) {
    return false;
  }
}

/* ── callback plumbing (yoyv:) ─────────────────────────────────────────── */

function isOurs(data) {
  return typeof data === "string" && data.startsWith(CALLBACK_PREFIX + ":");
}

/**
 * @returns {{action:string, id:string}|null} action: cancel
 */
function parseCallbackData(data) {
  if (!isOurs(data)) return null;
  const rest = data.slice(CALLBACK_PREFIX.length + 1);
  const idx = rest.indexOf(":");
  if (idx < 0) return null;
  const code = rest.slice(0, idx);
  const id = rest.slice(idx + 1);
  if (!id) return null;
  if (code === "c") return { action: "cancel", id };
  return null;
}

/**
 * Handle a card button tap.
 * @returns {{ok:boolean, text:string}}
 */
function handleCallback(callbackQuery) {
  const data = callbackQuery && callbackQuery.data;
  const parsed = parseCallbackData(data);
  if (!parsed) return { ok: false, text: "Unknown action." };
  if (parsed.action === "cancel") {
    const s = _sessions.get(parsed.id);
    const site = s ? s.site : "";
    cancelSession(parsed.id);
    return { ok: true, text: `🔒 Secure entry cancelled${site ? " — " + site : ""}.` };
  }
  return { ok: false, text: "Unknown action." };
}

module.exports = {
  CALLBACK_PREFIX,
  TTL_MS,
  createSession,
  getSession,
  cancelSession,
  closeAll,
  buildCard,
  isOurs,
  parseCallbackData,
  handleCallback,
  setSender,
  deliver,
  // exported for tests
  _sessions,
};
