/**
 * YOY Pricing Store — Supabase sync layer for the pricing / trial / referral
 * schema created by migrations/2026-10-20_008_pricing_trial_referral.sql.
 *
 * WHY THIS EXISTS
 * The local JSON ledgers (deep-task-counter, referral-manager) are the running
 * source of truth and stay that way — Launch Bible §7 and §9.6 are explicit that
 * the referral layer must stay INDEPENDENT of subscription, so a cloud outage
 * can never take billing or chat down with it.
 *
 * But four guarantees physically CANNOT hold on one disk:
 *   1. anti re-trial  — delete the app dir, get a fresh 14 days forever
 *                       (needs machine_trials.machine_id as PK)
 *   2. yearly cap 6   — the ledger travels with the machine, not the person
 *                       (needs referrals WHERE status='awarded')
 *   3. same-machine / same-IP fraud  — needs a global view
 *                       (referral_award() RPC + uq_referrals_referred_machine)
 *   4. Stripe webhook idempotency    — a retried event must not pay twice
 *                       (stripe_events.id PK)
 *
 * So this module mirrors local state UP into Postgres. It is a mirror, never a
 * dependency: every method is fail-open, never throws, and returns {ok:false}
 * instead of breaking a caller.
 *
 * CREDENTIALS — deliberately NOT hardcoded.
 * RLS is enabled on all four tables (migration §274-277), and referral_award is
 * SECURITY DEFINER, so anon-key writes are denied by design. This store needs a
 * service-role key. Until YOY_SUPABASE_SERVICE_KEY is set it runs in
 * "local-only" mode: fully functional app, cloud sync silently skipped, and
 * getStatus().todo tells whoever ships the credential exactly what to set.
 */

const logger = require("../runtime/logger.js");
const { SupabaseClient } = require("./supabase-client.js");

// Same project the account layer already talks to. Kept as a default rather
// than a hard requirement so local dev needs one env var, not two.
const DEFAULT_SUPABASE_URL = "https://yinasmcktrvvwlehbhzv.supabase.co";

const SERVICE_KEY_ENV = "YOY_SUPABASE_SERVICE_KEY";
const URL_ENV = "YOY_SUPABASE_URL";

/**
 * Must match the DB CHECK constraint referral_codes_code_shape
 * (^[A-HJKMNP-Z2-9]{6}$) and CODE_ALPHABET in referral-manager.js: I, L and O
 * are excluded because they are misread as 1, 1 and 0.
 */
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;

/**
 * Single owner for the referral-code shape contract: trim + uppercase +
 * CODE_RE validation, previously re-inlined in six methods. Returns the
 * normalized code, or "" when absent/shape-invalid — callers branch on
 * falsy exactly where they used to call CODE_RE.test.
 */
function _normCode(value) {
  const code = String(value || "")
    .trim()
    .toUpperCase();
  return CODE_RE.test(code) ? code : "";
}

// The only block reasons that may reach `referrals.block_reason`. Anything
// unrecognised collapses to a generic token rather than leaking a raw string.
const BLOCK_REASONS = new Set(["yearly_cap", "same_ip_review", "denied_by_review"]);

/**
 * First value that was actually SUPPLIED.
 *
 * W151 — `undefined`/`null` mean "absent, fall through to the next source", but
 * "" is a real, deliberate value and must be honoured. Conflating the two is
 * what let an explicit local-only request silently reach for prod credentials.
 */
function pickDefined(...values) {
  for (const v of values) {
    if (v !== undefined && v !== null) return v;
  }
  return "";
}

function _blockReason(reason) {
  const r = String(reason || "")
    .trim()
    .toLowerCase();
  return BLOCK_REASONS.has(r) ? r : "manual_review";
}

