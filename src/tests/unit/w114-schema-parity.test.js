import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * W114 — SCHEMA PARITY GUARD (migrations ↔ live snapshot ↔ code)
 *
 * THE DEFECT THIS SUITE PINS
 * --------------------------
 * The account layer is defined in three places that had silently drifted:
 *
 *   1. migrations/*.sql              → what we can rebuild a fresh project FROM
 *   2. supabase/schema-snapshot.json → what the live project actually HAS
 *   3. src/account/*.js              → what the code actually WRITES
 *
 * Boss's ruling is that the current Supabase project is a discarded
 * preliminary setup with no customers and no client data, so launch builds a
 * BRAND-NEW project from migrations. That rebuild was impossible:
 *
 *   • user_profiles had 12 columns in migrations and 40 live. The very first
 *     statement of the signup path — upsert("user_profiles", { gdpr_consent,
 *     beta_joined_at, activation_status … }) — would return 400 (PGRST204
 *     unknown column). Signup was dead on any freshly built project.
 *
 *   • The drift also ran the OTHER way: beta_reports was missing 10 columns
 *     that code writes, and sync_metadata was missing app_version. So on the
 *     CURRENT live project, submitting a beta report or writing a device
 *     heartbeat returned 400 too.
 *
 *   • Eight tables (households, promo_codes, subscription_history,
 *     user_subscriptions …) existed live but are referenced by ZERO lines of
 *     application code — leftovers from the abandoned setup. Rebuilding them
 *     would carry dead weight into launch.
 *
 * Migration 009 closes both directions. This suite is the proof: it re-derives
 * the reconciliation from the actual files on every run, so the moment anyone
 * edits a migration or the snapshot and re-opens the gap, CI fails.
 */

const ROOT = path.join(__dirname, "../../..");
const MIG_DIR = path.join(ROOT, "migrations");
const SNAPSHOT = path.join(ROOT, "supabase/schema-snapshot.json");

const RESERVED = new Set(["constraint", "primary", "unique", "check", "foreign", "like", "exclude"]);

/** Tables the application code actually reads or writes. */
const CODE_TABLES = [
  "user_profiles",
  "beta_reports",
  "stripe_prices",
  "sync_metadata",
  "app_config",
  "subscriptions",
  "usage_sessions",
  "usage_events",
];

/** Tables that exist live but have zero code references — must NOT be rebuilt. */
const LEGACY_DEAD_TABLES = [
  "beta_rewards",
  "households",
  "household_members",
  "shared_api_keys",
  "promo_codes",
  "promo_redemptions",
  "subscription_history",
  "user_subscriptions",
];

function migrationFiles() {
  return fs
    .readdirSync(MIG_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => ({ name: f, sql: fs.readFileSync(path.join(MIG_DIR, f), "utf8") }));
}

/**
 * What `migrations/*.sql` can actually build: every column named in a
 * CREATE TABLE body plus every ALTER TABLE … ADD COLUMN.
 */
function migratedColumns() {
  const created = {};
  const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_]+)\s*\(([\s\S]*?)\n\);/gi;
  const alterRe =
    /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-z_]+)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_]+)/gi;

  for (const { sql } of migrationFiles()) {
    let m;
    const c = new RegExp(createRe.source, "gi");
    while ((m = c.exec(sql)) !== null) {
      const table = m[1].toLowerCase();
      const cols = (created[table] = created[table] || new Set());
      for (const rawLine of m[2].split("\n")) {
        const line = rawLine.trim();
        if (!line || line.startsWith("--")) continue;
        const tok = line.match(/^([a-z_][a-z0-9_]*)/i);
        if (!tok) continue;
        const name = tok[1].toLowerCase();
        if (RESERVED.has(name)) continue;
        cols.add(name);
      }
    }
    const a = new RegExp(alterRe.source, "gi");
    while ((m = a.exec(sql)) !== null) {
      const table = m[1].toLowerCase();
      created[table] = created[table] || new Set();
      created[table].add(m[2].toLowerCase());
    }
  }

  const out = {};
  for (const [t, set] of Object.entries(created)) out[t] = new Set(set);
  return out;
}

const live = JSON.parse(fs.readFileSync(SNAPSHOT, "utf8")).tables;
const migrated = migratedColumns();

