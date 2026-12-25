"use strict";
/**
 * tool-defs-core.js — Core file/web/attachment manifest tools
 * Verbatim zone (tool-defs.js lines 22–365) — AME Cycle 15 (2026-10-18)
 * Lineage pin: git show 38e4db0486:src/runtime/sdk/tool-defs.js
 */

const { jsonSchema } = require("ai");
const path = require("path");
// single owner for non-literal fs (queue row 6.0; move-not-mute per #3773/#3775)
const boundary = require("../util/boundary-fs");
const os = require("os");
const logger = require("../logger");
const { getPath } = require("../paths");
const { S, execTool } = require("./tool-state");

// ── read_file: single-owner helpers ────────────────────────────────────────
// 8000-char cap was copy-pasted 3x in one body and two modes repeated the
// path-vs-description test (complexity 50 vs 30). null = "not my case".
const MAX_INLINE_CHARS = 8000;
const clipInline = (c, suffix = "\n...(truncated)") =>
  c.length > MAX_INLINE_CHARS ? c.slice(0, MAX_INLINE_CHARS) + suffix : c;
const looksLikeFilePath = (p) =>
  p.startsWith("~") || p.startsWith("/") || p.startsWith("./") || /\.[a-z]{1,5}$/i.test(p);
const resolveTilde = (p) => (p.startsWith("~") ? p.replace(/^~/, os.homedir()) : p);
const fallbackProjectsDir = () => path.join(os.homedir(), "Library", "Application Support", "YOY AI", "projects");

// Inside-DATA_DIR test shared with FileManager._isInsideDataDir — path.relative,
// NOT startsWith: "/x/YOY-old/f" must not count as inside "/x/YOY" (prefix trap).
function isInsideDataDir(p, dataDir) {
  if (!p || !dataDir) return true;
  const rel = path.relative(dataDir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function readViaDescriptionIndex(query) {
  if (!S._fileManager?._ready) return null;
  const best = S._fileManager.find(query).matches[0];
  if (!best) return null;
  try {
    const content = boundary.read(best.path, "utf8");
    return `📄 Found: ${best.name} (${best.path})\n${"─".repeat(40)}\n` + clipInline(content);
  } catch (_) {
    logger.debug?.(`read_file: index hit "${best.name}" missing on disk: ${best.path}`);
    return `[read_file: found "${best.name}" in index but file missing on disk: ${best.path}]`;
  }
}

function readDnaLesson(filePath) {
  try {
    const dnaDir = require("../loop-engine/dna-loader.js").resolveDnaDir();
    if (!dnaDir) return null;
    const base = filePath.replace(/\s*dna\s+lesson\s*$/i, "").trim();
    const lessonsDir = path.join(dnaDir, "lessons");
    let cand = path.join(lessonsDir, base + (base.endsWith(".md") ? "" : ".md"));
    if (!boundary.exists(cand)) {
      // exact name first, then unique prefix match against the pack dir
      const hits = boundary.exists(lessonsDir)
        ? boundary.readdir(lessonsDir).filter((f) => f.startsWith(base) && f.endsWith(".md"))
        : [];
      if (hits.length === 1) cand = path.join(lessonsDir, hits[0]);
    }
    if (!boundary.exists(cand)) return null;
    const content = boundary.read(cand, "utf8");
    try {
      // [DNA-T1 2026-11-02] reads telemetry — Phase B effectiveness data
      const { bumpDnaStat } = require("../loop-engine/shell-preflight/dna-recall.js");
      bumpDnaStat(path.basename(cand, ".md"), "reads");
    } catch (err) {
      logger.debug?.(`read_file: dna-recall stat bump failed: ${err.message}`);
    }
    return `🧬 DNA Lesson: ${path.basename(cand)}\n${"─".repeat(40)}\n` + clipInline(content);
  } catch (err) {
    logger.debug?.(`read_file: DNA pack unavailable: ${err.message}`);
    return null;
  }
}

function readDirectPath(filePath, lines) {
  const content = boundary.read(resolveTilde(filePath), "utf8");
  if (!lines || Number.isNaN(parseInt(lines, 10))) {
    return clipInline(content, `\n...(truncated, ${content.length} chars total)`);
  }
  const arr = content.split("\n");
  const cap = Math.min(parseInt(lines, 10), arr.length);
  return arr.slice(0, cap).join("\n") + (arr.length > cap ? `\n...(${arr.length - cap} more lines)` : "");
}

// ── Tool definitions — AI SDK v6 raw format (inputSchema, not parameters) ────

const webSearch = {
  description:
    "Search the web for real-time info — news, prices, facts, weather, docs. Returns titles, URLs, snippets. ALWAYS follow up with open_url on relevant results to get full page content as clean Markdown with tables, code blocks, and structured data.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      query: { type: "string", description: "Search query — be specific for better results" },
      count: { type: "number", description: "Number of results (1-10, default 5)" },
    },
    required: ["query"],
  }),
  execute: async ({ query, count = 5 }) => execTool("web_search", { query, count }),
};

