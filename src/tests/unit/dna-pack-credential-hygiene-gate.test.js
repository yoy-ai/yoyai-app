/**
 * [HYGIENE] Shipped DNA pack must not carry credentials or the owner's phone number.
 *
 * WHY (2026-12-07): the pack has a scrubber (`tools/release/dna-distill.js`), but it only runs on NEW
 * lessons at distill time. Nothing re-scanned lessons already in the pack, so a Cloudflare API token
 * (`cfat_…`, 53 chars) sat in `lesson-md-30.md` and shipped inside every installer via
 * `extraResources`. Two Supabase access tokens (`sbp_…`) and an Australian mobile number were in
 * three more lessons. The scrubber already knew the `cfat` prefix — the gap was that no gate made
 * the pack PROVE it was clean.
 *
 * This test is that gate. It scans every shipped lesson body directly (not the scrubber's output —
 * the scrubber is not proof of its own coverage) for credential shapes and AU mobile numbers, and
 * reports file + pattern name only. It never prints the matched text.
 *
 * Scope, stated honestly: this gate covers credential shapes and AU mobile numbers. It does NOT
 * cover IP addresses, `**Agent:**` attributions, or login handles — those are tracked separately.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const LESSONS = path.join(process.cwd(), "resources", "yoy-dna", "lessons");

// Every pattern must match all of its own SYNTHETIC samples (never a real credential).
// Samples are built at runtime so no credential-shaped literal is stored in this file.
const FORBIDDEN = [
  ["openai-style-key", /\bsk-[A-Za-z0-9]{16,}/g, ["sk-" + "a".repeat(20)]],
  ["anthropic-key", /\bsk-ant-/g, ["sk-ant-" + "b".repeat(10)]],
  ["github-token", /\bgh[pousr]_[A-Za-z0-9]{20,}/g, ["ghp_" + "c".repeat(20)]],
  ["github-pat", /\bgithub_pat_[A-Za-z0-9_]{20,}/g, ["github_pat_" + "d".repeat(20)]],
  ["cloudflare-token", /\bcfat_[A-Za-z0-9_\-]{16,}/g, ["cfat_" + "e".repeat(20)]],
  ["supabase-token", /\bsbp_[A-Za-z0-9_\-]{16,}/g, ["sbp_" + "f".repeat(20)]],
  ["google-api-key", /\bAIza[0-9A-Za-z_\-]{20,}/g, ["AIza" + "g".repeat(25)]],
  ["aws-access-key", /\bAKIA[0-9A-Z]{16}\b/g, ["AKIA" + "H".repeat(16)]],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, ["xoxb-" + "i".repeat(16)]],
  ["private-key-block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, ["-----BEGIN " + "PRIVATE KEY-----"]],
  ["stripe-live-key", /\b[sr]k_live_[A-Za-z0-9]{16,}/g, ["sk_live_" + "j".repeat(20)]],
  // AU mobile: 04XX XXX XXX — 10 digits, with no separator, a space, or a dash.
  // The sample digits are all zeros, which is not an assigned number.
  [
    "au-mobile",
    /\b04\d{2}[ -]?\d{3}[ -]?\d{3}\b/g,
    ["04" + "00" + "000" + "000", "04" + "00" + " " + "000" + " " + "000", "04" + "00" + "-" + "000" + "-" + "000"],
  ],
];

const lessons = fs.existsSync(LESSONS)
  ? fs
      .readdirSync(LESSONS)
      .filter((f) => f.endsWith(".md"))
      .sort()
  : [];

describe("[HYGIENE] Shipped DNA pack carries no credentials", () => {
  it("finds the shipped pack and a non-trivial number of lessons", () => {
    // Guard against a false green: if the pack moved, this gate scanned nothing.
    // The pack is curated (47 lessons since #5004); the exact count is held by p3-172.
    expect(lessons.length).toBeGreaterThanOrEqual(10);
  });

  it("every forbidden pattern matches all of its own synthetic samples", () => {
    // Guard against a dead regex: a pattern that matches nothing would pass forever.
    for (const [name, re, samples] of FORBIDDEN) {
      for (const sample of samples) {
        re.lastIndex = 0;
        expect(re.test(sample), `pattern "${name}" does not match its own sample`).toBe(true);
      }
    }
  });

  it("no lesson body contains a credential or an AU mobile number", () => {
    const hits = [];
    for (const f of lessons) {
      const body = fs.readFileSync(path.join(LESSONS, f), "utf8");
      for (const [name, re] of FORBIDDEN) {
        re.lastIndex = 0;
        if (re.test(body)) hits.push(`${f}: ${name}`);
      }
    }
    // File + pattern name only — never the matched text.
    expect(hits).toEqual([]);
  });
});
