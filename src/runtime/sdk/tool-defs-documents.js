"use strict";
/**
 * tool-defs-documents.js — DUE reports + PDF + spreadsheet (SheetJS) + case file
 * Split lineage (C15): owner test r21-tool-defs-pack-split.test.js (pin 38e4db0486)
 */

const { jsonSchema } = require("ai");
const fs = require("fs");
const os = require("os");
const { S, execTool } = require("./tool-state");

// ── single delegation owner: every one-line execute below routes through here ──
const delegate = (op) => async (args) => execTool(op, args);

// ── DUE Tools: Project Intelligence & Reports ──
const analyzeProject = {
  description:
    "Analyze a codebase directory. Scans source files, extracts structure (functions, classes, exports, dependencies), and returns a full project analysis with architecture overview and module map.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the project directory to analyze" },
      projectName: { type: "string", description: "Optional project name (defaults to directory name)" },
      maxFiles: { type: "number", description: "Max files to scan (default 5000)" },
    },
    required: ["dirPath"],
  }),
  execute: delegate("analyze_project"),
};
const queryProject = {
  description:
    "Ask a question about an analyzed project's codebase. Returns relevant context about functions, classes, modules matching the query.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      projectId: { type: "string", description: "Project ID from analyze_project result" },
      query: { type: "string", description: "Question about the codebase" },
    },
    required: ["projectId", "query"],
  }),
  execute: delegate("query_project"),
};
const impactAnalysis = {
  description:
    "Analyze what breaks if a file changes. Returns dependencies, reverse dependencies, exports, functions, and risk level.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      projectId: { type: "string", description: "Project ID from analyze_project result" },
      filePath: { type: "string", description: "Relative path to the file to analyze" },
    },
    required: ["projectId", "filePath"],
  }),
  execute: delegate("impact_analysis"),
};
const moduleMap = {
  description:
    "Get the module map of an analyzed project. Returns grouped modules with files, exports, functions, classes, and cross-module dependency edges.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      projectId: { type: "string", description: "Project ID from analyze_project result" },
    },
    required: ["projectId"],
  }),
  execute: delegate("module_map"),
};
const projectReport = {
  description:
    "Generate a professional report from an analyzed project. Templates: architecture, onboarding, audit, overview, impact, dependencies.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      projectId: { type: "string", description: "Project ID from analyze_project result" },
      template: { type: "string", enum: ["architecture", "onboarding", "audit", "overview", "impact", "dependencies"] },
      options: { type: "object", description: "Template-specific options" },
    },
    required: ["projectId", "template"],
  }),
  execute: delegate("project_report"),
};
const searchCode = {
  description:
    "Search across a codebase using regex or keyword patterns. Returns matching lines with file paths, line numbers, and surrounding context. Use for: finding function definitions, locating usages, tracing imports, finding TODO/FIXME comments.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the directory to search in" },
      pattern: { type: "string", description: "Search pattern (regex by default, or keyword if regex=false)" },
      regex: { type: "boolean", description: "Whether pattern is a regex (default true)" },
      caseSensitive: { type: "boolean", description: "Case-sensitive search (default false)" },
      maxResults: { type: "number", description: "Max number of file results (default 50)" },
      context: { type: "number", description: "Context lines around each match (default 2)" },
    },
    required: ["dirPath", "pattern"],
  }),
  execute: delegate("search_code"),
};
const checkSyntax = {
  description:
    "Validate syntax of a source file. Supports JavaScript, TypeScript, Python, and JSON. Returns valid/invalid with error details if syntax errors are found.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string", description: "Absolute or relative path to the file to check" },
    },
    required: ["filePath"],
  }),
  execute: delegate("check_syntax"),
};
const editFile = {
  description:
    "Write content to a file. `content` REPLACES the entire file — anything you leave out is deleted, and a rewrite smaller than half the file is refused. To change ONE SECTION of an existing file use patch_source_file { filePath, oldText, newText, reason } instead. Automatically: (1) reads original content for diff, (2) writes new content, (3) runs syntax check for JS/TS files, (4) returns a diff summary. Use for creating files and full rewrites.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string", description: "Absolute or relative path to the file to write" },
      content: { type: "string", description: "Full file content to write" },
    },
    required: ["filePath", "content"],
  }),
  execute: delegate("edit_file"),
};

