/**
 * Creative Risk/Confirm family — verbatim extracted from creative-tools.js (AME Cycle 115)
 * _classifyCommandRisk (command risk classifier) + _requestUserConfirmation (HITL gate)
 * + _yoyHealthCheck (capability/telemetry dashboard).
 * Lineage: zone round-trips byte-identical vs git pin 71ba7174 (r115-riskconfirm-split.test.js G1).
 * Module deps lazy + warn-on-fail (W50-aligned): logger, capabilityProbe, toolTelemetry.
 */
let logger; try { logger = require("../runtime/logger"); } catch (e) { console.warn("[tool-handlers:creative-risk-confirm-family] logger unavailable — falling back to console", e); logger = console; }
let capabilityProbe = null; try { capabilityProbe = require("../capability-probe"); } catch (e) { console.warn("[tool-handlers:creative-risk-confirm-family] capabilityProbe unavailable", e); }
let toolTelemetry; try { toolTelemetry = require("../tool-telemetry"); } catch (e) { console.warn("[tool-handlers:creative-risk-confirm-family] toolTelemetry unavailable", e); toolTelemetry = null; }

function _installRiskClassifier(ToolExecutor) {
  // ============================================
  // ─────────────────────────────────────────────────────────────────────────
  // Command Risk Classifier
  // Returns 'high' | 'medium' | 'low'.
  // LOW  → skip approval gate entirely (read-only, harmless diagnostic)
  // MEDIUM → show gate, hide "Always Allow" (context-dependent, varies per call)
  // HIGH   → show gate + "Always Allow" (destructive / privileged / installs)
  // ─────────────────────────────────────────────────────────────────────────
ToolExecutor.prototype._classifyCommandRisk = (command) => {
    const raw = (command || "").trim();
    const cmd = raw.toLowerCase();

    // ── HIGH: irreversible, privileged, or downloads+executes ────────────
    const HIGH_PATTERNS = [
      /\bsudo\s/,
      /\brm\s+\S*-\S*r/i, // rm -r, rm -rf, rm -Rf
      /\brmdir\s.*\/s\b/i, // Windows rmdir /s
      /remove-item\s+.*-recurse/i, // PowerShell
      /\bdel\s+.*\/[sf]/i, // Windows del /f /s
      /\bformat\s+[a-z]:/i, // Windows format drive
      /\bnpm\s+i(nstall)?\b/, // npm install
      /\bpip\s+install\b/,
      /\bbrew\s+(install|upgrade|link)\b/,
      /\bapt(-get)?\s+(install|remove|purge)\b/,
      /\byum\s+(install|remove)\b/,
      /\bpacman\s+-S\b/,
      /\|\s*(sh|bash|zsh|fish|python3?|ruby|perl|node)\b/, // pipe to shell
      /\bgit\s+(push|reset\s+--hard|clean\s+-[fdx]|force-push)\b/,
      /\/etc\/(passwd|shadow|hosts|sudoers|crontab)\b/,
      /~\/\.ssh\//,
      /\.env\b/,
      /\bchmod\s+[0-7]?[0-7]?[2367]\b/, // dangerous permissions
      /\bchmod\s+.*\+x\b/, // adding execute bit
      /\bdiskutil\b|\bfdisk\b|\bmkfs\b|\bdd\s+if=/,
      /\blaunchctl\s+(load|unload)\b/,
      /\bsystemctl\s+(start|stop|restart|enable|disable)\b/,
      /\bkill\s+-9\s+1\b/, // killing PID 1
      /\bkillall\s+(launchd|systemd|init|loginwindow)\b/,
      /\bcrontab\s+-[re]\b/, // editing crontab
    ];
    if (HIGH_PATTERNS.some((p) => p.test(cmd))) return "high";

    // ── LOW: read-only, diagnostic, zero filesystem writes ───────────────
    // Split pipeline/chain segments, check every segment is safe
    const segments = raw
      .split(/\s*[|;&]\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    const SAFE_BINS = new Set([
      "ps",
      "pgrep",
      "pidof",
      "tasklist",
      "ls",
      "dir",
      "find",
      "locate",
      "tree",
      "cat",
      "head",
      "tail",
      "more",
      "less",
      "bat",
      "grep",
      "rg",
      "awk",
      "sort",
      "uniq",
      "wc",
      "cut",
      "tr",
      "tee",
      "which",
      "command",
      "type",
      "df",
      "du",
      "free",
      "uname",
      "hostname",
      "whoami",
      "id",
      "uptime",
      "date",
      "echo",
      "printf",
      "env",
      "printenv",
      "ffprobe",
      "file",
      "exiftool",
      "identify",
      "mediainfo",
      "ping",
      "nslookup",
      "dig",
      "host",
      "traceroute",
      "sleep",
      "true",
      "false",
      "test",
      "[",
    ]);
    const SAFE_GIT_SUBS = new Set([
      "status",
      "log",
      "diff",
      "show",
      "branch",
      "stash",
      "remote",
      "tag",
      "describe",
      "ls-files",
      "ls-tree",
      "rev-parse",
      "shortlog",
      "blame",
    ]);

    const isSegmentSafe = (seg) => {
      const parts = seg.split(/\s+/);
      const bin = parts[0].replace(/^.*[/\\]/, "").toLowerCase(); // basename only
      if (SAFE_BINS.has(bin)) return true;
      if (bin === "git")
        return SAFE_GIT_SUBS.has((parts[1] || "").toLowerCase());
      if (bin === "node")
        return /^(--check|--version|-v|-e)$/.test(parts[1] || "");
      if (bin === "npm")
        return /^(list|ls|version|view|info|outdated|-v|--version)$/.test(
          parts[1] || "",
        );
      if (bin === "npx") return false; // npx always executes code → medium
      return false;
    };

    // All segments safe + no output redirect → LOW
    if (segments.every(isSegmentSafe) && !/>/.test(raw)) return "low";

    // ── MEDIUM: everything else ───────────────────────────────────────────
    return "medium";
  }
}

function _installHitlGate(ToolExecutor) {
  // HITL — explicit AI-initiated confirmation tool
  // The AI calls this proactively BEFORE any sensitive multi-step action.
  // If approvalCallback is wired (main process), shows the modal and waits.
  // If not wired (test/non-interactive), returns approved:true (fail-open).
  // ============================================
ToolExecutor.prototype._requestUserConfirmation = async function({ action, details, risk = "medium" } = {}) {
    if (!action) return { approved: false, error: "action is required" };

    if (!this.approvalCallback) {
      // No HITL gate configured — log and auto-approve (test/CI environments)
      logger.debug(
        `[HITL] No approvalCallback wired — auto-approving: ${action}`,
      );
      return { approved: true, auto: true };
    }

    const approved = await this.approvalCallback("request_user_confirmation", {
      action,
      details: details || action,
      risk,
      description: action,
      // Don't cache "request_user_confirmation" in approvedTools —
      // each confirmation is per-action, not a permanent blanket approval.
      noCache: true,
    });

    return { approved: !!approved };
  }
}

function _installHealthCheck(ToolExecutor) {
ToolExecutor.prototype._yoyHealthCheck = async () => {
    try {
      const probe = await capabilityProbe.runProbe();
      const capReport = capabilityProbe.formatReport(probe);
      const telReport = toolTelemetry ? toolTelemetry.getDashboard() : "(telemetry unavailable)";
      const fullReport = [capReport, "", "---", "", telReport].join("\n");
      return {
        success: true,
        report: fullReport,
        summary: probe.summary,
        capabilities: probe.capabilities,
        message: fullReport,
      };
    } catch (e) {
      return { success: false, error: "Health check failed: " + e.message };
    }
  }
}

function applyRiskConfirmFamily(ToolExecutor) {
  _installRiskClassifier(ToolExecutor);
  _installHitlGate(ToolExecutor);
  _installHealthCheck(ToolExecutor);
}

module.exports = { applyRiskConfirmFamily };
