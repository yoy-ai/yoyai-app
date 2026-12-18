import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { isDeepTaskTool, classifyTools } = require("../../account/deep-task-classifier.js");

describe("deep-task-classifier", () => {
  describe("billable Deep Task actions (YOY acts on the machine)", () => {
    const deep = [
      "mouse_click",
      "keyboard_type",
      "press_key",
      "fill_field",
      "focus_window",
      "a11y_click",
      "desktop_agent",
      "shell_exec",
      "run_command",
      "web_navigate",
      "web_click",
      "web_type",
      "web_agent_start",
      "web_agent_click",
      "update_spreadsheet",
      "edit_file",
      "email_send",
      "calendar_create_event",
    ];
    for (const name of deep) {
      it(`counts ${name}`, () => expect(isDeepTaskTool(name)).toBe(true));
    }
  });

  describe("free actions (YOY talks / reads / creates new content)", () => {
    const free = [
      "read_file",
      "list_directory",
      "web_search",
      "research_topic",
      "recall_context",
      "memory_read",
      "take_screenshot",
      "perceive",
      "a11y_snapshot",
      "a11y_find",
      "get_windows",
      "web_get_text",
      "web_screenshot",
      "web_agent_screenshot",
      "web_agent_status",
      "create_document",
      "create_chart",
      "generate_image",
      "save_file",
      "tts",
      "manage_schedule",
    ];
    for (const name of free) {
      it(`does not count ${name}`, () => expect(isDeepTaskTool(name)).toBe(false));
    }
  });

  it("never charges for an unknown tool", () => {
    expect(isDeepTaskTool("some_future_tool_v9")).toBe(false);
    expect(isDeepTaskTool("")).toBe(false);
    expect(isDeepTaskTool(null)).toBe(false);
    expect(isDeepTaskTool(undefined)).toBe(false);
  });

  it("splits a tool list into deep/free buckets", () => {
    const { deep, free } = classifyTools(["read_file", "mouse_click", "web_search", "web_click"]);
    expect(deep).toEqual(["mouse_click", "web_click"]);
    expect(free).toEqual(["read_file", "web_search"]);
  });

  it("classifyTools tolerates a non-array", () => {
    expect(classifyTools(null)).toEqual({ deep: [], free: [] });
  });
});
