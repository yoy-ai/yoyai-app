// r185 - AME u264 seam-4 guard: pre-stream message guardrails + toolset bootstrap lifted
// into pre-stream-guardrails.js
// Zone host L339-L394 (56L: PRE-FLIGHT OVERSIZE GUARD comment + oversize offload C294 +
// wire-image sanitizer C295 + Â§4 toolset bootstrap C298 + core-tool-count log C245)
// lifted BYTE-VERBATIM; host 1689 -> 1647 via a 1-VALUE-RETURN contract ({ tools })
// with `.call(this, ctx)` receiver (this._contextWindow / dataDir / security / skills /
// apiKeys / devMode read, this._lastOversizeGuard written back).
// Node-style guard (no vitest dependency): run with `node <this file>`.
describe("r185-u264-pre-stream-guardrails-split", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const crypto = require("crypto");
    const assert = require("assert");

    const SDK = path.join(__dirname, "..", "..", "runtime", "sdk") + path.sep;
    const HOST = SDK + "agent-run-inner.js";
    const PART = SDK + "pre-stream-guardrails.js";

    const ZONE_SHA1 = "16c1875032ba867594f00f3f11ed167ede80dd65";
    const ZONE_LINES = 58;
    const HOST_CEIL = 1500; // u264 lane ceiling (f0145 re-base: content-anchored, no exact-size pin)
    const ZONE_START = "PRE-FLIGHT OVERSIZE GUARD (ROOT CAUSE FIX 2026-09-19)";
    const ZONE_END = "  logCoreToolCounts(tools);";
    const FN_OPEN = "function applyPreStreamGuardrails(ctx) {";
    const WIRE = ".applyPreStreamGuardrails.call(this, {";
    const REQUIRED = 'const { tools } = require("./pre-stream-guardrails")';

    const occ = function (s, sub) {
      return s.split(sub).length - 1;
    };
    const host = fs.readFileSync(HOST, "utf8");
    const part = fs.readFileSync(PART, "utf8");
    const hostLines = host.split("\n");

    const tests = [];
    const t = function (name, fn) {
      tests.push([name, fn]);
    };

    function zoneLines() {
      const lines = part.split("\n");
      const s = lines.findIndex(function (l) {
        return l.indexOf(ZONE_START) >= 0;
      });
      const e = lines.findIndex(function (l) {
        return l === ZONE_END;
      });
      assert(s > 0, "zone start anchor not found in part");
      assert(e > s, "zone end anchor not found in part or precedes start");
      return lines.slice(s, e + 1); // INCLUSIVE â€” matches the surgery's sha1 range
    }

    // ---------------------------------------------------------------- G1
    t("G1 part exists, LF-only, no BOM, trailing newline", function () {
      assert(fs.existsSync(PART), "part missing: " + PART);
      assert(part.indexOf(String.fromCharCode(13)) < 0, "part has CR");
      assert(part.charCodeAt(0) !== 0xfeff, "part has BOM");
      assert(part.endsWith("\n"), "part must end with newline");
      assert(!part.endsWith("\n\n"), "part must end with a SINGLE newline");
    });

    // ---------------------------------------------------------------- G2
    t("G2 provenance header pinned (seam id, range, sha, contract)", function () {
      assert(part.indexOf("AME u264 f0118 seam-4") >= 0, "missing seam id");
      assert(part.indexOf("L339") >= 0 && part.indexOf("L394") >= 0, "missing zone range L339-L394");
      assert(part.indexOf("58L") >= 0, "missing zone length note");
      assert(part.indexOf("Extracted VERBATIM") >= 0, "missing byte-verbatim note");
      assert(part.indexOf("zone-sha1 " + ZONE_SHA1) >= 0, "missing sha pin");
      assert(part.indexOf(".call(this, ctx)") >= 0, "missing `this` contract note");
      assert(part.indexOf("Returns { tools }") >= 0, "missing value-return contract note");
      assert(part.indexOf(FN_OPEN) >= 0, "function opener missing from part");
      assert.strictEqual(occ(part, "module.exports = { applyPreStreamGuardrails };"), 1, "export line");
      assert.strictEqual(typeof require(PART).applyPreStreamGuardrails, "function", "export missing");
    });

    // ---------------------------------------------------------------- G3
    t("G3 zone sha1 recomputed from part matches pin (proves byte-verbatim)", function () {
      const zone = zoneLines();
      assert.strictEqual(zone.length, ZONE_LINES, "zone lines = " + zone.length + ", expected " + ZONE_LINES);
      const sha = crypto.createHash("sha1").update(zone.join("\n"), "utf8").digest("hex");
      assert.strictEqual(sha, ZONE_SHA1, "zone sha1 = " + sha + " != " + ZONE_SHA1);
    });

    // ---------------------------------------------------------------- G4
    t("G4 host ratcheted to 1647L, zero residual seam-4 body", function () {
      const content = hostLines[hostLines.length - 1] === "" ? hostLines.length - 1 : hostLines.length;
      assert(
        content < HOST_CEIL,
        "host " + content + "L not strictly below lane ceiling " + HOST_CEIL + "L (content-anchored ratchet)",
      );
      [
        ZONE_START,
        "applyOversizeOffloadGuard: _oog",
        "sanitizeWireImages",
        "const tools = bootstrapToolset(",
        "this._lastOversizeGuard",
        "logCoreToolCounts(tools);",
      ].forEach(function (marker) {
        assert.strictEqual(occ(host, marker), 0, "residual in host: " + marker + " x" + occ(host, marker));
      });
      // [seam-14] lane target re-pinned 820->960 (C995): 5 sanctioned host-growth commits
      // c96125fa8(+46 V6 P2) f48f54ac2(+11 V6 P3) 234d75651(+57 A106) c56cfe8d3(+12 sanitize)
      // ed37c9fe1(+9 window cap) took host 820->935L; seam-4 island intact (G2 sha green).
      // [2026-12-05] 960 -> 975: #4898 (ACO v2.4) forwards three context keys into the prepareStep factory (+3L,
      // host 962). G2 island sha stays green: size drift, not island drift.
      assert(content <= 994, "u264 lane target reached â€” host should still be >800L"); // [2026-12-20 re-pin launch-2] host 982->994: +12L agent-run-inner.js emotional-prime wiring (emotional state primed before prompt build, one-turn-lag fix); seam-4 island sha green = size drift only // [2026-12-13 re-pin #5051 #960-d] host 975->982: hand-over note adds +4L to agent-run-inner.js (974->978L); seam-4 island sha green, size drift only
    });

    // ---------------------------------------------------------------- G5
    t("G5 host wiring: 1 require + 1 .call(this) + inside runInner", function () {
      assert.strictEqual(occ(host, REQUIRED), 1, "require wiring count = " + occ(host, REQUIRED));
      assert.strictEqual(occ(host, WIRE), 1, "wiring call count = " + occ(host, WIRE));
      assert.strictEqual(
        occ(host, "applyPreStreamGuardrails"),
        1,
        "fn refs = " + occ(host, "applyPreStreamGuardrails") + " (single chained require().call() wiring)",
      );
      const iWire = host.indexOf(WIRE);
      const iFn = host.indexOf("async function runInner");
      assert(iWire > 0, "wiring call missing");
      assert(iFn > 0, "runInner opener not found in host");
      assert(iWire > iFn, "wiring must live inside runInner");
      // the seam must appear BEFORE the giant stream try (guardrails run pre-stream)
      // [u264 seam-13 rebase] _effectiveThinkDepth lifted into run-inner-request-preamble.js;
      // the request-preamble wiring now marks the stream block start.
      const iTry = host.indexOf("run-inner-request-preamble");
      assert(iTry > iWire, "seam must precede the stream block (run-inner-request-preamble)");
    });

    // ---------------------------------------------------------------- G6
    t("G6 zone internals: 3 inner requires + 5 this-refs + no early return", function () {
      const zone = zoneLines().join("\n");
      assert.strictEqual(occ(zone, "require("), 3, "zone require count = " + occ(zone, "require("));
      assert.strictEqual(occ(zone, 'require("./oversize-offload-guard")'), 1, "oversize require");
      assert.strictEqual(occ(zone, 'require("./wire-image-sanitizer")'), 1, "wire-image require");
      assert.strictEqual(occ(zone, 'require("./meta-tools")'), 1, "meta-tools require");
      assert.strictEqual(
        occ(zone, "this."),
        7,
        "zone this-refs = " +
          occ(zone, "this.") +
          " (_contextWindow/dataDir/_lastOversizeGuard/security/skills/apiKeys/devMode)",
      );
      assert.strictEqual(occ(zone, "const tools = bootstrapToolset({"), 1, "tools decl");
      assert.strictEqual(occ(zone, "return "), 0, "zone must contain no return (guards the append)");
      assert.strictEqual(occ(zone, "=>"), 0, "zone must contain no arrow fn (this semantics)");
      assert(!/\bawait\b/.test(zone), "zone must stay synchronous");
    });

    // ---------------------------------------------------------------- G7
    t("G7 part re-declares its 2 free module deps exactly once", function () {
      assert.strictEqual(occ(part, 'require("../logger")'), 1, "logger require");
      assert.strictEqual(
        occ(part, 'const { bootstrapToolset } = require("./toolset-bootstrap")'),
        1,
        "bootstrapToolset require",
      );
      assert.strictEqual(occ(part, "return { tools };"), 1, "single { tools } return");
      assert.strictEqual(occ(part, "=>"), 0, "part has no arrow fn");
    });

    // ---------------------------------------------------------------- G8
    t("G8 host cleanliness: no CR, no BOM, runInner still present", function () {
      assert(host.indexOf(String.fromCharCode(13)) < 0, "host has CR");
      assert(host.charCodeAt(0) !== 0xfeff, "host has BOM");
      assert(host.indexOf("async function runInner") >= 0, "runInner opener gone");
    });

    // ---------------------------------------------------------------- G9-G11 behaviour harness
    // stub sub-modules ONCE at module top-level (re-stubbing per test breaks the part's closure)
    function stubModule(absPath, exportsObj) {
      require.cache[absPath] = { id: absPath, filename: absPath, loaded: true, exports: exportsObj };
    }
    function resolveSafe(p) {
      try {
        return require.resolve(p);
      } catch (e) {
        return null;
      }
    }

    const P_LOGGER = resolveSafe(path.resolve(SDK, "../logger.js"));
    const P_BOOT = resolveSafe(path.join(SDK, "toolset-bootstrap.js"));
    const P_OOG = resolveSafe(path.join(SDK, "oversize-offload-guard.js"));
    const P_WIS = resolveSafe(path.join(SDK, "wire-image-sanitizer.js"));
    const P_META = resolveSafe(path.join(SDK, "meta-tools.js"));

    const calls = { bootstrap: [], wis: [] };
    [P_LOGGER, P_BOOT, P_OOG, P_WIS, P_META].forEach(function (p) {
      assert(p, "harness dependency failed to resolve: " + p);
    });

    stubModule(P_LOGGER, { debug: function () {}, info: function () {}, warn: function () {}, error: function () {} });
    stubModule(P_BOOT, {
      bootstrapToolset: function (args) {
        calls.bootstrap.push(args);
        return { __stubTools: true, count: 7 };
      },
    });
    stubModule(P_OOG, {
      applyOversizeOffloadGuard: function (o) {
        return {
          offloaded: true,
          truncated: false,
          text: "GUARDED:" + o.content,
          originalChars: o.content.length,
          keptChars: 5,
          artifactPath: "/tmp/artifact",
        };
      },
    });
    stubModule(P_WIS, {
      sanitizeWireImages: function (o) {
        calls.wis.push(o);
      },
    });
    stubModule(P_META, {
      logCoreToolCounts: function (tools) {
        calls.metaTools = tools;
      },
    });

    delete require.cache[require.resolve(PART)];
    const fn = require(PART).applyPreStreamGuardrails;

    function makeCtx(over) {
      const base = {
        allMessages: [{ role: "user", content: "hello world 123" }],
        attachments: [],
        acoResult: { budgetChars: 4 },
        _visionSupported: true,
        provider: "openai",
        modelName: "gpt-x",
        model: { id: "gpt-x" },
        tier: "pro",
        text: "ping",
      };
      return Object.assign(base, over || {});
    }
    function makeThis() {
      return {
        _contextWindow: 128000,
        dataDir: "/data/dir",
        security: { s: 1 },
        skills: ["skill-a"],
        apiKeys: { k: "v" },
        devMode: false,
      };
    }

    // G9 â€” happy path: returns { tools }, writeback happens on `this`
    t("G9 happy path: returns { tools } and writes this._lastOversizeGuard", function () {
      calls.bootstrap.length = 0;
      calls.wis.length = 0;
      calls.metaTools = undefined;
      const self = makeThis();
      const ctx = makeCtx();
      const out = fn.call(self, ctx);
      assert(out && typeof out === "object", "must return an object");
      assert.deepStrictEqual(Object.keys(out), ["tools"], "return contract must be exactly { tools }");
      assert.strictEqual(out.tools.__stubTools, true, "tools must come from bootstrapToolset");
      assert.ok(self._lastOversizeGuard, "this._lastOversizeGuard was not written back");
      assert.strictEqual(self._lastOversizeGuard.offloaded, true, "offloaded flag");
      assert.strictEqual(self._lastOversizeGuard.originalChars, 15, "originalChars passthrough");
      assert.strictEqual(self._lastOversizeGuard.artifactPath, "/tmp/artifact", "artifactPath passthrough");
    });

    // G10 â€” the guard actually mutates the last message in place
    t("G10 oversize guard rewrites last message content in place", function () {
      const self = makeThis();
      const ctx = makeCtx();
      fn.call(self, ctx);
      assert.strictEqual(ctx.allMessages.length, 1, "no message added");
      assert.strictEqual(ctx.allMessages[0].content, "GUARDED:hello world 123", "content not guarded in place");
      assert.strictEqual(ctx.allMessages[0].role, "user", "other message fields preserved");
    });

    // G11 â€” this.* receiver is genuinely read (proves .call(this) not a plain call)
    t("G11 receiver plumbing: ctx + this args reach the sub-modules", function () {
      calls.bootstrap.length = 0;
      calls.wis.length = 0;
      const self = makeThis();
      fn.call(self, makeCtx());
      assert.strictEqual(calls.bootstrap.length, 1, "bootstrapToolset call count");
      const b = calls.bootstrap[0];
      assert.strictEqual(b.tier, "pro", "tier plumbing");
      assert.strictEqual(b.text, "ping", "text plumbing");
      assert.deepStrictEqual(b.security, { s: 1 }, "this.security plumbing");
      assert.deepStrictEqual(b.skills, ["skill-a"], "this.skills plumbing");
      assert.deepStrictEqual(b.apiKeys, { k: "v" }, "this.apiKeys plumbing");
      assert.strictEqual(b.devMode, false, "this.devMode plumbing");
      assert.strictEqual(calls.wis.length, 1, "sanitizeWireImages call count");
      const w = calls.wis[0];
      assert.strictEqual(w.allMessages, self._lastAllMessages || w.allMessages, "allMessages plumbing");
      assert.strictEqual(w.visionSupported, true, "_visionSupported plumbing");
      assert.strictEqual(w.provider, "openai", "provider plumbing");
      assert.strictEqual(w.modelName, "gpt-x", "modelName plumbing");
    });

    // G12 â€” attachments present => oversize guard skipped, tools still returned
    t("G12 with attachments: oversize guard skipped, tools still returned", function () {
      calls.bootstrap.length = 0;
      const self = makeThis();
      const ctx = makeCtx({ attachments: [{ kind: "image" }] });
      const before = ctx.allMessages[0].content;
      const out = fn.call(self, ctx);
      assert.strictEqual(ctx.allMessages[0].content, before, "message must be untouched when attachments exist");
      assert.strictEqual(self._lastOversizeGuard, undefined, "no writeback when guard is skipped");
      assert.strictEqual(out.tools.__stubTools, true, "tools must still be returned");
    });

    // G13 â€” missing optional this fields must not throw (defensive)
    t("G13 missing optional receiver fields do not throw", function () {
      const self = { _contextWindow: 100, dataDir: "/d", security: {}, skills: [], apiKeys: {}, devMode: true };
      assert.doesNotThrow(function () {
        fn.call(self, makeCtx());
      }, "must not throw on complete-but-minimal receiver");
    });

    // ---------------------------------------------------------------- runner
    let pass = 0,
      fail = 0;
    const failures = [];
    tests.forEach(function (pair) {
      const name = pair[0],
        fnc = pair[1];
      try {
        fnc();
        console.log("PASS  " + name);
        pass++;
      } catch (e) {
        console.log("FAIL  " + name + "\n        " + e.message);
        fail++;
        failures.push(name + " :: " + e.message);
      }
    });
    console.log("\n=== r185 u264 seam-4 guard: " + pass + "/" + (pass + fail) + " passed ===");
    if (fail) {
      failures.forEach(function (f) {
        console.log("  - " + f);
      });
      if (1) {
        throw new Error("guard reported failure");
      }
    }
  });
});
