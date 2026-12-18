// ── PDF family (pdf-lib) — extracted from tool-defs-documents.js [AME C590] ──
// Verbatim band L385-575 @ pinned 8fed0d6a8: pdf-lib require + fillPdfForm +
// mergePdfs + createPdf + listPdfFields (4 tools). Consumers unchanged:
// tool-defs-documents.js re-exports by name; tool-tables-tier/tool-groups by name.
// ctx contract: in = tool-state {S, execTool} + jsonSchema + fs + os; out = 4 tool defs.
// No closure captures (flat CJS, C583-C587 scheduler-family pattern).
const { jsonSchema } = require("ai");
const fs = require("fs");
const os = require("os");
const { S, execTool } = require("./tool-state");

const { PDFDocument, rgb, StandardFonts } = require("pdf-lib");

const fillPdfForm = {
  description:
    "Fill form fields in an existing PDF (contracts, applications, invoices). " +
    "Use when user says 'fill this form', 'complete this contract', 'sign this PDF'. " +
    "Not for reading PDF text (use read_file) or creating documents (use create_document).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      pdf_path: { type: "string", description: "Path to the PDF form to fill" },
      fields: {
        type: "object",
        description: "Key-value pairs: key = field name, value = text to fill",
        additionalProperties: { type: "string" },
      },
      output_path: {
        type: "string",
        description: "Save path for filled PDF (default: same dir, '_filled' suffix)",
      },
    },
    required: ["pdf_path", "fields"],
  }),
  execute: async (args) => {
    try {
      const filePath = args.pdf_path.replace(/^~/, os.homedir());
      if (!fs.existsSync(filePath)) return `[fill_pdf_form: file not found: ${args.pdf_path}]`;

      const pdfBytes = fs.readFileSync(filePath);
      const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const form = pdfDoc.getForm();
      const filled = [];

      for (const [name, value] of Object.entries(args.fields || {})) {
        try {
          const field = form.getField(name);
          if (field) {
            // Handle different field types
            if (field.constructor.name === "PDFTextField") {
              field.setText(String(value));
            } else if (field.constructor.name === "PDFCheckBox") {
              const v = String(value).toLowerCase();
              if (v === "true" || v === "yes" || v === "1" || v === "✓" || v === "x") {
                field.check();
              } else {
                field.uncheck();
              }
            } else if (field.constructor.name === "PDFDropdown") {
              field.select(String(value));
            } else if (field.constructor.name === "PDFRadioGroup") {
              field.select(String(value));
            }
            filled.push(name);
          }
        } catch (_) {
          // Field not found by name — try case-insensitive match
          const fields = form.getFields();
          const match = fields.find((f) => f.getName().toLowerCase() === name.toLowerCase());
          if (match && match.constructor.name === "PDFTextField") {
            match.setText(String(value));
            filled.push(match.getName());
          }
        }
      }

      // Also list available fields for the AI to retry if some failed
      const allFields = form.getFields().map((f) => `${f.getName()} (${f.constructor.name.replace("PDF", "")})`);

      const outPath = args.output_path
        ? args.output_path.replace(/^~/, os.homedir())
        : filePath.replace(/\.pdf$/i, "_filled.pdf");
      const savedBytes = await pdfDoc.save();
      fs.writeFileSync(outPath, savedBytes);

      // Track in FileManager index + push to chatroom
      if (S._executor && typeof S._executor._notifyFileSaved === "function") {
        await S._executor._notifyFileSaved(outPath, "Filled PDF Form");
      }

      return (
        `PDF form filled and saved to: ${outPath}\nFilled fields: ${filled.join(", ")}\n` +
        (filled.length < Object.keys(args.fields || {}).length
          ? `Available fields: ${allFields.join(", ")}\nSome fields not found — check field names above.`
          : "")
      );
    } catch (e) {
      return `[fill_pdf_form error: ${e.message}]`;
    }
  },
};

const mergePdfs = {
  description: "Merge multiple PDF files into one. Use when user says 'combine these PDFs', 'merge these documents'.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      pdf_paths: {
        type: "array",
        items: { type: "string" },
        description: "Array of PDF file paths to merge (in order)",
      },
      output_path: { type: "string", description: "Output path for merged PDF" },
    },
    required: ["pdf_paths"],
  }),
  execute: async (args) => {
    try {
      const paths = (args.pdf_paths || []).map((p) => p.replace(/^~/, os.homedir()));
      const missing = paths.filter((p) => !fs.existsSync(p));
      if (missing.length > 0) return `[merge_pdfs: files not found: ${missing.join(", ")}]`;

      const mergedPdf = await PDFDocument.create();
      for (const p of paths) {
        const bytes = fs.readFileSync(p);
        const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
        pages.forEach((page) => mergedPdf.addPage(page));
      }

      const outPath = (args.output_path || "merged.pdf").replace(/^~/, os.homedir());
      const savedBytes = await mergedPdf.save();
      fs.writeFileSync(outPath, savedBytes);

      // Track in FileManager index + push to chatroom
      if (S._executor && typeof S._executor._notifyFileSaved === "function") {
        await S._executor._notifyFileSaved(outPath, "Merged PDF");
      }

      return `Merged ${paths.length} PDFs into: ${outPath} (${Math.round(savedBytes.length / 1024)}KB)`;
    } catch (e) {
      return `[merge_pdfs error: ${e.message}]`;
    }
  },
};

const createPdf = {
  description: "Create simple PDF from text. Complex formatted → create_document (Python fpdf2).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      title: { type: "string", description: "Document title" },
      content: { type: "string", description: "Body text content" },
      output_path: { type: "string", description: "Output file path" },
    },
    required: ["title", "content"],
  }),
  execute: async (args) => execTool("create_pdf", args),
};

const listPdfFields = {
  description:
    "List all fillable form fields in a PDF. Use BEFORE fill_pdf_form to discover available field names and types.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      pdf_path: { type: "string", description: "Path to the PDF" },
    },
    required: ["pdf_path"],
  }),
  execute: async (args) => {
    try {
      const filePath = args.pdf_path.replace(/^~/, os.homedir());
      if (!fs.existsSync(filePath)) return `[list_pdf_fields: file not found: ${args.pdf_path}]`;

      const pdfBytes = fs.readFileSync(filePath);
      const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
      const form = pdfDoc.getForm();
      const fields = form.getFields();

      if (fields.length === 0) return "This PDF has no fillable form fields.";

      const listed = fields.map((f) => {
        const type = f.constructor.name.replace("PDF", "");
        let extra = "";
        try {
          if (f.constructor.name === "PDFTextField") extra = ` (current: "${f.getText() || ""}")`;
          else if (f.constructor.name === "PDFCheckBox") extra = f.isChecked() ? " (checked)" : " (unchecked)";
          else if (f.constructor.name === "PDFDropdown") extra = ` (options: ${f.getOptions().join(", ")})`;
          else if (f.constructor.name === "PDFRadioGroup") extra = ` (options: ${f.getOptions().join(", ")})`;
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
        return `- ${f.getName()} [${type}]${extra}`;
      });

      return `PDF form fields (${fields.length}):\n${listed.join("\n")}`;
    } catch (e) {
      return `[list_pdf_fields error: ${e.message}]`;
    }
  },
};

module.exports = { fillPdfForm, mergePdfs, createPdf, listPdfFields };
