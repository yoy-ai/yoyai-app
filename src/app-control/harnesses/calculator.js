/**
 * AppControl Harness: Calculator (cross-platform)
 *
 * macOS:  Controls Calculator.app via open -a + osascript fallback.
 * Windows: Opens calc.exe via start + PowerShell fallback.
 * Both:   Primary evaluation via Python safe-eval for precision.
 *
 * Strategy:
 *  1. Sanitize expression (whitelist: digits, operators, parens only)
 *  2. Open native calculator app visually so user sees the action
 *  3. Evaluate via Python safe-eval for precision (avoids AppleScript int-only division)
 *  4. Return formatted result
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);

const isWin = process.platform === "win32";
const isMac = process.platform === "darwin";

// Safe expression: digits, spaces, operators, parens, dot, e (for sci notation)
const SAFE_EXPR = /^[\d\s+\-*/.()eE%]+$/;

/**
 * Evaluate a math expression using native Calculator + Python.
 * @param {object} args
 * @param {string} args.expression - e.g. "847 * 293" or "(15 + 3) / 2"
 * @returns {Promise<string>}
 */
async function useCalculator({ expression }) {
  if (!expression || typeof expression !== "string") {
    return "[Calculator] No expression provided.";
  }

  // Normalise: replace × ÷ with * /
  const expr = expression
    .trim()
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\^/g, "**") // 2^3 → 2**3 (Python power)
    .replace(/,/g, ""); // strip thousands separators

  // Safety gate — only allow safe characters
  if (!SAFE_EXPR.test(expr)) {
    return `[Calculator] Expression blocked for safety: "${expression}"\nOnly numbers and operators (+, -, *, /, (, ), %) are allowed.`;
  }

  let result = null;
  let openedApp = false;
  const appLabel = isWin ? "Calculator" : "Calculator.app";

  // ── Step 1: Open native calculator app (visual feedback) ──
  try {
    if (isWin) {
      await execAsync("start calc", { timeout: 3000 });
    } else {
      await execAsync("open -a Calculator", { timeout: 3000 });
    }
    openedApp = true;
  } catch (_) {
    // Non-fatal — Calculator might not be installed or display not available
  }

  // ── Step 2: Evaluate via Python (precise, handles float + %) ──
  try {
    const pythonScript = [
      "import decimal",
      "decimal.getcontext().prec = 28",
      "import math",
      `result = eval("${expr.replace(/"/g, '\\"')}", {"__builtins__": {}}, {`,
      `  "abs": abs, "round": round, "int": int, "float": float,`,
      `  "pow": pow, "sqrt": math.sqrt, "pi": math.pi, "e": math.e`,
      "})",
      "if isinstance(result, float) and result == int(result):",
      "  print(int(result))",
      "else:",
      "  print(result)",
    ].join("\n");

    const pyCmd = isWin ? "python" : "python3";
    const { stdout, stderr } = await execAsync(`${pyCmd} -c '${pythonScript.replace(/'/g, "'\\''")}'`, {
      timeout: 8000,
    });
    if (stderr && !stdout) throw new Error(stderr.trim());
    result = stdout.trim();
  } catch (pyErr) {
    // ── Fallback: platform-native eval ──
    try {
      if (isWin) {
        // Windows: PowerShell math
        // APPCON-02 fix: proper [Math]::Pow conversion (old "Pow($1,$2)" literal had no capture groups → PS parse error on **)
        const psExpr = _powToPowerShell(expr);
        const { stdout } = await execAsync(`powershell -NoProfile -Command "[Console]::Out.WriteLine(${psExpr})"`, {
          timeout: 5000,
        });
        result = stdout.trim();
      } else {
        // macOS: AppleScript integer math
        const asExpr = expr.replace(/\*\*/g, "^"); // Python power → AS
        const { stdout } = await execAsync(`osascript -e 'return (${asExpr})'`, { timeout: 5000 });
        result = stdout.trim();
      }
    } catch (asErr) {
      return `[Calculator] Could not evaluate "${expression}".\nPython error: ${pyErr.message}`;
    }
  }

  // ── Step 3: Format response ──
  const appLine = openedApp ? `\n_(${appLabel} opened)_` : "";
  return `🧮 **${expression} = ${result}**${appLine}`;
}

/**
 * Tool schema — OpenAI function calling format
 */
const schema = {
  type: "function",
  function: {
    name: "use_calculator",
    description:
      "Perform arithmetic and math calculations using the built-in Calculator app. Use for any numeric computation: addition, subtraction, multiplication, division, percentages, powers.",
    parameters: {
      type: "object",
      properties: {
        expression: {
          type: "string",
          description:
            'Math expression to evaluate. Examples: "847 * 293", "(15 + 3) / 2", "15% of 200", "2 ** 10", "sqrt(144)"',
        },
      },
      required: ["expression"],
    },
  },
};

// ── T2-BC: linear "a**b" → "[Math]::Pow(a,b)" rewrite ──
// The previous regex `(\d+(?:\.\d+)?)\*\*(\d+(?:\.\d+)?)` rescanned the tail of the
// string from every digit start position: a 64KB literal with no "**" cost 1.55s
// (doubling ratio 4.0 = quadratic), i.e. a calculator expression could wedge the
// event loop. This scanner is a single forward pass with no backtracking at all.
function _numStartLeft(s, end) {
  let i = end;
  while (i > 0 && s[i - 1] >= "0" && s[i - 1] <= "9") i--;
  if (i > 0 && s[i - 1] === ".") {
    let j = i - 1;
    while (j > 0 && s[j - 1] >= "0" && s[j - 1] <= "9") j--;
    if (j < i - 1) i = j;
  }
  return i;
}

function _numEndRight(s, start) {
  let i = start;
  while (i < s.length && s[i] >= "0" && s[i] <= "9") i++;
  if (i > start && i + 1 < s.length && s[i] === "." && s[i + 1] >= "0" && s[i + 1] <= "9") {
    i += 1;
    while (i < s.length && s[i] >= "0" && s[i] <= "9") i++;
  }
  return i;
}

function _powToPowerShell(expr) {
  let out = "";
  let i = 0;
  for (;;) {
    const p = expr.indexOf("**", i);
    if (p === -1) {
      out += expr.slice(i);
      return out;
    }
    const leftStart = _numStartLeft(expr, p);
    const rightEnd = _numEndRight(expr, p + 2);
    // Same acceptance rule as the old regex: both operands must be numeric literals
    // (`\d+(?:\.\d+)?`, which can never end on the dot — that is what rejects "5.**2"),
    // and a literal already consumed by a previous match is not reused.
    if (p > 0 && expr[p - 1] === ".") {
      out += expr.slice(i, p + 2);
      i = p + 2;
      continue;
    }
    if (leftStart >= p || leftStart < i || rightEnd === p + 2) {
      out += expr.slice(i, p + 2);
      i = p + 2;
      continue;
    }
    out += `${expr.slice(i, leftStart)}[Math]::Pow(${expr.slice(leftStart, p)},${expr.slice(p + 2, rightEnd)})`;
    i = rightEnd;
  }
}

// Wiring contract (index.js _buildHarnesses): the executor is the first
// function-valued export key; the display name is the id capitalised
// ("calculator" → "Calculator"). The 2026-08-25 dead-code sweep emptied this
// to `{}` → `Object.keys(harness).find(fn)` returned undefined → the built-in
// Calculator harness silently never registered. Keep the function exported.
module.exports = { use_calculator: useCalculator, schema };
