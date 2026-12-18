// support-log-redact.js — never hand a user their own API keys back.
//
// WHY (code review 2026-11-23 10:50). `copy-logs` reads the last 100 lines of main.log, writes them straight to the system
// clipboard and returns them in `content`. Nothing is redacted. main.log routinely contains provider errors that echo the
// request — including the key — and earlier tonight a key-validation message carried the literal key string. So the flow a
// real user follows when asked "send us your logs" is: click Copy, paste into Telegram/email, and post their API keys to a
// support chat. That is the worst kind of defect: it looks like the app helping, and the damage happens outside the app.
//
// Design: conservative and lossless-looking. We replace only well-known secret SHAPES with a fixed mask, keep the line
// otherwise identical (so a log remains diagnosable), and never touch anything we are not sure about.
"use strict";

const PATTERNS = [
  // OpenAI / Anthropic / generic sk- keys, including sk-proj-, sk-ant-
  [/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-***REDACTED***"],
  // Google API keys
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "AIza***REDACTED***"],
  // z.ai / GLM style: 32 hex chars + "." + secret
  [/\b[0-9a-f]{32}\.[A-Za-z0-9._-]{10,}/g, "***REDACTED***"],
  // Bearer tokens
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer ***REDACTED***"],
  // authorization / x-api-key headers in any casing
  [/\b(authorization|api[-_]?key|x-api-key)\s*[:=]\s*["']?([^\s"',]{8,})/gi, "$1: ***REDACTED***"],
  // Supabase / generic JWT (three base64url segments)
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "***REDACTED-JWT***"],
];

function redactSecrets(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const [re, mask] of PATTERNS) out = out.replace(re, mask);
  return out;
}

/** True when the text still contains something that looks like a secret (defence in depth for callers/tests). */
function containsSecretShape(text) {
  if (typeof text !== "string" || !text) return false;
  return PATTERNS.some(([re]) => {
    re.lastIndex = 0;
    return re.test(text);
  });
}

module.exports = { redactSecrets, containsSecretShape };
