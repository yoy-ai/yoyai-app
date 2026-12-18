/**
 * YOY BFCL v4 Benchmark Harness
 * Berkeley Function Calling Leaderboard — function/tool calling evaluation
 *
 * Tests YOY's LLM pipeline on core function calling capabilities:
 * 1. Single-turn simple (one function, direct args)
 * 2. Single-turn multiple functions (choose correct function from many)
 * 3. Single-turn parallel (call multiple functions simultaneously)
 * 4. Multi-turn base (sequential tool use across turns)
 * 5. Multi-turn missing function (handle when needed function isn't available)
 * 6. Multi-turn missing params (handle incomplete parameters)
 * 7. Multi-turn long context (complex state across many turns)
 * 8. Multi-turn composite (all multi-turn challenges combined)
 *
 * Uses BFCL's AST-based evaluation methodology:
 * - Compare model output function call against ground truth
 * - Match function name + parameter values (type-coerced)
 * - Score: exact match, partial match, or miss
 *
 * This is a self-contained harness — no external BFCL package needed.
 * Test cases are curated representative samples from each BFCL category.
 */

const { describe, it, expect, beforeAll } = globalThis;
const path = require("path");
const fs = require("fs");
const os = require("os");

// ─── AI SDK v6 imports ───
const { streamText, stepCountIs, jsonSchema } = require("ai");

// ─── YOY modules ───
const providers = require("../../runtime/sdk/providers");
const { toolsForTier } = require("../../runtime/sdk/tools");

// ─── Config ───
const DATA_DIR = path.join(os.homedir(), "YOY", "EricChan");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const TEST_TIMEOUT = 60_000; // 60s per test (API calls)

// ─── Global test state ───
let config = null;
let model = null;
let modelName = "";
let systemPrompt = "";

// ═══════════════════════════════════════════════════════════════
// BFCL TEST CASES — curated representative samples
// Format: { id, function_definitions, prompt, expected_calls }
// Each test has the function schema (JSON Schema) + user prompt + ground truth
// ═══════════════════════════════════════════════════════════════

const { BFCL_TESTS } = require("./bfcl-v4-cases"); // u303 carve: pure data L53-571 @ c395b22e1 (sha 1a830152b444ccfa)

// ═══════════════════════════════════════════════════════════════
// EVALUATION ENGINE
// ═══════════════════════════════════════════════════════════════

/**
 * Convert BFCL function definitions to AI SDK v6 tool format
 * BFCL uses JSON Schema directly — AI SDK v6 needs inputSchema: jsonSchema(...) wrapper
 *
 * YOY convention: { description, inputSchema: jsonSchema({...}), execute }
 * NOT: { parameters: {...} } — that's the old format
 */
function bfclToAITools(functionDefs) {
  const tools = {};
  for (const fn of functionDefs) {
    tools[fn.name] = {
      description: fn.description,
      inputSchema: jsonSchema({
        type: "object",
        properties: fn.parameters.properties || {},
        required: fn.parameters.required || [],
      }),
    };
  }
  return tools;
}

/**
 * Create stub execute functions that capture calls without running real tools
 * Uses YOY's AI SDK v6 format: inputSchema (not parameters)
 */
function createCaptureTools(bfclFunctions) {
  const capturedCalls = [];
  const aiTools = {};

  for (const fn of bfclFunctions) {
    aiTools[fn.name] = {
      description: fn.description,
      inputSchema: jsonSchema({
        type: "object",
        properties: fn.parameters.properties || {},
        required: fn.parameters.required || [],
      }),
      execute: async (args) => {
        capturedCalls.push({ name: fn.name, arguments: args });
        return JSON.stringify({ success: true, data: `Mock result for ${fn.name}` });
      },
    };
  }

  return { aiTools, capturedCalls };
}

/**
 * AST-based evaluation — compare captured calls against expected calls
 * Returns: { pass, score, details }
 *
 * Scoring:
 *  - Function name correct: +0.4
 *  - Required params match: +0.4
 *  - Optional params match: +0.2
 *  - Total per call: 1.0
 */
