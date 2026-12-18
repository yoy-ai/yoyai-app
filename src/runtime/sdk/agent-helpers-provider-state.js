// agent-helpers-provider-state.js — provider-affinity + terminal-quota circuit-breaker
// state family, VERBATIM-extracted from agent-helpers.js (AME C573, 2026-11-02).
//
// Zone map (original agent-helpers.js L604-779):
//   A 604-687  sticky provider per conversation (P2-11) — constants + _providerAffinity map
//   B 689-779  terminal-quota circuit breaker (P2-13) — provider TTL + entry fingerprints
//
// WHY THIS FILE EXISTS: agent-helpers.js was 42.2KB of mixed concerns. This band is
// self-contained (zero logger use, zero calls to the host's other helpers).
//
// IDENTITY CONTRACT (do not "fix" this into a copy): the three state Maps are
// re-exported BY REFERENCE from agent-helpers.js, because tests mutate them directly
// as a test hook — p0-ame-overlap-guard.test.js and provider-affinity-sticky.test.js
// call `_providerAffinity.set/.clear/.get`. Same instance, or those pins go red.

// ─── Provider affinity (sticky provider per conversation) ──────────────────
// [P2-11 2026-10-24] Prefix caches are per provider ACCOUNT (key) + model.
// When a long session failovers glm-5.3 ↔ deepseek-flash mid-conversation, BOTH
// caches go cold: measured 3×~300K-token full misses on one MacBook afternoon
// (13:31/14:47/15:29, ~900K tokens leaked). Affinity pins the conversation to
// the entry that has successfully served the most cumulative input tokens, so
// normal per-turn re-selection (priority order, SmartRouter pre-sort) cannot
// bounce a >STICKY_MIN_TOKENS conversation between cache pools.
// Sticky yields automatically: skipEntries (cascade) outranks it, and terminal
// quota skips the whole provider via buildCascadeSkipSet.
const STICKY_MIN_TOKENS = 50_000; // below this a switch costs little — let routing optimize
const STICKY_TTL_MS = 24 * 60 * 60 * 1000; // cache is long cold after 24h idle
const STICKY_MAX_CONVOS = 300;
const _providerAffinity = new Map(); // convKey -> { provider, model, key, inputTokens, lastSeen }

function _affinityKey(threadId, source) {
  return String(threadId || source || "__default__");
}

// [2026-11-04] A user who reorders apiKeys has told us their NEW first
// preference. Sticky affinity used to ignore that: a >50K-token conversation
// stayed pinned to the OLD entry for up to 24h, and the status bar kept showing
// a provider the user had just demoted ("我明明係轉咗…佢仲係隔一陣先至會轉").
// User intent outranks cache warmth: when the key list (order OR content)
// changes, every affinity pin is dropped and the next turn selects from the
// new order. Warm-cache loss is accepted — it is the price of obeying the user.
let _lastKeyListSig = null;
function maybeResetProviderAffinity(apiKeys) {
  try {
    if (!Array.isArray(apiKeys) || apiKeys.length === 0) return; // config not loaded yet
    const sig = apiKeys
      .map((e) => `${e?.provider || "?"}|${String(e?.key || "local").slice(-12)}|${e?.model || ""}`)
      .join(";");
    if (_lastKeyListSig === null) {
      _lastKeyListSig = sig; // first sight — nothing to reset
      return;
    }
    if (sig !== _lastKeyListSig) {
      _lastKeyListSig = sig;
      const n = _providerAffinity.size;
      _providerAffinity.clear();
      if (n > 0) {
        console.log(
          "[SDK:Affinity] apiKeys changed — cleared " + n + " sticky pin(s); next turn honours the new key order",
        );
      }
    }
  } catch (_) {
    /* affinity reset is best-effort; selection must never fail because of it */
  }
}

function getProviderAffinity(threadId, source) {
  try {
    const k = _affinityKey(threadId, source);
    const a = _providerAffinity.get(k);
    if (!a) return null;
    if (Date.now() - a.lastSeen > STICKY_TTL_MS) {
      _providerAffinity.delete(k);
      return null;
    }
    if (!a.inputTokens || a.inputTokens < STICKY_MIN_TOKENS) return null; // not big enough to matter
    return { provider: a.provider, model: a.model, key: a.key };
  } catch {
    return null;
  }
}

function noteProviderSuccess({
  threadId = null,
  source = null,
  provider = null,
  model = null,
  key = null,
  inputTokens = 0,
} = {}) {
  try {
    if (!provider || !inputTokens) return;
    // [P2-13] A real success revives the provider immediately — Boss may have
    // recharged mid-day; the circuit breaker must never stick on a live key.
    clearProviderTerminal(provider);
    const k = _affinityKey(threadId, source);
    const prev = _providerAffinity.get(k);
    const sameEntry = prev && prev.provider === provider && (prev.key || null) === (key || null);
    const entry = {
      provider,
      model: model || prev?.model || null,
      key: key || null,
      inputTokens: (sameEntry ? prev.inputTokens : 0) + inputTokens,
      lastSeen: Date.now(),
    };
    _providerAffinity.set(k, entry);
    // bound the map — drop stalest entries first
    if (_providerAffinity.size > STICKY_MAX_CONVOS) {
      const sorted = [..._providerAffinity.entries()].sort((x, y) => x[1].lastSeen - y[1].lastSeen);
      for (const [kk] of sorted.slice(0, _providerAffinity.size - STICKY_MAX_CONVOS)) _providerAffinity.delete(kk);
    }
  } catch {
    /* affinity is best-effort — never break a turn */
  }
}