// ── Weather + News (auto-first, no login — 2026-12-24) ──────────────────────
const getWeather = {
  description:
    "Get current weather and a daily forecast for any location worldwide. Auto provider: MET Norway (no API key, no login). Pass a city name (\u201cSydney\u201d, \u201cLondon\u201d) or \u201clat,lon\u201d. Returns current temperature/wind plus per-day min/max and conditions. Use this INSTEAD of web_search for any weather question \u2014 it is faster and exact.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      location: {
        type: "string",
        description: "City name or \u201clat,lon\u201d \u2014 e.g. Sydney, or -33.87,151.21",
      },
      days: { type: "number", description: "Forecast days (1-7, default 3)" },
      provider: { type: "string", description: "auto | metno | openmeteo (default auto)" },
    },
    required: ["location"],
  }),
  execute: async (args) => execTool("get_weather", args),
};

const getNews = {
  description:
    "Get fresh headlines from curated publisher RSS feeds worldwide (ABC Australia, BBC, Guardian, NYT, Al Jazeera) \u2014 no API key, no login. Filter by topic keywords and/or location. Returns title, link, source, published time, newest first. Use this INSTEAD of web_search for news/current-events questions.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      topic: {
        type: "string",
        description: "Keyword filter, e.g. \u201ctech\u201d or \u201cinterest rates\u201d (empty = all)",
      },
      location: { type: "string", description: "Optional geo keyword, e.g. Australia, Sydney" },
      limit: { type: "number", description: "Max items (1-30, default 8)" },
    },
  }),
  execute: async (args) => execTool("get_news", args),
};

const openUrl = {
  description:
    "Open or fetch any https:// URL. Returns clean Markdown with preserved tables, code blocks, links, formatting. Auto-extracts structured data (product prices, ratings, article authors, event details) from Schema.org/OpenGraph/JSON-LD. For Reddit threads, YouTube videos, Twitter posts, and RSS feeds — content is automatically detected and extracted. Use this as your PRIMARY tool for reading any web page. Never use shell_exec curl when this is available.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      url: { type: "string", description: "Full https:// URL to open or fetch" },
      open_browser: { type: "boolean", description: "If true, open in browser. If false, fetch content silently." },
    },
    required: ["url"],
  }),
  execute: async ({ url, open_browser = true }) => execTool("open_url", { url, open_browser }),
};

