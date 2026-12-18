import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const MIGRATION = path.join(__dirname, "../../../migrations/2026-10-20_008_pricing_trial_referral.sql");

/**
 * The SQL cannot be executed in this test environment, so this pins the
 * STRUCTURE instead. That still catches the failure modes that actually hurt:
 * a table silently dropped, a unique index removed (which would re-enable
 * referral farming), RLS forgotten (which would expose other users' referrals),
 * or the award function accidentally made executable by clients.
 */
describe("migration 008 — pricing, trial clock and referral schema", () => {
  const sql = fs.readFileSync(MIGRATION, "utf8");

  it("is idempotent so it can be replayed safely", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION/i);
    expect(sql).toMatch(/DROP POLICY IF EXISTS/i);
    expect(sql).not.toMatch(/CREATE TABLE (?!IF NOT EXISTS)/i);
  });

  it("defines the four tables the pricing model needs", () => {
    for (const t of ["machine_trials", "referral_codes", "referrals", "stripe_events"]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${t}`);
    }
  });

  it("binds the trial clock to a machine, not an email", () => {
    const block = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS public.machine_trials"));
    expect(block).toContain("machine_id        text PRIMARY KEY");
    expect(block).toContain("trial_started_at");
    expect(block).toContain("bonus_days");
    // Email must never be the trial anchor.
    // DDL only — trailing COMMENT statements may mention the word "email".
    const tableDef = block.slice(0, block.indexOf(");") + 2).replace(/--.*$/gm, "");
    expect(tableDef).not.toMatch(/\bemail\b/);
  });

  it("makes a friend machine awardable exactly once", () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uq_referrals_referred_machine\s+ON public\.referrals \(referred_machine_id\)/,
    );
  });

  it("restricts referral status to the four legal states", () => {
    expect(sql).toMatch(/CHECK \(status IN \('pending', 'awarded', 'blocked', 'expired'\)\)/);
  });

  it("keeps the SQL code shape identical to the JS alphabet", () => {
    // src/account/referral-manager.js CODE_ALPHABET excludes I, L and O.
    expect(sql).toContain("^[A-HJKMNP-Z2-9]{6}$");
    const { generateCode } = require("../../account/referral-manager.js");
    const sqlShape = /^[A-HJKMNP-Z2-9]{6}$/;
    for (let i = 0; i < 500; i += 1) {
      expect(sqlShape.test(generateCode())).toBe(true);
    }
  });

  it("enables RLS on every table that holds another user's data", () => {
    for (const t of ["machine_trials", "referral_codes", "referrals", "stripe_events"]) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${t}\\s+ENABLE ROW LEVEL SECURITY`));
    }
  });

  it("lets users read only their own rows", () => {
    expect(sql).toMatch(/FOR SELECT TO authenticated\s+USING \(first_user_id = auth\.uid\(\)\)/);
    expect(sql).toContain("user_id = auth.uid()");
    expect(sql).toContain("referrer_user_id = auth.uid() OR referred_user_id = auth.uid()");
  });

  it("grants no client write policy anywhere", () => {
    // Only FOR SELECT policies may exist. Any FOR INSERT/UPDATE/DELETE would let
    // a modified client mint referrals or extend its own trial.
    const policies = sql.match(/CREATE POLICY[^;]+;/g) || [];
    expect(policies.length).toBeGreaterThan(0);
    for (const p of policies) {
      expect(p).toMatch(/FOR SELECT/);
    }
  });

  it("makes referral_award the only writer, service-role only", () => {
    expect(sql).toMatch(/FUNCTION public\.referral_award/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.referral_award\(text, text, uuid, text\) FROM PUBLIC/);
    expect(sql).toMatch(/SET search_path = public, pg_temp/);
  });

  it("enforces the yearly cap and the same-IP rule inside the function", () => {
    expect(sql).toContain(">= 6 THEN");
    expect(sql).toContain("'yearly_cap'");
    expect(sql).toContain(">= 2 THEN");
    expect(sql).toContain("'same_ip_review'");
    expect(sql).toContain("'same_machine'");
    expect(sql).toContain("'already_awarded'");
  });

  it("pays both sides when an award lands", () => {
    const fn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.referral_award"));
    const body = fn.slice(0, fn.indexOf("$$;"));
    // Two machine_trials writes: referee, then referrer.
    const writes = body.match(/INSERT INTO public\.machine_trials/g) || [];
    expect(writes).toHaveLength(2);
    expect(body).toContain("public.machine_trials.bonus_days + v_days");
  });

  it("dedupes Stripe webhooks", () => {
    const block = sql.slice(sql.indexOf("CREATE TABLE IF NOT EXISTS public.stripe_events"));
    expect(block.slice(0, 500)).toContain("id            text PRIMARY KEY");
    expect(block.slice(0, 500)).toContain("type          text NOT NULL");
  });
});
