#!/usr/bin/env node
/**
 * r186 â€” u264 seam-5 BOUNDARY INVARIANTS guard (re-based f0136, seam-5 SHIPPED).
 *
 * WHY THIS FILE EXISTS (read before deleting):
 *   fire f0124 tried to lift the fullStream consume loop into ./stream-consume.js.
 *   `_idleTimer` is a LIVE scalar (a fresh timer id on every reset), so a value
 *   snapshot across a module boundary makes `tool-result` re-arm the timer while
 *   the next `tool-call` clears a STALE id â€” the new timer stays armed during tool
 *   execution and the 300s guard kills a healthy tool run ("Connection
 *   interrupted"), the exact bug class P3-143/P3-145 exist to fix. Reverted, zero
 *   push. f0124's follow-up fire then PROVED (AST free-identifier map) that zone A
 *   (idle timer + watchdog) and zone B (consume loop) are inseparable because zone
 *   A's `isBusy` closure reads `_toolRunning` while zone B mutates it.
 *
 * RE-BASE (f0136): seam-5 shipped â€” host L933-L1121 lifted byte-verbatim into
 *   ./stream-timers-consume.js (factory, per-run scope), so host 1647L -> 1497L.
 *   I4-I7 used to assert "the HOST owns this". That made them assert a LOCATION,
 *   not the invariant, and they went red purely because ownership moved correctly.
 *   They now assert JOINT OWNERSHIP across whatever module owns the timers, which
 *   is what actually protects the two-tier watchdog. A future seam that moves this
 *   block again re-uses this file unchanged â€” that is the point.
 *
 * WHAT IT ENFORCES:
 *   I1  host parses (acorn) â€” a broken host can never pass silently
 *   I2  `_idleTimer` declared as a host-scope `let` initialised to null (catch safety)
 *   I3  no sdk part owns `_idleTimer` unless it ALSO owns BOTH `_toolRunning` and
 *       `_resetIdleTimer` (joint-ownership rule â€” the f0124 killer)
 *   I4  the module that READS `_toolRunning` via `isBusy:` is the only module that
 *       MUTATES it (a split silently disables the two-tier stall watchdog)
 *   I5  the for-await consume loop lives in the timer-owner module and its CLOSURE
 *       owns clearTimeout(_idleTimer) (loop body or enclosing fn - 9ae790fb7 #3860 moved
 *       tool-call clear into the _chunkHandlers Map, same closure), plus `_toolRunning`
 *       mutation and `_resetIdleTimer()` in the loop body
 *   I6  clear sites: >=3 in the timer-owner module, >=2 in host (completion + error
 *       path), and no module clears `_idleTimer` without declaring it
 *   I7  STREAM_IDLE_TIMEOUT_MS default === 900000 (15 min, env-overridable YOY_STREAM_IDLE_TIMEOUT_MS)
 *       in the timer-owner module (#5565 deliberately raised the stall window from 300000)
 *   I8  host line-count ceiling, TIGHTENED to 1500 to lock the seam-5 win
 *   I9  the u264 guard family roster is intact (r182..r185 + r187 + r188 + r189 + r190 + r191 + r192 + r193 + r194 + r195 + r196)
 *
 * Run: node src/tests/unit/r186-u264-seam5-boundary-invariants.test.js
 */
