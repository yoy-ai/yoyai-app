/**
 * [LaneB 2026-11-09] Pin test — dci-index shared-KB temporal index fix (Bible §5).
 *
 * Corrupt .temporal-index.json previously silenced → hub file dates silently
 * degraded to "undated" with zero trace. Now: warn once per process (fail-open
 * to {} unchanged), and a VALID index must still attribute real dates.
 *
 * Isolation: redirects process.env.HOME to a temp dir BEFORE requiring the
 * module, so SHARED_KB_PATH resolves into the fixture dir. Never touches the
 * real ~/YOY/internal-docs. Vitest workers are per-file isolated.
 */
import { describe, it, expect, afterAll } from "vitest";
import { createRequire } from "module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-dci-"));
const REAL_HOME = process.env.HOME;
process.env.HOME = TMP; // BEFORE module require — SHARED_KB_PATH = $HOME/YOY/internal-docs
process.env.YOY_DATA_ROOT = TMP; // HQ-build signal → hub section activates

const HUB = path.join(TMP, "YOY", "internal-docs");
fs.mkdirSync(path.join(HUB, "learning"), { recursive: true });
fs.writeFileSync(path.join(HUB, "learning", "lesson_a.md"), "# fixture lesson\n");
fs.writeFileSync(path.join(HUB, ".temporal-index.json"), "{CORRUPT JSON");

const require2 = createRequire(import.meta.url);

function captureStderr() {
  const lines = [];
  const orig = process.stderr.write;
  process.stderr.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  return {
    joined: () => lines.join(""),
    restore: () => {
      process.stderr.write = orig;
    },
  };
}

afterAll(() => {
  process.env.HOME = REAL_HOME;
  delete process.env.YOY_DATA_ROOT;
});

describe("LaneB dci-index temporal-index silent-catch pin (Bible §5)", () => {
  it("corrupt temporal index: warn-once fires, hub section still builds (fail-open to undated)", () => {
    delete require2.cache[require2.resolve("../../runtime/sdk/dci-index.js")];
    const dci = require2("../../runtime/sdk/dci-index.js");
    const cap = captureStderr();
    let map;
    try {
      map = dci.buildRichFileMap({ name: "Boss" });
      // second call — warn-once must NOT repeat
      dci.buildRichFileMap({ name: "Boss" });
    } finally {
      cap.restore();
    }
    if (!map.includes("Shared Knowledge Hub")) {
      throw new Error("hub section missing after corrupt index (fail-open broken?)");
    }
    const n = cap.joined().split("[DCI]").length - 1;
    if (n !== 1) {
      throw new Error("warn-once expected exactly 1 [DCI] warn, got " + n + ": " + cap.joined());
    }
    if (!cap.joined().includes("temporal-index")) {
      throw new Error("warn must name the temporal index: " + cap.joined());
    }
  });

  it("valid temporal index: real dates attributed, zero warnings", () => {
    fs.writeFileSync(
      path.join(HUB, ".temporal-index.json"),
      JSON.stringify({ "learning/lesson_a.md": { date: "2026-10-01", confidence: "high" } }),
    );
    delete require2.cache[require2.resolve("../../runtime/sdk/dci-index.js")];
    const dci = require2("../../runtime/sdk/dci-index.js");
    const cap = captureStderr();
    let map;
    try {
      map = dci.buildRichFileMap({ name: "Boss" });
    } finally {
      cap.restore();
    }
    if (!map.includes("Shared Knowledge Hub")) throw new Error("hub section missing");
    if (cap.joined().includes("[DCI]")) {
      throw new Error("valid index must not warn: " + cap.joined());
    }
    if (!map.includes("2026-10")) {
      throw new Error("valid index must attribute the fixture date");
    }
  });
});
