"use strict";
// stdio-rpc-server — the ONE owner of the JSON-RPC-over-stdio harness shared by
// the zero-dependency MCP local servers (fetch-mcp, time-mcp).
//
// ROOT CAUSE this replaces: the harness was copy-pasted verbatim into each
// server file (~35 lines each, byte-identical once arrow-body braces are
// normalised). Two copies meant two places to fix a protocol bug — and the
// duplicate had already drifted in style only, so the next real fix (id
// handling, error codes, shutdown) would have landed in one file and not the
// other. A server file now states only what makes it different: SERVER_INFO,
// TOOLS and callTool.
//
// Contract (unchanged from the copies it replaces):
//   - requests with no id are notifications: no reply, never an error
//   - unparseable lines are ignored silently (never crash the loop)
//   - unknown method  -> JSON-RPC error -32603 "Method not found: <m>"
//   - tool rejection  -> result { isError: true } (not a JSON-RPC error)
//   - stdin close     -> process.exit(0); load-bearing, so it lives here once

const readline = require("readline");

const JSONRPC_VERSION = "2.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const ERR_INTERNAL = -32603;

/**
 * Serve one MCP tool server over stdin/stdout.
 * @param {{serverInfo: object, tools: Array, callTool: (name: string, args: any) => any}} spec
 */
function serve({ serverInfo, tools, callTool }) {
  const rl = readline.createInterface({ input: process.stdin });

  const write = (payload) => process.stdout.write(JSON.stringify(payload) + "\n");

  rl.on("line", (line) => {
    line = line.trim();
    if (!line) return;

    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === undefined || msg.id === null) return; // notification — no reply

    const reply = (result) => write({ jsonrpc: JSONRPC_VERSION, id: msg.id, result });
    const replyErr = (message) => write({ jsonrpc: JSONRPC_VERSION, id: msg.id, error: { code: ERR_INTERNAL, message } });

    try {
      if (msg.method === "initialize") {
        reply({
          protocolVersion: msg.params?.protocolVersion ? msg.params.protocolVersion : DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
        });
      } else if (msg.method === "tools/list") {
        reply({ tools });
      } else if (msg.method === "tools/call") {
        const p = msg.params || {};
        Promise.resolve(callTool(p.name, p.arguments))
          .then((text) => reply({ content: [{ type: "text", text: String(text) }], isError: false }))
          .catch((e) => reply({ content: [{ type: "text", text: `Error: ${e.message}` }], isError: true }));
      } else if (msg.method === "ping") {
        reply({});
      } else {
        replyErr(`Method not found: ${msg.method}`);
      }
    } catch (e) {
      replyErr(e.message);
    }
  });

  rl.on("close", () => process.exit(0));
}

module.exports = { serve };
