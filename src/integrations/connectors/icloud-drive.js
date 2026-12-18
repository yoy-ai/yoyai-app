// ============================================
// YOYAI iCloud Drive Connector
// Runtime truth (HONEST SCOPE):
// - Apple exposes NO public REST API for iCloud Drive (unlike iCloud Calendar
//   which has CalDAV). CloudKit Web Services requires a server-to-server
//   container token — NOT a user-connectable OAuth flow.
// - BUT: YOY runs as a native app on macOS, where iCloud Drive IS a real local
//   folder: ~/Library/Mobile Documents/com~apple~CloudDocs
//   Reading/writing that folder gives genuine iCloud Drive access — files sync
//   to the user's iPhone/iPad/other Macs through iCloud automatically.
// - Therefore this connector is a LOCAL-FILESYSTEM connector scoped to the
//   iCloud Drive root. Zero Apple API keys, zero CASA review required.
// - Safety: every path is resolved and jailed inside the root (no traversal).
// - Writes are exposed but catalog policy marks this connector risk tier / approval.
// ============================================

// ---------------------------------------------------------------------------
// security/detect-non-literal-fs-filename — suppressed once, documented, for
// the whole file. The rule requires a string literal as an fs() filename, which
// is structurally impossible here: this connector's entire purpose is to probe
// and operate on a root that is discovered at runtime, so every fs path is a
// variable. Provenance of each non-literal path, all three verified in-file:
//   1. _candidateRoots() — fixed suffixes joined onto os.homedir(); no input.
//   2. creds.rootPath — the operator's own saved config, tilde-expanded.
//   3. _safePath() (L193) — jails every tool-supplied folderPath/filePath via
//      path.resolve + path.relative, and throws on ".." or absolute escapes.
// Net: no path reaches fs without passing through (1), (2) or (3). Dropping this
// suppression is only correct together with deleting the dynamic-root feature.
// Any NEW fs call below must route through _safePath() to keep this true.
// ---------------------------------------------------------------------------
const BaseConnector = require("../base-connector");
const path = require("path");
const os = require("os");
const boundary = require("../../runtime/util/boundary-fs");

// Candidate roots — standard macOS iCloud Drive location first.
function _candidateRoots() {
  const home = os.homedir();
  return [
    path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs"),
    // Legacy / alternate
    path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "Documents"),
  ];
}

// macOS TCC (Transparency, Consent & Control) blocks reading ~/Library/Mobile
// Documents until the app is granted Full Disk Access or Files & Folders access.
// Surface that as an actionable message instead of a raw EPERM.
function _tccHint(err) {
  const code = err && err.code;
  if (code === "EPERM" || code === "EACCES") {
    return (
      "macOS blocked access to your iCloud Drive folder (TCC permission). " +
      "Fix: System Settings → Privacy & Security → Full Disk Access → enable YOY " +
      "(or Files & Folders → allow access to iCloud Drive), then reopen YOY."
    );
  }
  return err && err.message ? err.message : String(err);
}

// Single owner for the tool failure envelope. 18 sites hand-copied this object
// literal; a new failure path now cannot drift in shape (e.g. emit `message`
// where every consumer reads `error`). Returns a NEW object per call.
const _fail = (error) => ({ success: false, error });

function _detectRoot() {
  for (const p of _candidateRoots()) {
    try {
      if (boundary.exists(p) && boundary.stat(p).isDirectory()) return p;
    } catch (e) {
      // Probe-only: a candidate we cannot stat is simply not a usable root.
      // Surfaced at debug level so a permission/EIO fault is diagnosable.
      if (process.env.YOY_CONNECTOR_DEBUG) console.warn("[icloud-drive] root probe failed:", p, e && e.code);
    }
  }
  return null;
}

