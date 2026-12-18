"use strict";
// Part of src/runtime/file-agent/index.js — u269 seam-1.
// Byte-verbatim zone: compareFiles + getKnowledgeGaps (see r205 guard for sha pins).
const path = require("path");
const fs = require("fs");
const { selectInternalModel } = require("../sdk/providers");

class FileAgentKnowledgeMethods {
  async compareFiles(question, fileRefs) {
    if (!fileRefs?.length) return "No files specified for comparison.";

    // Resolve fileRefs to full records
    const records = [];
    for (const ref of fileRefs.slice(0, 6)) {
      // cap at 6 files to control tokens
      // Try by path first, then by fileId
      const byPath = Object.values(this._kb._index).find((r) => r.path === ref || r.filename === ref);
      const fileId = byPath?.fileId || this._kb._fileId(ref);
      try {
        const rp = path.join(this._kb._filesDir, `${fileId}.json`);
        if (fs.existsSync(rp)) records.push(JSON.parse(fs.readFileSync(rp, "utf8")));
        else if (byPath) records.push(byPath);
      } catch (_) {
        if (byPath) records.push(byPath);
      }
    }

    if (!records.length) return `No indexed records found for the specified files. Run a scan first.`;

    if (!this._config) return `FileAgent: no config available for LLM comparison.`;
    const selected = selectInternalModel(this._config);
    if (!selected) return `FileAgent: no model available for comparison.`;

    const { generateText } = require("ai");
    const fileBlocks = records
      .map((r, i) =>
        `
--- FILE ${i + 1}: ${r.filename} (${r.type?.toUpperCase()}, ${r.file_date || "date unknown"}) ---
What it's about: ${r.what_about || ""}
Summary: ${r.summary || ""}
Key numbers: ${r.numbers?.map((n) => `${n.value} ${n.unit} (${n.context})`).join("; ") || "none"}
People: ${r.people_names?.join(", ") || "none"}
Companies: ${r.company_names?.join(", ") || "none"}
Tags: ${r.tags?.join(", ") || "none"}
`.trim(),
      )
      .join("\n\n");

    try {
      let _raceTimer = null;
      const result = await Promise.race([
        generateText({
          model: selected.model,
          prompt: `You are analysing the user's personal files. Answer their question using ONLY information from these files.

QUESTION: ${question}

${fileBlocks}

Answer directly and specifically. Reference file names when making comparisons. If information is missing, say so.`,
          maxOutputTokens: 1200,
        }),
        new Promise((_, r) => {
          _raceTimer = setTimeout(() => r(new Error("timeout")), 45000);
      }),
      ]).finally(() => {
        if (_raceTimer) clearTimeout(_raceTimer);
      });
      return result.text || "No comparison result generated.";
    } catch (e) {
      return `Comparison failed: ${e.message}`;
    }
  }

  // ── Knowledge gap detection ───────────────────────────────────────────────

  /**
   * Analyse what types of files are missing from the knowledge base.
   * Returns actionable suggestions.
   */
  getKnowledgeGaps() {
    const status = this._kb.getStatus();
    const types = status.typeCounts || {};
    const gaps = [];

    if (status.totalFiles === 0) {
      return [
        {
          type: "empty",
          message: "Knowledge base is empty — drop files into your Knowledge folder to get started",
          icon: "📭",
        },
      ];
    }

    // Check for useful file types that aren't represented
    const hasFinancial = types.pdf || types.xlsx || types.csv;
    const hasPhotos = types.jpg || types.jpeg || types.png || types.heic;
    const hasDocs = types.docx || types.txt || types.md;

    if (!hasFinancial)
      gaps.push({
        type: "financial",
        message:
          "No financial documents (PDFs, spreadsheets) — add invoices, contracts, or reports for financial queries",
        icon: "💰",
      });
    if (!hasPhotos)
      gaps.push({
        type: "photos",
        message: "No photos — add images to enable visual search and memory (ski trips, events, places)",
        icon: "📸",
      });
    if (!hasDocs)
      gaps.push({
        type: "documents",
        message: "No documents — add Word docs, notes, or text files for richer context",
        icon: "📄",
      });

    // Warn about untranscribed audio/video
    const audioFiles = (types.mp3 || 0) + (types.wav || 0) + (types.m4a || 0);
    const videoFiles = (types.mp4 || 0) + (types.mov || 0);
    if (audioFiles + videoFiles > 0) {
      const hasOpenAI = !!this._config?.apiKeys?.find?.((k) => k?.provider === "openai")?.key;
      if (!hasOpenAI) {
        gaps.push({
          type: "transcription",
          message: `${audioFiles + videoFiles} audio/video file(s) not transcribed — add an OpenAI API key to enable Whisper transcription`,
          icon: "🎤",
        });
      }
    }

    return gaps;
  }
}

function attachKnowledgeMethods(proto) {
  for (const name of Object.getOwnPropertyNames(FileAgentKnowledgeMethods.prototype)) {
    if (name !== "constructor") proto[name] = FileAgentKnowledgeMethods.prototype[name];
  }
}

module.exports = { attachKnowledgeMethods };
