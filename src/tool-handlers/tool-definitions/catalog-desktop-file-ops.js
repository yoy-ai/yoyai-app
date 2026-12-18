/**
 * Tool catalog — File Operations band (read/write/list/move/copy/delete/search/zip etc.)
 * [AME C605] byte-verbatim slice of tool-definitions/catalog-desktop.js L77-277 (band sha256 4442697eccd80dd428881f08f887156bc2b2e113e849e9689b148bdb33bf6b1b)
 */
module.exports = [
  // ── File Operations ──
  {
    type: "function",
    function: {
      name: "read_attachment",
      description:
        "Read an attached file's content on demand (manifest id like att_01, or filename). Modes: text | structure | rows. Optional query returns only matching segments. Use this for ANY file listed in the YOY Attachment Manifest instead of assuming you have seen it.",
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Manifest id (att_01) or filename from the attachment manifest",
          },
          query: {
            type: "string",
            description: "Optional — only return segments matching this query (much cheaper than full text)",
          },
          mode: {
            type: "string",
            enum: ["text", "structure", "rows"],
            description: "text = full/partial content, structure = metadata only, rows = spreadsheet with more rows",
          },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description:
        "Read file (text, code, PDF, DOCX, images/OCR). Up to 20K chars. Use read_file_chunk for large files.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "File path or plain description ('marble report')",
          },
          lines: {
            type: "number",
            description: "Max lines (default: full file)",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_file",
      description: "Save content to file. Auto-creates dirs.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path to write" },
          content: { type: "string", description: "Content to write" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List files/folders in directory. Supports ~ for home.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory path" },
          pattern: {
            type: "string",
            description: "Filename filter (e.g. '*.js')",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file_chunk",
      description: "Read line range from large file. Use grep -n first for line numbers.",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "File path" },
          startLine: {
            type: "number",
            description: "Start line (1-based)",
          },
          endLine: { type: "number", description: "End line (inclusive)" },
        },
        required: ["filePath", "startLine", "endLine"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_source_file",
      description: "Full file rewrite with git checkpoint. Use patch_source_file for large files.",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "File path" },
          content: { type: "string", description: "Full file content" },
          reason: { type: "string", description: "Why this change" },
        },
        required: ["filePath", "content", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "patch_source_file",
      description: "Find-and-replace in file. oldText must match exactly. Preferred for large files.",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "Source file path" },
          oldText: {
            type: "string",
            description: "Exact text to find (including whitespace)",
          },
          newText: { type: "string", description: "Replacement text" },
          reason: { type: "string", description: "Why this change" },
        },
        required: ["filePath", "oldText", "newText", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "build_and_deploy",
      description: "Run tests + build + deploy YOY. HQ devMode only.",
      parameters: {
        type: "object",
        properties: {
          skipTests: {
            type: "boolean",
            description: "Skip tests (emergency only)",
          },
          target: { type: "string", description: "Deploy target path" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "file_save_smart",
      description: "Save file. Auto-names by intent if no filename. FileManager-indexed.",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "Content to save" },
          intent: {
            type: "string",
            description: "What this file is (for auto-naming)",
          },
          filename: {
            type: "string",
            description: "Optional filename or full path",
          },
          type: {
            type: "string",
            description: "Type hint: reports|research|code|notes|data|work",
          },
          subfolder: { type: "string", description: "Optional subfolder" },
        },
        required: ["content", "intent"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "file_find_smart",
      description: "Find files by name or content in projects directory.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query" },
          limit: {
            type: "number",
            description: "Max results (default 10)",
          },
        },
        required: ["query"],
      },
    },
  },
];