function _iso(value) {
  if (value === undefined || value === null) return new Date().toISOString();
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function _days(value) {
  // Postgres `integer` column: reject NaN / Infinity / floats rather than
  // letting the REST layer 400 on a bad cast.
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.trunc(Math.min(Math.max(n, 0), 3650));
}

class PricingStore {
  /**
   * @param {object} [opts]
   * @param {string} [opts.url]          Supabase project URL
   * @param {string} [opts.serviceKey]   service-role key (never the anon key)
   * @param {object} [opts.client]       injected client (tests / reuse)
   * @param {() => number} [opts.clock]
   * @param {string} [opts.machineId]    default machine id for trial writes
   */
  constructor(opts = {}) {
    const env = process.env || {};
    // W151 — an EXPLICIT argument always wins over the ambient environment.
    // The old `opts.url || env[URL_ENV] || DEFAULT` treated "" as "absent", so
    // `new PricingStore({ url: "", serviceKey: "" })` quietly picked up whatever
    // YOY_SUPABASE_* the running machine had and built a REAL client instead of
    // staying local-only. Two consequences, both pinned by tests:
    //   1. "local-only" was unreachable for any caller that asked for it on
    //      purpose (offline path, air-gapped box, test that must not touch prod).
    //   2. the local-only contract depended on whose machine ran it — green on a
    //      clean CI box, red on a developer with a .env. A contract that changes
    //      with the environment is not a contract.
    // Absent (undefined/null) still falls through to env → default, which is
    // exactly what the single production caller (entitlement-gate) relies on.
    this.url = String(pickDefined(opts.url, env[URL_ENV], DEFAULT_SUPABASE_URL)).replace(/\/+$/, "");
    this.serviceKey = String(pickDefined(opts.serviceKey, env[SERVICE_KEY_ENV], ""));
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this.machineId = opts.machineId || null;
    this._client = opts.client || null;
    this._clientBroken = false;
  }

  // ------------------------------------------------------------- capability

  /** True only when we hold a service key AND have not had the client fail. */
  isEnabled() {
    return Boolean(this.serviceKey) && this.url.length > 0 && !this._clientBroken;
  }

  /**
   * Human/ops-facing state. `todo` is the actionable list — a missing credential
   * is a TODO, never an error (same convention as referral-notifier).
   */
  getStatus() {
    const enabled = this.isEnabled();
    const todo = [];
    if (!this.serviceKey) {
      todo.push(
        `TODO(creds): set ${SERVICE_KEY_ENV} (Supabase service-role key) — RLS denies anon writes to machine_trials / referral_codes / referrals / stripe_events`,
      );
    }
    if (!enabled) {
      todo.push("Cloud mirroring is OFF — the app runs local-only and remains fully functional");
    }
    return {
      enabled,
      mode: enabled ? "cloud" : "local-only",
      url: this.url,
      hasServiceKey: Boolean(this.serviceKey),
      todo,
    };
  }

  /** Lazily build the REST client. Lazy so a missing key costs nothing. */
  _sb() {
    if (this._client) return this._client;
    if (!this.serviceKey) return null;
    try {
      this._client = new SupabaseClient(this.url, this.serviceKey);
      return this._client;
    } catch (e) {
      this._clientBroken = true;
      logger.warn?.(`[PricingStore] client init failed, staying local-only: ${e.message}`);
      return null;
    }
  }

  /**
   * Public accessor for the underlying Supabase client.
   *
   * W142 — sibling measurement modules (the §10 activation stamp) must reuse
   * THIS store's client instead of constructing a second one from the same
   * env vars: two clients mean two credential resolutions that can disagree.
   * Returns null when the store is in local-only mode.
   */
  getClient() {
    return this._sb();
  }

  /**
   * Run a cloud write with full fail-open semantics. A cloud miss must never
   * propagate into entitlements, the award path, or billing.
   * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string, data?:any}>}
   */
  async _write(label, fn) {
    if (!this.isEnabled()) return { ok: false, skipped: true, reason: "local_only" };
    const sb = this._sb();
    if (!sb) return { ok: false, skipped: true, reason: "no_client" };
    try {
      const data = await fn(sb);
      return { ok: true, data };
    } catch (e) {
      logger.warn?.(`[PricingStore] ${label} failed (local state unaffected): ${e.message}`);
      return { ok: false, reason: e.message };
    }
  }

  /** Read helper with the same fail-open contract — returns null on any miss. */
  async _read(label, fn) {
    if (!this.isEnabled()) return null;
    const sb = this._sb();
    if (!sb) return null;
    try {
      return await fn(sb);
    } catch (e) {
      logger.warn?.(`[PricingStore] ${label} failed: ${e.message}`);
      return null;
    }
  }

  // -------------------------------------------------------- machine_trials

  /**
   * Register/refresh the machine row. machine_id is the PK, so a reinstall on
   * the same machine lands on the SAME row — which is exactly what makes the
   * 14-day clock survive "delete app data and start over".
   *
   * @param {{machineId?:string, platform?:string, appVersion?:string, userId?:string}} [input]
   */
  async ensureMachineTrial(input = {}) {
    const machineId = input.machineId || this.machineId;
    if (!machineId) return { ok: false, skipped: true, reason: "no_machine_id" };
    const now = _iso(this._clock());
    const row = {
      machine_id: String(machineId),
      last_seen_at: now,
      platform: input.platform || process.platform,
      app_version: input.appVersion || null,
    };
    if (input.userId) row.first_user_id = input.userId;
    // Only stamp first_seen_at on the INSERT path; merge-duplicates upsert keeps
    // the existing value because we send it as the PK row's default. Sending it
    // explicitly would rewrite the trial start on every app launch.
    return this._write("ensureMachineTrial", (sb) => sb.upsert("machine_trials", row));
  }

  /** @returns {Promise<object|null>} the machine row, or null when offline. */
  async readMachineTrial(machineId) {
    const id = machineId || this.machineId;
    if (!id) return null;
    const rows = await this._read("readMachineTrial", (sb) =>
      sb.query("machine_trials", { filter: `machine_id=eq.${encodeURIComponent(id)}`, limit: 1 }),
    );
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }

  /**
   * Server-truth bonus days (referral/promo). Increment, not set: two devices
   * granting days concurrently must both land.
   *
   * NOTE: this is a read-modify-write because the REST client has no atomic
   * increment. The local onBonus hook already applied the days, so a lost race
   * costs reporting accuracy, never user entitlement. Atomic version is the
   * `add_machine_bonus_days()` RPC — see TODO below.
   */
  async addBonusDays(machineId, days) {
    const id = machineId || this.machineId;
    const amount = _days(days);
    if (!id || amount <= 0) return { ok: false, skipped: true, reason: "nothing_to_add" };
    return this._write("addBonusDays", async (sb) => {
      const current = await sb.query("machine_trials", {
        filter: `machine_id=eq.${encodeURIComponent(id)}`,
        limit: 1,
      });
      const row = Array.isArray(current) && current.length ? current[0] : null;
      if (!row) {
        // No row yet → create one carrying just the bonus.
        return sb.upsert("machine_trials", {
          machine_id: String(id),
          bonus_days: amount,
          last_seen_at: _iso(this._clock()),
        });
      }
      const next = _days(row.bonus_days) + amount;
      return sb.update("machine_trials", { bonus_days: next }, `machine_id=eq.${encodeURIComponent(id)}`);
    });
  }

  // ------------------------------------------------------- referral_codes

  /** @param {{code:string, machineId?:string, userId?:string}} input */
  async claimReferralCode(input = {}) {
    const code = _normCode(input.code);
    if (!code) return { ok: false, skipped: true, reason: "bad_code_shape" };
    const row = { code };
    if (input.userId) row.user_id = input.userId;
    if (input.machineId || this.machineId) row.machine_id = String(input.machineId || this.machineId);
    return this._write("claimReferralCode", (sb) => sb.upsert("referral_codes", row));
  }

  /** Look up an owner's live code by user id or machine id. */
  async getReferralCode({ userId, machineId } = {}) {
    const filter = userId
      ? `user_id=eq.${encodeURIComponent(userId)}&revoked_at=is.null`
      : machineId || this.machineId
        ? `machine_id=eq.${encodeURIComponent(machineId || this.machineId)}&revoked_at=is.null`
        : null;
    if (!filter) return null;
    const rows = await this._read("getReferralCode", (sb) => sb.query("referral_codes", { filter, limit: 1 }));
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }

  // ------------------------------------------------------------ referrals

  /**
   * Mirror one award into the server ledger.
   *
   * THE CONTRACT IS THE ONE referral-manager ALREADY CALLS:
   *   sync.pushAward({ friendCode, awardedAt, days })
   * Those three fields are not enough to satisfy referrals.referral_code /
   * referred_machine_id (both NOT NULL, the latter UNIQUE), so callers may pass
   * the richer `{ referrerCode, referredMachineId }`. Without them we skip
   * rather than write a half-row that the unique index would poison.
   */
  async pushAward(payload = {}) {
    const referrerCode = _normCode(payload.referrerCode || payload.friendCode);
    const referredMachineId = payload.referredMachineId || payload.friendMachineId || null;

    if (!referrerCode) return { ok: false, skipped: true, reason: "bad_referrer_code" };
    if (!referredMachineId) {
      // Honest skip: local award stands, cloud ledger awaits the friend machine.
      logger.debug?.("[PricingStore] pushAward skipped — no referred_machine_id");
      return { ok: false, skipped: true, reason: "no_referred_machine_id" };
    }

    const days = _days(payload.days);
    const row = {
      referrer_code: referrerCode,
      referred_machine_id: String(referredMachineId),
      status: "awarded",
      awarded_at: _iso(payload.awardedAt),
      referrer_days: days,
      referee_days: days,
      updated_at: _iso(this._clock()),
    };
    if (payload.referrerUserId) row.referrer_user_id = payload.referrerUserId;
    if (payload.referredUserId) row.referred_user_id = payload.referredUserId;
    if (payload.ipHash) row.ip_hash = payload.ipHash;
    if (payload.firstDeepTaskAt) row.first_deep_task_at = _iso(payload.firstDeepTaskAt);

    // upsert → uq_referrals_referred_machine makes a replayed push idempotent.
    return this._write("pushAward", (sb) => sb.upsert("referrals", row));
  }

  /**
   * Mirror a HELD-FOR-REVIEW award into the cloud ledger.
   * (Bible §6 ">2 per IP per day → manual review"; §9.1 "never silent".)
   *
   * W132 — recordFriendCompletion() has always parked a held attribution in the
   * local `state.blocked` array, and the renderer has always promised the user
   * "審核中, 獎賞唔會消失". That promise was machine-local: no row ever reached
   * `referrals`, so `status='blocked'` and `block_reason` were dead columns and
   * no human could ever work the queue remotely. Reinstall the app and the
   * pending award evaporated — the exact silence the Bible forbids.
   *
   * PRIVACY: the raw IP never leaves the machine. `ip_hash` is deliberately NOT
   * written here even though the local guard still needs the raw value to count
   * same-IP awards. A held row is identified by machine + reason only.
   *
   * @param {{referrerCode?:string, referredMachineId?:string, reason?:string, at?:number|string}} [payload]
   * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string}>}
   */
  async pushReviewHold(payload = {}) {
    const referrerCode = _normCode(payload.referrerCode);
    const referredMachineId = payload.referredMachineId || null;

    if (!referrerCode) return { ok: false, skipped: true, reason: "bad_referrer_code" };
    if (!referredMachineId) {
      // Honest skip: the hold is real locally, we just cannot key it cloud-side.
      logger.debug?.("[PricingStore] pushReviewHold skipped — no referred_machine_id");
      return { ok: false, skipped: true, reason: "no_referred_machine_id" };
    }

    const row = {
      referrer_code: referrerCode,
      referred_machine_id: String(referredMachineId),
      status: "blocked",
      block_reason: _blockReason(payload.reason),
      attributed_at: _iso(payload.at),
      updated_at: _iso(this._clock()),
    };

    return this._write("pushReviewHold", (sb) => sb.upsert("referrals", row));
  }

  /**
   * Record the human verdict for a held award (W132).
   *
   * approve → status 'awarded' plus the days actually paid, so the cloud ledger
   *           matches the local one exactly (the reviewed award pays through
   *           _grantAward, so this never invents a number).
   * deny    → stays 'blocked' with block_reason 'denied_by_review'. The schema's
   *           status CHECK only permits pending/awarded/blocked/expired, so a
   *           denial is expressed as a reason — never as an invented status the
   *           column would reject.
   *
   * @param {{referrerCode?:string, referredMachineId?:string, decision?:string, days?:number, at?:number|string}} [payload]
   * @returns {Promise<{ok:boolean, skipped?:boolean, reason?:string}>}
   */
  async pushReviewResolution(payload = {}) {
    const referrerCode = _normCode(payload.referrerCode);
    const referredMachineId = payload.referredMachineId || null;
    const decision = String(payload.decision || "").toLowerCase();

    if (!referrerCode) return { ok: false, skipped: true, reason: "bad_referrer_code" };
    if (!referredMachineId) {
      return { ok: false, skipped: true, reason: "no_referred_machine_id" };
    }
    if (decision !== "approve" && decision !== "deny") {
      return { ok: false, skipped: true, reason: "bad_decision" };
    }

    const approved = decision === "approve";
    const row = {
      referrer_code: referrerCode,
      referred_machine_id: String(referredMachineId),
      status: approved ? "awarded" : "blocked",
      block_reason: approved ? null : "denied_by_review",
      updated_at: _iso(this._clock()),
    };
    if (approved) {
      const days = _days(payload.days);
      row.awarded_at = _iso(payload.at);
      row.referrer_days = days;
      row.referee_days = days;
    }

    return this._write("pushReviewResolution", (sb) => sb.upsert("referrals", row));
  }

  /** Pull the server ledger for one referrer (cross-device restore). */
  async pullAwards({ referrerCode, machineId } = {}) {
    const code = _normCode(referrerCode);
    let filter = null;
    if (code) filter = `referrer_code=eq.${encodeURIComponent(code)}`;
    else if (machineId || this.machineId) {
      filter = `referred_machine_id=eq.${encodeURIComponent(machineId || this.machineId)}`;
    }
    if (!filter) return [];
    const rows = await this._read("pullAwards", (sb) => sb.query("referrals", { filter, select: "*", limit: 500 }));
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * SERVER-TRUTH yearly cap (Bible §6: cap 6/year). Returns null when the cloud
   * is unreachable so the caller falls back to the local count instead of
   * wrongly reading "0 awards used" and paying a 7th time.
   */
  async countAwardsThisYear(referrerCode, now = this._clock()) {
    const code = _normCode(referrerCode);
    if (!code) return null;
    const yearStart = new Date(now);
    yearStart.setUTCMonth(0, 1);
    yearStart.setUTCHours(0, 0, 0, 0);
    const rows = await this._read("countAwardsThisYear", (sb) =>
      sb.query("referrals", {
        select: "id",
        filter: `referrer_code=eq.${encodeURIComponent(code)}&status=eq.awarded&awarded_at=gte.${yearStart.toISOString()}`,
        limit: 1000,
      }),
    );
    if (!Array.isArray(rows)) return null;
    return rows.length;
  }

  // --------------------------------------------------------- stripe_events

  /** Has this Stripe event already been processed? (webhook idempotency) */
  async hasStripeEvent(eventId) {
    if (!eventId) return false;
    const rows = await this._read("hasStripeEvent", (sb) =>
      sb.query("stripe_events", { select: "id", filter: `id=eq.${encodeURIComponent(eventId)}`, limit: 1 }),
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * Record a Stripe event exactly once. Stripe retries delivery; granting the
   * same month twice would be a silent refund bug.
   */
  async recordStripeEvent(input = {}) {
    const id = input.id;
    if (!id) return { ok: false, skipped: true, reason: "no_event_id" };
    if (await this.hasStripeEvent(id)) return { ok: true, duplicate: true };

    const row = {
      id,
      type: input.type || "unknown",
      api_version: input.apiVersion || null,
      received_at: _iso(this._clock()),
      processed_at: _iso(this._clock()),
      outcome: input.outcome || "ok",
      error: input.error || null,
      payload: input.payload || null,
    };
    const res = await this._write("recordStripeEvent", (sb) => sb.insert("stripe_events", row));
    // A PK conflict from a concurrent retry is success, not failure.
    if (!res.ok && /duplicate|conflict|409/i.test(String(res.reason || ""))) {
      return { ok: true, duplicate: true };
    }
    return res;
  }

  // -------------------------------------------------------------- adapters

  /**
   * Drop-in for ReferralManager's documented hook:
   *   new ReferralManager({ sync: store.toSyncAdapter() })
   * Bound methods so the caller can destructure without losing `this`.
   */
  toSyncAdapter() {
    return {
      pushAward: (payload) => this.pushAward(payload),
      pullAwards: (query) => this.pullAwards(query),
      pushReviewHold: (payload) => this.pushReviewHold(payload),
      pushReviewResolution: (payload) => this.pushReviewResolution(payload),
    };
  }
}

// P2-2 batch 5 (2026-10-27): URL_ENV / DEFAULT_SUPABASE_URL de-exported. Both constants stay
// (this file uses them for the local-only default + env override), but no consumer destructures
// them — w151 pins the literal env name itself and only imports { PricingStore }. Verified via
// \b grep across src/ scripts/ tools/ resources/ + repo-wide sweep before removal.
module.exports = { PricingStore, CODE_RE, SERVICE_KEY_ENV };
