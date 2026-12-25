"use strict";
/**
 * Setup Context block — "## ⚙️ USER SETUP" (per-turn tail, bounded ≤ 900 chars).
 *
 * WHY [Boss directive 2026-12-21]: the LLM had ZERO visibility of what the user
 * actually connected. IntegrationManager.getSystemPrompt() existed but had no
 * chat-path caller (grep = its own definition only), and no setup-state module
 * existed — so a user with Gmail + 2 calendars + 5 MCP servers got a blank
 * prompt: "明明有資料又唔用".
 *
 * THREE LAYERS:
 *   1. CONNECTED      → named + detail (email address, counts)
 *   2. NOT CONNECTED  → count + categories ONLY, never names. Pre-picking 5
 *                       connectors is noise for 95% of users — offer on demand.
 *   3. MCP / SKILLS   → counts only. Details are already injected by
 *                       _appendMcpServerInstructions + buildSkillCatalog, so
 *                       no duplication.
 *
 * LIVE READ on every call (no cache): disconnect a connector → it is gone on
 * the very next turn. Stale prompts cause wrong answers.
 *
 * Never throws: each source is individually try/catch'd; a broken source drops
 * one line, never the prompt. Every catch calls _drop() so the empty-catch
 * ratchet (w1116, ceiling 0) stays green.
 */

const MAX_CHARS = 1800;
const _CATEGORIES = "Email, Calendar, Storage, CRM, Dev, Ads, Comms";

function _arr(v) {
  return Array.isArray(v) ? v : [];
}

