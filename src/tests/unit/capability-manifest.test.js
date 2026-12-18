// capability-manifest.test.js
// ─────────────────────────────────────────────────────────────────────────────
// DRIFT GUARD for the Capability Manifest (src/runtime/capabilities/manifest.json).
//
// The manifest is the SINGLE SOURCE OF TRUTH injected into every model's system
// prompt. If it drifts from the real code (a tool renamed/removed, a system
// added but never documented), a model — especially one that cannot read the
// (future-encrypted) source — silently loses the ability to use YOY correctly.
//
// This test enforces:
//   1. The manifest parses and exposes BOTH layers (systems + domains).
//   2. Every entry has its required, LLM-actionable fields.
//   3. All ids are unique across both layers.
//   4. Every tool token named in a domain's `actions` actually exists in src/.
//
// If this test fails, fix the manifest (or the allowlist) — do NOT weaken it.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "src/runtime/capabilities/manifest.json");
const SRC_DIR = path.join(ROOT, "src/tests/unit");
const SRC_ROOT = path.join(ROOT, "src");

// Tools/features provided OUTSIDE src/*.js — e.g. MCP app connections whose
// tool names are registered at runtime, not defined in the codebase. Keep this
// list MINIMAL and documented; adding to it should be a conscious decision.
const EXTERNAL_TOOLS = new Set([
  "gmail__digest", // MCP Gmail connection — tool name injected at runtime
]);

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

// Read every src/**/*.js once so we can prove each token resolves to real code.
function collectSource(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "tests") continue; // don't let tests self-satisfy the scan
      collectSource(full, acc);
    } else if (entry.name.endsWith(".js")) {
      try {
        acc.push(fs.readFileSync(full, "utf8"));
      } catch (_) {
        /* ignore unreadable */
      }
    }
  }
  return acc;
}

const SRC_TEXT = collectSource(SRC_ROOT).join("\n");

function tokenExists(tok) {
  const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`);
  return re.test(SRC_TEXT);
}

describe("Capability Manifest — structure", () => {
  it("parses and exposes both layers", () => {
    expect(manifest.version, "version missing").toBeTruthy();
    expect(Array.isArray(manifest.systems), "systems must be an array").toBe(true);
    expect(manifest.systems.length, "systems must be non-empty").toBeGreaterThan(0);
    expect(Array.isArray(manifest.domains), "domains must be an array").toBe(true);
    expect(manifest.domains.length, "domains must be non-empty").toBeGreaterThan(0);
  });

  it("every system has the required LLM-actionable fields", () => {
    for (const s of manifest.systems) {
      for (const field of ["id", "name", "purpose", "when", "how"]) {
        expect(s[field], `system "${s.id}" is missing "${field}"`).toBeTruthy();
      }
    }
  });

  it("every domain has the required LLM-actionable fields", () => {
    for (const d of manifest.domains) {
      for (const field of ["id", "name", "what", "when", "actions"]) {
        expect(d[field], `domain "${d.id}" is missing "${field}"`).toBeTruthy();
      }
    }
  });

  it("ids are unique across BOTH layers", () => {
    const ids = [...manifest.systems.map((s) => s.id), ...manifest.domains.map((d) => d.id)];
    const seen = new Set();
    const dups = [];
    for (const id of ids) {
      if (seen.has(id)) dups.push(id);
      seen.add(id);
    }
    expect(dups, `duplicate ids: ${dups.join(", ")}`).toEqual([]);
  });
});

describe("Capability Manifest — drift guard (manifest ↔ code)", () => {
  it("every tool token named in a domain resolves to real code in src/", () => {
    const missing = [];
    for (const d of manifest.domains) {
      for (const raw of String(d.actions).split(",")) {
        const tok = raw.trim();
        // Skip prose notes, wildcards and anything that is not a bare tool name.
        if (!/^[a-z][a-z0-9_]*$/i.test(tok)) continue;
        if (EXTERNAL_TOOLS.has(tok)) continue;
        if (!tokenExists(tok)) missing.push(`${d.id} → ${tok}`);
      }
    }
    expect(
      missing,
      `Manifest references tools that do not exist in src/ (manifest drift):\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });
});

describe("Capability Manifest — apps layer (per-app lane routing)", () => {
  const VALID_LANES = new Set(["app-control", "browser", "desktop"]);

  it("apps layer exists and is non-empty", () => {
    expect(Array.isArray(manifest.apps), "apps must be an array").toBe(true);
    expect(manifest.apps.length, "apps must be non-empty").toBeGreaterThan(0);
  });

  it("every app entry declares app, lane and actions", () => {
    for (const a of manifest.apps) {
      for (const field of ["app", "lane", "actions"]) {
        expect(a[field], `app entry "${a.app || "(no app)"}" is missing "${field}"`).toBeTruthy();
      }
    }
  });

  it("every lane is one of the three real automation lanes", () => {
    const bad = manifest.apps.filter((a) => !VALID_LANES.has(a.lane)).map((a) => `${a.app} -> ${a.lane}`);
    expect(bad, `invalid lane(s): ${bad.join(", ")}`).toEqual([]);
  });

  it("app names are unique", () => {
    const seen = new Set();
    const dups = [];
    for (const a of manifest.apps) {
      const k = String(a.app).toLowerCase();
      if (seen.has(k)) dups.push(a.app);
      seen.add(k);
    }
    expect(dups, `duplicate app entries: ${dups.join(", ")}`).toEqual([]);
  });

  it("the rendered capability section actually contains the lane table", async () => {
    const mod = await import("../../runtime/instruction-engine.js");
    const Engine = mod.InstructionEngine || mod.default;
    expect(typeof Engine, "instruction-engine did not export a constructor").toBe("function");
    const engine = new Engine({}, {});
    const section = engine.buildCapabilities();
    expect(section, "buildCapabilities() returned null").toBeTruthy();
    expect(section.content, "lane table heading missing from rendered prompt").toContain("Which lane per app");
    const first = manifest.apps[0];
    // The lane is carried by the group header ("### <lane> (N apps)") instead
    // of being repeated on every row - that is what keeps the table inside the
    // prompt budget while still exposing every app. Assert BOTH facts.
    expect(section.content, `rendered prompt missing app: ${first.app}`).toContain(first.app);
    expect(section.content, `missing lane group header: ${first.lane}`).toContain("### " + first.lane);
  });
});
