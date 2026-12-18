/**
 * Temporal validity (bi-temporal record metadata) — Step 2 unit tests
 *
 * Covers:
 *   T1 stamping   : additive fields, defaults, explicit overrides, kill switch
 *   T2 expiry     : isCurrentlyValid past/future/garbage/missing, kill switch
 *   T3 supersede  : stamps old record + atomic write; self-supersede rejected;
 *                   missing file fail-soft; corrupt file untouched
 *   T4 kill switch: YOY_TEMPORAL_VALIDITY=off ⇒ zero behaviour change
 *   T5 fail-open  : never throws, never hides a memory on bad data
 *
 * Pure-unit only — uses a temp dir, never touches real memory files.
 */

const { describe, it, expect, beforeEach, afterEach } = global; // vitest globals:true (repo convention)
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  FIELD_VALID,
  FIELD_INVALID,
  FIELD_SUPERSEDED_BY,
  temporalEnabled,
  stampValidity,
  isCurrentlyValid,
  supersede,
} = require("../../memory/temporal-validity.js");

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-temporal-test-"));
  delete process.env.YOY_TEMPORAL_VALIDITY;
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (err) {
    // [debt 2026-11-14] was silent — a failed tmp teardown left a
    // yoy-temporal-test-* dir on disk with no trace. One bounded line, no retry.
    console.error(
      "[temporal-validity] tmp cleanup failed for " + tmpDir + ": " + String((err && err.message) || err).slice(0, 200),
    );
  }
  delete process.env.YOY_TEMPORAL_VALIDITY;
});

describe("T1 stampValidity — additive stamping", () => {
  it("records without validity fields are stamped with write-time valid_at, invalid_at absent", () => {
    const entry = { key: "k", value: "v", updatedAt: "2026-11-08T00:00:00.000Z" };
    stampValidity(entry);
    expect(entry[FIELD_VALID]).toBe("2026-11-08T00:00:00.000Z");
    expect(entry[FIELD_INVALID]).toBeUndefined();
  });

  it("existing fields are never removed (additive invariant)", () => {
    const entry = { key: "k", value: "v", domain: "personal", priority: "high" };
    stampValidity(entry, { invalidAt: "2027-01-01T00:00:00.000Z" });
    expect(entry.domain).toBe("personal");
    expect(entry.priority).toBe("high");
    expect(entry[FIELD_INVALID]).toBe("2027-01-01T00:00:00.000Z");
  });

  it("explicit valid_at wins over updatedAt; garbage valid_at falls back to existing", () => {
    const entry = { key: "k", value: "v", updatedAt: "2026-11-08T00:00:00.000Z" };
    stampValidity(entry, { validAt: "2026-01-15T10:30:00.000Z" });
    expect(entry[FIELD_VALID]).toBe("2026-01-15T10:30:00.000Z");

    const e2 = { key: "k2", value: "v", updatedAt: "2026-11-08T00:00:00.000Z" };
    stampValidity(e2, { validAt: "not-a-date" });
    expect(e2[FIELD_VALID]).toBe("2026-11-08T00:00:00.000Z"); // fallback, not garbage
  });

  it("invalidAt null clears expiry (fact re-validated)", () => {
    const entry = { key: "k", value: "v", invalid_at: "2020-01-01T00:00:00.000Z" };
    stampValidity(entry, { invalidAt: null });
    expect(entry[FIELD_INVALID]).toBeNull();
  });

  it("supersededBy is stored trimmed; empty string ignored", () => {
    const e1 = stampValidity({ key: "a" }, { supersededBy: "  newer-key  " });
    expect(e1[FIELD_SUPERSEDED_BY]).toBe("newer-key");
    const e2 = stampValidity({ key: "b" }, { supersededBy: "   " });
    expect(e2[FIELD_SUPERSEDED_BY]).toBeUndefined();
  });

  it("null/undefined entry is a no-op (never throws)", () => {
    expect(() => stampValidity(null)).not.toThrow();
    expect(() => stampValidity(undefined)).not.toThrow();
    expect(stampValidity("string")).toBe("string");
  });
});

