"use strict";

/**
 * Tool-awareness guard (Layer 1 schema demotion) — 2026-12-23.
 *
 * Hard guarantee (Boss constraint): demotion may ONLY shrink the schema.
 * The tool NAME must always remain in the prompt, so the model always knows
 * the tool exists. If any tool name disappears this suite goes red.
 */

const { toolsForTier } = require("../../runtime/sdk/tools/tool-composition");
const aware = require("../../runtime/sdk/tools/tool-awareness");

// The 65 tool names sent by toolsForTier(1, {}, true) at stamp 32f2ba016e.
const SENT_TOOL_NAMES = [
  "block_run",
  "browser_tab_arbitrate",
  "browser_site_consent",
  "browser_identity",
  "mission_plan",
  "mission_list",
  "mission_status",
  "mission_start",
  "capability_describe",
  "web_search",
  "open_url",
  "read_file",
  "save_file",
  "list_directory",
  "shell_exec",
  "memory_read",
  "memory_write",
  "recall_context",
  "recall_original",
  "memory_query",
  "query_knowledge",
  "list_knowledge",
  "read_document",
  "case_file",
  "create_document",
  "create_spreadsheet",
  "read_spreadsheet",
  "update_spreadsheet",
  "create_pdf",
  "createChart",
  "generate_image",
  "edit_image",
  "create_diagram",
  "create_diagram_drawio",
  "create_svg",
  "research_topic",
  "plan_project",
  "track_progress",
  "get_active_plan",
  "check_systems",
  "search_code",
  "check_syntax",
  "edit_file",
  "run_tests",
  "git_status",
  "git_commit",
  "git_log",
  "manage_schedule",
  "skill_setup",
  "report_bug",
  "credential_lookup",
  "clipboard_read",
  "clipboard_write",
  "automate_browser",
  "automate_desktop",
  "email_assistant",
  "calendar_assistant",
  "meta_assistant",
  "coding_assistant",
  "safari_control",
  "firefox_control",
  "read_file_chunk",
  "write_source_file",
  "patch_source_file",
  "build_and_deploy",
];

const PROTECTED = [
  "block_run",
  "automate_browser",
  "automate_desktop",
  "coding_assistant",
  "meta_assistant",
  "email_assistant",
  "calendar_assistant",
];

describe("tool awareness demotion (Layer 1)", () => {
  beforeEach(() => {
    aware.resetExpanded();
    delete process.env.YOY_TOOL_AWARENESS;
  });

  it("GUARD: every one of the 65 tool names is still present (nothing disappears)", () => {
    const base = toolsForTier(1, {}, true);
    const missing = SENT_TOOL_NAMES.filter((n) => !base[n]);
    expect(missing).toEqual([]);
    expect(Object.keys(base).length).toBeGreaterThanOrEqual(SENT_TOOL_NAMES.length);
  });

  it("every awareness line is <=70 chars, non-empty, and not a pointer", () => {
    for (const n of aware.demotedNames()) {
      const d = aware.AWARENESS[n];
      expect(typeof d, n).toBe("string");
      expect(d.length, n).toBeGreaterThan(10);
      expect(d.length, n).toBeLessThanOrEqual(aware.AWARENESS_MAX_CHARS);
      expect(d.toLowerCase(), n).not.toContain("see docs");
      expect(d.toLowerCase(), n).not.toContain("documentation");
    }
  });

  it("demoted tool names are all real tool names (verbatim, no aliases)", () => {
    const notReal = aware.demotedNames().filter((n) => SENT_TOOL_NAMES.indexOf(n) === -1);
    expect(notReal).toEqual([]);
  });

  it("demoted tools keep name + execute, get open schema, and drop the full schema", () => {
    const base = toolsForTier(1, {}, true);
    const names = aware.demotedNames();
    expect(names.length).toBeGreaterThanOrEqual(30);
    for (const n of names) {
      const t = base[n];
      expect(t, `missing ${n}`).toBeTruthy();
      expect(t.__awareness, n).toBe(true);
      expect(t.description.length, n).toBeLessThanOrEqual(aware.AWARENESS_MAX_CHARS);
      expect(t.inputSchema, n).toBe(aware.OPEN_SCHEMA);
      expect(typeof t.execute, n).toBe("function");
    }
  });

  it("[2026-12-23] every demoted tool's inputSchema is a REAL AI SDK schema (asSchema() must not throw)", () => {
    // Regression: OPEN_SCHEMA was a plain object → prepareToolsAndToolChoice → asSchema()
    // fell through to `schema()` → TypeError "schema is not a function" on EVERY provider
    // stream (Grace 2026-12-23 02:15 AEDT: 20 turns died → user saw "I stopped part-way…").
    const { asSchema } = require("@ai-sdk/provider-utils");
    const base = toolsForTier(1, {}, true);
    expect(() => asSchema(aware.OPEN_SCHEMA)).not.toThrow();
    for (const n of aware.demotedNames()) {
      expect(() => asSchema(base[n].inputSchema), n).not.toThrow();
    }
  });

  it("protected (wrapper / meta-gate) and used tools keep their full schema", () => {
    const base = toolsForTier(1, {}, true);
    for (const n of PROTECTED.concat(["shell_exec", "read_file", "create_document", "save_file", "edit_file"])) {
      expect(aware.isDemoted(n), n).toBe(false);
      expect(base[n].__awareness, n).toBeUndefined();
    }
  });

  it("auto-load: calling a demoted tool runs it and restores the full schema next turn", async () => {
    const seen = [];
    const origSchema = { type: "object", properties: { q: { type: "string" } } };
    const base = {
      git_status: {
        description: "full original description that is much longer than seventy characters in total",
        inputSchema: origSchema,
        execute: async (args) => {
          seen.push(args);
          return "ok";
        },
      },
    };
    aware.applyAwarenessDemotion(base);
    expect(base.git_status.__awareness).toBe(true);
    expect(base.git_status.description.length).toBeLessThanOrEqual(aware.AWARENESS_MAX_CHARS);

    const out = await base.git_status.execute({ a: 1 });
    expect(out).toBe("ok");
    expect(seen).toEqual([{ a: 1 }]);
    expect(aware.isExpanded("git_status")).toBe(true);

    const next = {
      git_status: { description: "full original description", inputSchema: origSchema, execute: async () => "ok" },
    };
    aware.applyAwarenessDemotion(next);
    expect(next.git_status.__awareness).toBeUndefined();
    expect(next.git_status.description).toBe("full original description");
    expect(next.git_status.inputSchema).toBe(origSchema);
  });

  it("rollback: YOY_TOOL_AWARENESS=0 restores every full schema", () => {
    process.env.YOY_TOOL_AWARENESS = "0";
    const base = toolsForTier(1, {}, true);
    for (const n of aware.demotedNames()) {
      if (base[n]) expect(base[n].__awareness, n).toBeUndefined();
    }
    expect(aware.isEnabled()).toBe(false);
  });

  it("does not mutate the shared TOOLS_CORE table (fresh objects per call)", () => {
    const a1 = toolsForTier(1, {}, true);
    const before = a1.report_bug.description;
    a1.report_bug.description = "MUTATED";
    const a2 = toolsForTier(1, {}, true);
    expect(a2.report_bug.description).toBe(before);
  });
});
