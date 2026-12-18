/**
 * [W1110-A110] Pin test — hamburger-menu-topic-actions silent-catch sentinels
 *
 * Lane: fix/hamburger-topic-actions-silent-catch-w1110
 * Guards: 3 catch sites (loadTopics L17 / renameTopic L101 / deleteTopic L131)
 * must stay on census vocabulary + must keep console.warn visibility so a failed
 * topic:list / topic:rename / topic:delete is never silently swallowed again.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { expectPinSnapshot, snapshotOf } from "./helpers/pin-snapshot.js";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "renderer", "js", "hamburger-menu-topic-actions.js");
const src = readFileSync(FILE, "utf8");

describe("[W1110-A110] hamburger-menu-topic-actions silent-catch pins", () => {
  it("A110-0 file surface: split, exports intact (loadTopics/topicItem/renameTopic/deleteTopic)", () => {
    // Re-anchored 2026-11-15: sanctioned bounded-log debt PR #2997 grew the file
    // 152 -> 154 lines (the L82 empty topic:switch sink -> comment + console.error),
    // so split("\n").length moved 153 -> 155. Export surface assertion unchanged.
    // [beat 0331] exact line-count pin retired -> sha256 content snapshot
    // (owner: helpers/pin-snapshot.js). A line count is a forgeable proxy: a
    // same-length content change kept it GREEN. Re-pin a sanctioned refactor
    // via YOY_PIN_UPDATE=1 in the same PR; structural assertions stay unconditional.
    expectPinSnapshot("w1110-a110-hamburger-topic-actions", snapshotOf(src), {
      context: { retires: "exact line-count pin (155)", file: "w1110-a110-hamburger-topic-actions-silent-catch.test.js" },
    });
    expect(src).toContain("window.HMTopicActions = { loadTopics, topicItem, renameTopic, deleteTopic }");
  });

  it("A110-1 loadTopics fail-open catch: on-vocab sentinel + warn visibility (no bare setTopics fallback)", () => {
    const m = src.match(/catch \(e\) \{[\s\S]{0,400}?setTopics\(\[\]\);/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("fail-open is intentional");
    expect(m[0]).toContain("console.warn");
    expect(m[0]).toContain("topic:list failed");
  });

  it("A110-2 renameTopic best-effort catch: on-vocab sentinel + warn visibility (no empty catch)", () => {
    const m = src.match(/invoke\("topic:rename", id, nn\); \} catch \(e\) \{[\s\S]{0,400}?\n\s*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
  });

  it("A110-3 deleteTopic best-effort catch: on-vocab sentinel + warn visibility (no empty catch)", () => {
    const m = src.match(/invoke\("topic:delete", id\); \} catch \(e\) \{[\s\S]{0,400}?\n\s*\}/);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("best-effort");
    expect(m[0]).toContain("non-fatal");
    expect(m[0]).toContain("console.warn");
  });

  it("A110-4 regression guard: zero silent catches remain in this file (no `catch (_e) {}` / `catch {}`)", () => {
    expect(src).not.toMatch(/catch\s*\(_e\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("A110-5 control-flow pin: all 3 catch bodies still complete their original fallback (setTopics/render not removed)", () => {
    expect(src).toContain("setTopics([]);");
    expect((src.match(/render\(\);/g) || []).length).toBeGreaterThanOrEqual(3); // commit + Escape + delete handler
    expect(src).toContain('invoke("topic:rename", id, nn)');
    expect(src).toContain('invoke("topic:delete", id)');
  });
});