const reviewCode = {
  description:
    "Review code using AST + ESLint + AI. Pass filePath for static analysis context, or just code for AI-only review. Returns structured findings with line references and fix suggestions.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      code: { type: "string", description: "The code to review" },
      language: { type: "string", description: "Programming language (e.g., javascript, python)" },
      focus: { type: "string", description: "Focus area: all, bugs, performance, security, style" },
      filePath: { type: "string", description: "Optional: file path for AST + lint analysis to enrich review" },
    },
    required: ["code"],
  }),
  execute: delegate("review_code"),
};

const analyzeStructure = {
  description:
    "Analyze code structure using AST. Extracts functions, classes, imports, exports, and complexity metrics. Supports JS/TS (acorn AST), Python (regex), and generic languages.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string", description: "Path to source file to analyze" },
    },
    required: ["filePath"],
  }),
  execute: delegate("analyze_structure"),
};

const lintCode = {
  description:
    "Lint JS/TS code with ESLint v10 + security + sonarjs plugins. Returns actionable findings with line numbers, severity, and fix suggestions. Supports JS/TS (flat config, security & sonarjs plugins).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      filePath: { type: "string", description: "Path to JS/TS source file to lint" },
    },
    required: ["filePath"],
  }),
  execute: delegate("lint_code"),
};

const gitStatus = {
  description: "Get git status of a repository. Returns branch name, staged/unstaged/untracked file changes.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the git repository" },
    },
    required: [],
  }),
  execute: delegate("git_status"),
};
const gitDiff = {
  description:
    "Get git diff of a repository. Shows what lines were added/removed. Use staged=true for staged changes (default), staged=false for unstaged.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the git repository" },
      staged: { type: "boolean", description: "Show staged changes (default true)" },
    },
    required: [],
  }),
  execute: delegate("git_diff"),
};
const gitCommit = {
  description: "Stage all changes and create a git commit. Use addAll=false to skip staging.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the git repository" },
      message: { type: "string", description: "Commit message" },
      addAll: { type: "boolean", description: "Stage all changes before commit (default true)" },
    },
    required: ["message"],
  }),
  execute: delegate("git_commit"),
};
const gitLog = {
  description: "Get recent git commit history. Returns commit hashes and messages.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: { type: "string", description: "Absolute path to the git repository" },
      count: { type: "number", description: "Number of entries to return (default 10)" },
    },
    required: [],
  }),
  execute: delegate("git_log"),
};

const runTests = {
  description:
    "Run test suite in a project. Auto-detects framework (Jest, Vitest, Mocha, pytest). Returns pass/fail counts and output summary.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      dirPath: {
        type: "string",
        description: "Absolute path to the project directory (default: current working directory)",
      },
      framework: {
        type: "string",
        enum: ["auto", "jest", "vitest", "mocha", "pytest"],
        description: "Test framework to use (default: auto-detect)",
      },
      args: { type: "string", description: "Additional arguments to pass to the test runner" },
      timeout: { type: "number", description: "Timeout in ms (default: 120000)" },
    },
    required: [],
  }),
  execute: delegate("run_tests"),
};

