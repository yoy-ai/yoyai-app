/**
 * crash-handler-benign-filter — permanent guard for the W55 fix.
 *
 * WHY THIS EXISTS
 * ---------------
 * `src/main.js` registered TWO `process.on("unhandledRejection")` handlers.
 *
 *   #1 (earlier, ~L1027): _writeCrashLog -> console.error -> _cleanupAllChildProcesses()
 *                         -> chatroomRelay.saveHistory() -> feedbackRouter.reportPotentialIssue()
 *   #2 (later,  ~L4432): filter EIO/EPIPE/ECONNRESET, then console.error only.
 *
 * Node runs BOTH, in registration order. So an EPIPE — the routine error you get
 * when a piped stdout or a worker socket closes — reached handler #1 first, and
 * #1 had NO benign-code filter. That means every such rejection:
 *   - SIGTERM'd Kokoro and PyWorker, then SIGKILL'd them 2s later,
 *   - deleted their pid files,
 *   - wrote a crash log,
 *   - filed an HQ feedback issue.
 *
 * Handler #2's filter could only suppress a console line AFTER the children were
 * already dead. A user losing voice synthesis mid-sentence because the OS closed
 * a pipe is a launch-grade defect, and it is silent: the log says "Unhandled
 * rejection" and looks like a real crash.
 *
 * WHAT THIS LOCKS
 * ---------------
 * 1. EXACTLY ONE unhandledRejection handler (the duplicate was the bug's enabler).
 * 2. The benign-code filter appears BEFORE the first _cleanupAllChildProcesses()
 *    call inside that handler. Ordering is the whole fix — a filter placed after
 *    the cleanup kills just as effectively as no filter.
 * 3. The filter still names all three codes (a narrowed filter re-opens the bug
 *    for whichever code was dropped).
 * 4. Both crash handlers still clean up children (i.e. the fix did not neuter
 *    the real hard-crash path).
 */

const fs = require("fs");
const path = require("path");

const MAIN = path.resolve(__dirname, "../../main.js");

/**
 * Strip comments without corrupting code.
 *
 * WHY: the first version of this guard counted 2 handlers and located
 * `_cleanupAllChildProcesses` BEFORE the `return;`. Both were false positives
 * caused by prose, not code — the dead commented-out handler still matches a
 * naive `process.on("unhandledRejection")` regex, and my own explanatory comment
 * literally names `_cleanupAllChildProcesses()`, so a bare indexOf found the
 * mention instead of the call. Same trap the W49/W53 passes hit with regex.
 *
 * A character walk is required (not regex): `//` inside a URL string and `/*`
 * inside a template literal are not comments. This tracks ', ", and ` strings
 * plus escapes, and drops line + block comments.
 */
function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        out += n === undefined ? "" : n;
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function readMain() {
  const raw = fs.readFileSync(MAIN, "utf8");
  expect(raw.length).toBeGreaterThan(31_000); // floor: never pass on an empty/truncated file (AME C528–C532 band-extraction series 2026-11-02: main.js 33,959→31,566 chars — window-lifecycle / registry-backup / autosave-quit / integration-account-init / electron-config bands all lifted into src/main/*.js; the 5 W55 contract tests below are file-independent, only this floor tracks main.js) // (AME C532 2026-11-02: 35,000→33,959 chars — electron-config boot band L168-186 extracted → src/main/electron-config-boot.js; AME C481 2026-10-31: 40.4K→35,165 chars — whenready orchestration body L641-738 extracted → src/main/whenready-orchestrator.js; prior: AME C426: IPC wiring family L906-1025 → src/main/ipc-wiring.js, main.js 43,670B→40.4K chars; AME C424: 48K→42.9K chars — shutdown-orchestration extraction → src/main/shutdown-orchestrator.js, main.js 48,945B→43,670B (AME C229: 48K→45K chars — knife-F safe-zones trio L128-167 extraction → src/main/safe-zones.js, main.js 50,368B→48,900B/48,120 chars (AME C227: 51K→48K chars — knife-D autoSetupLocalAI extraction → src/main/local-ai-setup.js (AME C226: 54K→51K chars — cluster-R knife-C chatWithAI+memory extraction → src/main/ai-chat-helpers.js, main.js 58,603B→53,662B/52,850 chars (AME C224: 57K→54K chars — cluster-R knife-B relay/handler live-state extraction → src/main/chatroom-relay-state.js, main.js 59,824B→~57.9KB; C218: 60K→57K — crash-guard zone extraction; C214R: 62K→60K; C210: 65K→62K — initTelemetry+auto-updater extraction; C207: 75K→65K; C198: 80K→75K; C184: 85K→80K; C179: 90K→85K; C175: 100K→90K) // floor: never pass on an empty/truncated file (AME C218: 60K→57K chars — crash-guard zone L1115-1181 extraction → src/main/crash-guard-zone.js, main.js 62,689B→59824B/59020 chars; C214R: 62K→60K; C210: 65K→62K — initTelemetry+auto-updater extraction; C207: 75K→65K; C198: 80K→75K; C184: 85K→80K; C179: 90K→85K; C175: 100K→90K) // floor: never pass on an empty/truncated file (AME C214R: 62K→60K chars — crash-log writer extraction → src/main/crash-zone.js, main.js 64,008→62,689B/61,863 chars; C210: 65K→62K chars — initTelemetry+auto-updater extraction; C207: 75K→65K — QA/Nerve zone L817-1133 extraction → 68.6KB/67.7K chars, C204 recon §三/C198 idiom; C198: 80K→75K; C184: 85K→80K; C179: 90K→85K; C175: 100K→90K) // floor: never pass on an empty/truncated file (AME C198: 80K→75K chars — 簇A prewarm extraction shrank main.js to 80,470B / 79,448 chars; C184: 85K→80K; C179: 90K→85K; C175: 100K→90K)
  const code = stripComments(raw);
  // Strip must not eat the file: comments are a small fraction of main.js.
  // Strip must not eat the file. The band extractions left main.js comment-dense
  // (48% code / 52% prose), so the old 50% bar now fails on a stripper that works
  // fine. 40% still catches a runaway comment stripper (that lands near 0%), which
  // is the only failure this line is meant to detect.
  expect(code.length).toBeGreaterThan(raw.length * 0.4);
  expect(code.length).toBeGreaterThan(10_000);
  expect(code).not.toContain("W55: benign transport errors"); // comment text is gone
  return code;
}

