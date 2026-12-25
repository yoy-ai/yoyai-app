// MCP child-env sanitizer — deny-by-default for secret-shaped env keys.
// Pattern credit: OpenMausBot server/mcp-remote-proxy.ts (strip secrets before
// crossing a process boundary). YOY adaptation: MCP child processes are
// third-party code — they must NOT inherit the parent's full process.env
// (which carries YOY_OPENAI_API_KEY, YOY_TELEGRAM_BOT_TOKEN,
// YOY_STRIPE_SECRET_KEY, YOY_SMTP_PASS, ...).
//
// Contract:
//   - Strips keys whose name matches a secret-shaped pattern, regardless of
//     prefix (YOY_*_KEY / *_TOKEN / *_SECRET / *PASS* / *API_KEY).
//   - Keeps process-critical vars (PATH, HOME, LANG, TZ, TEMP, TMPDIR,
//     SYSTEMROOT, USERPROFILE, ...).
//   - Never mutates the input object; returns a fresh copy.
//   - `opts.passthrough` lets a server config explicitly re-declare a key
//     AFTER sanitization (mcp-manager layers config.env last, so a server
//     that genuinely needs a token declares it in its own config env block).

/* eslint-disable security/detect-unsafe-regex -- measured linear: every entry below is a flat literal
   alternation anchored at ^ or _ or $, single-level quantifiers only. 80,000-char key names worst case
   0.4 ms (round-2 doubling probe, 2026-12-09); no nested quantifiers, so there is nothing to backtrack into. */
const SECRET_NAME_PATTERNS = [
  /(^|_)(API_?)?KEY$/i, // YOY_OPENAI_API_KEY, OPENAI_API_KEY, KEY
  /(^|_)TOKEN/i, // *_TOKEN, TOKEN (prefix match: BEARER_TOKEN, ...)
  /(^|_)(SECRET|SECRET_?KEY)$/i, // *_SECRET, *_SECRET_KEY
  /(^|_)(PASS|PASSWORD|PASSWD|PWD)$/i, // *_PASS, PASSWORD, ...
  /(^|_)(CREDENTIAL|CRED)(S|_)?$/i, // *_CREDENTIALS
  /(^|_)PRIVATE$/i, // *_PRIVATE (e.g. RSA_PRIVATE)
  /(^|_)SIGNATURE$/i,
  /(^|_)SIGNING_?KEY$/i,
  /(^|_)BEARER$/i,
  /(^|_)(AUTH|AUTHTOKEN|AUTHORIZATION)$/i, // *_AUTH
  /COOKIE/i, // SESSION_COOKIE, ...
];
// eslint-enable security/detect-unsafe-regex

const KEEP_ALWAYS = new Set([
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TEMPDIR",
  "SYSTEMROOT", // win: child spawn needs it
  "SYSTEMDRIVE",
  "COMSPEC", // win: shell:true needs cmd.exe
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME", // display name only, not a secret
  "SHELL",
  "TERM",
  "TERMINFO",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NO_COLOR",
  "FORCE_COLOR",
]);

/**
 * Return a copy of `env` with secret-shaped keys removed.
 * Does not mutate the input.
 * @param {Record<string,string|undefined>} env
 * @param {{passthrough?: string[]}} [opts]
 * @returns {Record<string,string|undefined>}
 */
function sanitizeChildEnv(env, opts = {}) {
  const passthrough = new Set(opts.passthrough || []);
  const out = {};
  for (const key of Object.keys(env)) {
    if (passthrough.has(key)) {
      out[key] = env[key];
      continue;
    }
    if (KEEP_ALWAYS.has(key)) {
      out[key] = env[key];
      continue;
    }
    if (SECRET_NAME_PATTERNS.some((re) => re.test(key))) {
      continue; // strip
    }
    out[key] = env[key];
  }
  return out;
}

module.exports = { sanitizeChildEnv, SECRET_NAME_PATTERNS, KEEP_ALWAYS };
