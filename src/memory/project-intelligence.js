/**
 * Project Intelligence — codebase analysis, search, and impact tracking.
 *
 * Provides:
 *   - analyze(dirPath, opts)        → project structure map (files, functions, exports)
 *   - query(projectId, question)    → natural-language lookup over cached analysis
 *   - impactAnalysis(projectId, fp) → what breaks if a file changes
 *   - searchCode(dirPath, pattern)  → regex/keyword search across project files
 *   - checkSyntax(filePath)         → syntax validation for JS/TS/Python/JSON
 *   - analyzeStructure(filePath)      → AST-based code structure extraction (functions, classes, imports, exports, complexity)
 *   - lintCode(filePath)             → ESLint v10 + security + sonarjs linting with actionable findings
 *
 * Designed to be lightweight — no embeddings, no external services.
 * Uses filesystem scanning + simple AST-like heuristics.
 */

const fs = require("fs");
const path = require("path");
const { execSync, execFileSync } = require("child_process");
const { regexPatternHint } = require("./regex-pattern-hint");

/**
 * Env for spawning a child with `process.execPath`.
 *
 * Inside Electron `process.execPath` is the Electron binary, NOT node. Spawning
 * it with a script path (`electron --check file.js` / `electron tsc.js …`) makes
 * Electron load that script as an APP: an ESM-syntax test file then dies with
 * "SyntaxError: Cannot use import statement outside a module" in an Electron
 * "Uncaught Exception" dialog (and a plain CJS file would actually EXECUTE).
 * ELECTRON_RUN_AS_NODE=1 makes the binary behave like plain node — --check
 * parses without running. No-op when running under real node (vitest).
 */
function _nodeChildEnv(extra = {}) {
  return { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...extra };
}

const MAX_FILES = 5000;
const MAX_FILE_SIZE = 512 * 1024; // 512KB
const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "__pycache__",
  ".cache",
  "vendor",
  "coverage",
  ".nyc_output",
  "tmp",
  "temp",
  ".vscode",
  ".idea",
  "Pods",
  "DerivedData",
]);
const CODE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".php",
  ".vue",
  ".svelte",
  ".mjs",
  ".cjs",
]);
const CONFIG_EXTENSIONS = new Set([".json", ".yaml", ".yml", ".toml", ".ini", ".env", ".xml"]);

class ProjectIntelligence {
  constructor() {
    this._projects = new Map(); // projectId → analysis cache
  }

  // ════════════════════════════════════════════════════════════
  // analyze — scan a project directory and build a structural map
  // ════════════════════════════════════════════════════════════
  async analyze(dirPath, opts = {}) {
    const resolved = path.resolve(dirPath);
    const projectName = opts.projectName || path.basename(resolved);
    const maxFiles = opts.maxFiles || MAX_FILES;

    if (!fs.existsSync(resolved)) {
      return { success: false, error: "Directory not found: " + resolved };
    }

    const startTime = Date.now();
    const files = this._scanDirectory(resolved, maxFiles);
    if (files.length === 0) {
      return {
        success: false,
        error: "No code files found in: " + resolved,
      };
    }

    // Build analysis
    const analysis = {
      projectId: projectName + "_" + Date.now(),
      projectName,
      rootPath: resolved,
      analyzedAt: new Date().toISOString(),
      stats: {
        totalFiles: files.length,
        totalLines: 0,
        codeFiles: 0,
        configFiles: 0,
        languages: {},
      },
      files: [],
      exports: [], // {file, name, type}
      functions: [], // {file, name, params, line}
      dependencies: {}, // file → [imported files]
      entryPoints: [],
    };

    for (const filePath of files) {
      const rel = path.relative(resolved, filePath);
      const ext = path.extname(filePath).toLowerCase();
      const stat = fs.statSync(filePath);
      const content = stat.size <= MAX_FILE_SIZE ? fs.readFileSync(filePath, "utf8") : "";
      const lines = content.split("\n").length;

      analysis.stats.totalLines += lines;

      if (CODE_EXTENSIONS.has(ext)) {
        analysis.stats.codeFiles++;
        const lang = this._getLanguage(ext);
        analysis.stats.languages[lang] = (analysis.stats.languages[lang] || 0) + 1;

        // Extract exports (JS/TS)
        if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"].includes(ext)) {
          this._extractJSExports(content, rel, analysis);
        }

        // Extract functions
        this._extractFunctions(content, rel, ext, analysis);

        // Extract imports/dependencies
        this._extractImports(content, rel, analysis);
      } else if (CONFIG_EXTENSIONS.has(ext)) {
        analysis.stats.configFiles++;
      }

      analysis.files.push({
        path: rel,
        ext,
        lines,
        size: stat.size,
      });

      // Detect entry points
      const baseName = path.basename(filePath).toLowerCase();
      if (
        [
          "index.js",
          "index.ts",
          "main.js",
          "main.ts",
          "app.js",
          "app.ts",
          "server.js",
          "index.py",
          "main.py",
          "main.go",
        ].includes(baseName)
      ) {
        analysis.entryPoints.push(rel);
      }
    }