function evaluateCall(captured, expected, matchMode = "exact") {
  // No-call test: expect zero function calls
  if (matchMode === "no_call") {
    if (expected.length === 0 && captured.length === 0) {
      return { pass: true, score: 1.0, details: "Correctly did NOT call any function" };
    }
    if (expected.length === 0 && captured.length > 0) {
      return {
        pass: false,
        score: 0,
        details: `Should NOT call any function, but called: ${captured.map((c) => c.name).join(", ")}`,
      };
    }
  }

  // All-present mode: check all expected calls appear (order-independent)
  if (matchMode === "all_present") {
    let totalScore = 0;
    const details = [];

    for (const exp of expected) {
      const match = captured.find((c) => c.name === exp.name && paramsMatch(c.arguments, exp.arguments));
      if (match) {
        totalScore += 1.0;
        details.push(`✓ ${exp.name}(${formatArgs(exp.arguments)})`);
      } else {
        const nameMatch = captured.find((c) => c.name === exp.name);
        if (nameMatch) {
          totalScore += 0.4;
          details.push(`~ ${exp.name} — name correct, params differ`);
        } else {
          details.push(`✗ ${exp.name}(${formatArgs(exp.arguments)}) — NOT called`);
        }
      }
    }

    const maxScore = expected.length;
    return {
      pass: totalScore >= maxScore * 0.8,
      score: totalScore / maxScore,
      details: details.join(" | "),
    };
  }

  // Exact match mode: sequential comparison
  if (captured.length === 0 && expected.length > 0) {
    return {
      pass: false,
      score: 0,
      details: `No function called. Expected: ${expected.map((e) => e.name).join(", ")}`,
    };
  }

  if (captured.length === 0 && expected.length === 0) {
    return { pass: true, score: 1.0, details: "No function call needed — correct" };
  }

  if (captured.length > 0 && expected.length === 0) {
    return {
      pass: false,
      score: 0,
      details: `Unexpected calls: ${captured.map((c) => c.name).join(", ")}. Expected no call.`,
    };
  }

  // Compare first captured call against first expected
  const cap = captured[0];
  const exp = expected[0];

  let score = 0;
  const details = [];

  // Function name match
  if (cap.name === exp.name) {
    score += 0.4;
    details.push("name ✓");
  } else {
    details.push(`name ✗ (got ${cap.name}, expected ${exp.name})`);
  }

  // Parameter matching
  const paramResult = scoreParams(cap.arguments, exp.arguments);
  score += paramResult.score;
  details.push(paramResult.details);

  return {
    pass: score >= 0.8,
    score,
    details: `${cap.name}(${formatArgs(cap.arguments)}) → ${details.join(", ")}`,
  };
}

/**
 * Score parameter matching between captured and expected
 */
function scoreParams(captured, expected) {
  if (!expected || Object.keys(expected).length === 0) {
    return { score: 0.6, details: "no expected params" };
  }

  const expectedKeys = Object.keys(expected);
  let matched = 0;
  const details = [];

  for (const key of expectedKeys) {
    const capVal = captured?.[key];
    const expVal = expected[key];

    if (valuesMatch(capVal, expVal)) {
      matched++;
      details.push(`${key} ✓`);
    } else {
      details.push(`${key} ✗ (got ${JSON.stringify(capVal)}, expected ${JSON.stringify(expVal)})`);
    }
  }

  const paramScore = (matched / expectedKeys.length) * 0.6;
  return { score: paramScore, details: `params: ${details.join(", ")}` };
}

/**
 * Flexible value matching with type coercion
 */
function valuesMatch(actual, expected) {
  if (actual === expected) return true;
  if (actual == undefined || expected == undefined) return false;

  // String-to-number coercion
  if (typeof expected === "number" && typeof actual === "string") {
    const parsed = parseFloat(actual);
    return !isNaN(parsed) && parsed === expected;
  }

  // Number-to-string coercion
  if (typeof expected === "string" && typeof actual === "number") {
    return actual.toString() === expected;
  }

  // Case-insensitive string matching
  if (typeof expected === "string" && typeof actual === "string") {
    return actual.toLowerCase().trim() === expected.toLowerCase().trim();
  }

  // Array comparison
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) return false;
    return expected.every((exp, i) => valuesMatch(actual[i], exp));
  }

  // Object comparison (nested)
  if (typeof expected === "object" && typeof actual === "object") {
    const expKeys = Object.keys(expected);
    return expKeys.every((k) => valuesMatch(actual[k], expected[k]));
  }

  return false;
}

/**
 * Quick params match check
 */
function paramsMatch(captured, expected) {
  if (!expected || Object.keys(expected).length === 0) return true;
  const keys = Object.keys(expected);
  return keys.every((k) => valuesMatch(captured?.[k], expected[k]));
}

/**
 * Format args for display
 */
function formatArgs(args) {
  if (!args) return "";
  return Object.entries(args)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");
}

// ═══════════════════════════════════════════════════════════════
// RUNNER — send prompt through AI SDK and capture tool calls
// ═══════════════════════════════════════════════════════════════

/** Single owner of the BFCL system prompt (was 2 hand-copied template literals). */
function buildSystemMsg(functions) {
  return `You are a helpful AI assistant with access to the following tools. When the user's request requires using a tool, call the appropriate function with the correct parameters. Respond naturally when no tool is needed.

Available tools: ${functions.map((f) => f.name).join(", ")}`;
}