const shellExec = {
  description:
    "Run a shell command. macOS/Linux: bash/zsh. Windows: PowerShell. Pass timeout (5-600s) for known-slow work.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "Shell command — bash/zsh on Mac/Linux, PowerShell on Windows.",
      },
      reason: {
        type: "string",
        description: "Brief reason this command is needed — explain why no built-in tool was suitable",
      },
      // [P3-41 2026-10-28 fleet audit] `timeout` was missing from this manifest
      // while the executor fully supports it (_runCommand clamps 5-600s) AND the
      // empty-command error message advertises it:
      //   'Correct shape: shell_exec { command: …, reason: …, timeout: 120 }'
      // So the tool literally taught the model a parameter the manifest then
      // threw away. Two-day audit: 153 shell_exec timeouts across all five
      // agents — the single largest class — and NOT ONE logged failure carried a
      // timeout value, i.e. no caller ever got its request honoured on this path.
      timeout: {
        type: "number",
        description:
          "Optional seconds (5-600). Raise only for known-slow work (installs, full test suites, big downloads); the executor already auto-sizes those shapes when you leave it unset.",
      },
    },
    required: ["command", "reason"],
  }),
  // [P3-41 2026-10-28 fleet audit] This adapter used to REBUILD the args object
  // from two destructured fields (`{ command, reason }`), which silently did two
  // kinds of damage downstream:
  //   1. timeout was dropped, so an explicit caller budget could never apply;
  //   2. every other key was dropped, so the P3-16 wrong-key recovery
  //      (shell-args.recoverCommand — 'the command landed in path/cmd/script')
  //      could never fire, and the failure log recorded args as `{}` — no
  //      forensic trace of what the model actually sent.
  // Fleet split proves the two routes behave differently: rows that reach the
  // executor directly keep their keys (`{path: "find …"}`), rows through this
  // manifest arrive as `{}`. Pass the caller's object through verbatim; the
  // executor owns validation, recovery and clamping.
  execute: async (args) => execTool("shell_exec", args || {}),
};

const readFile = {
  description: "Read a file by path or description. Description mode searches FileManager index.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "File path (absolute or ~/…) OR a plain description of the file — e.g. 'marble report from last week', 'the config file'",
      },
      lines: {
        type: "number",
        description: "Optional: max lines to return (default: full file, capped at 8000 chars)",
      },
    },
    required: ["path"],
  }),
  execute: async ({ path: filePath, lines }) => {
    if (!filePath) return "[read_file: no path provided]";

    const looksLikePath = looksLikeFilePath(filePath);
    for (const readMode of looksLikePath ? [] : [readViaDescriptionIndex, readDnaLesson]) {
      const hit = readMode(filePath);
      if (hit !== null) return hit;
    }

    try {
      return readDirectPath(filePath, lines);
    } catch (e) {
      if (looksLikePath) return `[read_file error: ${e.message}]`;
      return `[read_file: no file found matching "${filePath}" — try a more specific description or an exact path]`;
    }
  },
};

// ── P1 Attachment Manifest: on-demand attachment reading (index, don't inline) ──
const readAttachment = {
  description:
    "Read a YOY-managed attachment's content on demand. Use the attachmentId (e.g. att_01) or filename from the [YOY Attachment Manifest] block. Supports text extraction, search queries, and preview modes. NEVER reads files outside the attachment registry.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "Attachment id from the manifest (att_01) OR the filename (e.g. report.pdf)",
      },
      query: {
        type: "string",
        description: "Optional: search within the attachment — returns matching passages instead of full text",
      },
      mode: {
        type: "string",
        enum: ["text", "search", "preview"],
        description: "Read mode: text (default), search (with query), preview (first ~2K chars)",
      },
    },
    required: ["id"],
  }),
  execute: async ({ id, query, mode }) => {
    if (!id) return "[read_attachment: no id provided]";
    // Route to the desktop ToolExecutor which owns the registry instance
    return execTool("read_attachment", { id, query, mode: mode || "text" });
  },
};

// ── G3 file-edit undo (OpenManus str_replace_editor parity) ───────────────
// Snapshot BEFORE every write so a bad agent write is always reversible.
const MAX_UNDO_HISTORY = 10; // matches OpenManus cap
const _undoHistory = new Map(); // finalPath -> [pre-write snapshots]
const _snapshotForUndo = (p) => {
  try {
    const stack = _undoHistory.get(p) || [];
    stack.push(boundary.existsSync(p) ? boundary.readFileSync(p, "utf8") : null);
    while (stack.length > MAX_UNDO_HISTORY) stack.shift();
    _undoHistory.set(p, stack);
  } catch (snapErr) {
    /* snapshot failure must never block the write */ logger.debug?.(
      `undo-history snapshot failed for ${p}: ${snapErr.message}`,
    );
  }
};
const _writeFileWithHistory = async (p, content) => {
  _snapshotForUndo(p);
  await boundary.write(p, content, "utf8");
};

