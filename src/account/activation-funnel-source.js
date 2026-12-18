/**
 * YOY — ACTIVATION FUNNEL DATA SOURCE  (Bible §10)
 * ================================================
 * activation-gate.js owns the §10 rule (one ratio, one 30% threshold, never a
 * false "ready"); this module is its missing DATA SOURCE:
 *
 *     installed · signedIn · firstDeepTask  →  (counts for §10)
 *
 * Definition of activation (locked — activation-gate.js, Bible §4/§10): a
 * machine installs YOY AND a user completes THEIR FIRST DEEP TASK. "YOY
 * talking = FREE. YOY doing = COUNTED." What this module refuses to do:
 *   1. never counts `user_profiles.activation_status` (the beta-moderation
 *      lifecycle written by admin approval at account-manager.js:405) — that
 *      answers "did staff let this account in", not "did the product deliver
 *      value";
 *   2. never counts `referrals.first_deep_task_at` as a population signal
 *      (referred users are a self-selected slice — machine-local evidence
 *      only);
 *   3. never invents, extrapolates, back-fills or rounds up — a missing
 *      source is reported as pending work, never estimated.
 *
 * Order: remote RPC first, then this machine's labelled sample of one, then
 * nothing — provenance on every path so "no users yet" is never confused
 * with "no source wired". Nothing here throws: a broken telemetry path must
 * never take down a Deep Task the user paid for.
 */

const { toCount, pick } = require("./activation-count"); // single owner: was duplicated below
/** RPCs created by migration 011 — population read / write-once stamp. */
const RPC_NAME = "activation_funnel_counts";
const STAMP_RPC = "activation_stamp_first_deep_task";

/**
 * W142 — accept both credential spellings, canonical YOY_* first. The bare
 * bare spelling was the only non-canonical reader in src/account, and it
 * hid documented credentials from the §10 gate. Both parts still required.
 */
const URL_ENV_KEYS = ["YOY_SUPABASE_URL", "SUPABASE_URL"];
const KEY_ENV_KEYS = ["YOY_SUPABASE_SERVICE_KEY", "SUPABASE_SERVICE_ROLE_KEY"];

/** Where a set of counts came from — explicit so a UI can label it truthfully. */
const PROVENANCE = Object.freeze({
  SUPABASE: "supabase",
  LOCAL_ONLY: "local_only",
  NONE: "none",
});

/** The two honest TODOs — a missing source is reported, never estimated. */
const TODO_CREDS = `TODO(creds): set YOY_SUPABASE_URL + YOY_SUPABASE_SERVICE_KEY (or ${URL_ENV_KEYS[1]} + ${KEY_ENV_KEYS[1]}) — the §10 gate is running on this machine's own sample of one until then`;

const TODO_NO_SOURCE =
  "TODO(data): no activation funnel data — run migration 011 (activation_funnel_counts) so the §10 gate can be evaluated";

/** PostgREST has returned array and object shapes; accept both plus plain. */
function unwrapRow(payload) {
  if (Array.isArray(payload)) return payload.length ? payload[0] : null;
  if (payload && typeof payload === "object") return payload;
  return null;
}

/** Map a raw row (snake_case SQL or camelCase test double) to §10 stage names. */
function normaliseRow(payload) {
  const row = unwrapRow(payload);
  if (!row) return null;

  const installed = pick(row, ["installed", "installs", "machine_count"]);
  const signedIn = pick(row, ["signed_in", "signedIn", "signups", "signed_up"]);
  const firstDeepTask = pick(row, ["first_deep_task", "firstDeepTask", "activated"]);

  // Nothing recognisable -> no data, not "zero users".
  if (installed === undefined && signedIn === undefined && firstDeepTask === undefined) {
    return null;
  }

  return {
    installed: toCount(installed),
    signedIn: toCount(signedIn),
    firstDeepTask: toCount(firstDeepTask),
  };
}

/**
 * Resolve credentials from either spelling and report WHERE each came from,
 * so a misconfiguration is one log line, not a mystery. Both parts remain
 * mandatory — a lone key is not credentials.
 */
function resolveCreds(env = process.env) {
  const e = env || {};
  const firstKey = (keys) => {
    for (const k of keys) if (e[k]) return { value: String(e[k]), name: k };
    return null;
  };
  const url = firstKey(URL_ENV_KEYS);
  const key = firstKey(KEY_ENV_KEYS);
  return {
    url: url ? url.value.replace(/\/+$/, "") : "",
    key: key ? key.value : "",
    urlSource: url ? url.name : null,
    keySource: key ? key.name : null,
    complete: Boolean(url && key),
  };
}

/** Enough credential surface to even attempt the remote read? */
function hasCreds(env = process.env) {
  return resolveCreds(env).complete;
}

/**
 * Single owner for the RPC-unavailable contract: result shape plus the shared
 * `rpc_failed:<msg>` label. Was inlined at five sites across
 * collectFromRemote / stampFirstDeepTask.
 */
function rpcUnavailable(reason) {
  return { ok: false, counts: null, reason };
}
function rpcReason(e) {
  return e?.message ? e.message : "unknown";
}

