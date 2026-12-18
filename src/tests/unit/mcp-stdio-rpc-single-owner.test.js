// ══ [beat-2055] MCP local servers: ONE stdio JSON-RPC harness owner ═════════
// Bug pinned here (found 2026-11-18, debt beat 20:55):
//   The whole JSON-RPC-over-stdio harness (~35 lines: readline loop, reply /
//   replyErr writers, initialize / tools/list / tools/call / ping dispatch and
//   the hard process.exit(0) on stdin close) was copy-pasted verbatim into BOTH
//   src/mcp/local-servers/fetch-mcp.js and src/mcp/local-servers/time-mcp.js.
//   The two copies were identical once arrow-body braces were normalised
//   (1266 vs 1276 chars), i.e. pure duplication, not two deliberate dialects.
//   Two copies = two places to fix a protocol bug; the next fix (id handling,
//   error codes, shutdown flush) would have landed in one file and not the
//   other, and the surviving copy would keep reporting success.
// Fix: one owner, src/mcp/local-servers/stdio-rpc-server.js::serve({serverInfo,
//   tools, callTool}). Each server now states only what makes it different.
//   Wire behaviour was proved byte-identical on a 12-reply-line script (8 probe
//   messages x 2 servers, exit 0, 0 stderr) before/after the extraction.
//
// This test guards BOTH directions:
//   (1) census  — the harness exists in exactly ONE file, and no server file
//                 re-grows its own loop (that is the regression this stops);
//   (2) contract— the extracted owner still speaks the protocol the copies did
//                 (notification silence, malformed tolerance, -32603, isError).
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";

const SERVERS_DIR = path.join(__dirname, "../../mcp/local-servers");
const OWNER = "stdio-rpc-server.js";

const readServer = (f) => fs.readFileSync(path.join(SERVERS_DIR, f), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const serverFiles = () => fs.readdirSync(SERVERS_DIR).filter((f) => f.endsWith(".js") && f !== OWNER);

// ---- (1) CENSUS: single owner, no re-grown loops ---------------------------
describe("mcp local servers — single stdio harness owner (census)", () => {
  it("the owner module exists and exports serve()", () => {
    expect(fs.existsSync(path.join(SERVERS_DIR, OWNER))).toBe(true);
    const mod = require(path.join(SERVERS_DIR, OWNER));
    expect(typeof mod.serve).toBe("function");
  });

  it("exactly ONE file in the family creates a readline loop", () => {
    const owners = fs
      .readdirSync(SERVERS_DIR)
      .filter((f) => f.endsWith(".js"))
      .filter((f) => stripComments(readServer(f)).includes("readline.createInterface"));
    // the whole point of the row: one owner, never two again
    expect(owners).toEqual([OWNER]);
  });

  it("no server file re-grows its own line handler or hard exit", () => {
    for (const f of serverFiles()) {
      const body = stripComments(readServer(f));
      expect(body, `${f} must not own an rl.on(...) handler`).not.toMatch(/rl\.on\(/);
      expect(body, `${f} must not own process.exit(0) on close`).not.toMatch(/process\.exit\(/);
      // and it must actually delegate, not just drop the code
      expect(body, `${f} must delegate to the owner`).toContain("stdio-rpc-server");
    }
  });

  it("every server file still declares its identity (not over-collapsed)", () => {
    // the owner must NOT absorb SERVER_INFO / TOOLS — differences stay local
    const ownerBody = stripComments(readServer(OWNER));
    expect(ownerBody).not.toMatch(/SERVER_INFO\s*=\s*\{/);
    expect(ownerBody).not.toMatch(/^\s*const TOOLS\s*=/m);
  });
});

// ---- (2) CONTRACT: the owner still speaks the wire protocol ----------------
const SCRIPT = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
  { jsonrpc: "2.0", id: 3, method: "ping" },
  { jsonrpc: "2.0", id: 4, method: "bogus/method" },
  { jsonrpc: "2.0", method: "notifications/initialized" }, // notification: NO reply
  { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "no_such_tool", arguments: {} } },
  "THIS IS NOT JSON", // malformed: silently ignored
  { jsonrpc: "2.0", id: 8, method: "tools/call", params: {} }, // missing name -> isError
];

function probe(file) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(SERVERS_DIR, file)], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      const lines = out.trim().split("\n").filter(Boolean);
      resolve({ code, err, replies: lines.map((l) => JSON.parse(l)) });
    });
    for (const m of SCRIPT) p.stdin.write((typeof m === "string" ? m : JSON.stringify(m)) + "\n");
    p.stdin.end(); // stdin close -> rl close -> process.exit(0)
  });
}

describe.each(["time-mcp.js", "fetch-mcp.js"])("wire contract — %s", (file) => {
  it("answers exactly the requests and stays silent on notifications/bad lines", async () => {
    const { code, err, replies } = await probe(file);
    expect(err).toBe("");
    expect(code).toBe(0); // stdin close still exits 0, no hang
    // ids present in order; id 5 (notification) and the bad line get NO reply
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3, 4, 6, 8]);
  });

  it("initialize echoes protocolVersion with its own serverInfo", async () => {
    const { replies } = await probe(file);
    const init = replies.find((r) => r.id === 1);
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.tools).toEqual({ listChanged: false });
    expect(init.result.serverInfo.name).toBe(file === "time-mcp.js" ? "time" : "fetch");
  });

  it("tools/list exposes the server's own tools", async () => {
    const { replies } = await probe(file);
    const names = replies.find((r) => r.id === 2).result.tools.map((t) => t.name);
    expect(names).toEqual(file === "time-mcp.js" ? ["get_current_time", "convert_time", "date_math"] : ["fetch_url"]);
  });

  it("ping is empty and unknown method is -32603 (not a crash)", async () => {
    const { replies } = await probe(file);
    expect(replies.find((r) => r.id === 3).result).toEqual({});
    const bad = replies.find((r) => r.id === 4);
    expect(bad.error.code).toBe(-32603);
    expect(bad.error.message).toBe("Method not found: bogus/method");
  });

  it("tool rejection is a result with isError, not a JSON-RPC error", async () => {
    const { replies } = await probe(file);
    for (const id of [6, 8]) {
      const r = replies.find((x) => x.id === id);
      expect(r.error).toBeUndefined();
      expect(r.result.isError).toBe(true);
      expect(r.result.content[0].type).toBe("text");
    }
  });
});
