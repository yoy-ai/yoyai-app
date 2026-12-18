/**
 * open-only-handoff — W3 (G1 fix) tests
 * ──────────────────────────────────────────────────────────────────────────
 * INSTITUTIONAL GUARANTEE under test:
 *   No app-control interaction may ever dead-end. When structural control is
 *   unavailable (open_only), the doc MUST hand the LLM the next concrete move
 *   (a11y after open, vision as backup) — never "it can be opened and closed".
 */
const { describe, it, expect } = global;

const {
  buildOpenOnlyHandoff,
  isOpenOnly,
  HANDOFF_RUNG,
  BACKUP_RUNG,
  HANDOFF_SEQUENCE,
} = require("../../runtime/automation/open-only-handoff.js");

describe("buildOpenOnlyHandoff", () => {
  it("hands off to the a11y rung with vision as backup", () => {
    const h = buildOpenOnlyHandoff({ appName: "Blender" });
    expect(h.rung).toBe("a11y");
    expect(h.backupRung).toBe("vision");
    expect(HANDOFF_RUNG).toBe("a11y");
    expect(BACKUP_RUNG).toBe("vision");
  });

  it("instructions name the app and the exact tool sequence", () => {
    const h = buildOpenOnlyHandoff({ appName: "Blender", platform: "darwin" });
    expect(h.instructions).toContain("Blender");
    expect(h.instructions).toContain("a11y_snapshot");
    expect(h.instructions).toContain("a11y_find");
    expect(h.instructions).toContain("a11y_click");
    expect(h.instructions).toContain("keyboard_type");
    // never the old dead-end phrasing
    expect(h.instructions).not.toMatch(/can be opened and closed/i);
  });

  it("includes a machine-readable sequence covering perceive fallback", () => {
    const h = buildOpenOnlyHandoff({ appName: "X" });
    const tools = h.sequence.map((s) => s.tool);
    expect(tools).toEqual(HANDOFF_SEQUENCE.map((s) => s.tool));
    expect(tools).toContain("perceive");
    // every step explains itself — the LLM needs the why
    expect(h.sequence.every((s) => s.why && s.why.length > 5)).toBe(true);
  });

  it("platform advice differs for Windows vs macOS", () => {
    const mac = buildOpenOnlyHandoff({ appName: "A", platform: "darwin" });
    const win = buildOpenOnlyHandoff({ appName: "A", platform: "win32" });
    expect(mac.instructions).toContain("macOS");
    expect(win.instructions).toContain("Windows");
    expect(win.instructions).toContain("UIA");
  });

  it("tolerates missing appName without throwing", () => {
    expect(() => buildOpenOnlyHandoff({})).not.toThrow();
    expect(buildOpenOnlyHandoff({}).instructions.length).toBeGreaterThan(20);
  });

  it("returns defensive copies (sequence mutation cannot poison the module)", () => {
    const a = buildOpenOnlyHandoff({ appName: "A" });
    a.sequence.push({ tool: "hacked" });
    const b = buildOpenOnlyHandoff({ appName: "A" });
    expect(b.sequence.some((s) => s.tool === "hacked")).toBe(false);
  });
});

describe("isOpenOnly detection", () => {
  it("detects open_only probes and generic docs", () => {
    expect(isOpenOnly({ method: "open_only" })).toBe(true);
    expect(isOpenOnly({ source: "generic" })).toBe(true);
    expect(isOpenOnly({ method: "open_only", found: true })).toBe(true);
  });

  it("does not fire for structured tiers", () => {
    expect(isOpenOnly({ method: "cli" })).toBe(false);
    expect(isOpenOnly({ method: "applescript", source: "sdef" })).toBe(false);
    expect(isOpenOnly({ method: "powershell" })).toBe(false);
    expect(isOpenOnly({ method: "cli-anything" })).toBe(false);
  });

  it("tolerates null/garbage", () => {
    expect(isOpenOnly(null)).toBe(false);
    expect(isOpenOnly(undefined)).toBe(false);
    expect(isOpenOnly("cli")).toBe(false);
  });
});