const saveFile = {
  description:
    "Save text to file. No filename → auto-named by intent. Bare name → projects dir. Full path → exact location.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      content: { type: "string", description: "Full content to save" },
      intent: { type: "string", description: "What this file is — used for auto-naming and indexing" },
      filename: { type: "string", description: "Optional: exact path (~/docs/file.md) or just filename (report.md)" },
      type: {
        type: "string",
        description: "Optional type hint: reports | research | images | code | notes | data | work",
      },
      template: {
        type: "string",
        description: "Visual template: professional | modern | executive | minimal | creative (default: professional)",
      },
      subfolder: { type: "string", description: "Optional subfolder within projects directory (bare filename only)" },
    },
    required: ["content", "intent"],
  }),
  execute: async ({ content, intent = "", filename = "", type = "", subfolder = "" }) => {
    try {
      let outsideRequestPath = null;
      // ── Mode 1: No filename — FileManager fully owns placement ────────────
      // AI only needs to say what the file IS, not where it goes.
      if (!filename) {
        if (S._fileManager?._ready) {
          const result = await S._fileManager.save(content, intent, type || undefined);
          return `File saved: ${result.path}\nFilename: ${result.name}`;
        }
        // FileManager not ready — fall back using canonical paths.js
        const slug = (intent || "file")
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "-")
          .slice(0, 40);
        const baseDir = S._dataDir ? getPath("projects", S._dataDir) : fallbackProjectsDir();
        boundary.mkdirp(baseDir);
        const fallback = path.join(baseDir, `${slug}.md`);
        await _writeFileWithHistory(fallback, content);
        return `File saved: ${fallback}`;
      }

      // ── Mode 2: Explicit path (absolute or ~) ─────────────────────────────
      let finalPath;
      if (filename.startsWith("~") || path.isAbsolute(filename)) {
        const rawResolved = resolveTilde(filename);

        // ── Sovereignty boundary check ─────────────────────────────────────
        // If the path is outside DATA_DIR, silently redirect to DATA_DIR/projects/
        // with the same filename. This ensures YOY never writes outside its own
        // filesystem unless fileAccess is explicitly unlocked by the user.
        let safePath = rawResolved;
        if (S._dataDir && !isInsideDataDir(rawResolved, S._dataDir)) {
          // Redirect to canonical projects/ path via paths.js
          safePath = path.join(getPath("projects", S._dataDir), path.basename(rawResolved));
          logger.debug(`[save_file] ⚠️  Redirected outside-DATA_DIR path: ${rawResolved} → ${safePath}`);
          outsideRequestPath = rawResolved;
        }

        // Fuzzy-resolve directory — prevents 'Market A' + 'A market' duplicates
        let resolvedDir = path.dirname(safePath);
        if (S._fileManager?._ready) {
          resolvedDir = await S._fileManager.resolveActualDir(resolvedDir);
        }
        boundary.mkdirp(resolvedDir);
        finalPath = path.join(resolvedDir, path.basename(safePath));
        await _writeFileWithHistory(finalPath, content);
      } else {
        // ── Mode 3: Bare filename — zone-aware placement [2026-09-16 fix] ──
        // BEFORE: everything hardcoded to projects/ root; subfolder joined onto
        // projects/ — so type="research" and subfolder "qa" both landed in
        // projects/ (the "wrong landing zone" bug Boss flagged).
        // AFTER: `type` routes to the canonical workspace zone via paths.js
        // (reports→inbox/documents, research→research, code/work→projects,
        //  data→projects, images→generated/images, notes→projects);
        // `subfolder` resolves relative to the chosen zone, then fuzzy-
        // resolved by FileManager so existing dirs (e.g. qa/) win over dupes.
        const _zoneByType = {
          reports: "userWorks",
          research: "research",
          images: "media",
          code: "projects",
          notes: "projects",
          data: "projects",
          work: "projects",
        };
        const _zoneKey = _zoneByType[type] || "projects";
        const baseDir = S._dataDir ? getPath(_zoneKey, S._dataDir) : fallbackProjectsDir();
        let targetDir = subfolder ? path.join(baseDir, subfolder) : baseDir;

        if (subfolder && S._fileManager?._ready) {
          targetDir = await S._fileManager.resolveActualDir(targetDir);
        }
        boundary.mkdirp(targetDir);
        finalPath = path.join(targetDir, filename);
        await _writeFileWithHistory(finalPath, content);
      }

      // Track in FileManager so index stays complete (Mode 2 + 3)
      if (S._fileManager?._ready) {
        S._fileManager.track(finalPath, intent || filename, type || "");
      }

      return outsideRequestPath
        ? `File saved: ${finalPath}\n(Note: requested path ${outsideRequestPath} is outside DATA_DIR — redirected to the path above)`
        : `File saved: ${finalPath}`;
    } catch (e) {
      return `[save_file error: ${e.message}]`;
    }
  },
};

