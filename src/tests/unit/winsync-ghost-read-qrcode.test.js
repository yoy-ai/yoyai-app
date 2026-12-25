// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * [win-sync w1138c] read_qrcode was a ghost tool on Mac: the executor case, the read-only mode list and the
 * decoder were all present, but no declaration existed — so the model could never call it. A handler nobody
 * can reach is the same as no feature at all, except it looks finished in code review.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);

describe("read_qrcode is reachable, not just implemented", () => {
  const defs = require_(path.join(ROOT, "src/tool-handlers/tool-definitions.js")).getToolDefinitions();
  const def = defs.find((d) => d.function && d.function.name === "read_qrcode");

  it("is declared exactly once", () => {
    expect(defs.filter((d) => d.function && d.function.name === "read_qrcode")).toHaveLength(1);
  });

  it("declares the argument the handler actually reads", () => {
    // qr-decoder.readQRCode() accepts path | file_path | file, but `path` is the documented surface.
    expect(def.function.parameters.required).toEqual(["path"]);
    expect(def.function.parameters.properties.path.type).toBe("string");
  });

  it("is honest about being local-only (it never fetches the decoded URL)", () => {
    expect(def.function.description).toMatch(/LOCAL image file/i);
    expect(def.function.description).toMatch(/never fetches/i);
  });

  it("the executor really routes it (declaration and handler must not drift apart)", () => {
    const fs = require_("node:fs");
    const body = fs.readFileSync(path.join(ROOT, "src/tool-executor.js"), "utf8");
    // the switch arm AND the method it calls must both exist — a declaration pointing at a missing handler
    // is the same ghost in the other direction.
    expect(body).toMatch(/case "read_qrcode":\s*\n\s*return await this\._readQRCode\(args\);/);
    // ...and the mixin that implements it must still attach to the prototype (family extraction, not deletion)
    const family = fs.readFileSync(path.join(ROOT, "src/tool-handlers/creative-python-qr3d-family.js"), "utf8");
    expect(family).toMatch(/ToolExecutor\.prototype\._readQRCode = async function \(args\)/);
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
