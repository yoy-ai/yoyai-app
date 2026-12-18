/** p28-u006 (Mac port p29-u004) — targetId-addressed commands: resolve + execute + destructive gate. */
import { describe, test, expect } from "vitest";
import { resolveTarget, executeCommand, buildTabMessage, DESTRUCTIVE } from "../../tools/browser-addressed-commands.js";

const report = () => ({
  ok: true,
  browsers: [
    {
      name: "Chrome",
      debugPort: 9222,
      wsUrl: "ws://127.0.0.1:9222/devtools/browser/x",
      pid: 100,
      tabs: [
        { targetId: "T1", title: "GitHub Pull Requests", url: "https://github.com/pulls", type: "page" },
        { targetId: "T2", title: "Docs Home", url: "https://docs.example.com", type: "page" },
        { targetId: "T3", title: "GitHub Notifications", url: "https://github.com/notifications", type: "page" },
      ],
    },
    {
      name: "Edge",
      debugPort: 9333,
      wsUrl: "ws://x",
      pid: 200,
      tabs: [{ targetId: "E1", title: "News", url: "https://news.com", type: "page" }],
    },
  ],
});

describe("p28-u006 resolveTarget (pure)", () => {
  test("R1 targetId exact hit", () => {
    const r = resolveTarget(report(), { targetId: "E1" });
    expect(r.tab.title).toBe("News");
    expect(r.browser.name).toBe("Edge");
  });
  test("R2 chrome#2 picks the 2nd tab in Chrome (1-based)", () => {
    const r = resolveTarget(report(), "chrome#2");
    expect(r.tab.targetId).toBe("T2");
  });
  test("R3 unique title match wins", () => {
    expect(resolveTarget(report(), { title: "docs" }).tab.targetId).toBe("T2");
  });
  test("R4 ambiguous match returns error + candidates, never guesses", () => {
    const r = resolveTarget(report(), { title: "GitHub" });
    expect(r.error).toMatch(/2 tabs/);
    expect(r.candidates.length).toBe(2);
  });
  test("R5 browser filter + url substring narrow the pool", () => {
    expect(resolveTarget(report(), { browser: "edge", url: "news" }).tab.targetId).toBe("E1");
    expect(resolveTarget(report(), "pulls").tab.targetId).toBe("T1");
  });
  test("R6 out-of-range and unknown ids are honest errors", () => {
    expect(resolveTarget(report(), "chrome#9").error).toMatch(/out of range/);
    expect(resolveTarget(report(), { targetId: "NOPE" }).error).toMatch(/no tab/);
    expect(resolveTarget(report(), null).error).toMatch(/no selector/);
  });
});

describe("p28-u006 executeCommand", () => {
  const b = { name: "Chrome", debugPort: 9222, wsUrl: "ws://b" };
  const t = { targetId: "T1", title: "x", url: "https://x.com", type: "page" };

  test("X1 destructive gate: close refused without explicit opt-in", async () => {
    const r = await executeCommand(b, t, "close", {}, { sendToBrowser: async () => ({ result: {} }) });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/destructive/);
    expect(DESTRUCTIVE.has("close")).toBe(true);
  });

  test("X2 close proceeds with allowDestructive and reports transport result", async () => {
    let seen;
    const r = await executeCommand(
      b,
      t,
      "close",
      {},
      {
        allowDestructive: true,
        sendToBrowser: async (bw, msg) => {
          seen = msg;
          return { result: {} };
        },
      },
    );
    expect(r.ok).toBe(true);
    expect(seen.method).toBe("Target.closeTarget");
    expect(seen.params.targetId).toBe("T1");
  });

  test("X3 navigate returns ok and surfaces page-side errors", async () => {
    const ok = await executeCommand(
      b,
      t,
      "navigate",
      { url: "https://y.com" },
      { sendToTab: async () => ({ result: { url: "https://y.com" } }) },
    );
    expect(ok.ok).toBe(true);
    const bad = await executeCommand(
      b,
      t,
      "navigate",
      { url: "chrome://nope" },
      { sendToTab: async () => ({ result: { errorText: "ERR_ABORTED" } }) },
    );
    expect(bad.error).toBe("ERR_ABORTED");
  });

  test("X4 click/type distinguish not-found from success", async () => {
    const miss = await executeCommand(
      b,
      t,
      "click",
      { selector: "#nope" },
      { sendToTab: async () => ({ result: { result: { value: { clicked: false, reason: "not found" } } } }) },
    );
    expect(miss.error).toMatch(/not found/);
    const hit = await executeCommand(
      b,
      t,
      "type",
      { selector: "#q", text: "hi" },
      { sendToTab: async () => ({ result: { result: { value: { typed: true } } } }) },
    );
    expect(hit.ok).toBe(true);
  });

  test("X5 screenshot writes a file and refuses blanks", async () => {
    const fs = await import("fs");
    const os = await import("os");
    const path = await import("path");
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "p28-cmd-"));
    const good = await executeCommand(
      b,
      t,
      "screenshot",
      {},
      { thumbDir: d, sendToTab: async () => ({ result: { data: Buffer.alloc(1200, 3).toString("base64") } }) },
    );
    expect(good.ok).toBe(true);
    expect(fs.existsSync(good.result.path)).toBe(true);
    const blank = await executeCommand(
      b,
      t,
      "screenshot",
      {},
      { thumbDir: d, sendToTab: async () => ({ result: { data: Buffer.alloc(10).toString("base64") } }) },
    );
    expect(blank.error).toMatch(/blank/);
  });

  test("X6 unknown command + missing transport are honest errors, never throws", async () => {
    expect((await executeCommand(b, t, ".hover", {})).error).toMatch(/unknown command/);
    expect((await executeCommand(b, t, "navigate", { url: "x" }, {})).error).toMatch(/transport not wired/);
    expect((await executeCommand(null, null, "navigate", {}, { sendToTab: async () => ({}) })).error).toMatch(
      /resolve a target/,
    );
  });
});

describe("p28-u006 message builders", () => {
  test("M1 type writes value + fires input event (works with React)", () => {
    const m = buildTabMessage("type", { selector: "#q", text: "boss" });
    expect(m.method).toBe("Runtime.evaluate");
    expect(m.params.expression).toContain('"boss"');
    expect(m.params.expression).toContain('new Event("input"');
  });
  test("M2 click returns a structured miss instead of throwing", () => {
    const m = buildTabMessage("click", { selector: ".btn" });
    expect(m.params.expression).toContain("not found");
  });
});
