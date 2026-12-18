/**
 * channel-bridge.js — Cross-channel (Telegram) bridge to the browser layer (W4)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * Why: Boss drives YOY from Telegram (remote, not at the keyboard). Today a
 * login wall or a hung action dead-locks the remote flow with no reply.
 *
 * This module guarantees:
 *   - AUTHORIZATION: only an allow-listed chat ID can drive the browser.
 *   - NO SILENT STOP: every path — success, refusal, error, timeout — returns a reply.
 *   - HUNG ACTIONS: a slow/hung action still yields a reply within `timeoutMs`.
 *
 * Pure logic + injectable deps → fully testable with a mocked Telegram API.
 */

const DEFAULT_TIMEOUT_MS = 8000;

/**
 * Parse an allow-list from an env-style string: "12345,67890".
 * Empty/unset → [] (deny-all until explicitly configured).
 */
function parseAllowlist(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * The ONLY authorization gate. Fail-closed.
 */
function isAuthorized(chatId, allowlist) {
  if (chatId === undefined || chatId === null) return false;
  const ids = parseAllowlist(allowlist);
  if (ids.length === 0) return false; // deny-all until configured
  return ids.includes(String(chatId));
}

/**
 * Race a promise against a timeout. NEVER rejects — always resolves to a value.
 */
function withTimeout(promise, ms, onTimeout) {
  return new Promise((resolve) => {
    let settled = false;
    const t = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(typeof onTimeout === "function" ? onTimeout() : onTimeout);
    }, ms);
    Promise.resolve(promise)
      .then((v) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve(v);
      })
      .catch((e) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve({ ok: false, code: "ACTION_ERROR", error: e && e.message ? e.message : String(e) });
      });
  });
}

/**
 * Handle one inbound channel message.
 *
 * @param {object} msg   { chatId, text }
 * @param {object} deps  { allowlist, actions:{tabs(port),attach(port)}, timeoutMs, send }
 * @returns {Promise<{ok, code, reply}>}  ALWAYS resolves (never throws, never silent).
 */
async function handleMessage(msg, deps = {}) {
  const { chatId, text } = msg || {};
  const allowlist = deps.allowlist;
  const timeoutMs = deps.timeoutMs || DEFAULT_TIMEOUT_MS;
  const actions = deps.actions || {};

  // 1. AUTHORIZATION — fail closed, always reply.
  if (!isAuthorized(chatId, allowlist)) {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      reply: `⛔ Not authorized. Chat ID ${chatId ?? "(none)"} is not in the YOY allow-list.`,
    };
  }

  // 2. Parse command.
  const cmd = String(text || "").trim();
  const reply = (s) => ({ ok: true, code: "OK", reply: s });

  if (cmd === "/start" || cmd === "/help") {
    return reply("YOY browser bridge. Commands: /tabs <port> — list open tabs (read-only).");
  }

  // SECURITY NOTE (T2-BC wave-25): (?:\s+(\d+))? reads as star-height 2 to the
  // heuristic, but \s and \d are disjoint and the group runs at most once, so no
  // ambiguous split exists. Measured 4k..32k: all LINEAR, ratio <=2.46, <0.07ms.
  // eslint-disable-next-line security/detect-unsafe-regex
  const tabsMatch = cmd.match(/^\/tabs(?:\s+(\d+))?$/);
  if (tabsMatch) {
    const port = parseInt(tabsMatch[1] || "9222", 10);
    if (typeof actions.tabs !== "function") {
      return { ok: false, code: "NO_ACTION", reply: "Browser action not wired on this build." };
    }
    // 3. HUNG-ACTION GUARANTEE — reply within timeout even if the action hangs.
    const result = await withTimeout(actions.tabs(port), timeoutMs, () => ({
      ok: false,
      code: "TIMEOUT",
      timeout: true,
    }));

    if (result && result.timeout) {
      return { ok: false, code: "TIMEOUT", reply: `⏱ Browser on :${port} did not respond within ${timeoutMs}ms. No dead-end — try again or check the browser is running with --remote-debugging-port.` };
    }
    if (!result || result.ok !== true) {
      const next = (result && result.nextStep) || "Ensure the browser is running with --remote-debugging-port.";
      return { ok: false, code: (result && result.code) || "ATTACH_FAILED", reply: `⚠️ Attach failed on :${port}. ${next}` };
    }
    const titles = result.titles || [];
    return reply(`✅ Attached to ${result.browser || "browser"} on :${port} (read-only). ${titles.length} tab(s):\n${titles.map((t) => "• " + t).join("\n") || "(none)"}`);
  }

  // 4. Unknown command — still reply (no silent stop).
  return { ok: false, code: "UNKNOWN_COMMAND", reply: `Unknown command: "${cmd}". Try /tabs <port>.` };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  parseAllowlist,
  isAuthorized,
  withTimeout,
  handleMessage,
};
