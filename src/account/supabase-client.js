const logger = require("../runtime/logger.js");
const crypto = require("crypto");
/**
 * YOY Supabase Client — Lightweight REST wrapper
 * No npm dependency needed — uses native fetch
 */

// ── QueryBuilder — chainable Supabase REST queries ──────────────────────────
class QueryBuilder {
  constructor(client, table) {
    this.client = client;
    this.table = table;
    this._method = "GET";
    this._selectFields = "*";
    this._filters = [];
    this._orderBy = null;
    this._limitVal = null;
    this._singleMode = false;
    this._body = null;
  }

  // SELECT
  select(fields = "*") {
    this._selectFields = fields;
    this._method = "GET";
    return this;
  }

  // INSERT (overrides method)
  insert(data) {
    this._method = "POST";
    this._body = data;
    return this;
  }

  // UPDATE (overrides method)
  update(data) {
    this._method = "PATCH";
    this._body = data;
    return this;
  }

  // DELETE (overrides method)
  delete() {
    this._method = "DELETE";
    return this;
  }

  // UPSERT
  upsert(data) {
    this._method = "POST";
    this._body = data;
    this._upsert = true;
    return this;
  }

  // Filters
  eq(col, val) {
    this._filters.push(`${col}=eq.${encodeURIComponent(val)}`);
    return this;
  }
  neq(col, val) {
    this._filters.push(`${col}=neq.${encodeURIComponent(val)}`);
    return this;
  }
  gt(col, val) {
    this._filters.push(`${col}=gt.${encodeURIComponent(val)}`);
    return this;
  }
  gte(col, val) {
    this._filters.push(`${col}=gte.${encodeURIComponent(val)}`);
    return this;
  }
  lt(col, val) {
    this._filters.push(`${col}=lt.${encodeURIComponent(val)}`);
    return this;
  }
  lte(col, val) {
    this._filters.push(`${col}=lte.${encodeURIComponent(val)}`);
    return this;
  }
  in(col, vals) {
    this._filters.push(`${col}=in.(${vals.map((v) => encodeURIComponent(v)).join(",")})`);
    return this;
  }
  is(col, val) {
    this._filters.push(`${col}=is.${val}`);
    return this;
  }
  like(col, val) {
    this._filters.push(`${col}=like.${encodeURIComponent(val)}`);
    return this;
  }
  ilike(col, val) {
    this._filters.push(`${col}=ilike.${encodeURIComponent(val)}`);
    return this;
  }

  // Ordering
  order(col, { ascending = true, nullsFirst } = {}) {
    this._orderBy = `${col}.${ascending ? "asc" : "desc"}`;
    if (nullsFirst !== undefined) this._orderBy += `.nulls${nullsFirst ? "first" : "last"}`;
    return this;
  }

  // Limit
  limit(n) {
    this._limitVal = n;
    return this;
  }

  // Single result (returns object instead of array)
  single() {
    this._singleMode = true;
    return this;
  }

  // Execute the query
  // biome-ignore lint/suspicious/noThenProperty: intentional thenable — await query support, matches official supabase-js API design
  async then(resolve, reject) {
    try {
      const result = await this._execute();
      resolve(result);
    } catch (e) {
      reject(e);
    }
  }