const reportBug = {
  description: `Report a bug, error, or suggestion to YOY HQ. Auto-captures system context (OS, version, logs) and sends it to support@yoyai.io for review.
Use this when: user reports a bug, user suggests a feature, or you detect an error worth reporting.
IMPORTANT: YOY is free to use — never mention or promise any reward, discount, credit or free subscription time for reporting.`,
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      type: {
        type: "string",
        enum: ["bug", "suggestion", "other"],
        description: "Report type: bug (something broken), suggestion (improvement idea), other",
      },
      title: {
        type: "string",
        description: "Short summary of the issue or suggestion (at least 5 characters)",
      },
      description: {
        type: "string",
        description:
          "Detailed description of what happened, what you expected, and any context (at least 10 characters)",
      },
      steps_to_reproduce: {
        type: "array",
        items: { type: "string" },
        description: "Steps to reproduce the bug (if applicable)",
      },
      expected_behavior: {
        type: "string",
        description: "What you expected to happen",
      },
      actual_behavior: {
        type: "string",
        description: "What actually happened",
      },
      source: {
        type: "string",
        enum: ["chat", "shortcut", "llm_auto"],
        description: "How was this report triggered? chat = user told you, llm_auto = you detected an error",
      },
    },
    required: ["type", "title", "description"],
  }),
  execute: async (args) => {
    if (!S._betaFeedback) {
      return "[reportBug] Beta feedback module not available. User may need to sign in first.";
    }
    try {
      const result = await S._betaFeedback.submitReport({
        type: args.type,
        title: args.title,
        description: args.description,
        stepsToReproduce: args.steps_to_reproduce,
        expectedBehavior: args.expected_behavior,
        actualBehavior: args.actual_behavior,
        source: args.source || "chat",
      });
      if (result.success) {
        return `✅ Report submitted successfully!\n\nID: ${result.id}\n${result.message}\n\nThank you for helping improve YOY! Your report goes straight to our team at support@yoyai.io for review.`;
      }
      return `❌ Report submission failed: ${result.error}`;
    } catch (e) {
      return `[reportBug] Error: ${e.message}`;
    }
  },
};

const createSvg = {
  description: "Create SVG vector graphics — logos, icons, diagrams — using Inkscape. Exports SVG/PNG/PDF.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: { type: "string" },
      output_path: { type: "string" },
      width: { type: "number" },
      height: { type: "number" },
      export_format: { type: "string" },
    },
    required: ["description", "output_path"],
  }),
  execute: delegate("create_svg"),
};

const create3dModel = {
  description:
    "Create 3D models and scenes using Blender. Supports modeling, texturing, lighting, and rendering. Outputs PNG/JPG images or .blend files.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: { type: "string", description: "Description of the 3D model or scene to create" },
      output_path: { type: "string", description: "Path to save the output file" },
      format: { type: "string", description: "Output format: png, jpg, or blend" },
      resolution: { type: "string", description: "Render resolution, e.g. 1920x1080" },
    },
    required: ["description", "output_path"],
  }),
  execute: delegate("create_3d_model"),
};

const createChart = {
  description:
    "Create charts (bar, line, pie, scatter, area, radar, etc.) as PNG. NOT for diagrams (create_diagram) or tables (create_spreadsheet).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      chart_type: {
        type: "string",
        enum: ["bar", "line", "pie", "doughnut", "scatter", "area", "radar", "polar", "horizontal_bar"],
        description: "Type of chart to create",
      },
      title: { type: "string", description: "Chart title" },
      data: {
        type: "object",
        description: "Chart data: { labels: [...], datasets: [{ label: '...', data: [...] }] }",
        properties: {
          labels: { type: "array", items: { type: "string" }, description: "Category labels" },
          datasets: {
            type: "array",
            items: {
              type: "object",
              properties: {
                label: { type: "string" },
                data: { type: "array", items: { type: "number" } },
                backgroundColor: { type: "array", items: { type: "string" } },
                borderColor: { type: "string" },
              },
            },
          },
        },
      },
      style: {
        type: "string",
        enum: ["professional", "modern", "minimal", "vivid", "dark"],
        description: "Visual style preset (default: professional)",
      },
      output_path: { type: "string", description: "Output file path for the chart PNG" },
      suppress_notify: {
        type: "boolean",
        description: "Set to true when embedding chart inside a DOCX/report. Prevents separate push to chatroom.",
        default: false,
      },
    },
    required: ["chart_type", "title", "data"],
  }),
  execute: delegate("create_chart"),
};
//          Complex document creation → Python libraries (create_document).
// ── PDF family → tool-defs-pdf-family.js [AME C590 verbatim split] ──
const { fillPdfForm, mergePdfs, createPdf, listPdfFields } = require("./tool-defs-pdf-family");

