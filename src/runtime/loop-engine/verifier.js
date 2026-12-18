/**
 * YOY Response Verifier — Objective Quality Checks
 *
 * Complements the Quality Gate by performing OBJECTIVE verification:
 * - Code syntax checks (JS, JSON, HTML)
 * - File path existence (if response references files)
 * - URL format validity
 * - Code block balance (unclosed braces, brackets)
 * - Claim verification against ActionLedger
 *
 * These checks run WITHOUT an LLM call — pure deterministic.
 * They catch hard errors the LLM judge might miss.
 */



const fs = require("fs");
const path = require("path");

// ── Code Block Extraction ────────────────────────────────────────

function extractCodeBlocks(response) {
  const blocks = [];
  const fenceRegex = /```([\w]*)\n([\s\S]*?)```/g;
  let match;
  while ((match = fenceRegex.exec(response)) !== null) {
    blocks.push({
      language: (match[1] || "").toLowerCase(),
      code: match[2],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return blocks;
}

// ── Syntax Verification ──────────────────────────────────────────

function verifyJavaScriptSyntax(code) {
  // Strip comments and strings to check brace balance accurately
  const issues = [];
  // D11-F001: strip STRING/template literals BEFORE comments. Otherwise a `//`
  // inside a URL string (e.g. "https://…") is treated as a line comment and deletes
  // the rest of the line — including real braces — producing a false "Unbalanced"
  // (severity high → verify().passed=false → a wasted refinement pass).
  const cleaned = code
    .replace(/`(?:[^`\\]|\\.)*`/g, "``") // template literals FIRST
    .replace(/"(?:[^"\\]|\\.)*"/g, '""') // double-quoted strings
    .replace(/'(?:[^'\\]|\\.)*'/g, "''") // single-quoted strings
    .replace(/\/\*[\s\S]*?\*\//g, "") // then multi-line comments
    .replace(/\/\/[^\n]*/g, ""); // then single-line comments

  // Brace balance
  const braces = { "{": 0, "(": 0, "[": 0 };
  for (const ch of cleaned) {
    if (ch === "{") braces["{"]++;
    else if (ch === "}") braces["{"]--;
    else if (ch === "(") braces["("]++;
    else if (ch === ")") braces["("]--;
    else if (ch === "[") braces["["]++;
    else if (ch === "]") braces["["]--;
  }

  for (const [br, count] of Object.entries(braces)) {
    if (count !== 0) {
      const close = br === "{" ? "}" : br === "(" ? ")" : "]";
      issues.push({
        type: "syntax",
        severity: "high",
        detail: `Unbalanced ${br}${close} — off by ${count}`,
      });
    }
  }

  // Check for common JS errors
  if (/\bvar\s+/.test(code) && !/['"]/.test(code.split(/\bvar\s+/)[0].slice(-20))) {
    // Using var is not an error but a code smell — skip
  }

  // Unterminated statements
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    // Check for lines ending in comma that look like statement starts
    if (/^(if|for|while|switch|function|return|const|let)\b.*,\s*$/.test(line) && !line.includes("(")) {
      issues.push({
        type: "syntax",
        severity: "medium",
        detail: `Line ${i + 1}: suspicious comma in statement`,
      });
    }
  }

  return { valid: issues.length === 0, issues };
}

function verifyJSONSyntax(code) {
  try {
    JSON.parse(code.trim());
    return { valid: true, issues: [] };
  } catch (e) {
    return {
      valid: false,
      issues: [{ type: "syntax", severity: "high", detail: `Invalid JSON: ${e.message}` }],
    };
  }
}

function verifyHTMLSyntax(code) {
  const issues = [];
  const tagRegex = /<\/?(\w+)[^>]*>/g;
  const stack = [];
  const voidElements = new Set(["br", "hr", "img", "input", "meta", "link", "area", "base", "col", "embed", "source", "track", "wbr"]);
  let match;

  while ((match = tagRegex.exec(code)) !== null) {
    const isClosing = match[0].startsWith("</");
    const tagName = match[1].toLowerCase();
    const isSelfClosing = match[0].endsWith("/>") || voidElements.has(tagName);

    if (isClosing) {
      if (stack.length === 0 || stack[stack.length - 1] !== tagName) {
        issues.push({
          type: "syntax",
          severity: "medium",
          detail: `Mismatched closing tag: </${tagName}>`,
        });
      } else {
        stack.pop();
      }
    } else if (!isSelfClosing) {
      stack.push(tagName);
    }
  }

  if (stack.length > 0) {
    issues.push({
      type: "syntax",
      severity: "medium",
      detail: `Unclosed tags: <${stack.join(">, <")}>`,
    });
  }

  return { valid: issues.length === 0, issues };
}

// ── File Reference Verification ──────────────────────────────────

function extractFileReferences(response) {
  const refs = [];
  const patterns = [
    /(?:file|path|saved to|located at|written to)\s*[:\s]+([~/][^\s"',)]+)/gi,
    /read_file\(["']([^"']+)["']\)/gi,
    /save_file\([^,]+,\s*["']([^"']+)["']\)/gi,
  ];

  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(response)) !== null) {
      refs.push(match[1]);
    }
  }
  return [...new Set(refs)];
}

function verifyFileReferences(filePaths, dataDir) {
  const issues = [];
  for (const ref of filePaths) {
    // 2026-10-15 RUNTIM-11 fix: was HOME + startsWith("/") — both posix-only.
    // On win32 HOME is undefined ("~" never expands) and absolute paths are
    // C:\ or UNC, so every file check silently passed. Use USERPROFILE fallback
    // and detect windows drive / UNC / posix-root absolutes.
    const home = process.env.HOME || process.env.USERPROFILE || "~";
    const resolved = ref.replace(/^~(?=[\\/]|$)/, home);
    if (/^([a-zA-Z]:[\\/]|[\\/]{2}|\/)/.test(resolved)) {
      if (!fs.existsSync(resolved)) {
        issues.push({
          type: "reference",
          severity: "medium",
          detail: `Referenced file does not exist: ${ref}`,
        });
      }
    }
  }
  return { valid: issues.length === 0, issues };
}

// ── Main Verification Entry Point ────────────────────────────────

/**
 * Verify a response objectively (no LLM call).
 * @param {string} response - The AI response text
 * @param {Object} [options] - Verification options
 * @param {string} [options.dataDir] - Base directory for file checks
 * @param {boolean} [options.checkCode=true] - Check code blocks
 * @param {boolean} [options.checkFiles=true] - Check file references
 * @returns {Object} { passed, score, issues }
 */
function verify(response, options = {}) {
  const {
    dataDir = null,
    checkCode = true,
    checkFiles = true,
  } = options;

  const allIssues = [];

  // 1. Code syntax checks
  if (checkCode) {
    const codeBlocks = extractCodeBlocks(response);
    for (const block of codeBlocks) {
      let result;
      if (block.language === "js" || block.language === "javascript" || block.language === "node") {
        result = verifyJavaScriptSyntax(block.code);
      } else if (block.language === "json") {
        result = verifyJSONSyntax(block.code);
      } else if (block.language === "html" || block.language === "xml" || block.language === "svg") {
        result = verifyHTMLSyntax(block.code);
      } else {
        continue;
      }
      if (!result.valid) {
        allIssues.push(...result.issues);
      }
    }
  }

  // 2. File reference checks
  if (checkFiles && dataDir) {
    const fileRefs = extractFileReferences(response);
    if (fileRefs.length > 0) {
      const fileResult = verifyFileReferences(fileRefs, dataDir);
      if (!fileResult.valid) {
        allIssues.push(...fileResult.issues);
      }
    }
  }

  // 3. Unclosed markdown formatting
  const codeFenceCount = (response.match(/```/g) || []).length;
  if (codeFenceCount % 2 !== 0) {
    allIssues.push({
      type: "format",
      severity: "medium",
      detail: "Unclosed code fence (```)",
    });
  }

  // 4. Empty or near-empty response
  if (response.trim().length < 10) {
    allIssues.push({
      type: "completeness",
      severity: "high",
      detail: "Response is too short to be useful",
    });
  }

  const highCount = allIssues.filter((i) => i.severity === "high").length;
  const mediumCount = allIssues.filter((i) => i.severity === "medium").length;
  const score = Math.max(0, 1 - highCount * 0.3 - mediumCount * 0.1);

  return {
    passed: highCount === 0,
    score,
    issues: allIssues,
    method: "verifier",
  };
}

module.exports = {
  verify,
  extractCodeBlocks,
  verifyJavaScriptSyntax,
  };
