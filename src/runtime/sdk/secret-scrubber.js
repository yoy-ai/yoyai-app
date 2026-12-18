/**
 * secret-scrubber.js — YOY secret redaction for anything persisted to disk or
 * re-injected into the model context.
 *
 * WHY THIS EXISTS
 * The tool-result offloader writes oversized tool output to a file on disk and
 * puts a preview of that same text back into the prompt. That is the LAST cheap
 * point where a credential can be stopped: one line before the file write, the
 * secret is still only in memory. After it, it is a plaintext file on disk and
 * a plaintext token in the context window.
 *
 * DESIGN RULES
 *  - High-signal patterns only. A false positive costs a few readable chars in
 *    an offloaded artefact; a false negative leaks a live credential.
 *  - Redaction is marked, never silent: the caller can report how many secrets
 *    were removed, and the model can see that something was removed rather than
 *    being handed a mysteriously truncated string.
 *  - Pure and synchronous. No I/O, no state, no dependencies.
 *
 * This module does not log, transmit, or store anything it matches.
 */

// Values that are already redacted, or unambiguous non-secrets, must never be
// re-wrapped — otherwise repeated scrubbing keeps rewriting the same text.
function _isPlaceholder(value) {
  return (
    /^\[?REDACTED/i.test(value) ||
    /^[<{$[\]]/.test(value) ||
    /^(true|false|null|undefined|none|nil|nan|todo|tbd|xxxx+|placeholder|example|changeme|redacted|hidden|masked|dummy|sample)$/i.test(
      value,
    ) ||
    /^your[_-]/i.test(value)
  );
}

// ── Redaction rules ───────────────────────────────────────────────────────────
// Order matters. Structured, unambiguous, high-entropy formats run first so a
// later generic rule can never partially mangle them.
const RULES = [
  // PEM private key bodies (multiline — must run before line-oriented rules).
  {
    kind: "private-key",
    re: /-----BEGIN[^-]{0,40}PRIVATE KEY-----[\s\S]*?-----END[^-]{0,40}PRIVATE KEY-----/g,
  },
  // [FIX DEEP-184] TRUNCATED private key: a preview/offload cut-off can end a PEM
  // block before its END marker, so the paired rule above never fires and the key
  // body leaks verbatim into the prompt and the on-disk artefact. Any BEGIN header
  // that survived the paired rule is by definition unterminated -> redact to EOF.
  // Design rule: a false positive costs readable chars, a false negative leaks a
  // live credential.
  {
    kind: "private-key-truncated",
    re: /-----BEGIN[^-]{0,40}PRIVATE KEY-----[\s\S]*$/g,
  },
  // JSON Web Tokens (header.payload.signature, base64url).
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  // Anthropic keys must precede the generic sk- rule.
  { kind: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  // OpenAI / DeepSeek / Z.AI / generic sk- keys.
  { kind: "api-key", re: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  // Stripe secret + restricted keys.
  {
    kind: "stripe-key",
    re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  },
  // AWS access key id (long-term AKIA, temporary ASIA).
  { kind: "aws-key-id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  // Google API keys.
  { kind: "google-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // GitHub PAT / OAuth / app / refresh / server tokens.
  { kind: "github-token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  // Slack tokens.
  { kind: "slack-token", re: /\bxox[aboprs]-[A-Za-z0-9-]{10,}\b/g },
  // SendGrid.
  {
    kind: "sendgrid-key",
    re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  },
  // Twilio API key SID + secret style.
  { kind: "twilio-key", re: /\bSK[0-9a-fA-F]{32}\b/g },
  // Authorization: Bearer <token>
  {
    kind: "bearer",
    re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
    replace: function () {
      return "Bearer [REDACTED:bearer]";
    },
  },
  // Basic-auth credentials embedded in a URL.
  {
    kind: "url-credentials",
    re: /(https?:\/\/)[^\s/@:]{1,64}:[^\s/@]{1,128}@/g,
    replace: function (m, scheme) {
      return scheme + "[REDACTED:credentials]@";
    },
  },
  // Key/value assignments for named secrets. Last: broadest, lowest confidence.
  // Three value shapes are considered:
  //   double-quoted (4+ chars) / single-quoted (4+ chars) — a literal, so the
  //     quote style is preserved in the replacement
  //   bare (12+ chars, and either 16+ long or mixing letters and digits)
  // A bare value has to look like a credential rather than like code — that is
  // what stops `const token = getToken()` and `if (password.length === 0)`
  // from being mangled.
  {
    kind: "kv-secret",
    re: /\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token)\b(\s*[=:]\s*)(?:"([^"\n]{4,})"|'([^'\n]{4,})'|([A-Za-z0-9+/=_.-]{12,}))/gi,
    replace: function (m, key, sep, dq, sq, bare) {
      const tag = "[REDACTED:" + String(key).toLowerCase().replace(/[_-]+/g, "-") + "]";

      if (typeof dq === "string") {
        if (_isPlaceholder(dq)) return m;
        return key + sep + '"' + tag + '"';
      }
      if (typeof sq === "string") {
        if (_isPlaceholder(sq)) return m;
        return key + sep + "'" + tag + "'";
      }
      if (typeof bare === "string") {
        const looksRandom = bare.length >= 16 || (/[0-9]/.test(bare) && /[A-Za-z]/.test(bare));
        if (!looksRandom || _isPlaceholder(bare)) return m;
        return key + sep + tag;
      }
      return m;
    },
  },
];

/**
 * Redact credentials from a string.
 *
 * @param {string} text
 * @returns {{ text: string, redactions: number, kinds: Object<string, number> }}
 */
function scrubSecrets(text) {
  if (typeof text !== "string" || text.length === 0) {
    return { text: text, redactions: 0, kinds: {} };
  }

  let out = text;
  let redactions = 0;
  const kinds = Object.create(null);

  for (const rule of RULES) {
    // Reset lastIndex — the regexes are /g and shared across calls.
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, function () {
      redactions++;
      kinds[rule.kind] = (kinds[rule.kind] || 0) + 1;
      if (typeof rule.replace === "function") {
        return rule.replace.apply(null, arguments);
      }
      return "[REDACTED:" + rule.kind + "]";
    });
  }

  return { text: out, redactions: redactions, kinds: kinds };
}

/** Convenience wrapper when only the scrubbed string is needed. */
function scrub(text) {
  return scrubSecrets(text).text;
}

/** True when the text contains at least one recognised credential. */
function containsSecret(text) {
  return scrubSecrets(text).redactions > 0;
}

module.exports = { scrubSecrets, scrub, containsSecret, RULES };