  // Standard awaitable
  async _execute() {
    let url = `${this.client.url}/rest/v1/${this.table}`;
    const headers = {
      apikey: this.client.anonKey,
      Authorization: `Bearer ${this.client.accessToken || this.client.anonKey}`,
    };

    if (this._method === "GET") {
      // Build query string
      const params = [`select=${encodeURIComponent(this._selectFields)}`];
      params.push(...this._filters);
      if (this._orderBy) params.push(`order=${this._orderBy}`);
      if (this._limitVal !== null) params.push(`limit=${this._limitVal}`);
      url += `?${params.join("&")}`;
      if (this._singleMode) headers.Accept = "application/vnd.pgrst.object+json";

      const res = await this.client._safeFetch(url, { headers });
      if (!res) return { data: null, error: new Error("Network unavailable") };
      if (!res.ok) {
        if (this._singleMode && res.status === 406) return { data: null, error: null };
        const err = await res.json().catch(() => ({}));
        return { data: null, error: new Error(err.message || `Query failed: ${res.status}`) };
      }
      const data = await res.json();
      return { data, error: null };
    }

    // POST / PATCH / DELETE
    headers["Content-Type"] = "application/json";
    headers.Prefer = "return=representation";
    if (this._upsert) headers.Prefer = "resolution=merge-duplicates,return=representation";
    if (this._singleMode) headers.Accept = "application/vnd.pgrst.object+json";

    // Filters apply to PATCH/DELETE (WHERE clause)
    if (this._filters.length > 0 && (this._method === "PATCH" || this._method === "DELETE")) {
      url += `?${this._filters.join("&")}`;
    }

    const res = await this.client._safeFetch(url, {
      method: this._method,
      headers,
      body: this._body ? JSON.stringify(this._body) : undefined,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { data: null, error: new Error(err.message || `${this._method} failed: ${res.status}`) };
    }
    const data = await res.json();
    return { data, error: null };
  }
}

class SupabaseClient {
  constructor(url, anonKey) {
    this.url = url;
    this.anonKey = anonKey;
    this.accessToken = null;
    this.refreshToken = null;
    this.user = null;
  }
  // Safe fetch — catches DNS/network errors and returns null instead of crashing
  async _safeFetch(url, opts = {}) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000); // 10s timeout
      const res = await globalThis.fetch(url, { ...opts, signal: controller.signal });
      clearTimeout(timeout);
      return res;
    } catch (e) {
      if (e.name === "AbortError") {
        console.error("[SupabaseClient] Request timeout:", url.substring(0, 60));
      } else {
        console.error("[SupabaseClient] Network error:", e.message, url.substring(0, 60));
      }
      this._networkDown = true;
      return null;
    }
  }

  // Single owner for the 7 byte-identical auth POST option objects (signUp /
  // signIn / refreshSession / exchangeCodeForSession / resetPassword /
  // sendMagicLink / verifyOtp). logout + rpc add Authorization headers and are
  // NOT twins of this shape — they stay inline on purpose.
  _postJson(path, body) {
    return this._safeFetch(`${this.url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: this.anonKey },
      body: JSON.stringify(body),
    });
  }

  // Auth: Sign up with email + password
  // A1 gdpr-consent-pending-verify (2026-11-23): `metadata` lets the caller persist fields that
  // must survive an email-confirmation-pending signup, where Supabase returns NO session and the
  // client is therefore not logged in. user_metadata is stored on the auth user at creation, so it
  // is readable after verification (see AccountManager.bootstrapProfileIfMissing).
  async signUp(email, password, displayName, metadata) {
    const res = await this._postJson("/auth/v1/signup", {
      email,
      password,
      data: { display_name: displayName, ...(metadata && typeof metadata === "object" ? metadata : {}) },
    });
    const data = await res.json();
    // Supabase returns errors as either {error: ...} OR {error_code, msg} with HTTP 4xx
    if (data.error || data.error_code || !res.ok) {
      const detail =
        (typeof data.error === "string" ? data.error : data.error?.message) ||
        data.msg ||
        `Signup failed (${res.status})`;
      const duplicate = data.error_code === "user_already_exists" || /already (registered|exists)/i.test(detail);
      throw new Error(duplicate ? "EMAIL_TAKEN" : detail);
    }
    // Supabase deliberately returns an obfuscated success-shaped response when
    // email enumeration protection is enabled and the address already exists.
    // Such a response has no identities, so do not report a second signup as
    // successful: no new auth user was created and the users count is unchanged.
    //
    // [2026-12-08 02:05 Brian, measured on the live project] The 2026-11-23 guard read
    // `data.user.identities`, but /auth/v1/signup answers with a FLAT user object: the fields
    // sit at the top level and there is no `data.user` wrapper. The guard therefore never
    // fired and every duplicate signup fell through as a success. Read the array at either
    // position: the flat shape (what this REST endpoint actually returns) and the wrapped
    // shape (what the unit mocks model).
    const _identities = data.user ? data.user.identities : data.identities;
    if (Array.isArray(_identities) && _identities.length === 0) {
      // Keep the human-readable message (pinned by account-signup-duplicate-email.test.js) and TAG
      // the error with the same sentinel the 4xx lane uses, so the caller can route on a code
      // (the renderer turns EMAIL_TAKEN into the sign-in road instead of a generic toast).
      const _dup = new Error("An account with this email already exists. Please sign in instead.");
      _dup.code = "EMAIL_TAKEN";
      throw _dup;
    }
    if (data.access_token) {
      this._applySession(data);
    }
    return data;
  }

  // Single owner for the 3-field session state (accessToken/refreshToken/user).
  // signup, signIn, refreshSession and the OAuth exchange each hand-assigned
  // these three fields, and signOut cleared them by hand; a path added later
  // silently drifted. Pass null to clear. Site 587 (verifyOtp) deliberately
  // stays out: it normalises missing fields to null, which is different semantics.
  _applySession(data) {
    if (!data) {
      this.accessToken = null;
      this.refreshToken = null;
      this.user = null;
      return null;
    }
    this.accessToken = data.access_token;
    this.refreshToken = data.refresh_token;
    this.user = data.user;
    return data;
  }

  // Auth: Sign in with email + password
  async signIn(email, password) {
    const res = await this._postJson("/auth/v1/token?grant_type=password", { email, password });
    const data = await res.json();
    // Supabase returns errors as either {error: ...} OR {error_code, msg} with HTTP 4xx
    if (data.error || data.error_code || !res.ok) {
      throw new Error(
        (typeof data.error === "string" ? data.error : data.error?.message) ||
          data.msg ||
          `Login failed (${res.status})`,
      );
    }
    return this._applySession(data);
  }

  // Auth: Sign out
  async signOut() {
    if (this.accessToken) await this._signOutBg();
    this._applySession(null);
  }

  // batch: signOut awaits this, but server-side revocation failures leave a
  // bounded 200-char trail in debug logs so they are greppable instead of
  // vanishing. Local session is cleared regardless of the logout outcome.
  _signOutBg() {
    return this._safeFetch(`${this.url}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: this.anonKey,
        Authorization: `Bearer ${this.accessToken}`,
      },
    }).catch((e) => {
      logger.debug(
        "[SupabaseClient] signOut: logout request failed: " + String(e && e.message ? e.message : e).slice(0, 200),
      );
    });
  }

  // Auth: Refresh token
  async refreshSession() {
    if (!this.refreshToken) throw new Error("No refresh token");
    const res = await this._postJson("/auth/v1/token?grant_type=refresh_token", { refresh_token: this.refreshToken });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || "Refresh failed");
    return this._applySession(data);
  }

  // Auth: Get current user
  async getUser() {
    if (!this.accessToken) return null;
    const res = await this._safeFetch(`${this.url}/auth/v1/user`, {
      headers: {
        apikey: this.anonKey,
        Authorization: `Bearer ${this.accessToken}`,
      },
    });
    if (!res.ok) return null;
    this.user = await res.json();
    return this.user;
  }

  // ── OAuth (social sign-in) — PKCE flow ─────────────────────────────────────
  // Desktop-friendly: spin a loopback server, open the browser, catch ?code=,
  // then exchange it here. No client secret ever ships with the app.
  createOAuthFlow(provider, redirectTo) {
    // Supabase's auth server registers the Microsoft provider under the slug
    // "azure" — provider=microsoft returns 400 "Provider microsoft could not
    // be found" (live-verified 2026-11-13). UI/IPC keep "microsoft"; only the
    // wire param maps. Google/Apple/Facebook slugs already match.
    const providerSlug = provider === "microsoft" ? "azure" : provider;
    // PKCE verifier: 43–128 chars, URL-safe
    const verifier = crypto.randomBytes(48).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const params = new URLSearchParams({
      provider: providerSlug,
      redirect_to: redirectTo,
      code_challenge: challenge,
      code_challenge_method: "s256",
      flow_type: "pkce",
    });
    return { url: `${this.url}/auth/v1/authorize?${params.toString()}`, verifier };
  }

  // Exchange the ?code= from the OAuth redirect for a real session
  async exchangeCodeForSession(code, verifier) {
    const res = await this._postJson("/auth/v1/token?grant_type=pkce", { auth_code: code, code_verifier: verifier });
    if (!res) throw new Error("Network unavailable — could not complete sign-in");
    const data = await res.json();
    if (!res.ok || data.error || data.error_code) {
      throw new Error(
        (typeof data.error === "string" ? data.error : data.error?.message) ||
          data.msg ||
          `Sign-in failed (${res.status})`,
      );
    }
    return this._applySession(data);
  }

  // Auth: Password reset
  async resetPassword(email) {
    const res = await this._postJson("/auth/v1/recover", { email });
    return res.ok;
  }

  // ── Passwordless auth: magic link / OTP — Bible §3 / §9.2 ─────────────────
  //
  // WHY THIS EXISTS
  //   The 14-day free trial is MACHINE-bound, never email-bound (Bible §3), so
  //   email is only ever *continuity* (receipts, referral credit, second
  //   device). That makes it optional, and anything optional must be
  //   frictionless: no password is ever created, stored or transmitted here.
  //
  // WHAT THIS MUST NEVER DO
  //   Nothing in this block grants, restores or extends entitlement. Days,
  //   quotas and tiers belong to EntitlementGate alone (Bible §2). These two
  //   methods move a session, nothing more.
  //
  // ERROR CONTRACT (deliberate deviation from signUp/signIn)
  //   These methods NEVER throw. The signup funnel calls them from app boot and
  //   offer-accept paths, where a rejection surfaces to the user as a dead click
  //   or a broken app (Bible §5 "never silent", §9.6 "a cloud outage must never
  //   disable the product"). Callers get a result object instead:
  //     { ok: true, ... } | { ok: false, error, message, retryable?, retryAfterMs? }
  //   `message` is always human-readable, so callers have copy to show.

  /** Canonical email form for comparison — trim + lowercase, nothing clever. */
  static normaliseEmail(value) {
    if (typeof value !== "string") return "";
    return value.trim().toLowerCase();
  }

  /**
   * Loose structural check only. The auth server stays the authority on
   * deliverability; this just refuses obvious junk before spending a
   * round-trip (and before the user waits 10s for a timeout).
   */
  static isValidEmail(value) {
    const email = SupabaseClient.normaliseEmail(value);
    if (!email || email.length > 254) return false;
    if (/\s/.test(email)) return false;
    const at = email.lastIndexOf("@");
    if (at < 1 || at === email.length - 1) return false;
    const local = email.slice(0, at);
    const domain = email.slice(at + 1);
    if (local.length === 0 || local.length > 64) return false;
    if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return false;
    return true;
  }

  /** Privacy: an address may appear in a log line only in this masked form. */
  static _maskEmail(value) {
    const email = SupabaseClient.normaliseEmail(value);
    const at = email.indexOf("@");
    if (at < 1) return "(invalid)";
    return `${email.slice(0, 1)}***${email.slice(at)}`;
  }

  /** Seconds the server asked us to wait → milliseconds, clamped and finite. */
  static _retryAfterMs(res) {
    try {
      const header = res?.headers?.get ? res.headers.get("retry-after") : null;
      const seconds = Number.parseInt(header, 10);
      if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 3600) * 1000;
    } catch {
      /* header missing or unreadable — fall through to the default */
    }
    return 60000;
  }

  /** Map a GoTrue error body to something a human can act on. */
  static _humanAuthError(data, status) {
    const raw =
      (data && typeof data.error_description === "string" && data.error_description) ||
      (data && typeof data.msg === "string" && data.msg) ||
      (data && typeof data.message === "string" && data.message) ||
      (data && typeof data.error === "string" && data.error) ||
      "";
    const text = raw.toLowerCase();
    if (text.includes("expired")) return "That link has expired — request a fresh one.";
    if (text.includes("invalid") || text.includes("not found")) {
      return "That link or code isn't valid any more — request a fresh one.";
    }
    if (text.includes("rate") || text.includes("too many")) {
      return "Too many attempts — give it a few minutes and try again.";
    }
    if (status === 429) return "Too many attempts — give it a few minutes and try again.";
    if (status >= 500) return "The sign-in service is having a moment. Try again shortly.";
    return "We couldn't send that just now. Try again in a moment.";
  }

  /**
   * Email a magic link (and, when the project allows it, a 6-digit code).
   *
   * @param {string} email
   * @param {object} [opts]
   * @param {boolean} [opts.createUser=true] Lazy registration (Bible §3): the
   *   first magic link silently creates the account. An offer, never a wall.
   * @param {string} [opts.displayName]
   * @param {string} [opts.source="desktop"]  Attribution for ops only.
   * @param {string} [opts.redirectTo]        Deep link back into the app.
   * @returns {Promise<{ok:boolean,email?:string,error?:string,message?:string,retryable?:boolean,retryAfterMs?:number}>}
   */
  async sendMagicLink(email, opts = {}) {
    const address = SupabaseClient.normaliseEmail(email);
    if (!SupabaseClient.isValidEmail(address)) {
      return {
        ok: false,
        error: "invalid_email",
        message: "That email address doesn't look right.",
      };
    }

    const metadata = {
      signup_source: String(opts.source || "desktop").slice(0, 40),
    };
    if (opts.displayName) metadata.display_name = String(opts.displayName).slice(0, 120);
    // NOTE: machineId is deliberately NOT sent. The trial is machine-bound; if
    // it travelled on the account, reinstalling would be a free re-trial.

    const body = {
      email: address,
      create_user: opts.createUser !== false,
      data: metadata,
    };
    if (opts.redirectTo) body.redirect_to = String(opts.redirectTo);

    const res = await this._postJson("/auth/v1/otp", body);

    if (!res) {
      return {
        ok: false,
        error: "network",
        message: "Couldn't reach the sign-in service. Check your connection.",
        retryable: true,
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        error: "rate_limited",
        retryable: true,
        retryAfterMs: SupabaseClient._retryAfterMs(res),
        message: SupabaseClient._humanAuthError(null, 429),
      };
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      console.error("[SupabaseClient] magic link failed:", res.status, SupabaseClient._maskEmail(address));
      return {
        ok: false,
        error: "send_failed",
        message: SupabaseClient._humanAuthError(data, res.status),
      };
    }

    return { ok: true, email: address };
  }

  /**
   * Exchange a magic-link token or a 6-digit code for a session, then adopt it
   * on this client (accessToken / refreshToken / user, same fields signIn sets).
   *
   * @param {string} email
   * @param {string} token   Link token or OTP code from the user's inbox.
   * @param {object} [opts]
   * @param {"magiclink"|"email"} [opts.type="magiclink"]  "email" for typed codes.
   * @returns {Promise<{ok:boolean,user?:object,accessToken?:string,error?:string,message?:string,retryable?:boolean,retryAfterMs?:number}>}
   */
  async verifyOtp(email, token, opts = {}) {
    const address = SupabaseClient.normaliseEmail(email);
    const code = typeof token === "string" ? token.trim() : "";

    if (!SupabaseClient.isValidEmail(address)) {
      return {
        ok: false,
        error: "invalid_email",
        message: "That email address doesn't look right.",
      };
    }
    // Guard the empty case explicitly: an empty token would otherwise be a
    // pointless round-trip that reads to the user as a silent failure.
    if (!code || code.length > 512) {
      return {
        ok: false,
        error: "invalid_token",
        message: "That link or code looks incomplete — request a fresh one.",
      };
    }

    const type = opts.type === "email" ? "email" : "magiclink";
    const res = await this._postJson("/auth/v1/verify", { type, email: address, token: code });

    if (!res) {
      return {
        ok: false,
        error: "network",
        message: "Couldn't reach the sign-in service. Check your connection.",
        retryable: true,
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        error: "rate_limited",
        retryable: true,
        retryAfterMs: SupabaseClient._retryAfterMs(res),
        message: SupabaseClient._humanAuthError(null, 429),
      };
    }

    const data = await res.json().catch(() => ({}));
    // A 200 with no token is still a failure — adopting an empty session would
    // leave the UI looking signed-in while every request ran as anon.
    if (!res.ok || !data?.access_token) {
      console.error("[SupabaseClient] verify failed:", res.status, SupabaseClient._maskEmail(address));
      return {
        ok: false,
        error: "verify_failed",
        message: SupabaseClient._humanAuthError(data, res.status),
      };
    }

    this.accessToken = data.access_token;
    this.refreshToken = data.refresh_token || null;
    this.user = data.user || null;

    return { ok: true, user: this.user, accessToken: this.accessToken };
  }

  // DB: Query table (SELECT)
  async from(table) {
    return new QueryBuilder(this, table);
  }

  // DB: Direct query helper
  async query(table, { select = "*", filter, limit, single } = {}) {
    let url = `${this.url}/rest/v1/${table}?select=${encodeURIComponent(select)}`;
    if (filter) url += `&${filter}`;
    if (limit) url += `&limit=${limit}`;
    const headers = {
      apikey: this.anonKey,
      Authorization: `Bearer ${this.accessToken || this.anonKey}`,
    };
    if (single) headers.Accept = "application/vnd.pgrst.object+json";
    const res = await this._safeFetch(url, { headers });
    if (!res) return null;
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `Query failed: ${res.status}`);
    }
    return res.json();
  }

  // One owner for the authenticated table-write shape. insert/update/upsert were
  // three hand-copied bodies differing only in HTTP method, query suffix, Prefer
  // header and error label — a header added to one silently missed the other two
  // (same drift class as the 2026-09-18 dead-model-after-heal incident).
  // qs is passed verbatim so URL construction is byte-identical to the old sites.
  async _write(table, data, { method = "POST", qs = "", prefer = "return=representation", label }) {
    const res = await this._safeFetch(`${this.url}/rest/v1/${table}${qs}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        apikey: this.anonKey,
        Authorization: `Bearer ${this.accessToken || this.anonKey}`,
        Prefer: prefer,
      },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || `${label} failed: ${res.status}`);
    }
    return res.json();
  }

  // DB: Insert
  async insert(table, data) {
    return this._write(table, data, { label: "Insert" });
  }

  // DB: Update
  async update(table, data, filter) {
    return this._write(table, data, { method: "PATCH", qs: `?${filter}`, label: "Update" });
  }

  // DB: Upsert (insert or update on conflict)
  async upsert(table, data) {
    return this._write(table, data, {
      prefer: "resolution=merge-duplicates,return=representation",
      label: "Upsert",
    });
  }

  // Call a Postgres RPC (SECURITY DEFINER fn) — e.g. claim_founding_member
  // Returns { data, error } like the other helpers; never throws.
  async rpc(fn, args = {}) {
    const res = await this._safeFetch(`${this.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: this.anonKey,
        Authorization: `Bearer ${this.accessToken || this.anonKey}`,
      },
      body: JSON.stringify(args),
    });
    if (!res) return { data: null, error: new Error("Network unavailable") };
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return { data: null, error: new Error(data?.message || `RPC ${fn} failed: ${res.status}`) };
    }
    return { data, error: null };
  }

  // ── Activation + Usage helpers ────────────────────────────────────────────

  // Get user's activation status (post-login gate check)
  async getActivationStatus(userId) {
    try {
      const data = await this.query("user_profiles", {
        select: "activation_status,suspension_reason,display_name",
        filter: `id=eq.${userId}`,
        single: true,
      });
      return {
        status: data?.activation_status || "pending",
        reason: data?.suspension_reason || null,
        displayName: data?.display_name || null,
      };
    } catch (e) {
      logger.debug("[Supabase] getActivationStatus error:", e.message);
      return { status: "pending", reason: null, displayName: null };
    }
  }

  // Update user_profiles by user id (convenience wrapper)
  async updateUserProfile(userId, updates) {
    return this.update("user_profiles", updates, `id=eq.${userId}`);
  }

  // ── Session save/restore ───────────────────────────────────────────────────

  // Save session to disk (for persistence across app restarts)
  toJSON() {
    return {
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      user: this.user,
    };
  }

  // Restore session from disk
  fromJSON(data) {
    if (data) {
      this.accessToken = data.accessToken || null;
      this.refreshToken = data.refreshToken || null;
      this.user = data.user || null;
    }
  }
}

module.exports = { SupabaseClient };
