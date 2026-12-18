// json-response.js — SINGLE OWNER for "a fake fetch Response carrying JSON".
//
// [DEBT dup-owner, beat88c524cf1b 2026-11-14] `jsonResponse` was hand-spelled
// byte-identically in 12 src/tests files (w3-cache-unblock, w5a-deepseek,
// w5b-zai, w5d-mistral, w5e-qwen, w5f-moonshot, w5h-turbo-crowd, u3-wire-ab,
// u4-prompt-cache, followup-engine, wave4-cleanup, w-mvf4iq6c-p4-email-memory).
// Twelve copies of one contract means a provider test that needs a new field
// (e.g. `statusText`) silently diverges from the other eleven.
//
// Body is preserved EXACTLY as the copies had it — this is an extraction, not a
// redesign. `ok`/`status: 200` are constants because every copy hardcoded them;
// a test needing another status can spread-and-override.
function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    headers: { get: () => "application/json" },
  };
}

module.exports = { jsonResponse };