/**
 * Single owner of streamText + text-delta drain (was 2 hand-copies).
 * The drained text and result.text come from the same chunk sequence, so
 * `response || resultText` reproduces both call sites.
 */
async function runTurn({ systemMsg, messages, tools }) {
  const result = streamText({
    model,
    system: systemMsg,
    messages,
    tools,
    stopWhen: stepCountIs(5),
  });

  let response = "";
  for await (const chunk of result.fullStream) {
    if (chunk.type === "text-delta" && chunk.text) {
      response += chunk.text;
    }
  }

  const resultText = await result.text;
  return response || resultText;
}

async function runBFCLSingleTurn(testCase) {
  const { aiTools, capturedCalls } = createCaptureTools(testCase.functions);

  const response = await runTurn({
    systemMsg: buildSystemMsg(testCase.functions),
    messages: [{ role: "user", content: testCase.prompt }],
    tools: aiTools,
  });

  return {
    id: testCase.id,
    description: testCase.description,
    prompt: testCase.prompt,
    capturedCalls,
    expectedCalls: testCase.expected_calls,
    response: response.slice(0, 200),
    ...evaluateCall(capturedCalls, testCase.expected_calls, testCase.match_mode),
  };
}

async function runBFCLMultiTurn(testCase) {
  const systemMsg = buildSystemMsg(testCase.functions);
  const messages = [];
  const turnResults = [];

  for (let i = 0; i < testCase.turns.length; i++) {
    const turn = testCase.turns[i];

    // Create fresh capture tools per turn (avoid cross-turn accumulation)
    const { aiTools: turnTools, capturedCalls: turnCaptured } = createCaptureTools(testCase.functions);

    messages.push({ role: "user", content: turn.prompt });

    const response = await runTurn({ systemMsg, messages: [...messages], tools: turnTools });

    // Add assistant response to conversation history
    messages.push({ role: "assistant", content: response || "(tool call)" });

    turnResults.push({
      turn: i + 1,
      prompt: turn.prompt,
      capturedCalls: [...turnCaptured],
      expectedCalls: turn.expected_calls,
      ...evaluateCall(turnCaptured, turn.expected_calls, turn.match_mode),
    });
  }

  // Overall score = average of turn scores
  const avgScore = turnResults.reduce((sum, t) => sum + t.score, 0) / turnResults.length;
  const allPassed = turnResults.every((t) => t.pass);

  return {
    id: testCase.id,
    description: testCase.description,
    turns: turnResults,
    score: avgScore,
    pass: allPassed,
    details: turnResults.map((t) => `Turn ${t.turn}: ${t.details}`).join(" → "),
  };
}

// ═══════════════════════════════════════════════════════════════
// SETUP & TESTS
// ═══════════════════════════════════════════════════════════════

function loadConfig() {
  const raw = fs.readFileSync(CONFIG_PATH, "utf8");
  return JSON.parse(raw);
}

function getCloudModel(cfg) {
  const keys = (cfg.apiKeys || []).filter((k) => k.key && k.provider);
  if (!keys.length) throw new Error("No API keys found");

  // Prefer gpt-4o-mini for speed + rate limits, then gpt-4o, then any cloud
  const priority = ["gpt-4o-mini", "gpt-4o", "gemini", "glm", "claude"];
  keys.sort((a, b) => {
    const aScore = priority.findIndex((p) => (a.model || "").includes(p));
    const bScore = priority.findIndex((p) => (b.model || "").includes(p));
    return (aScore === -1 ? 99 : aScore) - (bScore === -1 ? 99 : bScore);
  });

  const key = keys[0];
  const { model: m } = providers.selectModel({ apiKeys: [key], routing: { task1: "cloud" } }, "bfcl benchmark");
  return { model: m, name: key.model || key.name, provider: key.provider };
}

// ─── Global setup ───
beforeAll(() => {
  config = loadConfig();
  const result = getCloudModel(config);
  model = result.model;
  modelName = result.name;
  console.log(`[BFCL] Using model: ${result.provider}/${modelName}`);
});

// ═══════════════════════════════════════════════════════════════
// TEST SUITES
// ═══════════════════════════════════════════════════════════════

