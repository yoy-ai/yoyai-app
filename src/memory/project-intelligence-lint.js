// [AME u305 seam-1] Static-analysis lint family lifted byte-verbatim from project-intelligence.js
// (host 1185L -> ~792L). Grafted onto ProjectIntelligence.prototype via descriptor copy,
// preserving `this` semantics. Zero module-level dependencies (asserted at surgery time).
"use strict";

// [2026-11-04] The seam claimed "zero module-level dependencies" but the lint
// methods read the filesystem (fs.readdirSync / path.extname). Without these the
// first project-intelligence lint pass died with ReferenceError: path is not defined.
const fs = require("fs");
const path = require("path");

const _pluginWarned = new Set();

function _warnOptionalOnce(label, err) {
  if (_pluginWarned.has(label)) return;
  _pluginWarned.add(label);
  console.warn("[project-intelligence:936]", label, "unavailable:", err.message);
}

class ProjectIntelligenceLint {
  _detectLanguage(ext) {
    const map = {
      ".js": "javascript",
      ".jsx": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".ts": "typescript",
      ".tsx": "typescript",
      ".py": "python",
      ".go": "go",
      ".rs": "rust",
      ".java": "java",
      ".json": "json",
      ".css": "css",
      ".html": "html",
    };
    return map[ext] || "unknown";
  }

  _analyzeJS(code, result, options) {
    let ast;
    try {
      const acorn = require("acorn");
      ast = acorn.parse(code, {
        ecmaVersion: 2024,
        sourceType: code.includes("import ") || code.includes("export ") ? "module" : "script",
        locations: true,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
      });
    } catch (e) {
      // Fallback: regex extraction if AST fails
      this._analyzeGeneric(code, result);
      result.note = "AST parse failed (" + e.message + "), used regex fallback";
      return;
    }

    const walk = (node, parent = null) => {
      if (!node || typeof node !== "object") return;
      if (parent) node._parent = parent;

      // Imports
      if (node.type === "ImportDeclaration") {
        const specifiers = (node.specifiers || []).map((s) => {
          if (s.type === "ImportDefaultSpecifier") return s.local.name;
          if (s.type === "ImportNamespaceSpecifier") return "* as " + s.local.name;
          if (s.type === "ImportSpecifier") return s.imported.name;
          return "?";
        });
        result.imports.push({
          source: node.source.value,
          specifiers,
          line: node.loc.start.line,
        });
      }

      // Exports
      if (node.type === "ExportNamedDeclaration") {
        if (node.declaration) {
          if (node.declaration.type === "FunctionDeclaration") {
            result.exports.push({ name: node.declaration.id.name, type: "function", line: node.loc.start.line });
          } else if (node.declaration.type === "ClassDeclaration") {
            result.exports.push({ name: node.declaration.id.name, type: "class", line: node.loc.start.line });
          } else if (node.declaration.type === "VariableDeclaration") {
            for (const d of node.declaration.declarations) {
              result.exports.push({ name: d.id.name, type: "variable", line: node.loc.start.line });
            }
          }
        }
      }
      if (node.type === "ExportDefaultDeclaration") {
        result.exports.push({ name: "default", type: "default", line: node.loc.start.line });
      }

      // Functions
      if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
        this._walkFunctionEntry(node, code, result);
      }

      // Object literal methods (e.g., { execute: async (args) => {} })
      if (
        node.type === "Property" &&
        node._parent?.type === "ObjectExpression" &&
        node.value?.type === "ArrowFunctionExpression"
      ) {
        this._walkObjectMethodEntry(node, code, result);
      }

      // Classes
      if (["ClassDeclaration", "ClassExpression"].includes(node.type)) {
        this._walkClassEntry(node, result);
      }

      // Recurse
      for (const key of Object.keys(node)) {
        if (key.startsWith("_")) continue; // skip internal props
        const child = node[key];
        if (Array.isArray(child)) {
          child.forEach((ch) => walk(ch, node));
        } else if (child && typeof child === "object" && child.type) {
          walk(child, node);
        }
      }
    };

