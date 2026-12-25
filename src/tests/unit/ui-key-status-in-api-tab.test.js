/**
 * [W149 2026-10-27] Boss directive — key status belongs to the API tab.
 *
 * What this locks down:
 *  1. The Account tab must not carry a key-status summary (dead `acc-api-keys-summary`
 *     family / "Smart Memory" marketing card) — the API tab is the only home for it.
 *  2. The API tab keeps per-key evidence: the health badge span + a per-key Test button.
 *  3. The fingerprint mapping (provider:<sha256 8hex>) is the only way a keyId can be
 *     resolved to a slot — the old positional parseInt() silently hid every badge.
 *  4. The health family lives in api-keys-health.js, loaded right AFTER api-keys.js, and
 *     both files stay under the 40,960B scanner red line.
 *  5. The Memory TAB button is back in the nav (restored 2026-12-23), while the memory
 *     engine + panel stay intact (the 2026-10-27 removal was a UI decision, not a data deletion).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const HTML = "src/renderer/index.html";
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const html = read(HTML);
const head = read("src/renderer/js/api-keys.js");
const health = read("src/renderer/js/api-keys-health.js");
const account = read("src/renderer/js/account.js");

describe("W149 — API key status lives in the API tab", () => {
  it("G1: Account tab markup carries no key-status summary element", () => {
    // The DOM element is what made the Account tab show key state. It is gone.
    // (account.js still holds the inert helper: it is byte-pinned by r31's lineage
    //  test, and with no element to write into the call is a hard no-op.)
    expect(html.includes('id="acc-api-keys-summary"')).toBe(false);
    expect(html.includes("acc-api-keys-summary")).toBe(false);
    expect(account.includes('getElementById("acc-api-keys-summary")')).toBe(true); // pinned no-op
  });

  it("G2: Account tab drops the Smart Memory card", () => {
    expect(html.includes("acc_smart_memory")).toBe(false);
  });

  it("G3: Memory tab button present in nav, panel + engine untouched", () => {
    expect(html.includes('data-tab="memory"')).toBe(true);
    expect(html.includes('id="content-memory"')).toBe(true);
    expect(fs.existsSync(path.join(ROOT, "src/renderer/js/knowledge-settings.js"))).toBe(true);
  });

  it("G4: API tab keeps the per-key badge + per-key Test button", () => {
    expect(head.includes('id="health-badge-${i}"')).toBe(true);
    expect(head.includes('onclick="testApiKey(${i})"')).toBe(true);
    expect(health.includes("async function testApiKey(")).toBe(true);
    expect(health.includes("apiHealthCheckNow")).toBe(true);
  });

  it("G5: keyId -> slot resolution uses the fingerprint, not positional parseInt", () => {
    expect(health.includes("async function _keyIdForEntry(")).toBe(true);
    expect(health.includes("crypto.subtle.digest")).toBe(true);
    expect(health.includes("_idToIdx.has(k.keyId)")).toBe(true);
  });

  it("G6: health family is wired right after api-keys.js", () => {
    const headTag = '    <script defer src="js/api-keys.js"></script>\n';
    const healthTag = '    <script defer src="js/api-keys-health.js"></script>\n';
    expect(html.split(headTag).length - 1).toBe(1);
    expect(html.split(healthTag).length - 1).toBe(1);
    expect(html.indexOf(headTag + healthTag)).toBeGreaterThan(0);
  });

  it("G7: both files stay under the 40,960B scanner red line", () => {
    expect(Buffer.byteLength(head)).toBeLessThan(40960);
    expect(Buffer.byteLength(health)).toBeLessThan(40960);
  });
});