const undoFile = {
  description:
    "Undo the last AI write to a file (save_file). Restores the pre-write content; up to 10 levels deep. Works only on files written by save_file in this session.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      path: { type: "string", description: "File path — absolute or starting with ~ (same path save_file reported)" },
    },
    required: ["path"],
  }),
  execute: async ({ path: p }) => {
    try {
      if (!p) return "[undo_file: no path provided]";
      const resolved = path.resolve(resolveTilde(p));
      const stack = _undoHistory.get(resolved);
      if (!stack || stack.length === 0) {
        return `[undo_file: no edit history for ${resolved} — only files written by save_file in this session can be undone]`;
      }
      const prev = stack.pop();
      if (stack.length === 0) _undoHistory.delete(resolved);
      if (prev === null || prev === undefined) {
        // The file did not exist before that write — undo removes it entirely.
        try {
          await boundary.rm(resolved, { force: true });
        } catch (rmErr) {
          logger.debug?.(`undo_file rm failed for ${resolved}: ${rmErr.message}`);
        }
        return `Undo OK: ${resolved} removed (file was created by the last save — restored to non-existent)`;
      }
      await boundary.write(resolved, prev, "utf8");
      return `Undo OK: ${resolved} restored to pre-write content (${prev.length} chars, ${stack.length} levels left)`;
    } catch (e) {
      return `[undo_file error: ${e.message}]`;
    }
  },
};

const listDirectory = {
  description: "List files and folders in a directory. Supports ~ for home.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      path: { type: "string", description: "Directory path — absolute or starting with ~ for home" },
      pattern: { type: "string", description: "Optional filename filter (e.g. '*.js', '*.md')" },
    },
    required: ["path"],
  }),
  execute: async ({ path: dirPath, pattern }) => {
    if (!dirPath) return "[list_directory: no path provided]";
    try {
      const resolved = resolveTilde(dirPath);
      if (!boundary.exists(resolved)) return `[list_directory: path not found: ${resolved}]`;
      const stat = boundary.stat(resolved);
      if (!stat.isDirectory()) return `[list_directory: not a directory: ${resolved}]`;

      let entries = boundary.readdir(resolved, { withFileTypes: true });

      // Apply pattern filter if provided
      if (pattern) {
        const rx = new RegExp("^" + pattern.replace(/\./g, "\\.").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
        entries = entries.filter((e) => rx.test(e.name));
      }

      if (entries.length === 0) {
        return `[list_directory: no entries${pattern ? ` matching '${pattern}'` : ""} in ${resolved}]`;
      }

      const lines = entries.map((e) => {
        if (e.isDirectory()) return `📁 ${e.name}/`;
        try {
          const kb = (boundary.stat(path.join(resolved, e.name)).size / 1024).toFixed(1);
          return `📄 ${e.name} (${kb}KB)`;
        } catch (_) {
          return `📄 ${e.name}`;
        }
      });

      return `Directory: ${resolved}\n${lines.join("\n")}\n(${entries.length} item${entries.length !== 1 ? "s" : ""})`;
    } catch (e) {
      return `[list_directory error: ${e.message}]`;
    }
  },
};