function clearProviderAffinity(threadId, source) {
  _providerAffinity.delete(_affinityKey(threadId, source));
}

// [P0-MODELUX 2026-10-26] User changed the key list (reorder / new primary /
// removal). Fleet incident (Eric/Mini2 + Boss report 2026-10-25): conversations
// sticky-pinned to a now-quota-dead provider kept starting every turn there —
// 3 dead attempts per fire on a 10-min relay, error spam in the room, and the
// chat header kept reporting the OLD model with a "(fallback)" badge after
// Boss promoted a new #1. Priority intent outranks cache warmth: drop ALL pins.
function clearAllProviderAffinity() {
  const n = _providerAffinity.size;
  _providerAffinity.clear();
  return n;
}

// ─── Terminal-quota circuit breaker (P2-13) ─────────────────────────
// Fleet incident (David, 2026-10-24): after a zai-coding plan died (1113 /
// "Insufficient balance"), EVERY turn still burned maxRetries:3 → 4 guaranteed-
// -dead attempts before cascade failover moved on — one failover line every
// ~15 minutes for hours. Terminal quota is not transient: retrying it inside
// the SDK is pure waste. Cascade marks the provider dead here; selection skips
// it for the TTL window; a real success (noteProviderSuccess) revives it
// immediately (Boss may recharge mid-day).
const TERMINAL_DEAD_TTL_MS = 15 * 60 * 1000;
const _terminalDeadProviders = new Map(); // provider -> deadUntil (epoch ms)

function markProviderTerminal(provider, ttlMs = TERMINAL_DEAD_TTL_MS) {
  if (!provider) return;
  _terminalDeadProviders.set(provider, Date.now() + ttlMs);
}

function getDeadProviders() {
  const now = Date.now();
  for (const [p, until] of _terminalDeadProviders) {
    if (until <= now) _terminalDeadProviders.delete(p);
  }
  return new Set(_terminalDeadProviders.keys());
}

function isProviderTerminalDead(provider) {
  if (!provider) return false;
  const until = _terminalDeadProviders.get(provider);
  if (until == null) return false;
  if (until <= Date.now()) {
    _terminalDeadProviders.delete(provider);
    return false;
  }
  return true;
}

function clearProviderTerminal(provider) {
  if (provider) _terminalDeadProviders.delete(provider);
}