describe("T2 isCurrentlyValid — expiry evaluation", () => {
  it("record with no invalid_at is valid (additive compat)", () => {
    expect(isCurrentlyValid({ key: "k" })).toBe(true);
    expect(isCurrentlyValid(null)).toBe(true);
    expect(isCurrentlyValid(undefined)).toBe(true);
    expect(isCurrentlyValid("garbage")).toBe(true);
  });

  it("expired record (invalid_at in the past) is invalid", () => {
    const entry = { key: "k", invalid_at: "2020-01-01T00:00:00.000Z" };
    expect(isCurrentlyValid(entry, new Date("2026-11-08T00:00:00.000Z"))).toBe(false);
  });

  it("future expiry is still valid now", () => {
    const entry = { key: "k", invalid_at: "2027-01-01T00:00:00.000Z" };
    expect(isCurrentlyValid(entry, new Date("2026-11-08T00:00:00.000Z"))).toBe(true);
  });

  it("boundary: exact expiry instant is invalid (now >= invalid_at)", () => {
    const entry = { key: "k", invalid_at: "2026-11-08T00:00:00.000Z" };
    expect(isCurrentlyValid(entry, new Date("2026-11-08T00:00:00.000Z"))).toBe(false);
  });

  it("garbage invalid_at fails open as valid", () => {
    expect(isCurrentlyValid({ key: "k", invalid_at: "not-a-date" })).toBe(true);
  });

  it("accepts ISO-string evaluation instant", () => {
    const entry = { key: "k", invalid_at: "2026-06-01T00:00:00.000Z" };
    expect(isCurrentlyValid(entry, "2026-01-01T00:00:00.000Z")).toBe(true);
    expect(isCurrentlyValid(entry, "2026-12-01T00:00:00.000Z")).toBe(false);
  });
});

describe("T3 supersede — old record stamping", () => {
  const writeRec = (dir, key, extra = {}) => {
    fs.writeFileSync(
      path.join(dir, `${key}.json`),
      JSON.stringify({ key, value: `fact ${key}`, updatedAt: "2026-01-01T00:00:00.000Z", ...extra }),
      "utf8",
    );
  };

  it("stamps old record invalid_at + superseded_by, preserves original fields", () => {
    writeRec(tmpDir, "old-fact");
    const at = new Date("2026-11-08T12:00:00.000Z");
    const ok = supersede(tmpDir, "old-fact", "new-fact", at);
    expect(ok).toBe(true);
    const rec = JSON.parse(fs.readFileSync(path.join(tmpDir, "old-fact.json"), "utf8"));
    expect(rec[FIELD_INVALID]).toBe("2026-11-08T12:00:00.000Z");
    expect(rec[FIELD_SUPERSEDED_BY]).toBe("new-fact");
    expect(rec.value).toBe("fact old-fact"); // original untouched
    expect(rec[FIELD_VALID]).toBe("2026-01-01T00:00:00.000Z"); // preserved from updatedAt
    expect(isCurrentlyValid(rec, new Date("2026-11-09T00:00:00.000Z"))).toBe(false);
  });

  it("rejects self-supersede (update, not replacement)", () => {
    writeRec(tmpDir, "same-key");
    expect(supersede(tmpDir, "same-key", "same-key")).toBe(false);
  });

  it("missing old file → false, no throw", () => {
    expect(supersede(tmpDir, "ghost", "new")).toBe(false);
  });

  it("corrupt old file → false, file untouched", () => {
    fs.writeFileSync(path.join(tmpDir, "broken.json"), "{not json", "utf8");
    expect(supersede(tmpDir, "broken", "new")).toBe(false);
    expect(fs.readFileSync(path.join(tmpDir, "broken.json"), "utf8")).toBe("{not json");
  });

  it("no leftover .tmp files (atomic swap cleanup)", () => {
    writeRec(tmpDir, "clean-me");
    supersede(tmpDir, "clean-me", "successor");
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.includes(".tmp"));
    expect(leftovers).toHaveLength(0);
  });

  it("missing args → false, no throw", () => {
    expect(supersede(null, "a", "b")).toBe(false);
    expect(supersede(tmpDir, "", "b")).toBe(false);
    expect(supersede(tmpDir, "a", null)).toBe(false);
  });
});