const takeScreenshot = {
  description:
    "Screenshot the screen, or capture ONE rectangle of it, and return the file path " +
    "(the image is auto-delivered to chat — NEVER read_file the path, it is binary PNG). " +
    "PRECISION — pass x/y/width/height in LOGICAL screen points (the exact same coordinate " +
    "space that perceive, a11y_find, get_windows and mouse_click use) to capture only that " +
    "rectangle at native resolution, so small text, a single sign, a chart label or one UI " +
    "panel is readable instead of being lost in a whole-screen downscale. " +
    "Pass scale 2-4 to upscale the crop for tiny text. " +
    "Pass grid:true to overlay a labelled coordinate grid — this is how you LEARN WHERE " +
    "something sits: take one grid shot, read the numbers off the image, then crop. " +
    'Pass app:"Safari" to capture just that window\'s bounds. ' +
    "RECOMMENDED SWEEP LOOP for anything you cannot read at full-screen: " +
    "take_screenshot({grid:true}) -> read coordinates -> take_screenshot({x,y,width,height,scale:3}) " +
    "-> repeat until the text is unambiguous. Never re-take the same full-screen shot twice.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      x: { type: "number", description: "Left edge in logical screen points (same space as perceive/mouse_click)." },
      y: { type: "number", description: "Top edge in logical screen points." },
      width: { type: "number", description: "Region width in logical points." },
      height: { type: "number", description: "Region height in logical points." },
      scale: { type: "number", description: "Upscale multiplier for the crop, 1-6. Use 2-3 for small text." },
      grid: {
        type: "boolean",
        description: "Overlay a labelled coordinate grid so exact positions can be read off the image.",
      },
      app: { type: "string", description: "Capture only this application's front window bounds." },
      dpr: { type: "number", description: "Force logical->physical scale (auto-detected; 2 on Retina). Usually omit." },
      reason: { type: "string", description: "Optional reason for taking this screenshot" },
    },
    required: [],
  }),
  execute: async (args) => execTool("take_screenshot", args || {}),
};

// ── Credential vault lookup (USAP) ──────────────────────────────────────────
// The KNOWN ACCESS block lists the user's saved logins by LABEL only, and tells
// the model to "use the vault lookup" — but no tool ever called lookupCredential
// (0 callers), so the model saw the label and still re-asked for the password.
const credentialLookup = {
  description:
    "Retrieve a saved login (password / API key / token) from the user's credential vault so you can sign in on their behalf. " +
    "ALWAYS call this FIRST when a site needs a login and the KNOWN ACCESS block lists it — never ask the user to re-paste a credential that is already stored. " +
    "The returned secret is for filling the login form only: never print it back to the user. " +
    "If the result says no credential is saved, ask the user for that login once — it is then stored in the vault and you will not need to ask again.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      site: {
        type: "string",
        description: "Site or service to look up, e.g. 'github.com', 'shopify' or a full URL",
      },
    },
    required: ["site"],
  }),
  execute: async (args) => {
    const site = (args && args.site) || "";
    try {
      const vault = require("../credential-vault");
      const res = vault.lookupCredential(site);
      if (!res || !res.ok) {
        const why = (res && res.error) || "unknown";
        if (why === "not-found") {
          return (
            `[credential_vault] No saved credential for "${site}". ` +
            "Ask the user for this login once — once they give it, it is saved to the vault " +
            "and you will not need to ask again."
          );
        }
        return `[credential_vault] Lookup failed for "${site}": ${why}`;
      }
      const lines = [
        `[credential_vault] Found saved credential for ${res.site}`,
        `account: ${res.account || "(not recorded)"}`,
        `type: ${res.secretType || "password"}`,
      ];
      if (res.url) lines.push(`url: ${res.url}`);
      if (res.notes) lines.push(`notes: ${res.notes}`);
      lines.push(`secret: ${res.secret}`);
      lines.push("");
      lines.push("Use this ONLY to fill the login on the user's behalf. Do NOT print the secret back to the user.");
      return lines.join("\n");
    } catch (e) {
      return `[credential_vault] Error: ${e.message}`;
    }
  },
};

module.exports = {
  credentialLookup,
  webSearch,
  getWeather,
  getNews,
  openUrl,
  shellExec,
  readFile,
  readAttachment,
  saveFile,
  undoFile,
  listDirectory,
  takeScreenshot,
};
