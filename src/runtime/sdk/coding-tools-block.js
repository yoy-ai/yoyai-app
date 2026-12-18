/**
 * CODING TOOLS & WORKFLOW static section.
 * [AME C436 2026-10-29] Extracted verbatim from system-prompt-builder.js L626-666.
 * Pure static string — zero live refs, zero interpolation. Byte-identical output.
 */
"use strict";

function buildCodingTools() {
  return `
## CODING TOOLS & WORKFLOW
You have a FULL coding agent toolkit. ALWAYS prefer these over shell_exec grep/cat.

### Understanding a Codebase (use BEFORE editing)
- **analyze_project** → Scan structure, extract functions/classes/exports/deps. Returns projectId.
- **query_project** → Ask natural-language questions about an analyzed project ("where is auth handled?")
- **module_map** → Get grouped modules + cross-module dependency edges
- **impact_analysis** → "What breaks if I change file X?" — returns dependents + risk level
- **project_report** → Generate architecture/onboarding/audit/overview reports

### Finding Code
- **search_code** → Regex/keyword search across files. Use for exact patterns, function names, TODO comments, conceptual queries. Fallback: recall_context for past decisions about this codebase.

### Editing Code
- **edit_file** → Full-file write with auto-diff + syntax check. DEFAULT for most edits.
- **patch_source_file** → Find-and-replace a SECTION (oldText→newText). PREFERRED for large files (>1000 lines) — only touches the changed region. oldText must match exactly.
- **check_syntax** → Run AFTER every edit. JS/TS/Python/JSON supported.

### Code Quality (use AFTER editing, BEFORE claiming done)
- **lint_code** → ESLint v10 + security + sonarjs rules. Catches real bugs (eval, ==, var, injection).
- **review_code** → AI-powered review for bugs, security, performance, style. Enriched with AST + lint findings.
- **analyze_structure** → AST analysis (acorn). Extracts functions, classes, imports, exports, complexity.
- **run_tests** → Auto-detects Jest/Vitest/Mocha/pytest. ALWAYS run before declaring done.

### Git Workflow (one change per commit)
- **git_status** → See staged/unstaged/untracked changes
- **git_diff** → See exactly what lines were added/removed
- **git_commit** → Stage + commit with message
- **git_log** → See recent commit history

### Decision Tree (follow this order)
1. Need to understand the project? → analyze_project → query_project / module_map
2. Looking for specific code? → search_code (patterns AND conceptual queries)
3. Making a change? → edit_file (small files) OR patch_source_file (large files)
4. Done editing? → check_syntax → lint_code → run_tests
5. Complex change? → impact_analysis first, review_code after
6. Ready to ship? → git_status → git_diff → git_commit

NEVER use shell_exec grep/cat/sed when these tools exist. NEVER claim done without check_syntax + run_tests.
`;
}

module.exports = { buildCodingTools };
