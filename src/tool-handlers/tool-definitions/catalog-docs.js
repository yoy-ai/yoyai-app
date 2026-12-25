/**
 * Tool catalog — Document Creation
 * [AME u210] byte-verbatim slice of tool-definitions.js L668-873 (sha 3b297088bdc271c9)
 */
module.exports = [
  // ── Document Creation ──
  {
    type: "function",
    function: {
      name: "create_document",
      description:
        "Create DOCX/XLSX/PPTX/PDF/ODT/ODS/ODP via Python libraries (python-docx, openpyxl, python-pptx, fpdf2). No API key. Auto-delivers. LibreOffice app used for read/edit of existing Office files via app control.",
      parameters: {
        type: "object",
        properties: {
          format: {
            type: "string",
            enum: ["docx", "xlsx", "pptx", "odt", "ods", "odp", "pdf"],
            description: "Output format",
          },
          title: { type: "string", description: "Document title" },
          content: {
            type: "string",
            description: "Content (markdown text, JSON rows, or slide outline)",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
          template: {
            type: "string",
            description: "Style: professional|modern|executive|minimal|creative",
          },
        },
        required: ["format", "title", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_chart",
      description: "Create chart as PNG (bar, line, pie, scatter, area, heatmap, radar, doughnut).",
      parameters: {
        type: "object",
        properties: {
          chart_type: {
            type: "string",
            enum: ["bar", "line", "pie", "scatter", "area", "heatmap", "histogram", "radar", "doughnut"],
            description: "Chart type",
          },
          title: { type: "string", description: "Chart title" },
          data: {
            type: "object",
            description: "{ labels: [], datasets: [{ label, data: [] }] }",
          },
          style: {
            type: "string",
            enum: ["professional", "dark", "minimal", "vibrant", "pastel"],
            description: "Visual style",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
        },
        required: ["chart_type", "title", "data"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_presentation",
      description: "Create PowerPoint deck with slides, bullets, notes. python-pptx, no API key.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Deck title" },
          slides: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string", description: "Slide title" },
                content: {
                  type: "string",
                  description: "Body (\\n for breaks, - for bullets)",
                },
                layout: {
                  type: "string",
                  enum: ["title", "content", "section", "blank"],
                  description: "Slide layout",
                },
                notes: { type: "string", description: "Speaker notes" },
              },
              required: ["title"],
            },
            description: "Slides array",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
        },
        required: ["title", "slides"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_spreadsheet",
      description: "Create Excel with data, formatting, multi-sheet. openpyxl, no API key.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Filename (no extension)" },
          sheets: {
            type: "array",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Sheet name" },
                headers: {
                  type: "array",
                  items: { type: "string" },
                  description: "Column headers",
                },
                rows: {
                  type: "array",
                  items: { type: "array" },
                  description: "Row data (array of arrays)",
                },
                column_widths: {
                  type: "array",
                  items: { type: "number" },
                  description: "Optional widths",
                },
              },
              required: ["name", "headers", "rows"],
            },
            description: "Sheets array",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
        },
        required: ["title", "sheets"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_qrcode",
      description: "Generate QR code as PNG. Supports URL, text, vCard, WiFi.",
      parameters: {
        type: "object",
        properties: {
          data: { type: "string", description: "Content to encode" },
          title: { type: "string", description: "Filename (no extension)" },
          size: {
            type: "number",
            description: "Image pixels (default 512)",
          },
          fill_color: {
            type: "string",
            description: "Foreground color (default #0D47A1)",
          },
          back_color: {
            type: "string",
            description: "Background color (default white)",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
        },
        required: ["data"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_3d_model",
      description:
        "Create 3D models as GLB/STL/OBJ. Pass `script` (Bob-Pipe) to use the Bob engine: per-part checks (watertight/volume/bbox) + a path-traced cover PNG. Call with spec:'cli' first to read the Bob-Pipe language. Without `script` it falls back to the simple trimesh keyword path (e.g. 'box 2x1x3').",
      parameters: {
        type: "object",
        properties: {
          description: {
            type: "string",
            description: "What to create (e.g. 'box 2x1x3', 'sphere r=2'). Optional when script is given.",
          },
          format: {
            type: "string",
            enum: ["glb", "gltf", "stl", "obj", "3mf"],
            description: "Output format (default glb)",
          },
          output_path: {
            type: "string",
            description: "Optional output path",
          },
          script: {
            type: "string",
            description:
              "Bob-Pipe source (Bob engine). Z up, metres, degrees. e.g. 'box(1,0.8,0.04) | bevel(vertical, 0.05) | mat(\"walnut\")'. Errors come back with line/column + the fix — read them and retry.",
          },
          render_cover: {
            type: "boolean",
            description: "When a script is given, also render a cover PNG next to the model (default true).",
          },
          spec: {
            type: "string",
            description:
              "Return the Bob-Pipe language reference instead of creating a model. Omit the topic for the core language; topics: materials|scene|anim|rig|sculta|cli|all.",
          },
        },
        required: [],
      },
    },
  },
];