/** Read population counts from Supabase. Fails open to a labelled reason. */
async function collectFromRemote(deps = {}) {
  const client = deps.client;
  try {
    if (!client || typeof client.rpc !== "function") {
      return rpcUnavailable("no_client");
    }
    const counts = normaliseRow(await client.rpc(RPC_NAME, {}));
    if (!counts) return rpcUnavailable("unrecognised_payload");
    return { ok: true, counts, reason: null };
  } catch (e) {
    // Never loud — the gate steps down to a labelled sample.
    return rpcUnavailable(`rpc_failed:${rpcReason(e)}`);
  }
}

/**
 * This machine's own funnel, used when the population source is unavailable.
 * Deliberately a sample of ONE: activation-gate.js refuses to gate on it
 * (min-sample) and says "directional only" — which is true. Every field is
 * injected so this stays pure and testable; nothing is guessed.
 */
function collectLocalEvidence(deps = {}) {
  const hasMachine = Boolean(deps.machineId);
  const installed = hasMachine ? 1 : 0;
  const signedIn = hasMachine && deps.signedIn ? 1 : 0;
  const firstDeepTask = hasMachine && deps.completedFirstDeepTask ? 1 : 0;

  return {
    counts: { installed, signedIn, firstDeepTask },
    // A machine that has not identified itself yet has no evidence at all.
    usable: hasMachine,
  };
}

/**
 * The orchestrator: counts PLUS provenance PLUS the honest open-work list.
 * Never throws.
 *
 * deps: client?, machineId?, signedIn?, completedFirstDeepTask?, env? (tests)
 */
async function collectActivationCounts(deps = {}) {
  const todos = [];
  const env = deps.env || process.env;
  const creds = hasCreds(env) || Boolean(deps.client);

  if (creds) {
    const remote = await collectFromRemote(deps);
    if (remote.ok) {
      return {
        counts: remote.counts,
        provenance: PROVENANCE.SUPABASE,
        ok: true,
        todos,
        reason: null,
      };
    }
    todos.push(
      remote.reason === "no_client"
        ? TODO_CREDS
        : `TODO(data): activation_funnel_counts() unavailable (${remote.reason}) — falling back to this machine's sample`,
    );
  } else {
    todos.push(TODO_CREDS);
  }

  const local = collectLocalEvidence(deps);
  if (local.usable) {
    return {
      counts: local.counts,
      provenance: PROVENANCE.LOCAL_ONLY,
      ok: true,
      todos,
      reason: creds ? "remote_degraded" : "no_credentials",
    };
  }

  // Nothing at all: an empty object makes the gate report "unmeasured" —
  // the truth — instead of "0%", which would be a lie.
  if (!todos.length) todos.push(TODO_NO_SOURCE);
  return { counts: {}, provenance: PROVENANCE.NONE, ok: false, todos, reason: "no_source" };
}

/** Adapter for admin-launch-readiness.js, whose audit awaits the counts. */
function createActivationSource(deps = {}) {
  return async function activationSource() {
    const result = await collectActivationCounts(deps);
    return result.counts;
  };
}

/** Same adapter, carrying provenance/todos through for a labelling UI. */
function createActivationSnapshotSource(deps = {}) {
  return function activationSnapshotSource() {
    return collectActivationCounts(deps);
  };
}

/**
 * Stamp the caller's FIRST Deep Task (write-once in SQL via COALESCE).
 * Called from the Deep Task completion path; never throws and never blocks
 * the task — calling it twice is harmless, the SQL keeps the earliest
 * timestamp.
 *
 * @returns {Promise<{ok:boolean, stampedAt:string|null, reason:string|null, todo:string|null}>}
 */
async function stampFirstDeepTask(deps = {}) {
  const client = deps.client;
  try {
    if (!client || typeof client.rpc !== "function") {
      return { ...rpcUnavailable("no_client"), stampedAt: null, todo: TODO_CREDS };
    }
    const payload = await client.rpc(STAMP_RPC, {});
    const row = unwrapRow(payload);
    // RPC returns a bare timestamptz; PostgREST may wrap it.
    const raw =
      typeof payload === "string"
        ? payload
        : typeof row === "string"
          ? row
          : pick(row, ["activation_stamp_first_deep_task", "stamped_at", "first_deep_task_at"]);

    if (!raw) {
      // No authenticated user, or no profile row yet. Not an error.
      return { ok: false, stampedAt: null, reason: "no_profile_or_anonymous", todo: null };
    }
    return { ok: true, stampedAt: String(raw), reason: null, todo: null };
  } catch (e) {
    return { ...rpcUnavailable(`rpc_failed:${rpcReason(e)}`), stampedAt: null, todo: null };
  }
}

module.exports = {
  RPC_NAME,
  STAMP_RPC,
  URL_ENV_KEYS,
  KEY_ENV_KEYS,
  resolveCreds,
  PROVENANCE,
  TODO_CREDS,
  TODO_NO_SOURCE,
  hasCreds,
  normaliseRow,
  collectFromRemote,
  collectLocalEvidence,
  collectActivationCounts,
  createActivationSource,
  createActivationSnapshotSource,
  stampFirstDeepTask,
};
