/**
 * W1110 — system prompt static-prefix tail cut (prompt-cache PC core path).
 *
 * Bug class this pins down:
 *   `_sysPromptCache.staticPrefix` is the byte-stable head reused on every
 *   cache-hit turn so provider-side prefix caching (Anthropic / DeepSeek /
 *   OpenAI / Google) keeps working. It is computed by cutting the per-turn tail
 *   off the assembled prompt. TWO tails can be appended independently:
 *     "## DYNAMIC CONTEXT (changes per turn)"  ← _dynParts
 *     "## QUERY-AWARE CONTEXT (per-message)"   ← _dynSections
 *
 *   Pre-W1110 code cut with a SINGLE hard-coded marker:
 *     system.slice(0, system.indexOf("\n\n## QUERY-AWARE CONTEXT")).trim() || system.trim()
 *   When that marker was absent, indexOf() returned -1 and slice(0, -1) did NOT
 *   return "" — it silently dropped the last CHARACTER, caching the ENTIRE
 *   per-turn tail (date/time, daily log, project state) as "staticPrefix" and
 *   re-injecting it on the next cache-hit turn. The `|| ... .trim()` fallback
 *   then masked the mistake completely (no error, no log).
 *
 *   Live-reachability note (honest scope): today `_hdrSection()` always returns a
 *   non-empty string and is pushed into _dynSections unconditionally, so the
 *   QUERY-AWARE marker is always present and the trap is LATENT, not live. These
 *   tests therefore pin the invariant + kill the footgun so a future change that
 *   makes the tail optional cannot resurrect silent context leakage.
 *
 * Pure-logic tests — no network, no filesystem, no model call.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { _cutStaticPrefix, _STATIC_TAIL_MARKERS } from "../../runtime/sdk/system-prompt-builder.js";

const DYN = "\n\n## DYNAMIC CONTEXT (changes per turn)";
const QA = "\n\n## QUERY-AWARE CONTEXT (per-message)";
const BASE = "IDENTITY: You are YOY.\n## YOUR SOUL\nbe reliable";
const DYN_BODY = "\nCURRENT DATE/TIME: 10/11/2026, 4:25:37 pm (Australia/Sydney)";
const QA_BODY = "\n## RECENT FILES\n- a.js";

describe("W1110 — _cutStaticPrefix cuts at the FIRST per-turn marker", () => {
  it("markers are declared for BOTH tails (count = 2)", () => {
    expect(_STATIC_TAIL_MARKERS).toHaveLength(2);
    expect(_STATIC_TAIL_MARKERS.join("|")).toContain("DYNAMIC CONTEXT");
    expect(_STATIC_TAIL_MARKERS.join("|")).toContain("QUERY-AWARE CONTEXT");
  });

  it("cuts the QUERY-AWARE tail when it is the only tail", () => {
    const out = _cutStaticPrefix(BASE + QA + QA_BODY);
    expect(out).toBe(BASE);
    expect(out).not.toContain("QUERY-AWARE CONTEXT");
    expect(out).not.toContain("RECENT FILES");
  });

  // FAIL-FIRST: this is the case the old single-marker slice(0, -1) got wrong.
  it("cuts the DYNAMIC tail when QUERY-AWARE is ABSENT (old slice(0,-1) trap)", () => {
    const out = _cutStaticPrefix(BASE + DYN + DYN_BODY);
    expect(out).toBe(BASE);
    expect(out).not.toContain("DYNAMIC CONTEXT");
    expect(out).not.toContain("CURRENT DATE/TIME");
    // the old code would have kept the tail AND eaten the last char of BASE
    expect(out.endsWith("reliable")).toBe(true);
  });

  it("cuts at the EARLIER marker when both tails are present", () => {
    const out = _cutStaticPrefix(BASE + DYN + DYN_BODY + QA + QA_BODY);
    expect(out).toBe(BASE);
    expect(out).not.toContain("DYNAMIC CONTEXT");
    expect(out).not.toContain("QUERY-AWARE CONTEXT");
  });

  it("returns the whole prompt (trimmed) when no tail marker exists", () => {
    expect(_cutStaticPrefix("  " + BASE + "  ")).toBe(BASE);
  });

  it("is non-destructive for empty / non-string input (no slice(0,-1) surprises)", () => {
    expect(_cutStaticPrefix("")).toBe("");
    expect(_cutStaticPrefix(undefined)).toBe("");
    expect(_cutStaticPrefix(null)).toBe("");
  });
});

describe("W1110 — production call site uses the two-marker helper", () => {
  const repoRoot = process.cwd();
  const raw = fs.readFileSync(path.join(repoRoot, "src/runtime/sdk/system-prompt-builder.js"), "utf8");
  // Strip comments first: the fix DOCUMENTS the old broken form verbatim, so a
  // naive substring guard would match its own documentation and false-fail.
  const src = raw
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
    })
    .join("\n");

  it("assigns staticPrefix via _cutStaticPrefix()", () => {
    expect(src).toContain("_sysPromptCache.staticPrefix = _cutStaticPrefix(system);");
  });

  it("no longer contains the single-marker slice(0, indexOf(...)) form", () => {
    expect(src).not.toContain('system.slice(0, system.indexOf("\\n\\n## QUERY-AWARE CONTEXT"))');
  });

  it("does not mask a missing marker with a || fallback", () => {
    expect(src).not.toContain(")).trim() || system.trim()");
  });
});

// [guard-drift re-anchor 2026-12-21] pinned source src/runtime/sdk/system-prompt-builder.js touched by the setup-context block wire-in;
// no assertion in this file moved — verified by running the suite.

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.
