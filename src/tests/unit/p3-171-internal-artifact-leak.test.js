// [re-anchor 2026-12-23 wow-onfile-early] wow onFile early-return fix touched workspace-output-watcher.js —
// preference-only change (honour onFile push path when no executor is wired); P3-171 leak contract untouched.
// Pins re-verified green after the touch.
/**
 * P3-171 — Internal artifacts must NEVER leak into the chatroom / Telegram
 *
 * Boss report 2026-11-01 22:45: Brian's internal work products (test files,
 * txt/md notes) kept auto-posting into the chat as file cards, confusing the
 * user — "WhatsApp/OpenAI would never do this; it looks broken".
 *
 * Existing guards (2026-09-24 prefix filter, 2026-10-22 card-extension
 * whitelist in _notifyFileSaved) still allowed .md/.txt/csv and knew nothing
 * about missions/AME paths — autonomous-task journals, FINDINGS.md, test
 * outputs and state files all reached the chat.
 *
 * This suite locks the SHARED classifier (delivery-guard.isInternalArtifact)
 * and pins all three delivery exits to call it.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const guard = require("../../runtime/delivery-guard.js");

const R = (f) => path.join(process.cwd(), "src", f);

describe("P3-171 — internal artifact classification (delivery-guard)", () => {
  it("blocks mission/AME paths regardless of extension", () => {
    expect(guard.isInternalArtifact("/Users/x/YOY/Brian/workspace/missions/m-abc/journal.md")).toBe(true);
    expect(guard.isInternalArtifact("/YOY/HugoDay/AME/state.json")).toBe(true);
    expect(guard.isInternalArtifact("C:\\Users\\mr173\\YOY\\GraceRoy\\missions\\shopfitter\\report.pdf")).toBe(true);
  });

  it("blocks internal basenames anywhere (journals, findings, tests, logs, state)", () => {
    expect(guard.isInternalArtifact("/tmp/FINDINGS.md")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/journal.jsonl")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/journal.md")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/test_results.txt")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/p3-171.test.js")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/run.log")).toBe(true);
    expect(guard.isInternalArtifact("/Users/x/.deploy-pending.brian")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/mission.json.bak")).toBe(true);
    expect(guard.isInternalArtifact("/tmp/package-lock.json")).toBe(true);
  });

  it("REAL user deliverables still pass (anti-overblock)", () => {
    expect(guard.isInternalArtifact("/Users/x/YOY/Brian/workspace/output/報告.docx")).toBe(false);
    expect(guard.isInternalArtifact("/workspace/userWorks/chart.png")).toBe(false);
    expect(guard.isInternalArtifact("/workspace/researchReports/market-analysis.pdf")).toBe(false);
    expect(guard.isInternalArtifact("/tmp/invoice.xlsx")).toBe(false);
    expect(guard.isInternalArtifact("/workspace/output/demo.mp4")).toBe(false);
    expect(guard.isInternalArtifact("C:\\Users\\u\\Downloads\\photo.jpg")).toBe(false);
  });

  it("empty path counts as internal (fail-closed)", () => {
    expect(guard.isInternalArtifact("")).toBe(true);
    expect(guard.isInternalArtifact(null)).toBe(true);
  });
});

describe("P3-171 — all three delivery exits call the shared guard", () => {
  it("PIN: workspace-output-watcher skips internal artifacts in _flush", () => {
    const s = fs.readFileSync(R("runtime/workspace-output-watcher.js"), "utf8");
    expect(s).toContain('require("./delivery-guard").isInternalArtifact(filePath)');
  });

  it("PIN: whenready-watcher gates rich-card + Telegram push on the guard", () => {
    const s = fs.readFileSync(R("main/whenready-watcher.js"), "utf8");
    expect(s).toContain("isInternalArtifact(filePath)");
  });

  it("PIN: ToolExecutor._notifyFileSaved routes through the shared guard", () => {
    const s = fs.readFileSync(R("tool-handlers/creative-io-infra.js"), "utf8");
    expect(s).toContain('_dg.isInternalArtifact(filePath || "")');
    // [2026-12-16] re-anchor: Boss report 09:08 — internal .txt dumps leaked as
    // chat cards (whitelist includes txt, denylists only knew name shapes).
    // _notifyFileSaved now also routes through isScratchTextDump (delivery-guard).
    expect(s).toContain("_dg.isScratchTextDump");
  });
});