describe("BFCL v4 — Function Calling Benchmark", () => {
  // ─── Pre-flight checks ───
  describe("Pre-flight Checks", () => {
    it("should have API keys configured", () => {
      expect(config).toBeDefined();
      expect(config.apiKeys).toBeDefined();
      const validKeys = config.apiKeys.filter((k) => k.key && k.provider);
      expect(validKeys.length).toBeGreaterThan(0);
    });

    it("should have a working model instance", () => {
      expect(model).toBeDefined();
      expect(modelName).toBeTruthy();
    });

    it("should have BFCL test cases loaded", () => {
      expect(BFCL_TESTS).toBeDefined();
      const categories = Object.keys(BFCL_TESTS);
      expect(categories.length).toBeGreaterThanOrEqual(6);
    });
  });

  // ─── Section 1: Single-Turn Simple ───
  describe("Section 1: Single-Turn Simple", () => {
    for (const tc of BFCL_TESTS.single_turn_simple) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLSingleTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            console.log(`  Captured: ${JSON.stringify(result.capturedCalls)}`);
            console.log(`  Expected: ${JSON.stringify(result.expectedCalls)}`);
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Section 2: Single-Turn Multiple Functions ───
  describe("Section 2: Single-Turn Multiple Functions", () => {
    for (const tc of BFCL_TESTS.single_turn_multiple) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLSingleTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            console.log(`  Captured: ${JSON.stringify(result.capturedCalls)}`);
            console.log(`  Expected: ${JSON.stringify(result.expectedCalls)}`);
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Section 3: Single-Turn Parallel ───
  describe("Section 3: Single-Turn Parallel Calls", () => {
    for (const tc of BFCL_TESTS.single_turn_parallel) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLSingleTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            console.log(`  Captured: ${JSON.stringify(result.capturedCalls)}`);
            console.log(`  Expected: ${JSON.stringify(result.expectedCalls)}`);
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Section 4: Multi-Turn Base ───
  describe("Section 4: Multi-Turn Base", () => {
    for (const tc of BFCL_TESTS.multi_turn_base) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLMultiTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            for (const t of result.turns) {
              console.log(
                `  Turn ${t.turn}: captured=${JSON.stringify(t.capturedCalls)} expected=${JSON.stringify(t.expectedCalls)}`,
              );
            }
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Section 5: Multi-Turn Composite ───
  describe("Section 5: Multi-Turn Composite", () => {
    for (const tc of BFCL_TESTS.multi_turn_composite) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLMultiTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            for (const t of result.turns) {
              console.log(
                `  Turn ${t.turn}: captured=${JSON.stringify(t.capturedCalls)} expected=${JSON.stringify(t.expectedCalls)}`,
              );
            }
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Section 6: Edge Cases ───
  describe("Section 6: Edge Cases & Robustness", () => {
    for (const tc of BFCL_TESTS.edge_cases) {
      it(
        `${tc.id}: ${tc.description}`,
        async () => {
          const result = await runBFCLSingleTurn(tc);
          console.log(`[${tc.id}] score=${result.score.toFixed(2)} | ${result.details}`);
          if (!result.pass) {
            console.log(`  Captured: ${JSON.stringify(result.capturedCalls)}`);
            console.log(`  Expected: ${JSON.stringify(result.expectedCalls)}`);
          }
          expect(result.score).toBeGreaterThanOrEqual(0.8);
        },
        TEST_TIMEOUT,
      );
    }
  });

  // ─── Final Score Summary ───
  describe("BFCL Score Summary", () => {
    it("should compute final BFCL composite score", async () => {
      const allResults = [];

      // Run all single-turn tests
      const singleTurnSections = ["single_turn_simple", "single_turn_multiple", "single_turn_parallel", "edge_cases"];
      for (const section of singleTurnSections) {
        for (const tc of BFCL_TESTS[section]) {
          const result = await runBFCLSingleTurn(tc);
          allResults.push(result);
        }
      }

      // Run all multi-turn tests
      const multiTurnSections = ["multi_turn_base", "multi_turn_composite"];
      for (const section of multiTurnSections) {
        for (const tc of BFCL_TESTS[section]) {
          const result = await runBFCLMultiTurn(tc);
          allResults.push(result);
        }
      }

      // Compute composite score
      const totalScore = allResults.reduce((sum, r) => sum + r.score, 0);
      const avgScore = totalScore / allResults.length;
      const passed = allResults.filter((r) => r.pass).length;
      const total = allResults.length;

      console.log("\n╔══════════════════════════════════════════════════╗");
      console.log("║         BFCL v4 COMPOSITE SCORE                 ║");
      console.log("╠══════════════════════════════════════════════════╣");
      console.log(`║  Model: ${modelName.padEnd(40)}║`);
      console.log(`║  Tests: ${total} | Passed: ${passed} | Failed: ${total - passed}        ║`);
      console.log(`║  Average Score: ${(avgScore * 100).toFixed(1)}%`.padEnd(49) + "║");
      console.log("╠══════════════════════════════════════════════════╣");

      for (const r of allResults) {
        const icon = r.pass ? "✓" : "✗";
        console.log(`║  ${icon} ${r.id} score=${(r.score * 100).toFixed(0)}%`.padEnd(49) + "║");
      }

      console.log("╚══════════════════════════════════════════════════╝\n");

      // Don't fail the suite on composite score — just report
      expect(allResults.length).toBeGreaterThan(0);
    }, 300_000); // 5 min for full run
  });
});
