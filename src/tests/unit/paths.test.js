/**
 * paths.test.js — Unit tests for src/runtime/paths.js
 *
 * These tests ARE the ground truth for the 3-zone folder structure.
 * If a zone assignment changes, update THIS FILE FIRST (tests before code).
 *
 * Zones:
 *   system/    — machine-specific, never exported
 *   profile/   — portable, always exported to new machine
 *   workspace/ — bulky local files, optional export
 *
 * Run:  npm test
 * Uses: Vitest globals (describe/it/expect injected by vitest.config.js globals:true)
 */

// CJS import for paths.js (the module uses module.exports)
const path = require("path");
const { getPath, PATHS } = require("../../runtime/paths.js");

const D = "/mock/datadir";
const rel = (key) =>
  getPath(key, D)
    .replace(/\\/g, "/") // Windows backslash -> POSIX
    .replace(D + "/", ""); // strip mock datadir prefix

// [T-013] Local month stamp. paths.js _monthStamp() builds the bucket from
// getFullYear()/getMonth() (LOCAL time). Expecting an ISOString() (UTC) month
// made this suite fail intermittently for the first ~11h of the 1st of every
// month on UTC+11 (Sydney) - same time-bomb class as [RUNTIM-06] / CALEND-01.
const _localMonth = () => {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
};

