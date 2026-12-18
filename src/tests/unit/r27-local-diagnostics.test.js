// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * R27 — Local diagnostics export: privacy contract + behavior tests
 * Covers: opt-in only, secret masking, home-path masking, no chat content,
 * bounded log tail, permanent output location, checksum integrity.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execSync } = require("child_process");

const REPO = path.resolve(__dirname, "../../..");
const MOD = require(path.join(REPO, "src/account/local-diagnostics.js"));

function makeTmpDataDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r27-diag-" + label + "-"));
  // Mimic required subdirs
  fs.mkdirSync(path.join(dir, "workspace"), { recursive: true });
  fs.mkdirSync(path.join(dir, "system", "logs"), { recursive: true });
  return dir;
}

const results = [];
function check(id, cond, detail) {
  results.push(`${cond ? "PASS" : "FAIL"} ${id}${detail ? " — " + detail : ""}`);
  if (!cond) process.exitCode = 1;
}

test("R27 local diagnostics: privacy contract + behavior (T1-T8)", () => {
  // ── T1: export works and lands in permanent output dir ────────────────────
  {
    const dir = makeTmpDataDir("t1");
    const res = MOD.exportLocalDiagnostics({ dataDir: dir, trigger: "manual" });
    check("T1-export-ok", res.success === true, res.error || res.filename);
    check("T1-permanent-dir", res.path && res.path.includes(path.join("workspace", "output")), res.path);
    const bundle = JSON.parse(fs.readFileSync(res.path, "utf8"));
    check("T1-kind", bundle.kind === "yoy-local-diagnostics");
    check("T1-consent-notice", typeof bundle.consent_notice === "string" && bundle.consent_notice.length > 20);
    check("T1-checksum-16", typeof bundle.checksum === "string" && bundle.checksum.length === 16, bundle.checksum);
    check(
      "T1-no-upload-marker",
      JSON.stringify(bundle).toLowerCase().indexOf("upload") >= 0
        ? bundle.consent_notice.includes("Nothing is uploaded")
        : true,
    );
  }

  // ── T2: secrets are masked in log tail ────────────────────────────────────
  {
    const dir = makeTmpDataDir("t2");
    const logPath = path.join(dir, "system", "logs", "main.log");
    fs.writeFileSync(
      logPath,
      [
        "2026-10-10 info normal line",
        "2026-10-10 error key sk-proj-1234567890abcdefgh rejected",
        "2026-10-10 error ciphertext djEwAbCdEfGh12345678 locked",
        "2026-10-10 warn Bearer abcdefghijklmnop token expired",
      ].join("\n"),
      "utf8",
    );

    const res = MOD.exportLocalDiagnostics({ dataDir: dir });
    const bundle = JSON.parse(fs.readFileSync(res.path, "utf8"));
    const tail = bundle.recent_log_tail;
    check("T2-tail-ok", tail.ok === true && Array.isArray(tail.lines) && tail.lines.length === 4);
    const joined = tail.lines.join("\n");
    check("T2-no-sk-key", !joined.includes("sk-proj-1234567890"), "sk- leaked");
    check("T2-no-ciphertext", !joined.includes("djEwAbCdEfGh12345678"), "djEw leaked");
    check("T2-no-bearer", !joined.includes("Bearer abcdefghijklmnop"), "bearer leaked");
    check("T2-redaction-marker", joined.includes("[REDACTED]"));
    check("T2-normal-line-kept", joined.includes("normal line"));
  }

  // ── T3: home path masking ─────────────────────────────────────────────────
  {
    const home = os.homedir();
    const masked = MOD.maskHomePath(`${home}/YOY/Brian/file.txt`);
    check("T3-home-masked", !masked.includes(home) && masked.includes("~/YOY/Brian/file.txt"), masked);
  }

  // ── T4: user notes are masked too ─────────────────────────────────────────
  {
    const dir = makeTmpDataDir("t4");
    const res = MOD.exportLocalDiagnostics({
      dataDir: dir,
      extraNotes: ["my key sk-abcdefghijklmnop failed at " + os.homedir() + "/secret/path"],
    });
    const bundle = JSON.parse(fs.readFileSync(res.path, "utf8"));
    const note = (bundle.user_notes || []).join(" ");
    check("T4-note-secret-masked", !note.includes("sk-abcdefghijklmnop"));
    check("T4-note-home-masked", !note.includes(os.homedir()));
    check("T4-note-readable", note.includes("failed at ~/secret/path") || note.includes("failed at"));
  }

  // ── T5: no dataDir → clean refusal ────────────────────────────────────────
  {
    const res = MOD.exportLocalDiagnostics({});
    check("T5-refusal", res.success === false && /No data directory/.test(res.error || ""));
  }

  // ── T6: log tail is bounded ───────────────────────────────────────────────
  {
    const dir = makeTmpDataDir("t6");
    const logPath = path.join(dir, "system", "logs", "main.log");
    fs.writeFileSync(logPath, Array.from({ length: 1000 }, (_, i) => `line-${i}`).join("\n"), "utf8");
    const res = MOD.exportLocalDiagnostics({ dataDir: dir });
    const bundle = JSON.parse(fs.readFileSync(res.path, "utf8"));
    check("T6-bounded-200", bundle.recent_log_tail.lines.length === 200, String(bundle.recent_log_tail.lines.length));
    check("T6-tail-is-latest", bundle.recent_log_tail.lines[0] === "line-800", bundle.recent_log_tail.lines[0]);
  }

  // ── T7: no chat content fields in bundle ──────────────────────────────────
  {
    const dir = makeTmpDataDir("t7");
    const res = MOD.exportLocalDiagnostics({ dataDir: dir });
    const raw = fs.readFileSync(res.path, "utf8");
    const forbidden = ["message_history", "chat_log", "conversation", "api_key", "apikey", "prompt"];
    const hits = forbidden.filter((f) => raw.toLowerCase().includes(f));
    check("T7-no-chat-fields", hits.length === 0, hits.join(","));
  }

  // ── T8: source guards — wiring must stay ──────────────────────────────────
  {
    const ipc = fs.readFileSync(path.join(REPO, "src/account/beta-feedback-ipc-handlers.js"), "utf8");
    check("T8-ipc-handler", ipc.includes("diagnostics:export-local"));
    check("T8-ipc-export", ipc.includes("registerDiagnosticsHandlers"));
    const main = fs.readFileSync(path.join(REPO, "src/main.js"), "utf8");
    check("T8-main-registered", main.includes("registerDiagnosticsHandlers(DATA_DIR)"));
  }
});

console.log(results.join("\n"));
console.log(`\n${results.filter((r) => r.startsWith("PASS")).length}/${results.length} passed`);
