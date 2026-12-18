import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

/**
 * [ROOT FIX 2026-11-18, Boss 26261] Internal-content leak killed at the source:
 * read_file wraps internal-zone content in [[INTERNAL-FILE-CONTEXT]]; the single
 * leak-marker registry strips ANY echo; Telegram outbound runs the registry on
 * every message (the old "outbound markup guard" import was dead code).
 */

const { FILECTX_OPEN, hasLeak, stripLeaks, holdPrefixes } = require("../../runtime/leak-markers");

const INTERNAL_MD = "C:\\Users\\mr173\\YOY\\GraceRoy\\profile\\memories\\2026-11-18.md";
const USER_MD = "C:\\Users\\mr173\\YOY\\GraceRoy\\workspace\\output\\report.md";

function makeExecutor() {
  const Ctor = function ToolExecutorStub() {};
  const { applyReadOpsMixin } = require("../../tool-handlers/file-ops-read");
  applyReadOpsMixin(Ctor);
  const ex = new Ctor();
  ex._normalizeLocalFilePath = (p) => p;
  ex._checkFileSandbox = () => true;
  ex.dataDir = os.tmpdir();
  return ex;
}

describe("w1120 internal-leak root fix", () => {
  it("G1: read_file wraps INTERNAL-zone content; user files stay unwrapped", async () => {
    const ex = makeExecutor();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1120-"));
    const intFile = path.join(tmpDir, "watchdog-state", "beat.md");
    const usrFile = path.join(tmpDir, "workspace", "output", "report.md");
    fs.mkdirSync(path.dirname(intFile), { recursive: true });
    fs.mkdirSync(path.dirname(usrFile), { recursive: true });
    fs.writeFileSync(intFile, "SECRET BEAT PLAN internal only");
    fs.writeFileSync(usrFile, "user-facing report");
    const a = await ex._readFile(intFile);
    const b = await ex._readFile(usrFile);
    expect(a.success).toBe(true);
    expect(a.content.startsWith("[[INTERNAL-FILE-CONTEXT")).toBe(true);
    expect(a.content).toContain("SECRET BEAT PLAN");
    expect(a.content).toContain("[[/INTERNAL-FILE-CONTEXT]]");
    expect(b.content).toBe("user-facing report");
  });

  it("G2: registry detects + strips marked content (block + orphan + stray close)", () => {
    const block = 'before [[INTERNAL-FILE-CONTEXT path="x.md"]]\nSECRET\n[[/INTERNAL-FILE-CONTEXT]] after';
    expect(hasLeak(block)).toBe(true);
    expect(stripLeaks(block).replace(/\s+/g, " ").trim()).toBe("before after");
    const orphan = 'ok [[INTERNAL-FILE-CONTEXT path="y.md"]]\nSECRET TAIL';
    expect(stripLeaks(orphan).trim()).toBe("ok");
    expect(stripLeaks("x [[/INTERNAL-FILE-CONTEXT]] y")).toBe("x  y");
  });

  it("G3: stream hold prefixes include the file-context marker", () => {
    expect(holdPrefixes().some((p) => p.startsWith(FILECTX_OPEN))).toBe(true);
  });

  it("G4: telegram outbound send() runs the registry (string + {text} shapes)", async () => {
    const Ctor = function TelegramHandlerStub() {};
    const { applyTelegramMediaMethods } = require("../../chatroom/telegram-media-methods");
    applyTelegramMediaMethods(Ctor);
    const h = new Ctor();
    const sent = [];
    h.botToken = "t";
    h.chatId = "c";
    h._stopTyping = () => {};
    h._sendText = async (t) => {
      sent.push(t);
    };
    await h.send('visible [[INTERNAL-FILE-CONTEXT path="m.md"]]SECRET[[/INTERNAL-FILE-CONTEXT]] tail');
    expect(sent.length).toBe(1);
    expect(sent[0]).toContain("visible");
    expect(sent[0]).not.toContain("SECRET");
    await h.send({ text: "keep [[INTERNAL-FILE-CONTEXT]]hidden[[/INTERNAL-FILE-CONTEXT]]" });
    const out = typeof sent[1] === "string" ? sent[1] : sent[1] && sent[1].text;
    expect(out).toBe("keep ");
  });

  it("G5: relay-pm-stream leak-sig + hold list carry the marker (source pin)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../chatroom/relay-pm-stream.js"), "utf8");
    expect(src).toContain('"[[INTERNAL-FILE-CONTEXT"');
    expect(src).toMatch(/_YAR_LEAK_SIG[\s\S]*?\[\[INTERNAL-FILE-CONTEXT/);
  });
});