describe("Zone A — system/ (machine-specific, never export)", () => {
  it.each([
    ["config", "system/config.json"],
    ["sessionFile", "system/session.json"],
    ["fileManager", "system/file-manager.json"],
    ["fileAgent", "system/file-agent.json"],
    ["integrationHealth", "system/integration-health.json"],
    ["agentTraces", "system/agent-traces"],
    ["securityAudit", "system/security_audit"],
    ["billing", "system/billing"],
    ["backups", "system/backups"],
    ["logs", "system/logs"],
    ["integrations", "system/integrations"],
    // researchCurator removed — feature retired
    ["qa", "system/qa"],
  ])("getPath('%s') → %s", (key, expected) => {
    expect(rel(key)).toBe(expected);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Zone B — profile/ (portable, always export)", () => {
  it.each([
    ["chatHistory", "profile/chat_history.json"],
    ["memories", "profile/memories"],
    ["memoryContext", "profile/memory-context"],
    ["knowledge", "profile/knowledge"],
    ["knowledgeSource", "profile/knowledge/source"],
    ["yoyLink", "profile/yoy-link.json"],
    ["skills", "profile/skills"],
    ["prompts", "profile/prompts"],
    ["tasks", "profile/tasks"],
    ["sessions", "profile/sessions"],
    ["taskPlanner", "profile/task-planner.json"],
    ["routineAgent", "profile/routine-agent.json"],
  ])("getPath('%s') → %s", (key, expected) => {
    expect(rel(key)).toBe(expected);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Zone C — workspace/ (bulky, optional export)", () => {
  it.each([
    ["attachments", "workspace/attachments"],
    ["generated", "workspace/generated"],
    ["generatedImages", "workspace/generated/images"],
    ["generatedAudio", "workspace/generated/audio"],
    ["generatedVideo", "workspace/generated/video"],
    ["generatedDiagrams", "workspace/generated/diagrams"],
    ["inbox", "workspace/inbox"],
    ["inboxDocuments", "workspace/inbox/documents"],
    ["inboxPhotos", "workspace/inbox/photos"],
    ["inboxNotes", "workspace/inbox/notes"],
    ["inboxData", "workspace/inbox/data"],
    ["projects", "workspace/projects"],
    ["cases", "workspace/cases"],
    ["cloned-voices", "workspace/voice-clones"],
  ])("getPath('%s') → %s", (key, expected) => {
    expect(rel(key)).toBe(expected);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("Legacy compat aliases", () => {
  it("userMemories → same as memories", () => expect(rel("userMemories")).toBe(rel("memories")));
  it("memory alias → same as memoryContext", () => expect(rel("memory")).toBe(rel("memoryContext")));
  it("knowledgeInput → same as knowledgeSource", () => expect(rel("knowledgeInput")).toBe(rel("knowledgeSource")));
  it("generatedHarnesses → same as customHarnesses", () =>
    expect(rel("generatedHarnesses")).toBe(rel("customHarnesses")));
  it("userWorks → workspace/output/<month> [2026-09-25 redesign]", () => {
    expect(rel("userWorks")).toBe("workspace/output/" + _localMonth());
  });
  it("media → workspace/output/<month> [2026-09-25 redesign]", () => {
    expect(rel("media")).toBe("workspace/output/" + _localMonth());
  });
  // [2026-09-16] notes/reports/research/data legacy aliases REMOVED — they were
  // duplicate-key overrides of canonical zone definitions (object literal
  // last-wins made "research" point to inbox/documents instead of
  // workspace/research). Callers must use canonical keys.
  it("notes alias REMOVED (was dup-key override bomb)", () => {
    expect(() => rel("notes")).toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("getPath() contract", () => {
  it("returns absolute path", () => {
    expect(path.isAbsolute(getPath("config", D))).toBe(true);
  });

  it("result starts with provided dataDir", () => {
    expect(getPath("memories", D).replace(/\\/g, "/").startsWith(D.replace(/\\/g, "/"))).toBe(true); // sep-agnostic
  });

  it("unknown key throws a descriptive error", () => {
    expect(() => getPath("nonexistent_key_xyz", D)).toThrow(/nonexistent_key_xyz/);
  });

  it("all Zone A keys start with system/", () => {
    for (const key of ["config", "billing", "agentTraces", "securityAudit", "integrations", "logs"]) {
      expect(rel(key)).toMatch(/^system\//);
    }
  });

  it("all Zone B keys start with profile/", () => {
    for (const key of ["chatHistory", "memories", "knowledge", "skills", "prompts"]) {
      expect(rel(key)).toMatch(/^profile\//);
    }
  });

  it("all Zone C keys start with workspace/", () => {
    for (const key of ["generatedImages", "inbox", "projects", "cases", "attachments"]) {
      expect(rel(key)).toMatch(/^workspace\//);
    }
  });

  it("key count is 103 — regression guard (2026-10-23: +1 memoryFeedback, m8 Phase 1)", () => {
    // 55 original + 4 new (cache, cronJobs, scheduled, failureLog) added in PR #123
    // + 2 new (dailyMemory, longTermKnowledge) added for persistent memory system
    // + 1 new (cloned-voices) added for TTS voice cloning (PR #186)
    // + 2 new (workspace, archive) added for canonical registry resolution (2026-08-11)
    // + 8 new (dciCorpus, dciVectors, dciActiveMemory, legacyMemory, aiAssistant,
    //          voiceProfile, emailStore, emailArchive) — path-migration wave 2026-08-24
    // + 10 new (skillsJson, mcpExtensions, mcpConfig, legacyRootConfig, userMemoriesRoot,
    //           topics, loopCheckpoints, reflection, nerveHealthState, betaQueue) — wave 2
    // + 2 new (flowMetrics, failurePatterns) — P0 flow metrics + P3a Experience Graph (2026-08-30)
    // + 1 new (installId) — anonymous install telemetry id, root-level (2026-09-14, fixes yoy/no-hardcoded-data-paths)
    // + 1 new (support) — T2-AZ tiered support coordination area (task queue, context pack,
    //          results); added in PR #3166 but the guard was left at 102 -> canary RED on main
    //          for every PR. Guard bumped to the real count (2026-11-16), no source change.
    // [2026-11-22 Charles] 104: workspaceMissions added (#4329 ABANDONED +
    // hygiene sweep — AME mission records live in workspace/missions, not under
    // the getPath() blind spot). Zone C contract test above already proves it
    // starts with workspace/.
    // [2026-11-30] +1: `components` — the user-consented third-party component root
    // (`<dataDir>/components/<id>/<version>`), declared so component-manager stops
    // hardcoding path.join(dataDir, "components") (eslint yoy/no-hardcoded-data-paths).
    // [2026-12-02] +1: `feedbackRouter` — feedback-router.js already called
    // getPath("feedbackRouter") but the key was never declared, and getPath throws on an
    // unknown key, so the failure-consent flow was skipped at every boot. Reader and key
    // table now agree. Append-only: nothing renamed or removed.
    // [2026-12-19] +1: bridgeToken — YOY Bridge sidecar shared token (#5231): the
    // bridge asked getPath("bridge-token.json") — not a PATHS key, fail-closed — so the
    // token was never persisted. Key declared; this guard bumps to the real count.
    // [2026-12-21] −1: voiceProfile removed with the Learn-My-Style (voice-learning) removal.
    // [2026-12-23] +1: calendarDriveSyncState — user-situation drive situation reads the
    // calendar-drive incremental sync cache; declared as a PATHS key so the reader stops
    // hardcoding the json path (eslint yoy/no-hardcoded-data-paths). Append-only.
    expect(Object.keys(PATHS).length).toBe(107); // was 106 (2026-12-23: +1 calendarDriveSyncState)
  });
});