    walk(ast);
  }

  _walkFunctionEntry(node, code, result) {
    const name = node.id?.name || (node._parent?.type === "VariableDeclarator" ? node._parent.id.name : "<anonymous>");
    if (name && name !== "<anonymous>") {
      const params = (node.params || []).map((p) => {
        if (p.type === "Identifier") return p.name;
        if (p.type === "AssignmentPattern") return p.left.name + "=";
        if (p.type === "RestElement") return "..." + p.argument.name;
        return "?";
      });
      const body = node.body;
      const bodyText = body.type === "BlockStatement" ? code.slice(body.start, body.end) : "";
      const complexity = this._cyclomaticComplexity(bodyText);
      result.functions.push({
        name,
        params,
        line: node.loc?.start?.line || 0,
        endLine: node.loc?.end?.line || 0,
        async: node.async || false,
        complexity,
        lines: (node.loc?.end?.line || 0) - (node.loc?.start?.line || 0) + 1,
      });
    }
  }

  _walkClassEntry(node, result) {
    const className = node.id?.name || "<anonymous>";
    const methods = [];
    const properties = [];
    for (const m of node.body?.body || []) {
      if (m.type === "MethodDefinition") {
        const params = (m.value.params || []).map((p) => (p.type === "Identifier" ? p.name : "?"));
        methods.push({
          name: m.key.name,
          static: m.static || false,
          kind: m.kind,
          params,
          line: m.loc?.start?.line || 0,
        });
      }
      if (m.type === "PropertyDefinition") {
        properties.push({
          name: m.key.name,
          static: m.static || false,
          line: m.loc?.start?.line || 0,
        });
      }
    }
    result.classes.push({
      name: className,
      methods,
      properties,
      line: node.loc?.start?.line || 0,
      superClass: node.superClass?.name || null,
    });
  }

  _walkObjectMethodEntry(node, code, result) {
    const name = node.key?.name || node.key?.value;
    if (name && ["execute", "handle", "run", "process", "init", "start", "main"].includes(name)) {
      result.functions.push({
        name: name,
        params: [],
        line: node.loc?.start?.line || 0,
        async: true,
        complexity: this._cyclomaticComplexity(code.slice(node.value.start, node.value.end)),
        lines: (node.loc?.end?.line || 0) - (node.loc?.start?.line || 0) + 1,
      });
    }
  }

  _analyzePython(code, result) {
    const lines = code.split("\n");
    /*
     * SECURITY NOTE (T2-BC wave-17): eslint security/detect-unsafe-regex flags
     * the 3 Python line-parsers below (L194-L196). All three are MEASURED
     * LINEAR, not assumed bounded.
     *
     * Why they are linear, structurally:
     *  - funcRegex / classRegex: the only nested quantifier is the optional
     *    prefix group. It is entered across a mandatory literal (`async` /
     *    `class`), and `[^)]*` cannot cross a `)`, so the optional group has a
     *    single feasible parse per start position. Backtracking is bounded by
     *    the literal-anchored prefix, not by input length.
     *  - importRegex: the optional `from` branch starts with the mandatory
     *    literal `from`, and `\S+` is disjoint from the following `\s+`; a
     *    whitespace run therefore has exactly one split point.
     *
     * Measured (adversarial shapes x 8/16/32/64/128/256KB, best-of-9,
     * doubling-size ratio; linear == 2.0):
     *    funcRegex  ' '*N+'async x':        1.91,2.00,1.90,1.99,2.00 -> LINEAR
     *    classRegex 'class '+'a'*N+'('*N:   2.07,1.97,2.00,1.99,1.91 -> LINEAR
     *    importRegex ' '*N+'from '+'a'*N+' ': 2.05,2.00,1.99,1.93,1.93 -> LINEAR
     *    absolute at 256KB: 0.32ms / 0.43ms / 0.61ms
     *  -> no super-linear behaviour up to 256KB, orders of magnitude larger
     *     than a real source line.
     *
     * Input is one line of a source file (code.split('\n')), and results are
     * only used to build a lint report. Scoped disables only; rule stays on
     * repo-wide.
     */
    // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; optional group entered across mandatory literal `async`. See SECURITY NOTE above
    const funcRegex = /^\s*(async\s+)?def\s+(\w+)\s*\(([^)]*)\):/;
    // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; `[^)]*` cannot cross `)`, one parse per prefix. See SECURITY NOTE above
    const classRegex = /^\s*class\s+(\w+)(?:\(([^)]*)\))?:/;
    // eslint-disable-next-line security/detect-unsafe-regex -- measured linear x2.00 per doubling to 256KB; `from` branch literal-anchored, `\S+` disjoint from `\s+`. See SECURITY NOTE above
    const importRegex = /^\s*(?:from\s+(\S+)\s+)?import\s+(.+)/;

    let currentClass = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let m;
      if ((m = line.match(funcRegex))) {
        const params = m[3]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        result.functions.push({
          name: m[2],
          params,
          async: !!m[1],
          line: i + 1,
          complexity: this._cyclomaticComplexity(lines.slice(i, Math.min(i + 50, lines.length)).join("\n")),
        });
        if (currentClass) currentClass.methods.push({ name: m[2], params, line: i + 1 });
      } else if ((m = line.match(classRegex))) {
        currentClass = { name: m[1], superClass: m[2] || null, methods: [], properties: [], line: i + 1 };
        result.classes.push(currentClass);
      } else if ((m = line.match(importRegex))) {
        result.imports.push({
          source: m[1] || "builtins",
          specifiers: m[2].split(",").map((s) => s.trim()),
          line: i + 1,
        });
        currentClass = null;
      } else if (line.trim() && !line.startsWith(" ") && !line.startsWith("#")) {
        currentClass = null;
      }
    }
  }

  _analyzeGeneric(code, result) {
    const lines = code.split("\n");
    const funcRegex = /(?:function|func|def|fn)\s+(\w+)\s*\(/g;
    const classRegex = /(?:class|struct|interface|type)\s+(\w+)/g;
    const importRegex = /(?:import|require|include|use)\s+["'`]?([^"'`\s;]+)/g;
    let m;
    while ((m = funcRegex.exec(code))) {
      const line = code.slice(0, m.index).split("\n").length;
      result.functions.push({ name: m[1], line, complexity: 1 });
    }
    while ((m = classRegex.exec(code))) {
      const line = code.slice(0, m.index).split("\n").length;
      result.classes.push({ name: m[1], methods: [], properties: [], line });
    }
    while ((m = importRegex.exec(code))) {
      const line = code.slice(0, m.index).split("\n").length;
      result.imports.push({ source: m[1], specifiers: [], line });
    }
  }

  _cyclomaticComplexity(code) {
    const branches = (code.match(/\b(?:if|while|for|case|catch)\b|&&|\|\|/g) || []).length;
    return branches + 1;
  }

  // ─────────────────────────────────────────────────────────────
  // lintCode — ESLint v10 flat config + security + sonarjs
  // ════════════════════════════════════════════════════════════
  async lintCode(filePath, options = {}) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { success: false, error: "File not found: " + resolved };
    }

    const ext = path.extname(resolved).toLowerCase();
    if (![".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"].includes(ext)) {
      return { success: false, error: "Linting only supports JS/TS files. Got: " + ext };
    }

    const code = fs.readFileSync(resolved, "utf8");

    try {
      const { Linter } = require("eslint");
      const linter = new Linter({ configType: "flat" });

      // Load security + sonarjs plugins (optional; explicit literals — no dynamic require)
      const plugins = {};
      try {
        plugins.security = require("eslint-plugin-security");
      } catch (e) {
        _warnOptionalOnce("security", e);
      }
      try {
        plugins.sonarjs = require("eslint-plugin-sonarjs");
      } catch (e) {
        _warnOptionalOnce("sonarjs", e);
      }

      const rules = {
        // Core correctness
        "no-eval": "error",
        "no-implied-eval": "error",
        "no-var": "error",
        "prefer-const": "warn",
        "no-unused-vars": "warn",
        "no-undef": "error",
        "no-cond-assign": "error",
        "no-debugger": "error",
        "no-dupe-keys": "error",
        "no-duplicate-case": "error",
        "no-empty": "warn",
        "no-irregular-whitespace": "error",
        "no-redeclare": "error",
        "no-sparse-arrays": "warn",
        "no-unreachable": "error",
        "use-isnan": "error",
        "valid-typeof": "error",
        eqeqeq: ["warn", "smart"],
        "no-constant-condition": "warn",
        "no-fallthrough": "error",
        "no-inner-declarations": "warn",
        "no-loop-func": "warn",
        "no-mixed-spaces-and-tabs": "error",
        "no-shadow": "warn",
        "no-shadow-restricted-names": "error",
        // Security (if plugin available)
        ...(plugins.security
          ? {
              "security/detect-eval-with-expression": "error",
              "security/detect-object-injection": "warn",
              "security/detect-non-literal-regexp": "warn",
              "security/detect-non-literal-fs-filename": "warn",
              "security/detect-pseudoRandomBytes": "warn",
            }
          : {}),
        // Quality (if sonarjs available)
        ...(plugins.sonarjs
          ? {
              "sonarjs/no-all-duplicated-branches": "warn",
              "sonarjs/no-collection-size-mischeck": "warn",
              "sonarjs/no-empty-collection": "warn",
              "sonarjs/no-identical-functions": "warn",
              "sonarjs/no-inverted-boolean-check": "warn",
              "sonarjs/no-redundant-boolean": "warn",
              "sonarjs/no-small-switch": "off",
            }
          : {}),
      };

      const config = [
        {
          plugins,
          languageOptions: {
            ecmaVersion: 2024,
            sourceType: code.includes("import ") || code.includes("export ") ? "module" : "script",
            globals: {
              // Node.js globals
              require: "readonly",
              module: "readonly",
              exports: "readonly",
              process: "readonly",
              console: "readonly",
              Buffer: "readonly",
              __dirname: "readonly",
              __filename: "readonly",
              setTimeout: "readonly",
              setInterval: "readonly",
              clearTimeout: "readonly",
              clearInterval: "readonly",
              URL: "readonly",
              // Browser globals (for renderer files)
              window: "readonly",
              document: "readonly",
              navigator: "readonly",
              fetch: "readonly",
            },
          },
          rules,
        },
      ];

      // Add TypeScript parser for .ts files
      if ([".ts", ".tsx"].includes(ext)) {
        try {
          const tsParser = require("@typescript-eslint/parser");
          config[0].languageOptions.parser = tsParser;
        } catch (e) {
          _warnOptionalOnce("ts-parser", e); // fallback: parse as JS
        }
      }

      const messages = linter.verify(code, config);

      const findings = messages.map((m) => ({
        line: m.line,
        column: m.column,
        severity: m.severity === 2 ? "error" : "warning",
        rule: m.ruleId || "unknown",
        message: m.message,
        fixable: !!m.fix,
      }));

      const errors = findings.filter((f) => f.severity === "error");
      const warnings = findings.filter((f) => f.severity === "warning");

      return {
        success: true,
        file: filePath,
        language: this._detectLanguage(ext),
        totalFindings: findings.length,
        errors: errors.length,
        warnings: warnings.length,
        findings: options.maxFindings ? findings.slice(0, options.maxFindings) : findings,
        clean: findings.length === 0,
        pluginsUsed: Object.keys(plugins),
      };
    } catch (e) {
      return { success: false, error: "Lint failed: " + e.message, file: filePath };
    }
  }
}

function applyProjectIntelligenceLint(Host) {
  Object.defineProperties(Host.prototype, Object.getOwnPropertyDescriptors(ProjectIntelligenceLint.prototype));
}

module.exports = { applyProjectIntelligenceLint };
