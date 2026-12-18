/**
 * Report Engine — generates professional reports from Project Intelligence data.
 *
 * Templates:
 *   - architecture  → system architecture overview (components, layers, data flow)
 *   - onboarding     → developer onboarding guide (setup, structure, key files)
 *   - audit          → code audit (quality, complexity, tech debt indicators)
 *   - overview       → project overview (stats, languages, structure)
 *   - impact         → change impact analysis (most-depended-on files)
 *   - dependencies   → dependency map (internal + external)
 *
 * Lightweight — no external services. Uses ProjectIntelligence cache.
 */

const fs = require("fs");
const path = require("path");

class ReportEngine {
  constructor({ projectIntelligence } = {}) {
    this.pi = projectIntelligence || null;
  }

  /**
   * Generate a report from a cached project analysis.
   * @param {string} projectId — from analyze_project
   * @param {string} template — architecture|onboarding|audit|overview|impact|dependencies
   * @param {object} options — { format: "markdown"|"text", maxFiles: 100 }
   */
  async generate(projectId, template, options = {}) {
    if (!this.pi) {
      return { success: false, error: "Project Intelligence not available" };
    }

    // Get the cached project analysis
    const project = this.pi._projects?.get(projectId);
    if (!project) {
      return {
        success: false,
        error: "Project not found. Run analyze_project first with the same projectId.",
      };
    }

    const format = options.format || "markdown";
    const maxFiles = options.maxFiles || 100;

    let content = "";
    switch (template) {
      case "architecture":
        content = this._archReport(project, maxFiles);
        break;
      case "onboarding":
        content = this._onboardingReport(project, maxFiles);
        break;
      case "audit":
        content = this._auditReport(project, maxFiles);
        break;
      case "overview":
        content = this._overviewReport(project, maxFiles);
        break;
      case "impact":
        content = this._impactReport(project, maxFiles);
        break;
      case "dependencies":
        content = this._dependenciesReport(project, maxFiles);
        break;
      default:
        return {
          success: false,
          error: `Unknown template: ${template}. Available: architecture, onboarding, audit, overview, impact, dependencies`,
        };
    }

    return {
      success: true,
      projectId,
      template,
      format,
      content,
      generatedAt: new Date().toISOString(),
    };
  }

  // ════════════════════════════════════════════════════════════
  // Template: Architecture
  // ════════════════════════════════════════════════════════════
  _archReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Architecture Report: ${p.projectName}\n`);
    lines.push(`Generated: ${new Date().toISOString()}\n`);
    lines.push(`## Overview\n`);
    lines.push(`- **Root:** ${p.rootPath}`);
    lines.push(`- **Files:** ${p.stats.totalFiles} (${p.stats.codeFiles} code, ${p.stats.configFiles} config)`);
    lines.push(`- **Lines:** ${p.stats.totalLines.toLocaleString()}`);
    lines.push(
      `- **Languages:** ${Object.entries(p.stats.languages)
        .map(([k, v]) => `${k} (${v})`)
        .join(", ")}\n`,
    );

    lines.push(`## Entry Points\n`);
    if (p.entryPoints && p.entryPoints.length > 0) {
      p.entryPoints.slice(0, 20).forEach((ep) => lines.push(`- ${ep}`));
    } else {
      lines.push("- No entry points detected");
    }
    lines.push("");

    lines.push(`## Directory Structure (top ${maxFiles})\n`);
    const dirMap = {};
    for (const f of (p.files || []).slice(0, maxFiles)) {
      const dir = path.dirname(f.path) || ".";
      if (!dirMap[dir]) dirMap[dir] = [];
      dirMap[dir].push(path.basename(f.path));
    }
    for (const [dir, files] of Object.entries(dirMap).sort()) {
      lines.push(`### ${dir}/`);
      files.slice(0, 15).forEach((f) => lines.push(`  - ${f}`));
      lines.push("");
    }

    lines.push(`## Key Modules (most exports)\n`);
    const fileExportCounts = {};
    for (const ex of p.exports || []) {
      fileExportCounts[ex.file] = (fileExportCounts[ex.file] || 0) + 1;
    }
    const topFiles = Object.entries(fileExportCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15);
    topFiles.forEach(([file, count]) => lines.push(`- **${file}** — ${count} exports`));