/**
 * Slice the source of a specific handler registration, from the `process.on(` line
 * to the matching `});` at column 0. Naive brace counting would be fooled by
 * braces in template literals and comments; main.js formats these handlers at
 * top level, so anchoring on a line-initial `});` is both simple and correct here.
 */
function handlerBody(src, evtName, occurrence = 0) {
  const needle = `process.on("${evtName}"`;
  const starts = [];
  let i = -1;
  while ((i = src.indexOf(needle, i + 1)) !== -1) starts.push(i);
  if (starts.length <= occurrence) return null;
  const from = starts[occurrence];
  const end = src.indexOf("\n});", from);
  if (end === -1) return null;
  return src.slice(from, end + 4);
}

describe("W55 crash-handler benign filter", () => {
  it("registers exactly ONE unhandledRejection handler", () => {
    const src = readMain();
    const count = (src.match(/process\.on\(["']unhandledRejection["']/g) || []).length;
    // The old duplicate was #2-of-2 and could only log AFTER the killstorm.
    expect(count).toBe(1);
  });

  it("filters benign transport codes BEFORE killing child processes", () => {
    const src = readMain();
    const body = handlerBody(src, "unhandledRejection");
    expect(body).toBeTruthy();

    const filterAt = body.search(/ECONNRESET/);
    const killAt = body.indexOf("_cleanupAllChildProcesses");

    expect(filterAt).toBeGreaterThan(-1); // filter exists at all
    expect(killAt).toBeGreaterThan(-1); // handler still does its real job
    // ORDERING is the fix: filter must be evaluated first.
    expect(filterAt).toBeLessThan(killAt);
  });

  it("keeps all three benign codes in the filter", () => {
    const body = handlerBody(readMain(), "unhandledRejection");
    for (const code of ["EIO", "EPIPE", "ECONNRESET"]) {
      expect(body).toContain(`"${code}"`);
    }
  });

  it("does not neuter the genuine hard-crash path", () => {
    const src = readMain();
    // uncaughtException must still be registered and still clean up children.
    const body = handlerBody(src, "uncaughtException");
    expect(body).toBeTruthy();
    expect(body).toContain("_cleanupAllChildProcesses");
    // And the real rejection path still cleans up when the error is NOT benign.
    const rej = handlerBody(src, "unhandledRejection");
    expect(rej).toContain("_cleanupAllChildProcesses");
    expect(rej).toContain("_writeCrashLog");
  });

  it("early-returns before the cleanup on a benign code", () => {
    const body = handlerBody(readMain(), "unhandledRejection");
    // A filter that does not `return` would fall through into the killstorm.
    const returnAt = body.indexOf("return;");
    const killAt = body.indexOf("_cleanupAllChildProcesses");
    expect(returnAt).toBeGreaterThan(-1);
    expect(returnAt).toBeLessThan(killAt);
  });
});