class ICloudDriveConnector extends BaseConnector {
  constructor() {
    super("icloud-drive", {
      name: "iCloud Drive",
      category: "files",
      authType: "local",
      description:
        "iCloud Drive access via the local macOS iCloud folder. Apple has no public iCloud Drive REST API, but on macOS the Drive is a real folder that syncs to all the user's Apple devices. Behaves like OneDrive/Google Drive for list/search/read/write.",
      requiredFields: [
        {
          key: "rootPath",
          label: "iCloud Drive Folder",
          type: "text",
          placeholder: "~/Library/Mobile Documents/com~apple~CloudDocs",
          help: "Auto-detected on macOS. Only change this if your iCloud Drive lives elsewhere (e.g. a custom sync location).",
          optional: true,
        },
      ],
      tools: [
        {
          name: "list_files",
          description: "List files and folders inside a folder in iCloud Drive.",
          parameters: {
            type: "object",
            properties: {
              folderPath: {
                type: "string",
                description: "Relative folder path inside iCloud Drive. Default: root.",
                default: "",
              },
              limit: { type: "number", default: 50 },
            },
            required: [],
          },
        },
        {
          name: "search_files",
          description: "Search for files by name (recursive, capped depth) in iCloud Drive.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Filename contains this text (case-insensitive)" },
              folderPath: { type: "string", description: "Relative folder to start from. Default: root.", default: "" },
              limit: { type: "number", default: 25 },
            },
            required: ["query"],
          },
        },
        {
          name: "get_file_info",
          description: "Get metadata (size, modified time, type) for a file or folder.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string", description: "Relative path inside iCloud Drive" },
            },
            required: ["filePath"],
          },
        },
        {
          name: "read_file",
          description: "Read the text content of a file in iCloud Drive (UTF-8, size-capped).",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string", description: "Relative path inside iCloud Drive" },
              maxBytes: { type: "number", default: 200000 },
            },
            required: ["filePath"],
          },
        },
        {
          name: "create_folder",
          description: "Create a folder in iCloud Drive.",
          parameters: {
            type: "object",
            properties: {
              folderPath: { type: "string", description: "Relative folder path to create" },
            },
            required: ["folderPath"],
          },
        },
        {
          name: "save_file",
          description: "Write a UTF-8 text file into iCloud Drive (creates parent folders).",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string", description: "Relative file path inside iCloud Drive" },
              content: { type: "string", description: "Text content to write" },
            },
            required: ["filePath", "content"],
          },
        },
        {
          name: "delete_file",
          description: "Delete a file or empty folder in iCloud Drive. Irreversible.",
          parameters: {
            type: "object",
            properties: {
              filePath: { type: "string", description: "Relative path inside iCloud Drive" },
            },
            required: ["filePath"],
          },
        },
      ],
    });
  }

  // ============================================
  // ROOT RESOLUTION + JAIL
  // ============================================
  _resolveRoot() {
    const creds = this.credentials || {};
    // Explicit custom path wins — do NOT silently fall back to auto-detect,
    // otherwise a mistyped path would quietly read the wrong folder.
    if (creds.rootPath) {
      const expanded = creds.rootPath.replace(/^~(?=$|\/)/, os.homedir());
      try {
        if (boundary.exists(expanded) && boundary.stat(expanded).isDirectory()) return expanded;
      } catch (e) {
        console.warn("[icloud-drive] custom rootPath not statable:", expanded, e && e.code);
      }
      console.warn("[icloud-drive] custom rootPath is not a directory:", expanded);
      return null;
    }
    return _detectRoot();
  }

  /**
   * Resolve a user-supplied relative path and jail it inside the root.
   * Throws on traversal attempts or when the root does not exist.
   */
  _safePath(relPath) {
    const root = this._resolveRoot();
    if (!root) {
      throw new Error(
        "iCloud Drive folder not found. On macOS it should be ~/Library/Mobile Documents/com~apple~CloudDocs. Make sure iCloud Drive is enabled in System Settings → Apple ID → iCloud.",
      );
    }
    const clean = String(relPath || "").replace(/^[/\\]+/, "");
    const target = path.resolve(root, clean);
    const rootResolved = path.resolve(root);
    // Jail: target must be root itself or strictly inside it.
    const rel = path.relative(rootResolved, target);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("Path escapes the iCloud Drive root. Access denied.");
    }
    return { root: rootResolved, target, rel };
  }

  // ============================================
  // CONNECTION MANAGEMENT
  // Connected = the iCloud Drive folder exists on this machine.
  // ============================================
  loadCredentials() {
    try {
      const root = this._resolveRoot();
      if (root) {
        // Existence is NOT connectivity. macOS TCC can hand us the folder path
        // (stat succeeds) while blocking readdir on ~/Library/Mobile Documents.
        // Claiming "connected" there would advertise 7 iCloud tools that every
        // single call fails — the dead-configuration trap. So probe readability
        // first, and keep the actionable TCC fix in lastError for the UI.
        try {
          boundary.readdir(root);
        } catch (permErr) {
          this.connected = false;
          this.credentials = { rootPath: root, oauthConnected: false, localFolder: true };
          this.lastError = _tccHint(permErr);
          return this.credentials;
        }
        this.connected = true;
        this.credentials = { rootPath: root, oauthConnected: false, localFolder: true };
        this.accountEmail = null;
        return this.credentials;
      }
    } catch (e) {
      // Was fully silent: connect() returned null and the cause was destroyed,
      // so the failure surfaced far from here (or never).
      console.warn("[icloud-drive] connect() failed:", e && e.message ? e.message : e);
    }
    this.connected = false;
    this.credentials = null;
    return null;
  }

  async testConnection() {
    try {
      const root = this._resolveRoot();
      if (!root) {
        return {
          success: false,
          message:
            "iCloud Drive folder not found. Enable iCloud Drive in System Settings → Apple ID → iCloud, or set a custom folder path in setup.",
        };
      }
      let entries;
      try {
        entries = boundary.readdir(root);
      } catch (permErr) {
        return { success: false, message: `iCloud Drive found but unreadable: ${_tccHint(permErr)}` };
      }
      this.connected = true;
      this.lastValidatedAt = new Date().toISOString();
      return {
        success: true,
        message: `iCloud Drive connected (${entries.length} item${entries.length === 1 ? "" : "s"} at root). Folder: ${root}`,
      };
    } catch (e) {
      this.connected = false;
      this.lastError = e.message;
      return { success: false, message: `iCloud Drive test failed: ${e.message}` };
    }
  }

  // ============================================
  // TOOLS
  // ============================================
  async executeTool(toolName, args = {}) {
    this.loadCredentials();
    if (!this.connected) {
      return {
        error: this.lastError
          ? `iCloud Drive is not connected. ${this.lastError}`
          : "iCloud Drive is not connected. Enable iCloud Drive on this Mac or set the folder path in setup.",
      };
    }
    try {
      switch (toolName) {
        case "list_files":
          return this._listFiles(args);
        case "search_files":
          return this._searchFiles(args);
        case "get_file_info":
          return this._getFileInfo(args);
        case "read_file":
          return this._readFile(args);
        case "create_folder":
          return this._createFolder(args);
        case "save_file":
          return this._saveFile(args);
        case "delete_file":
          return this._deleteFile(args);
        default:
          return { error: `Unknown iCloud Drive tool: ${toolName}` };
      }
    } catch (e) {
      return { error: `iCloud Drive error: ${e.message}` };
    }
  }

  _entryInfo(dir, name) {
    const full = path.join(dir, name);
    let st;
    try {
      st = boundary.stat(full);
    } catch (_) {
      return null;
    }
    return {
      name,
      path: full,
      type: st.isDirectory() ? "Folder" : "File",
      size: st.isDirectory() ? null : st.size,
      modified: st.mtime ? st.mtime.toISOString() : null,
    };
  }

  _listFiles({ folderPath = "", limit = 50 } = {}) {
    const { root, target, rel } = this._safePath(folderPath);
    if (!boundary.exists(target)) return _fail(`Folder not found: ${rel || "/"}`);
    if (!boundary.stat(target).isDirectory()) return _fail(`Not a folder: ${rel}`);

    let names;
    try {
      names = boundary.readdir(target);
    } catch (permErr) {
      return _fail(_tccHint(permErr));
    }
    names = names.slice(0, Math.min(limit, 500));
    const files = names
      .map((n) => this._entryInfo(target, n))
      .filter(Boolean)
      .map((f) => ({ name: f.name, type: f.type, size: f.size, modified: f.modified }));

    return {
      success: true,
      folder: rel || "/",
      root,
      files,
      total: files.length,
    };
  }

  _searchFiles({ query, folderPath = "", limit = 25 } = {}) {
    if (!query) return _fail("query is required.");
    const { target } = this._safePath(folderPath);
    if (!boundary.exists(target)) return _fail("Search folder not found.");

    const needle = String(query).toLowerCase();
    const results = [];
    const maxDepth = 8;
    const maxVisit = 5000;
    let visited = 0;

    const walk = (dir, depth) => {
      if (depth > maxDepth || results.length >= limit || visited >= maxVisit) return;
      let names;
      try {
        names = boundary.readdir(dir);
      } catch (_) {
        return;
      }
      for (const n of names) {
        if (results.length >= limit || visited >= maxVisit) return;
        visited++;
        const full = path.join(dir, n);
        let st;
        try {
          st = boundary.stat(full);
        } catch (e) {
          // Skip unreadable entries instead of aborting the whole walk, but
          // never swallow the reason (permission denied used to be invisible).
          if (process.env.YOY_CONNECTOR_DEBUG) console.warn("[icloud-drive] walk stat failed:", full, e && e.code);
          continue;
        }
        if (n.toLowerCase().includes(needle)) {
          results.push({
            name: n,
            path: full,
            type: st.isDirectory() ? "Folder" : "File",
            size: st.isDirectory() ? null : st.size,
            modified: st.mtime ? st.mtime.toISOString() : null,
          });
        }
        if (st.isDirectory()) walk(full, depth + 1);
      }
    };
    walk(target, 0);

    return { success: true, query, results, total: results.length, scanned: visited };
  }

  _getFileInfo({ filePath } = {}) {
    if (!filePath) return _fail("filePath is required.");
    const { target } = this._safePath(filePath);
    if (!boundary.exists(target)) return _fail(`Not found: ${filePath}`);
    const st = boundary.stat(target);
    return {
      success: true,
      path: filePath,
      type: st.isDirectory() ? "Folder" : "File",
      size: st.isDirectory() ? null : st.size,
      created: st.birthtime ? st.birthtime.toISOString() : null,
      modified: st.mtime ? st.mtime.toISOString() : null,
    };
  }

  _readFile({ filePath, maxBytes = 200000 } = {}) {
    if (!filePath) return _fail("filePath is required.");
    const { target } = this._safePath(filePath);
    if (!boundary.exists(target)) return _fail(`Not found: ${filePath}`);
    const st = boundary.stat(target);
    if (st.isDirectory()) return _fail("Path is a folder, not a file.");

    const cap = Math.min(maxBytes, 2000000);
    if (st.size > cap) {
      return _fail(
        `File is ${st.size} bytes, exceeds cap of ${cap}. Increase maxBytes if intentional (hard cap 2,000,000).`,
      );
    }
    const buf = boundary.read(target);
    // Binary guard: NUL byte in first 8KB → not text.
    const probe = buf.subarray(0, Math.min(buf.length, 8192));
    if (probe.includes(0)) {
      return _fail("File appears to be binary (not UTF-8 text). Use get_file_info for metadata.");
    }
    return {
      success: true,
      path: filePath,
      size: st.size,
      content: buf.toString("utf8"),
    };
  }

  _createFolder({ folderPath } = {}) {
    if (!folderPath) return _fail("folderPath is required.");
    const { target, rel } = this._safePath(folderPath);
    if (boundary.exists(target)) return { success: true, message: `Folder already exists: ${rel}` };
    boundary.mkdirp(target);
    return { success: true, path: rel, message: `Folder created: ${rel}` };
  }

  _saveFile({ filePath, content } = {}) {
    if (!filePath) return _fail("filePath is required.");
    if (typeof content !== "string") return _fail("content must be a string.");
    const { target, rel } = this._safePath(filePath);
    boundary.mkdirp(path.dirname(target));
    boundary.write(target, content, "utf8");
    const st = boundary.stat(target);
    return {
      success: true,
      path: rel,
      size: st.size,
      message: `Saved ${rel} (${st.size} bytes) — will sync to all Apple devices via iCloud.`,
    };
  }

  _deleteFile({ filePath } = {}) {
    if (!filePath) return _fail("filePath is required.");
    const { target, rel } = this._safePath(filePath);
    if (!boundary.exists(target)) return _fail(`Not found: ${rel}`);
    const st = boundary.stat(target);
    if (st.isDirectory()) {
      const entries = boundary.readdir(target);
      if (entries.length > 0) {
        return _fail(`Folder is not empty (${entries.length} items). Refusing recursive delete.`);
      }
      boundary.rmdir(target);
    } else {
      boundary.remove(target);
    }
    return { success: true, path: rel, message: `Deleted: ${rel}` };
  }
}

module.exports = ICloudDriveConnector;