// ── Per-ENTRY park (P0 2026-10-28, Boss directive) ─────────────────────────
// "好多條 key 裏面可能有一兩條係有問題，但係仲有好多條冇問題，照計 fall back 到
// 應該 work" — provider-level parking could not express that. A terminal cap is
// per ACCOUNT/plan, and the fleet's zai-coding chain holds several independent
// accounts; parking the whole provider threw away every healthy GLM key because
// one of them was capped. Entry-level park keeps the breaker honest per key:
// the capped entry is skipped, its healthy siblings are still tried first, and
// the chain only falls through to DeepSeek when the whole plan really is dead.
const _terminalDeadEntries = new Map(); // fingerprint -> deadUntil (epoch ms)
const ENTRY_FP_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ── Park probe cadence (re-land of #3613, reverted as 3d0e3ec1a) ────────────
// [2026-11-17 Boss cascade design] The park TTL answers HOW LONG a key stays
// parked (provider-published reset time — see _parkTtlFromError / p3-48). A key
// parked until a 10h-away reset is invisible for 10h even if the quota is
// hand-restored after 2 min (measured 2026-11-17: restored 21:15, keys still
// skipped 21:17, only a restart cleared them). PROBE_EVERY_MS answers a
// DIFFERENT question — HOW OFTEN selection may hand that key exactly one
// attempt while it stays parked. #3613 was reverted because it conflated the
// two: it overwrote the TTL semantics inside isEntryTerminalDead and broke
// p3-48 (probe returned false at +30min on a 10h park). This re-land keeps the
// park TTL exactly as p3-48 asserts and layers the probe cadence on top: the
// parked-until value NEVER changes, and the probe just lets ONE attempt
// through per window. A success calls clearEntryTerminal (early revive); a
// failure re-parks via markEntryTerminal with the full TTL again.
//
// [2026-12-09 Boss directive] WHO makes that one attempt changed. It used to be
// SELECTION — filterParkedProviders handed the parked key to the user's real
// turn, so a still-dead key cost the user a failed cascade slot to learn what a
// 1-token request could have told us ("唔係就咁睇下 — 真係要 check 到有 quota").
// The attempt is now made by the BACKGROUND probe (parked-key-probe.js) through
// getParkedProbeTargets below. Selection no longer hands a parked key out at
// all. The cadence, the TTL and the two-owners rule are unchanged.
const PROBE_EVERY_MS = 15 * 60 * 1000; // Boss: "每隔十至十五分鐘就 test 一次"
const _entryProbeNextOk = new Map(); // fingerprint -> nextOk (epoch ms)
const _parkedProbeEntry = new Map(); // fingerprint -> the parked apiKeys entry (for the background probe)

// Single owner of probe-window admission. Returns true when this call itself
// consumes the window (the caller is allowed to try the parked key ONCE).
function takeEntryProbeWindow(fp, now = Date.now()) {
  const nextOk = _entryProbeNextOk.get(fp);
  if (nextOk == null || now >= nextOk) {
    _entryProbeNextOk.set(fp, now + PROBE_EVERY_MS);
    return true; // probe attempt granted; NOT dead-for-this-attempt
  }
  return false;
}

function _entryFingerprint(entry) {
  if (!entry || !entry.provider) return null;
  const key = String(entry.key || "local");
  return `${entry.provider}|${entry.model || ""}|${key.slice(-8)}`;
}

function markEntryTerminal(entry, ttlMs = TERMINAL_DEAD_TTL_MS) {
  const fp = _entryFingerprint(entry);
  if (!fp) return null;
  _terminalDeadEntries.set(fp, Date.now() + Math.min(ttlMs, ENTRY_FP_TTL_MS));
  _entryProbeNextOk.set(fp, Date.now() + PROBE_EVERY_MS); // fresh window on (re-)park
  _parkedProbeEntry.set(fp, entry); // the background probe needs the real key + model
  return fp;
}

// NOTE [re-land #3613]: probe admission is deliberately NOT here. This
// predicate owns the park TTL only. The probe window is consumed by the
// BACKGROUND probe (getParkedProbeTargets) so "still parked" and "allowed one
// probe" stay two separate mechanisms with two separate owners.
function isEntryTerminalDead(entry) {
  const fp = _entryFingerprint(entry);
  if (!fp) return false;
  const until = _terminalDeadEntries.get(fp);
  if (until == null) return false;
  if (until <= Date.now()) {
    _terminalDeadEntries.delete(fp);
    return false;
  }
  return true;
}

// [2026-12-09] Non-consuming lookup: is this entry parked AND inside an open
// probe window? Answers the question only — it does NOT take the window. The
// background probe consumes windows through getParkedProbeTargets; selection
// must not call this to hand a parked key to a user turn any more.
function isEntryProbeDue(entry, now = Date.now()) {
  const fp = _entryFingerprint(entry);
  if (!fp) return false;
  const until = _terminalDeadEntries.get(fp);
  if (until == null || until <= now) return false; // not parked — normal path
  const nextOk = _entryProbeNextOk.get(fp);
  return nextOk == null || now >= nextOk;
}

// [2026-12-09] The one place a probe window is spent. Returns every parked
// entry whose window is open RIGHT NOW and consumes each window, so the same
// dead key is not probed twice inside one window even if scans run every minute.
// Destructive read on purpose — same contract the old selection probe had.
function getParkedProbeTargets(now = Date.now()) {
  const out = [];
  for (const [fp, until] of _terminalDeadEntries) {
    if (until <= now) {
      _terminalDeadEntries.delete(fp);
      _entryProbeNextOk.delete(fp);
      _parkedProbeEntry.delete(fp);
      continue;
    }
    const entry = _parkedProbeEntry.get(fp);
    if (!entry) continue;
    if (takeEntryProbeWindow(fp, now)) out.push({ fingerprint: fp, entry });
  }
  return out;
}

function clearEntryTerminal(entry) {
  const fp = _entryFingerprint(entry);
  if (fp) {
    _terminalDeadEntries.delete(fp);
    _entryProbeNextOk.delete(fp);
    _parkedProbeEntry.delete(fp);
  }
}

function clearAllEntryTerminal() {
  _terminalDeadEntries.clear();
  _entryProbeNextOk.clear();
  _parkedProbeEntry.clear();
}

function getDeadEntryFingerprints() {
  const now = Date.now();
  for (const [fp, until] of _terminalDeadEntries) {
    if (until <= now) _terminalDeadEntries.delete(fp);
  }
  return new Set(_terminalDeadEntries.keys());
}

module.exports = {
  STICKY_MIN_TOKENS,
  maybeResetProviderAffinity,
  STICKY_TTL_MS,
  STICKY_MAX_CONVOS,
  _providerAffinity,
  _affinityKey,
  getProviderAffinity,
  noteProviderSuccess,
  clearProviderAffinity,
  clearAllProviderAffinity,
  TERMINAL_DEAD_TTL_MS,
  _terminalDeadProviders,
  markProviderTerminal,
  getDeadProviders,
  isProviderTerminalDead,
  clearProviderTerminal,
  _terminalDeadEntries,
  ENTRY_FP_TTL_MS,
  PROBE_EVERY_MS,
  isEntryProbeDue,
  getParkedProbeTargets,
  _entryFingerprint,
  markEntryTerminal,
  isEntryTerminalDead,
  clearEntryTerminal,
  clearAllEntryTerminal,
  getDeadEntryFingerprints,
};
