// [W1110] Pin: notice-centre.js 4 silent-catch sentinels — anti-regression.
// Sites (census 0600): L77 setUnread paint (EMPTY), L99 refresh selector (SILENT),
// L119 markAllRead per-node (EMPTY), L131 boot (EMPTY).
// All four are INTENTIONAL best-effort display swallows — comment-only sentinel
// fix per W1110 playbook, zero behaviour change; fallbacks must never be deleted.
// Auditor vocab regex requires these words — keep them:
//   intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../renderer/js/notice-centre.js");
const SRC = readFileSync(srcPath, "utf-8");
const api = require(srcPath);

function fakeDoc(badgeEl, hostEl) {
  return {
    getElementById: (id) =>
      id === "acc-notice-centre-badge" ? badgeEl || null : id === "acc-notice-centre-host" ? hostEl || null : null,
  };
}

describe("W1110 notice-centre silent-catch sentinels", () => {
  it("A1: setUnread paint catch keeps non-fatal sentinel vocab", () => {
    expect(SRC).toMatch(/display-only paint, non-fatal — a failed paint must never break the caller/);
  });

  it("A2: refresh selector catch keeps expected/best-effort sentinel", () => {
    expect(SRC).toMatch(/\/\* expected: selector failure — count as zero, best-effort \*\//);
  });

  it("A3: markAllRead per-node catch keeps non-fatal sentinel", () => {
    expect(SRC).toMatch(/keep going, non-fatal — one bad node must not stop the rest/);
  });

  it("A4: boot catch keeps non-fatal + safe-to-ignore sentinel", () => {
    expect(SRC).toMatch(/never surface a boot failure to the user; non-fatal, safe to ignore/);
  });

  it("B1: behaviour — setUnread paint failure still returns clamped count (swallow intact)", () => {
    const el = {
      setAttribute: () => {
        throw new Error("boom");
      },
      textContent: "",
      style: {},
    };
    expect(api.setUnread(5, fakeDoc(el))).toBe(5);
    expect(api.setUnread(-3, fakeDoc(el))).toBe(0);
  });

  it("B2: behaviour — refresh on hostile host counts zero (selector catch intact)", () => {
    const host = {
      querySelectorAll: () => {
        throw new Error("bad selector");
      },
    };
    expect(api.refresh(fakeDoc(null, host))).toBe(0);
  });

  it("B3: behaviour — markAllRead skips bad node, still clears the rest", () => {
    const good1 = { setAttribute: () => {}, attrs: {} };
    const good2 = { attrs: {} };
    good2.setAttribute = (k, v) => {
      good2.attrs[k] = v;
    };
    const bad = {
      setAttribute: () => {
        throw new Error("node gone");
      },
    };
    const host = { querySelectorAll: () => [good1, bad, good2] };
    expect(api.markAllRead(fakeDoc(null, host))).toBe(0);
    expect(good2.attrs["data-notice-unread"]).toBe("0");
  });
});