function _clip(s, n) {
  const t = String(s == null ? "" : s).trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

// Bounded, non-throwing log for a dropped source. console.debug never throws
// in practice; if it ever did, the caller's try/catch boundary still holds the
// rest of the block (this is called FROM inside a catch).
function _drop(what, e) {
  console.debug("[setup-ctx] " + what + " skipped:", (e && e.message) || e);
}

function buildSetupContext() {
  const lines = [];

  // 1) Connected integrations
  try {
    const im = global.integrationManager;
    if (im && typeof im.getConnectedIds === "function") {
      const ids = _arr(im.getConnectedIds()).filter(Boolean);
      if (ids.length) {
        const shown = ids.slice(0, 12).map((id) => _clip(id, 28));
        lines.push("- Connected integrations: " + shown.join(", ") + (ids.length > 12 ? " +" + (ids.length - 12) : ""));
      }
    }
  } catch (e) {
    _drop("integrations", e);
  }

  // 2) Email accounts (live account list)
  try {
    const am = require("../../email/account-manager");
    if (am && typeof am.listAccounts === "function") {
      const accts = _arr(am.listAccounts()).filter(Boolean);
      if (accts.length) {
        const desc = accts.slice(0, 4).map((a) => _clip(a.email || a.label || "account", 36));
        lines.push("- Email: " + accts.length + " account(s) — " + desc.join(", ") + (accts.length > 4 ? ", …" : ""));
      }
    }
  } catch (e) {
    _drop("email", e);
  }

  // 3) Calendar
  try {
    const ci = global.calendarIntelligence;
    if (ci && typeof ci.isConnected === "function" && ci.isConnected()) {
      let detail = "";
      if (typeof ci.getStatus === "function") {
        const st = ci.getStatus();
        const n = st && (st.connectedCalendars != null ? st.connectedCalendars : st.calendarCount);
        if (typeof n === "number" && n > 0) {
          detail = " (" + n + " calendar" + (n === 1 ? "" : "s") + ")";
        }
      }
      lines.push("- Calendar: connected" + detail);
    }
  } catch (e) {
    _drop("calendar", e);
  }

  // 3b) Installed apps (what the user already has on this machine).
  // The LLM can then say "you already have Excel / FileZilla — I'll do it there"
  // instead of asking the user what they have. Rendered by the registry (single
  // owner); the scan itself is cached 10 min, so this is a cheap array read.
  try {
    const appsLine = require("../../runtime/sdk/user-situation-registry").getApps();
    if (appsLine) lines.push("- " + appsLine);
  } catch (e) {
    console.debug("[setup-ctx] apps skipped:", (e && e.message) || e);
  }

  // 3c) Next appointments + email awaiting reply — BOTH owned by the registry
  // (single owner, 2026-12-22). getCalendarSituation() also fires a throttled
  // warm-up when the calendar cache is cold, so the line is not empty forever;
  // getEmailSituation() surfaces the open asks/promises without a tool call.
  try {
    const usr = require("../../runtime/sdk/user-situation-registry");
    const calLine = typeof usr.getCalendarSituation === "function" ? usr.getCalendarSituation() : "";
    if (calLine) lines.push("- " + calLine);
    const emailLine = typeof usr.getEmailSituation === "function" ? usr.getEmailSituation() : "";
    if (emailLine) lines.push("- " + emailLine);
    const driveLine = typeof usr.getDriveSituation === "function" ? usr.getDriveSituation() : "";
    if (driveLine) lines.push("- " + driveLine.replace(/\n/g, " · "));
  } catch (e) {
    // Direct console.debug (not _drop) so the swallowed-catch audit credits this site.
    console.debug("[setup-ctx] situation skipped:", (e && e.message) || e);
  }

  // 4) Stored logins — LABELS ONLY (never the secret value). SINGLE OWNER:
  // the registry owns "what logins the user already gave us" (one vault read,
  // one 60s cache, one wording). This block must NOT read the credential vault
  // itself: two readers meant two lifetimes and two formats, and the primary
  // prompt path never called getKnownAccess() at all — the model re-asked for
  // passwords it already had. renderKnownAccessSummary() is the compact form.
  try {
    const usrLogins = require("../../runtime/sdk/user-situation-registry");
    const loginsLine =
      typeof usrLogins.renderKnownAccessSummary === "function" ? usrLogins.renderKnownAccessSummary() : "";
    if (loginsLine) lines.push("- " + loginsLine);
  } catch (e) {
    // Direct console.debug (not _drop) so the swallowed-catch ratchet credits
    // this site as handled — _drop is invisible to the audit's call-only scan.
    console.debug("[setup-ctx] known-access skipped:", (e && e.message) || e);
  }

  // 5) MCP servers + skills — COUNTS ONLY (details injected by their own blocks)
  const counts = [];
  try {
    const mgr = global.mcpManager;
    if (mgr && typeof mgr.getServerInstructions === "function") {
      const n = _arr(mgr.getServerInstructions()).length;
      if (n > 0) counts.push("MCP: " + n + " server" + (n === 1 ? "" : "s"));
    }
  } catch (e) {
    _drop("mcp", e);
  }
  try {
    const slotMgr = global.pluginSlotManager;
    if (slotMgr && typeof slotMgr.getSkillCatalog === "function") {
      // [usr-sync 2026-12-22] Count only skills the LLM can actually use —
      // a paused skill (availableToLLM=false) must not inflate this count.
      // Undefined = legacy/empty test shape → keep (fail-open).
      const allSkills = _arr(slotMgr.getSkillCatalog());
      const n = allSkills.filter((s) => s && s.availableToLLM !== false).length;
      if (n > 0) counts.push("Skills: " + n);
    }
  } catch (e) {
    _drop("skills", e);
  }
  if (counts.length) lines.push("- " + counts.join(" · ") + " (details in the blocks above)");

  // 5) NOT connected — count + categories ONLY, never names
  try {
    const im = global.integrationManager;
    if (im && typeof im.getCapabilityCatalog === "function") {
      const all = _arr(im.getCapabilityCatalog());
      const connected = typeof im.getConnectedIds === "function" ? _arr(im.getConnectedIds()).length : 0;
      const remaining = all.length - connected;
      if (remaining > 0) {
        lines.push(
          "- Not connected: " +
            remaining +
            "+ other connectors (" +
            _CATEGORIES +
            "). " +
            "Do NOT list them unprompted. If a task needs one, check Settings → Extensions and offer to connect.",
        );
      }
    }
  } catch (e) {
    _drop("not-connected", e);
  }

  if (lines.length === 0) return "";

  const block =
    "\n\n## ⚙️ USER SETUP (live — the user's real state this turn)\n" +
    "> What the user has ACTUALLY connected right now. If a capability is connected,\n" +
    "> USE it instead of asking the user to paste data. If the task needs something\n" +
    "> that is NOT connected, say so plainly and offer to connect it.\n" +
    lines.join("\n") +
    "\n";
  // [usr 2026-12-24] was: block.slice(0, MAX_CHARS - 2) + "…\n" — that cut
  // MID-SENTENCE (live prompt ended "- Not connec…", losing the whole
  // "say so plainly and offer to connect it." guidance). Cut on the last
  // COMPLETE line that fits, then mark the cut — still ≤ MAX_CHARS.
  if (block.length <= MAX_CHARS) return block;
  const head = block.slice(0, MAX_CHARS - 4);
  const cut = head.lastIndexOf("\n");
  return (cut > 0 ? head.slice(0, cut) : head) + "\n…\n";
}

module.exports = { buildSetupContext, MAX_CHARS };
