"use strict";
/**
 * Tool arguments are declared with `jsonSchema()`, which the AI SDK does NOT validate at runtime. These tests pin the
 * boundary check that closes that gap, and pin warn-only behaviour so enforcement cannot be switched on by accident.
 */
const {
  validateToolArguments,
  validateCall,
  wrapToolsWithArgumentValidation,
} = require("../../runtime/util/validate-tool-args.js");

const SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string" },
    limit: { type: "integer" },
    mode: { type: "string", enum: ["read", "write"] },
    tags: { type: "array", items: { type: "string" }, maxItems: 2 },
  },
  required: ["path"],
  additionalProperties: false,
};

describe("validateToolArguments", () => {
  test("a well-formed call passes", () => {
    expect(validateToolArguments({ path: "src/a.js", limit: 3, mode: "read", tags: ["x"] }, SCHEMA)).toBeNull();
  });

  test("a missing required field is named", () => {
    expect(validateToolArguments({ limit: 2 }, SCHEMA)).toBe("arguments.path is required");
  });

  test("an unknown field is refused when additionalProperties is false", () => {
    expect(validateToolArguments({ path: "a", nope: 1 }, SCHEMA)).toBe("arguments.nope is not allowed");
  });

  test("wrong scalar type is named with its path", () => {
    expect(validateToolArguments({ path: 5 }, SCHEMA)).toBe("arguments.path must be string");
  });

  test("a non-integer where integer is declared is refused", () => {
    expect(validateToolArguments({ path: "a", limit: 1.5 }, SCHEMA)).toBe("arguments.limit must be an integer");
  });

  test("enum membership is enforced", () => {
    expect(validateToolArguments({ path: "a", mode: "append" }, SCHEMA)).toBe(
      "arguments.mode must be one of read, write",
    );
  });

  test("array item type and length limits are enforced", () => {
    expect(validateToolArguments({ path: "a", tags: ["x", "y", "z"] }, SCHEMA)).toBe(
      "arguments.tags must have at most 2 item(s)",
    );
    expect(validateToolArguments({ path: "a", tags: [1] }, SCHEMA)).toBe("arguments.tags[0] must be string");
  });

  test("no schema means no opinion", () => {
    expect(validateToolArguments({ anything: true }, null)).toBeNull();
  });
});

describe("wrapToolsWithArgumentValidation", () => {
  const tool = {
    description: "demo",
    inputSchema: { jsonSchema: SCHEMA },
    execute: async (input) => ({ ran: true, input }),
  };

  test("warn mode runs the tool anyway and logs what would have been rejected", async () => {
    const logs = [];
    const wrapped = wrapToolsWithArgumentValidation(
      { demo: tool },
      {
        mode: "warn",
        logger: { warn: (m) => logs.push(m) },
      },
    );
    const res = await wrapped.demo.execute({ limit: 1 });
    expect(res.ran).toBe(true);
    expect(logs[0]).toContain("WOULD REJECT");
    expect(logs[0]).toContain("arguments.path is required");
  });

  test("enforce mode refuses the call and tells the model what to fix", async () => {
    const wrapped = wrapToolsWithArgumentValidation({ demo: tool }, { mode: "enforce", logger: { warn() {} } });
    const res = await wrapped.demo.execute({ limit: 1 });
    expect(res.error).toContain("Invalid arguments");
    expect(res.error).toContain("path is required");
  });

  test("a valid call is passed through untouched in both modes", async () => {
    for (const mode of ["warn", "enforce"]) {
      const wrapped = wrapToolsWithArgumentValidation({ demo: tool }, { mode, logger: { warn() {} } });
      const res = await wrapped.demo.execute({ path: "src/a.js" });
      expect(res.ran).toBe(true);
    }
  });

  test("tools without execute are left alone", () => {
    const wrapped = wrapToolsWithArgumentValidation({ x: { description: "noop" } });
    expect(wrapped.x.description).toBe("noop");
  });

  test("validateCall reports the tool name", () => {
    expect(validateCall("write_file", tool, {})).toBe("write_file: arguments.path is required");
  });
});