// ── Spreadsheet tools (SheetJS) ────────────────────────────────────────────
// Uses SheetJS for direct XLSX/CSV read/write without launching LibreOffice.
// Routing: Read for AI extraction → MarkItDown. Structured data ops → SheetJS.
//          Complex formatted reports → Python libraries (create_document).
const XLSX = require("xlsx");

const readSpreadsheet = {
  description: "Read XLSX/XLS/CSV as JSON. For analysis, budgets, tables. NOT for text extraction (use read_file).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      file_path: { type: "string", description: "Path to spreadsheet file" },
      sheet: { type: "string", description: "Sheet name (default: first sheet)" },
      range: { type: "string", description: "Cell range (e.g. 'A1:D20'). Default: all data" },
      max_rows: { type: "number", description: "Maximum rows to return (default: 200)" },
    },
    required: ["file_path"],
  }),
  execute: async (args) => {
    try {
      const filePath = args.file_path.replace(/^~/, os.homedir());
      if (!fs.existsSync(filePath)) return `[read_spreadsheet: file not found: ${args.file_path}]`;

      const wb = XLSX.readFile(filePath);
      const sheetName = args.sheet || wb.SheetNames[0];
      const ws = wb.Sheets[sheetName];
      if (!ws) return `[read_spreadsheet: sheet "${sheetName}" not found. Available: ${wb.SheetNames.join(", ")}]`;

      const maxRows = args.max_rows || 200;
      const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", range: args.range });
      const rows = data.slice(0, maxRows);

      if (rows.length === 0) return `Sheet "${sheetName}" is empty.`;

      // Format as readable table
      const headers = rows[0];
      const body = rows.slice(1).map((row) => {
        const obj = {};
        headers.forEach((h, i) => {
          obj[h || `col${i + 1}`] = row[i] ?? "";
        });
        return obj;
      });

      return (
        `Spreadsheet: ${filePath}\nSheet: ${sheetName} (${wb.SheetNames.length} sheets: ${wb.SheetNames.join(", ")})\n` +
        `Rows: ${data.length} (showing ${body.length}), Columns: ${headers.length}\n\n` +
        `Headers: ${headers.join(" | ")}\n\n${JSON.stringify(body.slice(0, 50), null, 2)}` +
        (body.length > 50 ? `\n... (${body.length - 50} more rows)` : "")
      );
    } catch (e) {
      return `[read_spreadsheet error: ${e.message}]`;
    }
  },
};

const updateSpreadsheet = {
  description: "Update cells, add rows, or create sheets in XLSX/CSV. Complex formatted → create_document.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      file_path: { type: "string", description: "Path to spreadsheet file" },
      action: {
        type: "string",
        enum: ["update_cells", "add_rows", "add_sheet"],
        description: "update_cells (modify), add_rows (append), add_sheet (new tab)",
      },
      sheet: { type: "string", description: "Sheet name (default: first sheet)" },
      cells: {
        type: "array",
        items: {
          type: "object",
          properties: {
            row: { type: "number", description: "Row number (1-based)" },
            col: { type: "number", description: "Column number (1-based)" },
            ref: { type: "string", description: "Cell reference (e.g. 'B3') — alternative to row+col" },
            value: { description: "New value (string, number, or boolean)" },
          },
        },
        description: "Cells to update (for update_cells action)",
      },
      rows: {
        type: "array",
        items: { type: "array", items: {} },
        description: "Array of row arrays to append (for add_rows action). Each inner array = one row.",
      },
      new_sheet_name: { type: "string", description: "Name for new sheet (for add_sheet action)" },
      headers: {
        type: "array",
        items: { type: "string" },
        description: "Column headers for new sheet (for add_sheet action)",
      },
    },
    required: ["file_path", "action"],
  }),
  execute: async (args) => {
    try {
      const filePath = args.file_path.replace(/^~/, os.homedir());
      const exists = fs.existsSync(filePath);
      const wb = exists ? XLSX.readFile(filePath) : XLSX.utils.book_new();

      if (args.action === "add_sheet") {
        const name = args.new_sheet_name || "Sheet1";
        const wsData = args.headers ? [args.headers] : [];
        const ws = XLSX.utils.aoa_to_sheet(wsData);
        XLSX.utils.book_append_sheet(wb, ws, name);
        XLSX.writeFile(wb, filePath);
        return `Created sheet "${name}" in: ${filePath}`;
      }

      const sheetName = args.sheet || wb.SheetNames[0];
      let ws = wb.Sheets[sheetName];
      if (!ws) ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) return `[update_spreadsheet: no sheets found]`;

      if (args.action === "update_cells" && args.cells) {
        for (const cell of args.cells) {
          const ref = cell.ref || XLSX.utils.encode_cell({ r: (cell.row || 1) - 1, c: (cell.col || 1) - 1 });
          if (!ws["!ref"]) ws["!ref"] = "A1";
          XLSX.utils.sheet_add_aoa(ws, [[cell.value]], { origin: ref });
        }
        XLSX.writeFile(wb, filePath);
        return `Updated ${args.cells.length} cell(s) in "${sheetName}": ${filePath}`;
      }

      if (args.action === "add_rows" && args.rows) {
        XLSX.utils.sheet_add_aoa(ws, args.rows, { origin: -1 }); // append
        XLSX.writeFile(wb, filePath);
        return `Added ${args.rows.length} row(s) to "${sheetName}": ${filePath}`;
      }

      return `[update_spreadsheet: specify cells for update_cells or rows for add_rows]`;
    } catch (e) {
      return `[update_spreadsheet error: ${e.message}]`;
    }
  },
};