describe("T4 kill switch — YOY_TEMPORAL_VALIDITY=off", () => {
  it("temporalEnabled() reflects env", () => {
    expect(temporalEnabled()).toBe(true);
    process.env.YOY_TEMPORAL_VALIDITY = "off";
    expect(temporalEnabled()).toBe(false);
  });

  it("stamping disabled ⇒ entry untouched", () => {
    process.env.YOY_TEMPORAL_VALIDITY = "off";
    const entry = { key: "k", value: "v" };
    stampValidity(entry, { invalidAt: "2020-01-01T00:00:00.000Z" });
    expect(entry[FIELD_VALID]).toBeUndefined();
    expect(entry[FIELD_INVALID]).toBeUndefined();
  });

  it("expiry check disabled ⇒ everything valid", () => {
    process.env.YOY_TEMPORAL_VALIDITY = "off";
    expect(isCurrentlyValid({ key: "k", invalid_at: "2020-01-01T00:00:00.000Z" })).toBe(true);
  });

  it("supersede disabled ⇒ false, file untouched", () => {
    process.env.YOY_TEMPORAL_VALIDITY = "off";
    fs.writeFileSync(path.join(tmpDir, "k.json"), JSON.stringify({ key: "k" }), "utf8");
    expect(supersede(tmpDir, "k", "new")).toBe(false);
    const rec = JSON.parse(fs.readFileSync(path.join(tmpDir, "k.json"), "utf8"));
    expect(rec[FIELD_INVALID]).toBeUndefined();
  });
});

describe("T5 integration — write→supersede→recall-exclusion flow", () => {
  it("new fact + supersede of old ⇒ old excluded, new valid, old recoverable via metadata", () => {
    // 1. old fact exists with past validity stamped
    const oldRec = { key: "gym-plan", value: "bench 60kg", valid_at: "2026-01-01T00:00:00.000Z" };
    fs.writeFileSync(path.join(tmpDir, "gym-plan.json"), JSON.stringify(oldRec), "utf8");

    // 2. new fact arrives, superseding the old
    writeRec2(tmpDir, "gym-plan-v2");
    const ok = supersede(tmpDir, "gym-plan", "gym-plan-v2", new Date("2026-11-08T00:00:00.000Z"));
    expect(ok).toBe(true);

    // 3. recall-side filtering: old record excluded, new record included
    const dirFiles = fs.readdirSync(tmpDir).filter((f) => f.endsWith(".json"));
    const evalAt = new Date("2026-11-09T00:00:00.000Z"); // fixed instant — no clock/timezone dependence
    const live = dirFiles.filter((f) => {
      try {
        return isCurrentlyValid(JSON.parse(fs.readFileSync(path.join(tmpDir, f), "utf8")), evalAt);
      } catch (_) {
        return true; // fail-open
      }
    });
    expect(live).toContain("gym-plan-v2.json");
    expect(live).not.toContain("gym-plan.json");

    // 4. audit trail: old record still on disk with superseded_by pointer
    const old = JSON.parse(fs.readFileSync(path.join(tmpDir, "gym-plan.json"), "utf8"));
    expect(old[FIELD_SUPERSEDED_BY]).toBe("gym-plan-v2");
  });

  function writeRec2(dir, key) {
    fs.writeFileSync(
      path.join(dir, `${key}.json`),
      JSON.stringify({ key, value: "bench 80kg", updatedAt: "2026-11-08T00:00:00.000Z" }),
      "utf8",
    );
  }
});