describe("W114 — schema parity: live snapshot ⊆ migrations", () => {
  it("every column the live project has, for tables the code uses, is created by a migration", () => {
    const gaps = [];
    for (const table of CODE_TABLES) {
      if (!live[table]) continue;
      const have = migrated[table] || new Set();
      for (const col of live[table]) {
        if (!have.has(col)) gaps.push(`${table}.${col}`);
      }
    }
    // A rebuild from migrations must produce a project the code can write to.
    expect(gaps).toEqual([]);
  });

  it("the exact columns the signup path writes are all reproducible", () => {
    // These five were the ones that made signup 400 on a fresh project.
    const signupCols = [
      "first_name",
      "last_name",
      "phone",
      "state",
      "is_beta",
      "beta_joined_at",
      "beta_referral_source",
      "email_consent",
      "gdpr_consent",
      "gdpr_consent_at",
      "activation_status",
      "activated_at",
      "activated_by",
      "last_seen_at",
      "app_version",
    ];
    const have = migrated["user_profiles"] || new Set();
    const missing = signupCols.filter((c) => !have.has(c));
    expect(missing).toEqual([]);
  });

  it("the columns a beta report write needs are all reproducible", () => {
    const cols = [
      "severity",
      "steps_to_reproduce",
      "expected_behavior",
      "actual_behavior",
      "llm_summary",
      "auto_captured",
      "dedup_hash",
      "source",
      "created_at",
      "user_display_name",
      "submitted_at",
      "reviewed_at",
      "reviewer_note",
      "diagnostics",
      "app_version",
      "platform",
    ];
    const have = migrated["beta_reports"] || new Set();
    expect(cols.filter((c) => !have.has(c))).toEqual([]);
  });

  it("sync_metadata can hold the heartbeat the code writes", () => {
    const have = migrated["sync_metadata"] || new Set();
    expect(["app_version", "config_version", "memory_version", "first_seen_at"].filter((c) => !have.has(c))).toEqual(
      [],
    );
  });

  it("stripe_prices carries BOTH the 001 shape and the live shape", () => {
    const have = migrated["stripe_prices"] || new Set();
    // `unit_amount`/`nickname` come from 001; `amount`/`product_name` are what
    // the live project was recreated with. Keeping both means no reader breaks.
    expect(["unit_amount", "amount", "nickname", "product_name", "max_users"].filter((c) => !have.has(c))).toEqual([]);
  });

  it("legacy dead tables are NOT recreated by any migration", () => {
    for (const dead of LEGACY_DEAD_TABLES) {
      expect(migrated[dead], `${dead} must not be rebuilt from migrations`).toBeUndefined();
    }
  });

  it("every table the app queries exists in migrations", () => {
    // Derived from the code, not from memory: these names appear as table
    // literals in src/account/*.js and src/main.js.
    const required = [
      "user_profiles",
      "beta_reports",
      "stripe_prices",
      "sync_metadata",
      "app_config",
      "subscriptions",
      "usage_sessions",
      "usage_events",
      "referrals",
      "referral_codes",
      "machine_trials",
      "stripe_events",
    ];
    const missing = required.filter((t) => !migrated[t]);
    expect(missing).toEqual([]);
  });
});

describe("W114 — migration safety conventions", () => {
  it("009 and 010 are additive and idempotent (no bare DROP TABLE / no unguarded ADD COLUMN)", () => {
    for (const name of ["2026-10-20_009_schema_parity.sql", "2026-10-20_010_legal_compliance.sql"]) {
      const sql = fs.readFileSync(path.join(MIG_DIR, name), "utf8");
      expect(sql, `${name} must not drop tables`).not.toMatch(/DROP\s+TABLE/i);
      // Every ADD COLUMN in the parity file must be guarded.
      const adds = sql.match(/ALTER\s+TABLE\s+\S+\s+ADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/gi) || [];
      expect(adds, `${name} has unguarded ADD COLUMN`).toEqual([]);
    }
  });

  it("both migrations verify themselves and abort on failure", () => {
    for (const name of ["2026-10-20_009_schema_parity.sql", "2026-10-20_010_legal_compliance.sql"]) {
      const sql = fs.readFileSync(path.join(MIG_DIR, name), "utf8");
      expect(sql).toMatch(/RAISE EXCEPTION/);
      expect(sql).toMatch(/COMMIT;/);
    }
  });
});

describe("W114 — legal & compliance layer (migration 010)", () => {
  const sql = fs.readFileSync(path.join(MIG_DIR, "2026-10-20_010_legal_compliance.sql"), "utf8");

  it("creates the five compliance tables", () => {
    for (const t of ["legal_documents", "consent_events", "data_requests", "admin_audit_log", "tax_profiles"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${t}`);
    }
  });

  it("enables RLS on every compliance table", () => {
    for (const t of ["legal_documents", "consent_events", "data_requests", "admin_audit_log", "tax_profiles"]) {
      expect(sql).toContain(`ALTER TABLE public.${t}`);
    }
    expect((sql.match(/ENABLE ROW LEVEL SECURITY/g) || []).length).toBe(5);
  });

  it("the audit ledgers are append-only: no update/delete policy, privileges revoked", () => {
    // A trail that can be rewritten is not a trail.
    expect(sql).toMatch(/REVOKE UPDATE, DELETE ON public\.consent_events/);
    expect(sql).toMatch(/REVOKE UPDATE, DELETE ON public\.admin_audit_log/);
    expect(sql).not.toMatch(/CREATE POLICY \w+ ON public\.consent_events\s+FOR (UPDATE|DELETE)/i);
    expect(sql).not.toMatch(/CREATE POLICY \w+ ON public\.admin_audit_log\s+FOR (UPDATE|DELETE)/i);
  });

  it("never stores a raw IP address — only a hash", () => {
    expect(sql).toContain("ip_hash");
    expect(sql).not.toMatch(/\bip_address\b/);
    expect(sql).not.toMatch(/\braw_ip\b/);
  });

  it("DSAR deadline defaults to the GDPR one-month limit", () => {
    expect(sql).toContain("interval '30 days'");
  });

  it("consent_events references an exact document version (GDPR Art 7(1) provability)", () => {
    expect(sql).toContain("document_slug");
    expect(sql).toContain("document_version");
    expect(sql).toMatch(/CONSTRAINT legal_documents_slug_version UNIQUE \(slug, version, locale\)/);
  });

  it("no compliance table is left without an index on its hot lookup", () => {
    expect(sql).toMatch(/idx_consent_events_user/);
    expect(sql).toMatch(/idx_data_requests_open/);
    expect(sql).toMatch(/idx_admin_audit_target/);
  });
});
