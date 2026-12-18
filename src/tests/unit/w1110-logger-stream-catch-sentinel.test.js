/**
 * W1110 pin — runtime/logger.js write-band catches must stay (a) present and
 * (b) classified as intentional by scripts/audit-silent-catch.cjs.
 *
 * HISTORY (why this test exists): the 5 catch sites in `log()` were flagged
 * EMPTY/SILENT by the W50 census — not because the guards were wrong (they are
 * the 2026-09-25 ENOSPC hardening: crash.log showed "ENOSPC ... at log
 * (logger.js:58)" killing the whole app mid-task), but because the inline
 * comment said "never fatal", which the auditor's accepted-vocabulary regex
 * (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|
 * non-fatal|safe to ignore) does not match. The fix was comment-only — but a
 * pure-comment fix has zero regression protection, so this pin encodes the
 * BEHAVIOR the comments describe:
 *   A1  an unserializable message/arg degrades to `<unserializable log args>`
 *       instead of throwing out of log();
 *   A2  a disk-full stderr write (ENOSPC throw) never propagates from
 *       logger.error();
 *   A3  same for the stdout band on the debug/info path;
 *   A4  every catch inside the log() write band keeps an accepted sentinel
 *       comment, so the census cannot silently regress these sites to
 *       EMPTY/SILENT again.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const logger = require("../../runtime/logger.js");

const srcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "runtime", "logger.js");
const src = fs.readFileSync(srcPath, "utf-8");

const origStderrWrite = process.stderr.write.bind(process.stderr);
const origStdoutWrite = process.stdout.write.bind(process.stdout);

afterEach(() => {
  process.stderr.write = origStderrWrite;
  process.stdout.write = origStdoutWrite;
});

function throwingWrite() {
  return () => {
    const e = new Error("ENOSPC: no space left on device, write");
    e.code = "ENOSPC";
    throw e;
  };
}

describe("W1110 logger write-band catches (behavior pins)", () => {
  it("A1: unserializable msg/arg degrades to <unserializable log args>, never throws", () => {
    const captured = [];
    process.stderr.write = (s) => {
      captured.push(String(s));
      return true;
    };
    // Symbol.toPrimitive + toString both throw -> the template literal in the
    // try-block of log() throws -> outer L99 catch must catch and degrade.
    const evil = {
      [Symbol.toPrimitive]() {
        throw new TypeError("boom");
      },
      toString() {
        throw new TypeError("boom");
      },
      valueOf() {
        throw new TypeError("boom");
      },
    };
    expect(() => logger.warn(evil)).not.toThrow();
    expect(captured.length).toBeGreaterThan(0);
    expect(captured.join("")).toContain("<unserializable log args>");
  });

  it("A2: ENOSPC on stderr write never propagates from logger.error()", () => {
    process.stderr.write = throwingWrite();
    expect(() => logger.error("disk full test", { k: 1 })).not.toThrow();
  });

  it("A3: ENOSPC on stdout write never propagates from the info band", () => {
    process.stdout.write = throwingWrite();
    process.env.YOY_DEBUG = "true";
    try {
      expect(() => logger.info("info band enospc")).not.toThrow();
      expect(() => logger.debug("debug band enospc")).not.toThrow();
    } finally {
      delete process.env.YOY_DEBUG;
    }
  });

  it("A4: every log()-band catch keeps an accepted sentinel comment (census pin)", () => {
    // Extract the log() function body (from "function log(" to the next
    // top-level "const logger" / module-level export band) and require that
    // every `catch` inside it contains auditor-accepted vocabulary.
    const accepted = /best-effort|non-fatal|safe to ignore|intentional|cleanup|optional/i;

    // (1) the 4 comment-only stream-write guards (the ENOSPC hardening band).
    // Structure pin: every bare process.(stderr|stdout).write(out) inside log()
    // is individually wrapped, and each guard carries auditor vocabulary.
    const writeGuards =
      src.match(/process\.(?:stderr|stdout)\.write\(out\);?\s*\}\s*catch\s*\([^)]*\)\s*\{[\s\S]*?\}/g) || [];
    expect(writeGuards.length).toBe(4);
    for (const g of writeGuards) {
      const body = g.slice(g.indexOf("catch"));
      const comments = body.match(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g) || [];
      expect(
        comments.some((cm) => accepted.test(cm)),
        `stream-write guard lost its sentinel comment:\n${body.slice(0, 140)}`,
      ).toBe(true);
    }

    // (2) the arg-degrade guard: catch -> comment -> placeholder assignment
    const degrade =
      src.match(/catch\s*\(_\)\s*\{\s*\/\/[^\n]*\n\s*out = `\[\$\{level\}\] <unserializable log args>\\n`/) || [];
    expect(degrade.length).toBe(1);
    expect(accepted.test(degrade[0])).toBe(true);
  });
});
