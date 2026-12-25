"use strict";
/**
 * user-situation-schema — the USAP contract must match the live implementation.
 *
 * WHY [2026-12-24]: the registry exported 12 getters and one write path, but
 * the contract lived only in source. This suite pins the declaration to reality:
 *   1. SECTIONS covers EVERY registry getter (a new getter without a schema
 *      entry fails here — the schema cannot silently fall behind)
 *   2. every cap in the schema equals the constant the registry exports
 *   3. describe() renders every section key + the write contract
 *   4. validateWriteInput matches the situation_record catalog contract
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const CATALOG = path.join(ROOT, "src/tool-handlers/tool-definitions/catalog-system-web.js");

const registry = require(path.join(ROOT, "src/runtime/sdk/user-situation-registry.js"));
const actions = require(path.join(ROOT, "src/runtime/sdk/situation-actions.js"));
const schema = require(path.join(ROOT, "src/runtime/sdk/user-situation-schema.js"));

const REGISTRY_GETTERS = Object.keys(registry).filter((k) => k.startsWith("get") && typeof registry[k] === "function");

describe("USAP schema — sections cover the whole registry", () => {
  it("declares exactly one section per registry getter", () => {
    const declared = schema.SECTIONS.map((s) => s.getter).sort();
    expect(declared).toEqual(REGISTRY_GETTERS.slice().sort());
  });

  it("every section has key, getter, source and a fields array", () => {
    for (const s of schema.SECTIONS) {
      expect(typeof s.key).toBe("string");
      expect(s.key.length).toBeGreaterThan(0);
      expect(typeof s.getter).toBe("string");
      expect(typeof s.source).toBe("string");
      expect(Array.isArray(s.fields)).toBe(true);
      expect(s.fields.length).toBeGreaterThan(0);
    }
  });

  it("section keys are unique", () => {
    const keys = schema.SECTIONS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("getSection() returns the section by key and null otherwise", () => {
    expect(schema.getSection("knownAccess").getter).toBe("getKnownAccess");
    expect(schema.getSection("nope-not-real")).toBeNull();
  });
});

describe("USAP schema — caps equal the live constants", () => {
  const capOf = (key) => schema.getSection(key).maxItems;

  it("known access cap matches KNOWN_ACCESS_MAX_ITEMS", () => {
    expect(capOf("knownAccess")).toBe(registry.KNOWN_ACCESS_MAX_ITEMS);
  });

  it("apps cap matches APPS_MAX_SHOWN", () => {
    expect(capOf("apps")).toBe(registry.APPS_MAX_SHOWN);
  });

  it("email cap matches EMAIL_SITUATION_MAX_ITEMS", () => {
    expect(capOf("email")).toBe(registry.EMAIL_SITUATION_MAX_ITEMS);
  });

  it("calendar cap matches CALENDAR_SITUATION_MAX_ITEMS", () => {
    expect(capOf("calendar")).toBe(registry.CALENDAR_SITUATION_MAX_ITEMS);
  });

  it("drive cap matches DRIVE_SITUATION_MAX_ITEMS", () => {
    expect(capOf("drive")).toBe(registry.DRIVE_SITUATION_MAX_ITEMS);
  });

  it("knowledge cap matches KNOWLEDGE_SITUATION_MAX_ITEMS", () => {
    expect(capOf("knowledge")).toBe(registry.KNOWLEDGE_SITUATION_MAX_ITEMS);
  });

  it("schedule cap matches SCHEDULE_SITUATION_MAX_ITEMS", () => {
    expect(capOf("schedule")).toBe(registry.SCHEDULE_SITUATION_MAX_ITEMS);
  });

  it("actions cap is MAX_RENDERED and ledger bounds come from situation-actions", () => {
    expect(capOf("actions")).toBe(actions.MAX_RENDERED);
    expect(schema.WRITE_CONTRACT.ledger.maxEntries).toBe(actions.MAX_ENTRIES);
    expect(schema.WRITE_CONTRACT.ledger.ttlDays).toBe(actions.TTL_DAYS);
    expect(schema.WRITE_CONTRACT.ledger.maxSummary).toBe(actions.MAX_SUMMARY);
  });
});

describe("USAP schema — describe() renders the contract", () => {
  const text = schema.describe();

  it("includes every section key", () => {
    for (const s of schema.SECTIONS) expect(text).toContain(s.key);
  });

  it("names the write tool and the ledger file", () => {
    expect(text).toContain("situation_record");
    expect(text).toContain(actions.FILE_NAME);
  });
});

describe("USAP schema — validateWriteInput matches the situation_record contract", () => {
  it("accepts a minimal valid input (summary only)", () => {
    expect(schema.validateWriteInput({ summary: "configured SMTP app password" }).ok).toBe(true);
  });

  it("rejects a missing / blank summary", () => {
    expect(schema.validateWriteInput({}).ok).toBe(false);
    expect(schema.validateWriteInput({ summary: "   " }).ok).toBe(false);
  });

  it("rejects an outcome outside the enum", () => {
    const r = schema.validateWriteInput({ summary: "x", outcome: "maybe" });
    expect(r.ok).toBe(false);
    expect(r.errors.join(" ")).toMatch(/ok, partial, failed/);
  });

  it("rejects a summary longer than MAX_SUMMARY", () => {
    const long = "x".repeat(actions.MAX_SUMMARY + 1);
    expect(schema.validateWriteInput({ summary: long }).ok).toBe(false);
  });

  it("the model-facing fields exist in the situation_record catalog entry", () => {
    const src = fs.readFileSync(CATALOG, "utf8");
    const at = src.indexOf('name: "situation_record"');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1400);
    // The catalog declares the 5 model-facing fields (ttlDays is handler-only
    // — accepted by the executor but never offered to the model).
    for (const f of ["summary", "site", "account", "outcome", "type"]) {
      expect(block).toContain(f + ":");
      expect(schema.WRITE_CONTRACT.fields[f]).toBeTruthy();
    }
  });
});