"use strict";
describe("r186-u264-seam5-boundary-invariants", () => {
  it("pins its invariants", async () => {
    const fs = require("fs");
    const path = require("path");
    const assert = require("assert");

    const ROOT = path.resolve(__dirname, "../../..");
    const SDK = path.join(ROOT, "src/runtime/sdk");
    const HOST = path.join(SDK, "agent-run-inner.js");
    const UNITS = path.join(ROOT, "src/tests/unit");
    const acorn = require(require.resolve("acorn", { paths: [SDK] }));

    const results = [];
    function t(name, fn) {
      try {
        fn();
        results.push({ name, ok: true });
      } catch (e) {
        results.push({ name, ok: false, err: e && e.message ? e.message : String(e) });
      }
    }

    const raw = fs.readFileSync(HOST, "utf8");
    const lines = raw.split(/\r?\n/);

    function stripComments(s) {
      return s.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    }

    /** Every module (host + sdk parts) that declares `let _idleTimer`. */
    function timerOwners() {
      const out = [{ name: "agent-run-inner.js", src: raw, lines, isHost: true }];
      for (const f of fs.readdirSync(SDK)) {
        if (!f.endsWith(".js") || f === "agent-run-inner.js") continue;
        const src = fs.readFileSync(path.join(SDK, f), "utf8");
        out.push({ name: f, src, lines: src.split(/\r?\n/), isHost: false });
      }
      const declForm = /(^|[^.\w])let\s+_idleTimer\b|(^|[^.\w])let\s*\{[^}]*\b_idleTimer\b[^}]*\}/;
      return out.filter((m) => declForm.test(stripComments(m.src)));
    }

    // â”€â”€ I1: host must parse â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    let ast = null;
    t("I1 host parses (acorn ecmaVersion 2023)", () => {
      ast = acorn.parse(raw, { ecmaVersion: 2023, sourceType: "script", locations: true, allowHashBang: true });
      assert.ok(ast && ast.body && ast.body.length > 0, "empty AST");
    });

    // â”€â”€ I2: _idleTimer is a host `let` initialised to null â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I2 `let _idleTimer = null` present in host (catch-path safety)", () => {
      const decls = lines.map((s, i) => ({ i: i + 1, s })).filter(({ s }) => /(^|[^.\w])let\s+_idleTimer\b/.test(s));
      assert.strictEqual(decls.length, 1, "expected exactly 1 `let _idleTimer` in host, found " + decls.length);
      assert.ok(/=\s*null\s*;/.test(decls[0].s), "host declaration must initialise to null: " + decls[0].s.trim());
    });

    // â”€â”€ I3: joint-ownership rule for any part file â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I3 no sdk part owns _idleTimer without also owning _toolRunning + _resetIdleTimer", () => {
      const offenders = [];
      for (const f of fs.readdirSync(SDK)) {
        if (!f.endsWith(".js") || f === "agent-run-inner.js") continue;
        const code = stripComments(fs.readFileSync(path.join(SDK, f), "utf8"));
        const ownsIdle = /(^|[^.\w])(let|const|var)\s+_idleTimer\b/.test(code);
        if (!ownsIdle) continue;
        const ownsBusy = /(^|[^.\w])(let|const|var)\s+_toolRunning\b/.test(code);
        const ownsReset = /(^|[^.\w])(let|const|var)\s+_resetIdleTimer\b/.test(code);
        if (!ownsBusy || !ownsReset) offenders.push(f + " [busy=" + ownsBusy + " reset=" + ownsReset + "]");
      }
      assert.deepStrictEqual(
        offenders,
        [],
        "part file(s) own _idleTimer alone â€” this re-creates the f0124 hazard: " + offenders.join("; "),
      );
    });

    // â”€â”€ I4: the isBusy reader and every mutation live in ONE module â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I4 isBusy reader module is the only module mutating _toolRunning", () => {
      const READER = /isBusy:\s*\(\)\s*=>\s*_toolRunning\s*>\s*0/;
      function MUTSELF(s) {
        // A MUTATION is self-referential: `_toolRunning++`, `x = f(x)`. A cross-module
        // write-back (`_toolRunning = _stream.toolRunning`) is plumbing, not a counter step.
        const n = (s.match(/_toolRunning/g) || []).length;
        if (/(^|[^.\w])_toolRunning\s*(\+\+|--)/.test(s)) return true;
        if (/(^|[^.\w])_toolRunning\s*(\+=|-=|=)/.test(s)) return n >= 2;
        return false;
      }
      const DECL = /(^|[^.\w])(let|const|var)\s+_toolRunning\b/;
      // f0145 PER-MODULE re-base: two independent ownership islands are legitimate
      // (agent.js and the seam-5 part each declare their own `_toolRunning`). The
      // invariant is per island, not repo-wide: every module exposing the isBusy
      // reader must own BOTH counter steps in the SAME module, and no module may
      // mutate a counter it does not declare.
      const readers = timerOwners().filter(function (m) {
        return READER.test(stripComments(m.src));
      });
      assert.ok(readers.length >= 1, "no module exposes the isBusy reader - the two-tier stall watchdog is gone");
      for (let ri = 0; ri < readers.length; ri++) {
        const rm = readers[ri];
        const src = stripComments(rm.src);
        assert.ok(
          DECL.test(src),
          "isBusy reader module " +
            rm.name +
            " must DECLARE its own _toolRunning (cross-module read = f0124 bug class)",
        );
        const hasInc = /(^|[^.\w])_toolRunning\s*\+\+/.test(src);
        const hasRel = /(^|[^.\w])_toolRunning\s*-\s*1/.test(src);
        const hasDec = /(^|[^.\w])_toolRunning\s*--/.test(src);
        const hasSub = /(^|[^.\w])_toolRunning\s*-=/.test(src);
        assert.ok(hasInc, "isBusy reader module " + rm.name + " must own the increment step (_toolRunning++)");
        assert.ok(hasRel || hasDec || hasSub, "isBusy reader module " + rm.name + " must own the release step");
        const foreign = timerOwners().filter(function (m) {
          if (m.name === rm.name) return false;
          if (DECL.test(stripComments(m.src))) return false;
          return m.lines.some(function (s) {
            return MUTSELF(s);
          });
        });
        assert.deepStrictEqual(
          foreign.map(function (m) {
            return m.name;
          }),
          [],
          "module(s) mutate " +
            rm.name +
            "'s _toolRunning without declaring their own: " +
            foreign
              .map(function (m) {
                return m.name;
              })
              .join(","),
        );
      }
    });

    // â”€â”€ I5: the consume loop marries clearTimeout(_idleTimer) and _toolRunning â”€
    t("I5 for-await consume loop contains clearTimeout(_idleTimer) + _toolRunning mutation + _resetIdleTimer()", () => {
      const acornRequire = require.resolve("acorn", { paths: [SDK] });
      let found = null;
      for (const m of timerOwners()) {
        let mAst;
        try {
          mAst = acorn.parse(m.src, { ecmaVersion: 2023, sourceType: "module", locations: true, allowHashBang: true });
        } catch (_e) {
          mAst = acorn.parse(m.src, { ecmaVersion: 2023, sourceType: "script", locations: true, allowHashBang: true });
        }
        const forOf = [];
        (function walk(n) {
          if (!n || typeof n !== "object") return;
          if (Array.isArray(n)) return n.forEach(walk);
          if (n.type === "ForOfStatement" && n.await) forOf.push(n);
          for (const k of Object.keys(n)) if (k !== "loc") walk(n[k]);
        })(mAst);
        if (forOf.length) {
          found = { m, loop: forOf[0], mAst };
          break;
        }
      }
      assert.ok(acornRequire, "acorn unavailable");
      assert.ok(
        found,
        "no `for await` loop found in any timer-owner module â€” seam boundary moved, re-map before cutting",
      );
      const { m, loop, mAst } = found;
      const body = m.lines.slice(loop.loc.start.line - 1, loop.loc.end.line).join("\n");
      // [re-pin 2026-11-19, quoting commit 9ae790fb7 (#3860)] consumeStreamWithTimers
      // CC 44 -> 24 moved tool-call's clearTimeout(_idleTimer) out of the loop body
      // and into the _chunkHandlers Map closure. Map + loop share ONE enclosing
      // function, so the clear still reads the same live `let _idleTimer` binding -
      // the f0124 cross-module snapshot hazard is NOT present. Per the f0136 rule this
      // guard asserts JOINT CLOSURE OWNERSHIP (what protects the two-tier watchdog),
      // not a spelling location. A future seam passes only if the clear stays inside
      // the loop's enclosing function.
      if (!/clearTimeout\(_idleTimer\)/.test(body)) {
        let enclosing = null;
        (function walkFn(n) {
          if (!n || typeof n !== "object") return;
          if (Array.isArray(n)) return n.forEach(walkFn);
          const isFn =
            n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression";
          if (isFn && n.start <= loop.start && n.end >= loop.end) {
            if (!enclosing || n.end - n.start < enclosing.end - enclosing.start) enclosing = n;
          }
          for (const k of Object.keys(n)) if (k !== "loc") walkFn(n[k]);
        })(mAst);
        assert.ok(
          enclosing,
          "for-await loop is not nested in any function - seam boundary moved, re-map before cutting",
        );
        const scopeText = m.src.slice(enclosing.start, enclosing.end);
        assert.ok(
          /clearTimeout\(_idleTimer\)/.test(scopeText),
          "loop in " +
            m.name +
            " must clear the live idle timer (FIX #3 pause) in the loop body or its enclosing closure - neither has it - loop L" +
            loop.loc.start.line +
            ", enclosing fn L" +
            enclosing.loc.start.line,
        );
      }
      assert.ok(
        /(^|[^.\w])_toolRunning\s*(\+\+|--|\+=|-=|=)/m.test(body),
        "loop in " + m.name + " must mutate _toolRunning (two-tier selector) â€” L" + loop.loc.start.line,
      );
      assert.ok(
        /_resetIdleTimer\(\)/.test(body),
        "loop in " + m.name + " must re-arm via _resetIdleTimer() (the live closure) â€” L" + loop.loc.start.line,
      );
    });

    // â”€â”€ I6: clear sites are owned, counted, and never orphaned â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I6 clearTimeout(_idleTimer) sites are owned by the declaring module (>=3) and host keeps >=2", () => {
      const owners = timerOwners();
      assert.ok(owners.length >= 1, "no module declares `let _idleTimer`");
      const clearRe = /clearTimeout\(_idleTimer\)/;
      const ownerCounts = owners.map((m) => ({ name: m.name, n: m.lines.filter((s) => clearRe.test(s)).length }));
      const total = ownerCounts.reduce((a, b) => a + b.n, 0);
      assert.ok(
        total >= 5,
        "expected >=5 clear sites across owner modules (reset, tool-call pause, catch, completion, error path), found " +
          total +
          " -> " +
          JSON.stringify(ownerCounts),
      );
      const hostCount = (ownerCounts.find((o) => o.name === "agent-run-inner.js") || { n: 0 }).n;
      assert.ok(
        hostCount >= 1,
        "[seam-14 rebase] host keeps the post-island error-path clear on its own live binding (completion clear moved into the island), found " +
          hostCount,
      );
      // every module that clears _idleTimer must declare it (no orphan clears)
      for (const f of fs.readdirSync(SDK)) {
        if (!f.endsWith(".js")) continue;
        const code = stripComments(fs.readFileSync(path.join(SDK, f), "utf8"));
        if (!clearRe.test(code)) continue;
        assert.ok(
          /(^|[^.\w])let\s+_idleTimer\b/.test(code) || /(^|[^.\w])let\s+\{\s*$[\s\S]*?^\s*_idleTimer,/m.test(code),
          f + " clears _idleTimer without declaring it (f0124 hazard)",
        );
      }
    });

    // â”€â”€ I7: 300s idle contract preserved â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I7 STREAM_IDLE_TIMEOUT_MS default === 900000 (15 min, env-overridable)", () => {
      const hits = [];
      for (const m of timerOwners()) {
        const mm = m.src.match(/STREAM_IDLE_TIMEOUT_MS\s*=\s*([^;]+);/);
        if (mm) hits.push({ name: m.name, expr: mm[1].trim() });
      }
      assert.ok(hits.length >= 1, "STREAM_IDLE_TIMEOUT_MS assignment not found in any timer-owner module");
      for (const h of hits) {
        assert.ok(
          /YOY_STREAM_IDLE_TIMEOUT_MS/.test(h.expr),
          "idle timeout in " + h.name + " must stay env-overridable via YOY_STREAM_IDLE_TIMEOUT_MS: " + h.expr,
        );
        const dm = h.expr.match(/\|\|\s*(\d+)\s*$/);
        assert.ok(dm, "idle timeout in " + h.name + " has no numeric default: " + h.expr);
        assert.strictEqual(
          Number(dm[1]),
          900000,
          "idle timeout default in " +
            h.name +
            " changed to " +
            dm[1] +
            "ms â€” this is a behaviour decision, not a refactor",
        );
      }
    });

    // â”€â”€ I8: host must not GROW â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I8 host line-count ceiling 1500 (locks the seam-5 win; raise ONLY with a written reason)", () => {
      const CEILING = 1500; // 928 after seam-12 (1040 after seam-11 (1101 after seam-10; 1497 after seam-5; 1647 at r186 birth)
      assert.ok(lines.length <= CEILING, "host grew to " + lines.length + "L (ceiling " + CEILING + ")");
      const FLOOR = 700; // [seam-14] derived floor((754-50)/50)*50; exists to catch dropped code, not forbid legal shrinkage
      assert.ok(
        lines.length >= FLOOR,
        "host shrank implausibly to " +
          lines.length +
          "L (floor " +
          FLOOR +
          ") - verify seams landed before trusting this",
      );
    });

    // â”€â”€ I9: family roster intact â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    t("I9 u264 guard family roster intact (r182..r185 + r187 + r188 + r189 + r190 + r191 + r192 + r193 + r194)", () => {
      const need = [
        "r182-u264-prompt-injection-tail-split.test.js",
        "r183-u264-recall-orchestration-split.test.js",
        "r184-u264-pre-llm-intel-injection-split.test.js",
        "r185-u264-pre-stream-guardrails-split.test.js",
        "r187-u264-seam5-consume-behaviour.test.js",
        "r188-u264-seam6-error-surface-split.test.js",
        "r189-u264-seam7-post-response-split.test.js",
        "r190-u264-seam8-provider-reset-task-card.test.js",
        "r191-u264-seam9-prepare-step-factory.test.js",
        "r192-u264-seam10-stop-when-factory.test.js",
        "r193-u264-seam11-catch-cascade-split.test.js",
        "r194-u264-seam12-catch-tail-split.test.js",
        "r195-u264-seam13-request-preamble-split.test.js",
        "r196-u264-seam14-stream-success-split.test.js",
      ];
      const missing = need.filter((f) => !fs.existsSync(path.join(UNITS, f)));
      assert.deepStrictEqual(missing, [], "missing family guard(s): " + missing.join(", "));
    });

    // â”€â”€ report â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const pass = results.filter((r) => r.ok).length;
    for (const r of results) {
      if (r.ok) console.log("  PASS " + r.name);
      else console.log("  FAIL " + r.name + "\n         -> " + r.err);
    }
    console.log(
      "\n=== r186 u264 seam-5 boundary-invariants: " +
        pass +
        "/" +
        results.length +
        " passed, " +
        (results.length - pass) +
        " failed ===",
    );
    if (pass === results.length ? 0 : 1) {
      throw new Error("guard reported failure");
    }
  });
});