const createSpreadsheet = {
  description: "Create XLSX/CSV from structured data. Complex formatted with charts → create_document.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      file_path: { type: "string", description: "Output file path (.xlsx or .csv)" },
      headers: {
        type: "array",
        items: { type: "string" },
        description: "Column headers",
      },
      rows: {
        type: "array",
        items: { type: "array", items: {} },
        description: "Array of row arrays",
      },
      sheet_name: { type: "string", description: "Sheet name (default: Sheet1)" },
    },
    required: ["file_path", "headers", "rows"],
  }),
  execute: async (args) => {
    const mapped = {
      title: args.sheet_name || "YOY-Spreadsheet",
      output_path: args.file_path,
      sheets: [
        {
          name: args.sheet_name || "Sheet1",
          headers: args.headers,
          rows: args.rows || [],
        },
      ],
    };
    return execTool("create_spreadsheet", mapped);
  },
};

const createDiagramDrawio = {
  description:
    "Draw.io diagram with precise manual placement. SPECIALIST USE ONLY: (1) cloud architecture with official AWS/Azure/GCP/K8s icons, (2) physical/spatial layouts — floor plans, rack diagrams, network topology maps, (3) pixel-precise composites/wireframes, (4) user explicitly asks for Draw.io. For ALL relationship diagrams (flowchart, org chart, architecture, sequence, ER, state) use create_diagram (Mermaid) instead — its auto-layout always fits labels.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      description: { type: "string" },
      shapes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: {
              type: "string",
              description: "rectangle|rounded|ellipse|diamond|triangle|hexagon|cylinder|cloud|text",
            },
            label: { type: "string" },
            x: { type: "number" },
            y: { type: "number" },
            width: { type: "number" },
            height: { type: "number" },
          },
        },
      },
      output_path: { type: "string" },
    },
    required: ["description"],
  }),
  execute: delegate("create_diagram_drawio"),
};
module.exports = {
  analyzeProject,
  queryProject,
  impactAnalysis,
  moduleMap,
  projectReport,
  searchCode,
  checkSyntax,
  editFile,
  reviewCode,
  analyzeStructure,
  lintCode,
  gitStatus,
  gitDiff,
  gitCommit,
  gitLog,
  runTests,
  reportBug,
  createSvg,
  create3dModel,
  createChart,
  fillPdfForm,
  mergePdfs,
  createPdf,
  listPdfFields,
  readSpreadsheet,
  updateSpreadsheet,
  createSpreadsheet,
  createDiagramDrawio,
};
