/**
 * W1109 AME — qa-handlers silent-catch → bounded degradation trail (pin test).
 *
 * The six catch sites in src/ipc/qa-handlers.js were all deliberate degrade-
 * and-continue paths, but each destroyed its error: a QA run that shared a live
 * topic, a dropped self-chat prompt, and a missing output artifact all looked
 * identical to success. This pins the trail contract AND the unchanged
 * behaviour (fallbacks + return shapes stay byte-identical; only observability
 * is added), so a future "cleanup" cannot silently re-swallow them.
 */
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const SRC = path.join(__dirname, "..", "..");
const FILE = path.join(SRC, "ipc", "qa-handlers.js");
const rel = "src/ipc/qa-handlers.js";

const CODES = [
  "config_ai_name",
  "identity_name_read",
  "qa_fresh_topic_create",
  "qa_self_chat_send",
  "qa_topic_tag",
  "qa_output_persist",
];

function freshModule() {
  const p = require.resolve(FILE);
  delete require.cache[p];
  return require(FILE);
}

function freshTrail() {
  const mod = freshModule();
  return mod;
}

describe("W1109 qa-handlers degradation trail", () => {
  // ── Static: the audit cannot drift back ──────────────────────────────────
  test("S1: audit-silent-catch reports 0 findings for this file", () => {
    const out = execSync("node scripts/audit-silent-catch.cjs", {
      cwd: path.join(SRC, ".."),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const hits = out.split("\n").filter((l) => l.includes(rel + ":"));
    expect(hits).toEqual([]);
  });

  test("S2: exactly 6 trail call sites, one per code", () => {
    const src = fs.readFileSync(FILE, "utf8");
    for (const code of CODES) {
      const n = src.split(`logError("${code}", `).length - 1;
      expect(n).toBe(1);
    }
    // 6 call sites + 1 declaration (the export line has no parens)
    expect(src.split("logError(").length - 1).toBe(7);
  });

  test("S3: helper reports identity only — never err.message", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const at = src.indexOf("function logError(code, err) {");
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf("\n}", at));
    expect(body).toContain("err.code || err.name");
    expect(body).not.toMatch(/err\.message/);
    expect(body).not.toMatch(/\.stack/);
  });

  test("S4: bounded — dedupe Set + hard cap + self-protecting counter", () => {
    const src = fs.readFileSync(FILE, "utf8");
    expect(src).toContain("const QA_TRAIL_CAP = 10;");
    expect(src).toContain("_qaTrailSeen.has(code) || _qaTrailSeen.size >= QA_TRAIL_CAP");
    expect(src).toMatch(/_qaTrailFailures \+= 1;/);
  });

  test("S5: no sentinel-comment evasion (audit must stay honest)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    // the six sites must not lean on the audit's sentinel whitelist
    for (const code of CODES) {
      expect(src).not.toContain(`/* ${code} */`);
    }
    expect(src).toContain("module.exports = { registerQaHandlers, logError");
  });

  // ── Runtime: trail behaviour ─────────────────────────────────────────────
  afterEach(() => {
    if (console.warn.mockRestore) console.warn.mockRestore();
  });

  test("R1: one line per code, containing code + error identity", () => {
    const { logError } = freshTrail();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = Object.assign(new Error("nope"), { code: "EACCES" });
    logError("config_ai_name", err);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toContain("config_ai_name");
    expect(spy.mock.calls[0][0]).toContain("EACCES");
  });

  test("R2: same code twice -> exactly 1 line (no log storm)", () => {
    const { logError } = freshTrail();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    logError("qa_self_chat_send", { code: "EPERM" });
    logError("qa_self_chat_send", { code: "EPERM" });
    logError("qa_self_chat_send", { code: "EPERM" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("R3: hard cap of 10 distinct codes", () => {
    const { logError, _qaTrailSize } = freshTrail();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 20; i++) logError("code_" + i, { name: "Error" });
    expect(spy).toHaveBeenCalledTimes(10);
    expect(_qaTrailSize()).toBe(10);
  });

  test("R4: never leaks err.message (absolute user paths / secrets)", () => {
    const { logError } = freshTrail();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = new Error("/Users/boss/secret/IDENTITY.md token=SECRET123");
    err.code = "ENOENT";
    logError("identity_name_read", err);
    const line = String(spy.mock.calls[0][0]);
    expect(line).not.toContain("/Users/boss");
    expect(line).not.toContain("SECRET123");
    expect(line).toContain("ENOENT");
  });

  test("R5: a throwing sink never breaks the caller", () => {
    const { logError } = freshTrail();
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {
      throw new Error("sink exploded");
    });
    expect(() => logError("qa_topic_tag", { name: "TypeError" })).not.toThrow();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  // ── Runtime: wiring (behaviour unchanged, trail added) ───────────────────
  function boot(deps) {
    const handlers = new Map();
    const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
    const mod = freshModule();
    mod.registerQaHandlers(ipcMain, deps);
    return { handlers, mod };
  }

  function baseDeps(over = {}) {
    return {
      telemetry: null,
      getChatroomRelay: () => null,
      getAgentRuntime: () => null,
      getChatroomRelayInitialized: () => false,
      aiEnabled: true,
      fs: { existsSync: () => false, readFileSync: () => "" },
      path: require("path"),
      app: { getPath: () => "/tmp/qa-test-userdata" },
      normalizeIncomingDataUri: (s) => s,
      DATA_DIR: "/tmp/qa-test-data",
      HQ_CONFIG: {},
      loadConfig: () => ({}),
      ...over,
    };
  }

  test("R6: happy path (aiName set) -> correct name, ZERO trail lines", () => {
    const { handlers } = boot(baseDeps({ loadConfig: () => ({ personality: { aiName: "Nova" } }) }));
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = handlers.get("get-build-config")();
    expect(res.agentName).toBe("Nova");
    expect(spy).toHaveBeenCalledTimes(0);
  });

  test("R7: loadConfig throws -> agentName still '' (contract) + config_ai_name trail", () => {
    const { handlers } = boot(
      baseDeps({
        loadConfig: () => {
          throw Object.assign(new Error("/Users/boss/secret.json"), { code: "EACCES" });
        },
      }),
    );
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = handlers.get("get-build-config")();
    expect(res.agentName).toBe(""); // pre-fix behaviour preserved
    const lines = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain("config_ai_name");
    expect(lines).toContain("EACCES");
    expect(lines).not.toContain("/Users/boss");
  });

  test("R8: IDENTITY.md read fails -> identity_name_read trail, startup not blocked", () => {
    const { handlers } = boot(
      baseDeps({
        fs: {
          existsSync: () => {
            throw Object.assign(new Error("/Users/boss/IDENTITY.md"), { code: "EPERM" });
          },
          readFileSync: () => "",
        },
      }),
    );
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = handlers.get("get-build-config")();
    expect(res).toBeTruthy(); // never blocks startup
    expect(res.agentName).toBe("");
    const lines = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain("identity_name_read");
    expect(lines).not.toContain("/Users/boss");
  });
});