    return lines.join("\n");
  }

  // ════════════════════════════════════════════════════════════
  // Template: Onboarding
  // ════════════════════════════════════════════════════════════
  _onboardingReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Developer Onboarding: ${p.projectName}\n`);
    lines.push(`## Quick Stats\n`);
    lines.push(`- **Files:** ${p.stats.totalFiles}`);
    lines.push(`- **Lines:** ${p.stats.totalLines.toLocaleString()}`);
    lines.push(`- **Languages:** ${Object.keys(p.stats.languages).join(", ")}\n`);

    lines.push(`## Start Here\n`);
    if (p.entryPoints && p.entryPoints.length > 0) {
      lines.push("Entry points (start reading here):");
      p.entryPoints.slice(0, 10).forEach((ep) => lines.push(`1. ${ep}`));
    }
    lines.push("");

    lines.push(`## Architecture\n`);
    lines.push("Key directories:");
    const dirs = [...new Set((p.files || []).map((f) => path.dirname(f.path) || "."))].sort();
    dirs.slice(0, 20).forEach((d) => {
      const count = (p.files || []).filter((f) => (path.dirname(f.path) || ".") === d).length;
      lines.push(`- ${d}/ (${count} files)`);
    });
    lines.push("");

    lines.push(`## Most Important Files (highest connectivity)\n`);
    // Files that are imported by the most other files
    const importCounts = {};
    if (p.dependencies) {
      for (const imports of Object.values(p.dependencies)) {
        for (const imp of imports) {
          importCounts[imp] = (importCounts[imp] || 0) + 1;
        }
      }
    }
    const mostImported = Object.entries(importCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15);
    mostImported.forEach(([file, count]) => lines.push(`- **${file}** — imported by ${count} files`));

    return lines.join("\n");
  }

  // ════════════════════════════════════════════════════════════
  // Template: Audit
  // ════════════════════════════════════════════════════════════
  _auditReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Code Audit: ${p.projectName}\n`);
    lines.push(`Generated: ${new Date().toISOString()}\n`);
    lines.push(`## Size & Complexity\n`);
    lines.push(`- **Total Files:** ${p.stats.totalFiles}`);
    lines.push(`- **Code Files:** ${p.stats.codeFiles}`);
    lines.push(`- **Total Lines:** ${p.stats.totalLines.toLocaleString()}`);
    const avgLines = p.stats.codeFiles > 0 ? Math.round(p.stats.totalLines / p.stats.codeFiles) : 0;
    lines.push(`- **Avg Lines/File:** ${avgLines}\n`);

    lines.push(`## Largest Files (complexity hotspots)\n`);
    const largest = [...(p.files || [])].sort((a, b) => b.lines - a.lines).slice(0, 20);
    largest.forEach((f) => {
      const flag = f.lines > 1000 ? " ⚠️" : f.lines > 500 ? " ⚡" : "";
      lines.push(`- **${f.path}** — ${f.lines} lines${flag}`);
    });
    lines.push("");

    lines.push(`## Potential Issues\n`);
    // Empty files
    const empty = (p.files || []).filter((f) => f.lines <= 1);
    if (empty.length > 0) {
      lines.push(`### Empty Files (${empty.length})`);
      empty.slice(0, 10).forEach((f) => lines.push(`- ${f.path}`));
      lines.push("");
    }
    // Files > 1000 lines (refactoring candidates)
    const huge = (p.files || []).filter((f) => f.lines > 1000);
    if (huge.length > 0) {
      lines.push(`### Files > 1000 Lines (${huge.length}) — consider refactoring`);
      huge.slice(0, 10).forEach((f) => lines.push(`- ${f.path} (${f.lines} lines)`));
      lines.push("");
    }

    lines.push(`## Dependency Health\n`);
    const depCount = p.dependencies ? Object.keys(p.dependencies).length : 0;
    const totalDeps = p.dependencies ? Object.values(p.dependencies).reduce((s, a) => s + a.length, 0) : 0;
    lines.push(`- **Files with imports:** ${depCount}`);
    lines.push(`- **Total import statements:** ${totalDeps}`);
    if (depCount > 0) {
      lines.push(`- **Avg imports/file:** ${(totalDeps / depCount).toFixed(1)}`);
    }

    return lines.join("\n");
  }

  // ════════════════════════════════════════════════════════════
  // Template: Overview
  // ════════════════════════════════════════════════════════════
  _overviewReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Project Overview: ${p.projectName}\n`);
    lines.push(`- **Root:** ${p.rootPath}`);
    lines.push(`- **Analyzed:** ${p.analyzedAt}`);
    lines.push(`- **Files:** ${p.stats.totalFiles}`);
    lines.push(`- **Lines:** ${p.stats.totalLines.toLocaleString()}`);
    lines.push(`- **Languages:** ${JSON.stringify(p.stats.languages, null, 2)}\n`);
    lines.push(`## Entry Points\n`);
    (p.entryPoints || []).forEach((ep) => lines.push(`- ${ep}`));
    lines.push(`\n## File Breakdown (first ${maxFiles})\n`);
    (p.files || []).slice(0, maxFiles).forEach((f) => {
      lines.push(`- ${f.path} (${f.lines} lines, ${f.ext})`);
    });
    return lines.join("\n");
  }

  // ════════════════════════════════════════════════════════════
  // Template: Impact
  // ════════════════════════════════════════════════════════════
  _impactReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Impact Analysis: ${p.projectName}\n`);
    lines.push(`## Most Depended-On Files (change these = high risk)\n`);

    // Count reverse dependencies
    const revDeps = {};
    if (p.dependencies) {
      for (const [importer, imports] of Object.entries(p.dependencies)) {
        for (const imp of imports) {
          if (!revDeps[imp]) revDeps[imp] = [];
          revDeps[imp].push(importer);
        }
      }
    }
    const ranked = Object.entries(revDeps)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, maxFiles);
    ranked.forEach(([file, importers]) => {
      const risk = importers.length > 10 ? "🔴 HIGH" : importers.length > 3 ? "🟡 MEDIUM" : "🟢 LOW";
      lines.push(`- **${risk}** ${file} — imported by ${importers.length} files`);
    });

    return lines.join("\n");
  }

  // ════════════════════════════════════════════════════════════
  // Template: Dependencies
  // ════════════════════════════════════════════════════════════
  _dependenciesReport(p, maxFiles) {
    const lines = [];
    lines.push(`# Dependency Map: ${p.projectName}\n`);
    lines.push(`## Internal Dependencies (file → imports)\n`);
    if (p.dependencies) {
      const entries = Object.entries(p.dependencies).slice(0, maxFiles);
      for (const [file, imports] of entries) {
        lines.push(`### ${file}`);
        imports.slice(0, 10).forEach((imp) => lines.push(`  - → ${imp}`));
        if (imports.length > 10) lines.push(`  - ... and ${imports.length - 10} more`);
        lines.push("");
      }
    }
    return lines.join("\n");
  }
}

module.exports = { ReportEngine };