    const elapsed = Date.now() - startTime;
    analysis.stats.analysisTimeMs = elapsed;

    // Cache it
    this._projects.set(analysis.projectId, analysis);

    return {
      success: true,
      projectId: analysis.projectId,
      projectName: analysis.projectName,
      stats: analysis.stats,
      entryPoints: analysis.entryPoints,
      topLanguages: Object.entries(analysis.stats.languages)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5),
      fileCount: analysis.files.length,
    };
  }

  // ════════════════════════════════════════════════════════════
  // query — answer questions about a cached project analysis
  // ════════════════════════════════════════════════════════════
  async query(projectId, question) {
    const project = this._projects.get(projectId);
    if (!project) {
      return {
        success: false,
        error: "Project not found. Run analyze_project first with dirPath.",
      };
    }

    const q = question.toLowerCase();

    // Pattern-based answers
    if (q.includes("entry") || q.includes("main") || q.includes("start")) {
      return {
        success: true,
        answer: `Entry points: ${project.entryPoints.join(", ") || "none detected"}`,
        entryPoints: project.entryPoints,
      };
    }

    if (q.includes("language") || q.includes("lang") || q.includes("tech")) {
      return {
        success: true,
        answer: `Languages: ${JSON.stringify(project.stats.languages)}`,
        languages: project.stats.languages,
      };
    }

    if (q.includes("export") || q.includes("module") || q.includes("api")) {
      const exports = project.exports.slice(0, 50);
      return {
        success: true,
        answer: `${project.exports.length} exports found. Top 50 returned.`,
        exports,
      };
    }

    if (q.includes("function") || q.includes("method")) {
      const functions = project.functions.slice(0, 50);
      return {
        success: true,
        answer: `${project.functions.length} functions found. Top 50 returned.`,
        functions,
      };
    }

    if (q.includes("depend") || q.includes("import")) {
      const depCount = Object.keys(project.dependencies).length;
      return {
        success: true,
        answer: `${depCount} files with imports detected.`,
        dependencies: project.dependencies,
      };
    }

    if (q.includes("stat") || q.includes("summary") || q.includes("overview")) {
      return {
        success: true,
        answer: `Project: ${project.projectName}\nFiles: ${project.stats.totalFiles}\nLines: ${project.stats.totalLines}\nLanguages: ${JSON.stringify(project.stats.languages)}`,
        stats: project.stats,
      };
    }

    // Default: return summary
    return {
      success: true,
      answer:
        "Query did not match known patterns. Try: entry points, languages, exports, functions, dependencies, or stats.",
      stats: project.stats,
    };
  }

  // ════════════════════════════════════════════════════════════
  // impactAnalysis — what breaks if a file changes
  // ════════════════════════════════════════════════════════════
  async impactAnalysis(projectId, filePath) {
    const project = this._projects.get(projectId);
    if (!project) {
      return {
        success: false,
        error: "Project not found. Run analyze_project first.",
      };
    }

    const normalized = filePath.replace(/\\/g, "/");

    // Find who imports this file
    const dependents = [];

    for (const [importerFile, imports] of Object.entries(project.dependencies)) {
      for (const imp of imports) {
        if (imp.includes(normalized) || imp.includes(path.basename(normalized)) || normalized.includes(imp)) {
          dependents.push({
            file: importerFile,
            import: imp,
          });
        }
      }
    }

    // Find what this file exports
    const fileExports = project.exports.filter((e) => e.file === normalized);

    // Find what this file imports (forward dependencies)
    const forwardDeps = project.dependencies[normalized] || [];

    return {
      success: true,
      file: normalized,
      exports: fileExports,
      importedBy: dependents,
      importsFrom: forwardDeps,
      riskLevel: dependents.length > 10 ? "high" : dependents.length > 3 ? "medium" : "low",
      affectedFileCount: dependents.length,
    };
  }

  // ════════════════════════════════════════════════════════════
  // searchCode — regex/keyword search across project files
  // ════════════════════════════════════════════════════════════
  async searchCode(dirPath, pattern, opts = {}) {
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved)) {
      return { success: false, error: "Directory not found: " + resolved };
    }

    const isRegex = opts.regex !== false;
    let regex;
    try {
      regex = isRegex
        ? new RegExp(pattern, opts.caseSensitive ? "g" : "gi")
        : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), opts.caseSensitive ? "g" : "gi");
    } catch (e) {
      // [P3-141] A compile error used to say only "Invalid pattern: <v8 message>",
      // which names no cause: the pattern is compiled as a JS RegExp, but agents
      // write PCRE (`(?i)`) or globs (`*foo*`) and then guess again blindly.
      const flavour = regexPatternHint(pattern, e);
      return {
        success: false,
        error: "Invalid pattern: " + e.message + (flavour ? "\n\n💡 search_code: " + flavour : ""),
      };
    }

    const maxResults = opts.maxResults || 50;
    const contextLines = opts.context || 2;
    const files = this._scanDirectory(resolved, MAX_FILES);
    const results = [];
    // [FIX 2026-11-09 Bible §5] unreadable files used to vanish from results
    // with zero voice — the user never knew the search was partial.
    // Fail-open skip is unchanged; failures counted + warned ONCE after the loop.
    let fileReadFailures = 0;
    let lastReadError = "";

    for (const filePath of files) {
      if (results.length >= maxResults) break;

      const stat = fs.statSync(filePath);
      if (stat.size > MAX_FILE_SIZE) continue;

      let content;
      try {
        content = fs.readFileSync(filePath, "utf8");
      } catch (e) {
        fileReadFailures++;
        lastReadError = (e && e.message) || String(e);
        continue;
      }

      const lines = content.split("\n");
      const matches = [];

      for (let i = 0; i < lines.length; i++) {
        regex.lastIndex = 0;
        if (regex.test(lines[i])) {
          const start = Math.max(0, i - contextLines);
          const end = Math.min(lines.length - 1, i + contextLines);
          matches.push({
            lineNumber: i + 1,
            line: lines[i].trim(),
            context: lines.slice(start, end + 1).map((l, idx) => ({
              lineNumber: start + idx + 1,
              text: l.trim(),
              isMatch: start + idx === i,
            })),
          });
        }
      }

      if (matches.length > 0) {
        results.push({
          file: path.relative(resolved, filePath),
          absolutePath: filePath,
          matchCount: matches.length,
          matches: matches.slice(0, 10), // limit matches per file
        });
      }
    }

    if (fileReadFailures > 0) {
      console.warn(
        "[ProjectIntelligence] searchCode: skipped " +
          fileReadFailures +
          "/" +
          files.length +
          " unreadable files — results may be partial. Last error: " +
          lastReadError,
      );
    }

    return {
      success: true,
      pattern,
      totalFiles: results.length,
      totalMatches: results.reduce((sum, r) => sum + r.matchCount, 0),
      skippedFiles: fileReadFailures || undefined,
      results,
    };
  }

  // ════════════════════════════════════════════════════════════
  // checkSyntax — validate syntax for a file
  // ════════════════════════════════════════════════════════════
  async checkSyntax(filePath) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { success: false, error: "File not found: " + resolved };
    }

    const ext = path.extname(resolved).toLowerCase();

    try {
      if ([".js", ".jsx", ".mjs", ".cjs"].includes(ext)) {
        // Use Node's --check (as node, not Electron — see _nodeChildEnv).
        try {
          execFileSync(process.execPath, ["--check", resolved], {
            encoding: "utf8",
            timeout: 10000,
            stdio: "pipe",
            windowsHide: true,
            env: _nodeChildEnv(),
          });
          return { success: true, valid: true, file: filePath, language: "javascript" };
        } catch (e) {
          const diag = String(e.stderr || e.stdout || e.message || "");
          // ESM-syntax .js (every vitest test file: `import … from "vitest"`) in a
          // CJS package fails the plain CJS parse on Electron's Node. Retry as an
          // ES module via stdin so the verdict reflects the real syntax — and a
          // genuine error inside the module still reports its own line.
          if (/Cannot use import statement outside a module/.test(diag)) {
            const esmSrc = fs.readFileSync(resolved, "utf8");
            try {
              execFileSync(process.execPath, ["--input-type=module", "--check"], {
                encoding: "utf8",
                timeout: 10000,
                stdio: "pipe",
                windowsHide: true,
                env: _nodeChildEnv(),
                input: esmSrc,
              });
              return {
                success: true,
                valid: true,
                file: filePath,
                language: "javascript",
                note: "ES module syntax",
              };
            } catch (e2) {
              return {
                success: true,
                valid: false,
                file: filePath,
                language: "javascript",
                error: String(e2.stderr || e2.stdout || e2.message || "").slice(0, 500),
              };
            }
          }
          return {
            success: true,
            valid: false,
            file: filePath,
            language: "javascript",
            error: diag.slice(0, 500),
          };
        }
      }

      if ([".ts", ".tsx"].includes(ext)) {
        // Try tsc if available
        try {
          // eslint-disable-next-line n/no-extraneous-require -- optional, resolution failure is handled below
          const tscJs = require.resolve("typescript/bin/tsc", {
            paths: [path.dirname(resolved), process.cwd()],
          });
          execFileSync(process.execPath, [tscJs, "--noEmit", "--skipLibCheck", resolved], {
            encoding: "utf8",
            timeout: 30000,
            stdio: "pipe",
            windowsHide: true,
            cwd: path.dirname(resolved),
            env: _nodeChildEnv(),
          });
          return { success: true, valid: true, file: filePath, language: "typescript" };
        } catch (e) {
          // Distinguish "tsc not installed" from "tsc reported real errors".
          // Any tsc failure used to be reported as valid:true, which hid genuine
          // TypeScript syntax/type errors behind a "compiler not available" note.
          const diag = String((e && (e.stdout || e.stderr)) || "");
          if (/\berror TS\d+/i.test(diag)) {
            return {
              success: true,
              valid: false,
              file: filePath,
              language: "typescript",
              error: diag.trim().slice(0, 500),
            };
          }
          return {
            success: true,
            valid: true,
            file: filePath,
            language: "typescript",
            note: "TypeScript compiler not available — syntax not validated",
          };
        }
      }

      if (ext === ".py") {
        try {
          execFileSync(_yoyPyBin(), ["-m", "py_compile", resolved], {
            encoding: "utf8",
            timeout: 10000,
            stdio: "pipe",
            windowsHide: true,
          });
          return { success: true, valid: true, file: filePath, language: "python" };
        } catch (e) {
          return {
            success: true,
            valid: false,
            file: filePath,
            language: "python",
            error: e.stderr || e.stdout || e.message,
          };
        }
      }

      if (ext === ".json") {
        try {
          JSON.parse(fs.readFileSync(resolved, "utf8"));
          return { success: true, valid: true, file: filePath, language: "json" };
        } catch (e) {
          return {
            success: true,
            valid: false,
            file: filePath,
            language: "json",
            error: e.message,
          };
        }
      }

      // Unsupported extension
      return {
        success: true,
        valid: true,
        file: filePath,
        language: ext.slice(1) || "unknown",
        note: "Syntax check not supported for this file type",
      };
    } catch (e) {
      return {
        success: true,
        valid: false,
        file: filePath,
        language: this._getLanguage(ext),
        error: (e.stderr || e.stdout || e.message || "").slice(0, 500),
      };
    }
  }

  // ════════════════════════════════════════════════════════════
  // Private helpers
  // ════════════════════════════════════════════════════════════

  _scanDirectory(dirPath, maxFiles) {
    const results = [];
    const stack = [dirPath];
    let count = 0;
    // [FIX 2026-11-09 Bible §5] an unreadable subdirectory used to vanish
    // from the scan with zero voice — the code map silently lost whole trees.
    // Skip is unchanged; failures counted + warned ONCE after the walk.
    let dirScanFailures = 0;
    let lastDirError = "";

    while (stack.length > 0 && count < maxFiles) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch (e) {
        dirScanFailures++;
        lastDirError = (e && e.message) || String(e);
        continue;
      }

      for (const entry of entries) {
        if (count >= maxFiles) break;
        const fullPath = path.join(current, entry.name);

        if (entry.isDirectory()) {
          if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
            stack.push(fullPath);
          }
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (CODE_EXTENSIONS.has(ext) || CONFIG_EXTENSIONS.has(ext)) {
            results.push(fullPath);
            count++;
          }
        }
      }
    }

    if (dirScanFailures > 0) {
      console.warn(
        "[ProjectIntelligence] _scanDirectory: skipped " +
          dirScanFailures +
          " unreadable directories — scan may be incomplete. Last error: " +
          lastDirError,
      );
    }

    return results;
  }

  _getLanguage(ext) {
    const map = {
      ".js": "javascript",
      ".jsx": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".ts": "typescript",
      ".tsx": "typescript",
      ".py": "python",
      ".rb": "ruby",
      ".go": "go",
      ".rs": "rust",
      ".java": "java",
      ".kt": "kotlin",
      ".swift": "swift",
      ".c": "c",
      ".cpp": "cpp",
      ".h": "c",
      ".hpp": "cpp",
      ".cs": "csharp",
      ".php": "php",
      ".vue": "vue",
      ".svelte": "svelte",
    };
    return map[ext] || ext.slice(1) || "unknown";
  }

  // ── SECURITY NOTE (T2-BC ReDoS wave-4, Grace debt beat 2026-11-16) ─────────
  // security/detect-unsafe-regex flags 4 patterns in _extractJSExports /
  // _extractFunctions (module.exports L~609, export L~635, function L~650,
  // arrow L~651). All four are now NON-EXPLOITABLE, established by measurement
  // rather than assertion, following the documented-suppression precedent
  // (#3109/#3112/#3114/#3126, debt spec option (b)):
  //
  //  1. module.exports pattern: WAS genuinely quadratic. Adversarial input
  //     ('module.exports' + whitespace run + failing terminator) measured
  //     52ms @10k, 187ms @20k, 755ms @40k, 3.0s @80k, 13.0s @160k chars
  //     (x3.6/x3.97 per doubling = O(n^2)). Cause: '\s*' and '\s*' separated
  //     only by a group that can match the empty string -> the engine tries
  //     every split of each whitespace run. FIXED STRUCTURALLY, not suppressed:
  //     the leading '\s*' was moved inside the alternation branches so each
  //     delimiter owns its own run, leaving exactly one trailing '\s*'. Now
  //     measured 0.04ms @10k .. 0.59ms @160k (x21939 at 160k), scale-invariant
  //     per doubling => linear. Capture-group numbering (1..4) is unchanged;
  //     an 11-case equivalence corpus (dotted / single-quote / double-quote /
  //     bare / async / newline-split / tight / spaced / negative) produced 0
  //     diffs against the previous pattern.
  //  2. export / function / arrow patterns: BOUNDED. Same adversarial harness at
  //     n = 10k/20k/40k/80k stayed flat and sub-millisecond at every size
  //     (export 0.02-0.09ms, function 0.03-0.09ms, arrow 0.05-0.28ms) with no
  //     superlinear term: single-level quantifiers over negated classes
  //     ([^)]*, [^}], \w+) are linear by construction, no nested ambiguous runs.
  //
  // Input source for all four: repo source files read from disk by the project
  // scanner (developer-authored content at a known path), NOT attacker-controlled
  // runtime/network input. The analyzer still flags pattern 1 because it pattern-
  // matches the '\s*...\s*' shape statically and cannot observe the restructure;
  // the measurement above is the authority for the bound.
  // If a future change ever feeds untrusted high-volume content through this
  // scanner, remove this suppression with that change and re-derive the bounds.
  /* eslint-disable security/detect-unsafe-regex -- 1 structurally fixed (quadratic->linear, measured x21939) + 3 measured flat; see SECURITY NOTE above */
  _extractJSExports(content, filePath, analysis) {
    const moduleExports = content.matchAll(
      /module\.exports(?:\s*\.(\w+)|\s*\[(?:'([^']+)'|"([^"]+)")\])?\s*=\s*(?:async\s+)?function\s+(\w+)/g,
    );
    for (const m of moduleExports) {
      analysis.exports.push({
        file: filePath,
        name: m[4],
        type: "function",
      });
    }

    // module.exports = { name: ... }
    const namedExports = content.matchAll(/module\.exports\s*=\s*\{([^}]+)\}/g);
    for (const m of namedExports) {
      const names = m[1].match(/\b(\w+)\s*[,:\}]/g);
      if (names) {
        for (const n of names) {
          const clean = n.replace(/[,:\}]/g, "").trim();
          if (clean && clean !== "module" && clean !== "exports") {
            analysis.exports.push({ file: filePath, name: clean, type: "named" });
          }
        }
      }
    }

    // export const/function/class
    const esExports = content.matchAll(
      /export\s+(?:default\s+)?(?:const|let|var|function|class|async\s+function)\s+(\w+)/g,
    );
    for (const m of esExports) {
      analysis.exports.push({
        file: filePath,
        name: m[1],
        type: "es-export",
      });
    }
  }

  _extractFunctions(content, filePath, ext, analysis) {
    // JS/TS function patterns
    if ([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"].includes(ext)) {
      const patterns = [
        /(?:async\s+)?function\s+(\w+)\s*\(([^)]*)\)/g,
        /(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?\(([^)]*)\)\s*=>/g,
        /(\w+)\s*\(([^)]*)\)\s*\{/g, // method definitions
      ];
      /* eslint-enable security/detect-unsafe-regex */

      const seen = new Set();
      for (const pattern of patterns) {
        const matches = content.matchAll(pattern);
        for (const m of matches) {
          const name = m[1];
          if (seen.has(name)) continue;
          if (["if", "for", "while", "switch", "catch", "return", "function"].includes(name)) continue;
          seen.add(name);

          const lineNum = content.substring(0, m.index).split("\n").length;
          analysis.functions.push({
            file: filePath,
            name,
            params: m[2]
              ? m[2]
                  .split(",")
                  .map((p) => p.trim())
                  .filter(Boolean)
              : [],
            line: lineNum,
          });
        }
      }
    }

    // Python functions
    if (ext === ".py") {
      const matches = content.matchAll(/def\s+(\w+)\s*\(([^)]*)\)/g);
      for (const m of matches) {
        const lineNum = content.substring(0, m.index).split("\n").length;
        analysis.functions.push({
          file: filePath,
          name: m[1],
          params: m[2]
            ? m[2]
                .split(",")
                .map((p) => p.trim())
                .filter(Boolean)
            : [],
          line: lineNum,
        });
      }
    }
  }

  _extractImports(content, filePath, analysis) {
    const imports = [];

    // require()
    const requireMatches = content.matchAll(/require\(["']([^"']+)["']\)/g);
    for (const m of requireMatches) {
      imports.push(m[1]);
    }

    // import from
    const importMatches = content.matchAll(/import\s+.*?from\s+["']([^"']+)["']/g);
    for (const m of importMatches) {
      imports.push(m[1]);
    }

    if (imports.length > 0) {
      analysis.dependencies[filePath] = imports;
    }
  }

  getModuleMap(projectId) {
    const p = this._projects.get(projectId);
    if (!p) return { success: false, error: "Project not found. Run analyze_project first." };

    // p.files is an Array of { path, ext, lines, size }
    // p.exports is an Array of { file, name, type }
    // p.functions is an Array of { file, name, params, line }
    const modules = {};
    for (const fileInfo of p.files || []) {
      const fp = fileInfo.path;
      const dir = path.dirname(fp) || ".";
      if (!modules[dir]) modules[dir] = { files: [], exports: [], functions: [] };
      const fileExports = (p.exports || []).filter((e) => e.file === fp);
      const fileFunctions = (p.functions || []).filter((f) => f.file === fp);
      modules[dir].files.push({
        file: path.basename(fp),
        exports: fileExports.length,
        functions: fileFunctions.length,
      });
      // Aggregate exports and functions at module level
      for (const ex of fileExports) modules[dir].exports.push(ex.name);
      for (const fn of fileFunctions) modules[dir].functions.push(fn.name);
    }

    // Build cross-module dependency edges
    const edges = [];
    if (p.dependencies) {
      for (const [fromFile, imports] of Object.entries(p.dependencies)) {
        for (const imp of imports) {
          edges.push({ from: fromFile, to: imp });
        }
      }
    }

    return {
      success: true,
      projectId,
      projectName: p.projectName,
      moduleCount: Object.keys(modules).length,
      modules,
      dependencyEdges: edges.slice(0, 200), // limit for large projects
      totalEdges: edges.length,
    };
  }

  // ─────────────────────────────────────────────────────────────
  // analyzeStructure — AST-based code structure extraction
  // Uses acorn for JS/TS, regex fallback for Python/Go/Rust
  // ════════════════════════════════════════════════════════════
  async analyzeStructure(filePath, options = {}) {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { success: false, error: "File not found: " + resolved };
    }

    const ext = path.extname(resolved).toLowerCase();
    const code = fs.readFileSync(resolved, "utf8");
    const result = {
      success: true,
      file: filePath,
      language: this._detectLanguage(ext),
      totalLines: code.split("\n").length,
      imports: [],
      exports: [],
      functions: [],
      classes: [],
      calls: [],
      complexity: 0,
    };

    try {
      if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"].includes(ext)) {
        this._analyzeJS(code, result, options);
      } else if (ext === ".py") {
        this._analyzePython(code, result);
      } else {
        this._analyzeGeneric(code, result);
      }

      // Calculate cyclomatic complexity estimate
      result.complexity = result.functions.reduce((s, f) => s + (f.complexity || 1), 0);
      result.functionCount = result.functions.length;
      result.classCount = result.classes.length;
      result.importCount = result.imports.length;
      result.exportCount = result.exports.length;
      return result;
    } catch (e) {
      return { success: false, error: "AST analysis failed: " + e.message, file: filePath };
    }
  }
}

const { applyProjectIntelligenceLint } = require("./project-intelligence-lint");
applyProjectIntelligenceLint(ProjectIntelligence);

module.exports = { ProjectIntelligence };
// Fix 25Sep2026: cross-platform python binary — 'python3' does not exist on Windows
function _yoyPyBin() {
  try {
    return require("../runtime/python-resolver").findPython().bin;
  } catch (_) {
    return process.platform === "win32" ? "python" : "python3";
  }
}
