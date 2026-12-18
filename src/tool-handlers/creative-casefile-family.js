/**
 * CASEFILE family — local private document intelligence
 * Byte-verbatim extracted from creative-tools.js - AME Cycle 114
 * Methods: _getCaseFileManager, _startCaseFile, _queryCaseFile, _listCaseFiles
 * All requires lazy-inline; all data via this.* — zero module-scope deps.
 */
function applyCaseFileFamily(ToolExecutor) {
  // ============================================
  // CASE FILE — Local Private Document Intelligence
  // ============================================
  ToolExecutor.prototype._getCaseFileManager = function () {
    const { CaseFileManager } = require("../case-file/index");
    return new CaseFileManager(this.loadConfig, this.dataDir);
  };

  ToolExecutor.prototype._startCaseFile = async function ({ folder_path, case_name, display_name } = {}) {
    if (!folder_path) return { success: false, error: "folder_path is required" };
    if (!case_name) return { success: false, error: "case_name is required" };

    const mgr = this._getCaseFileManager();
    const fileCount = (() => {
      try {
        const boundary = require("../runtime/util/boundary-fs"),
          path2 = require("path");
        const EXTS = new Set([
          ".pdf",
          ".docx",
          ".doc",
          ".txt",
          ".md",
          ".csv",
          ".json",
          ".rtf",
          ".jpg",
          ".jpeg",
          ".png",
          ".webp",
          ".gif",
          ".bmp",
          ".tiff",
          ".tif",
        ]);
        let count = 0;
        function walk(d, depth) {
          if (depth > 5) return;
          try {
            boundary.readdir(d).forEach((e) => {
              const f = path2.join(d, e);
              const s = boundary.stat(f);
              if (s.isDirectory()) walk(f, depth + 1);
              else if (EXTS.has(path2.extname(f).toLowerCase())) count++;
            });
          } catch (_) {
            if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
          }
        }
        walk(folder_path, 0);
        return count;
      } catch (_) {
        return 0;
      }
    })();

    if (fileCount === 0) {
      return {
        success: false,
        error: `No supported files found in: ${folder_path}\nSupported: PDF, DOCX, TXT, MD, CSV, JPG, PNG, WEBP and more.`,
      };
    }

    // Process (may take time for large folders with vision OCR)
    const result = await mgr.processFolder(folder_path, case_name, display_name || case_name);

    if (!result.success) return result;

    const visionCount = 0; // summary note
    const lines = [
      `✅ Case file "${result.displayName}" created successfully`,
      ``,
      `📁 Folder: ${folder_path}`,
      `📄 Documents processed: ${result.processed} / ${result.totalFiles}`,
      result.failed > 0 ? `⚠️ Failed: ${result.failed}` : null,
      `💾 Total content indexed: ${Math.round(result.totalChars / 1000)}k characters`,
      ``,
      `Ready to query. Ask me anything about the documents in this case.`,
      `Example: "Summarise this case" or "What are the key dates and parties involved?"`,
    ].filter(Boolean);

    return {
      success: true,
      message: lines.join("\n"),
      caseName: result.caseName,
      displayName: result.displayName,
      processed: result.processed,
      totalFiles: result.totalFiles,
      totalChars: result.totalChars,
    };
  };

  ToolExecutor.prototype._queryCaseFile = async function ({ case_name, question } = {}) {
    if (!case_name) return { success: false, error: "case_name is required" };
    if (!question) return { success: false, error: "question is required" };

    const mgr = this._getCaseFileManager();
    const result = mgr.queryCase(case_name, question);

    if (!result.success) return result;

    const header = [
      `📂 Case: ${result.displayName}`,
      `📄 Documents loaded: ${result.includedDocs} / ${result.totalDocs}`,
      result.truncatedNote || null,
      ``,
      `───── CASE DOCUMENTS ─────`,
      result.context,
      `───── END OF CASE DOCUMENTS ─────`,
      ``,
      `Question: ${question}`,
    ]
      .filter(Boolean)
      .join("\n");

    return {
      success: true,
      message: header,
      caseName: result.caseName,
      totalDocs: result.totalDocs,
      includedDocs: result.includedDocs,
      truncated: result.truncated,
    };
  };

  ToolExecutor.prototype._listCaseFiles = async function () {
    const mgr = this._getCaseFileManager();
    const cases = mgr.listCases();

    if (cases.length === 0) {
      return {
        success: true,
        message: "No case files saved yet. Use start_case_file to create one.",
      };
    }

    const lines = cases.map((c, i) => {
      const date = new Date(c.created).toLocaleDateString("en-AU", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
      return `${i + 1}. **${c.displayName}** (${c.name})\n   📄 ${c.processed}/${c.totalFiles} docs · ${Math.round(c.totalChars / 1000)}k chars · Created ${date}`;
    });

    return {
      success: true,
      message: `🗂️ Saved Case Files:\n\n${lines.join("\n\n")}`,
      cases,
    };
  };
}

module.exports = { applyCaseFileFamily };
