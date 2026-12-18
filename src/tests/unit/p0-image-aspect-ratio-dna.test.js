/**
 * [P0-IMAGE-RATIO 2026-11-03] Boss directive:
 * "我哋 YOY agent 成日整 photo 都唔小心 squeeze／adjust 咗佢，令 user 見到啲
 *  photo 好核突… 呢個唔係第一次、repeatly 發生，應該係一個 DNA lesson。"
 *
 * The failure is SILENT — no exception, no bad exit code, just a distorted
 * picture the user has to report back. An error signature can never catch it,
 * so the only durable defence is:
 *   (1) a permanently-visible PINNED law in the injected index, and
 *   (2) a recall pointer the moment any image pipeline is in hand.
 *
 * These tests exist so the pin cannot quietly fall out of the pack later
 * (window squeeze, manifest rebuild, category re-sort) — exactly the silent
 * demotion that once hid every fleet-audit lesson.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildDnaSection, resolveDnaDir } from "../../runtime/loop-engine/dna-loader.js";
import { dnaRecallHint, recallOnFailure } from "../../runtime/loop-engine/shell-preflight/dna-recall.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SLUG = "2026-11-03-prod-image-aspect-ratio-never-distort";
const LESSON = path.join(ROOT, "resources", "yoy-dna", "lessons", SLUG + ".md");
const MANIFEST = path.join(ROOT, "resources", "yoy-dna", "manifest.json");

describe("[P0-IMAGE-RATIO] aspect-ratio DNA lesson is DELIVERED, not just stored", () => {
  it("lesson file exists and carries the real fix (min() scale + ratio assert)", () => {
    const body = fs.readFileSync(LESSON, "utf8");
    expect(body.length).toBeGreaterThan(1500);
    expect(body).toMatch(/scale\s*=\s*min\(/);
    expect(body).toMatch(/assert/);
    expect(body).toMatch(/scale\s*=\s*min\(target_w\s*\/\s*w,\s*target_h\s*\/\s*h\)/);
    expect(body).toMatch(/object-fit:\s*contain/);
    expect(body).toMatch(/resize\(\(cell_w, cell_h\)\)/);
  });

  it("manifest registers it as tier A in the image-editing category", () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const e = (m.entries || []).find((x) => (x.out || "").startsWith(SLUG));
    expect(e).toBeTruthy();
    expect(e.tier).toBe("A");
    expect(e.cats).toEqual(["image-editing"]);
  });

  it("PINNED: the injected DNA index prints it unconditionally", () => {
    const section = buildDnaSection();
    const pinned = section.split("### 📌 Must-Read (pinned)")[1] || "";
    expect(pinned).toContain(SLUG);
  });

  it("RECALL: a failed Pillow / ffmpeg / ImageMagick command surfaces the pointer", () => {
    const dnaDir = resolveDnaDir();
    const cases = [
      ["python3 resize.py", "AttributeError: module PIL has no attribute 'ANTIALIAS'"],
      ["ffmpeg -i a.png -vf scale=100:100 out.png", "ffmpeg: Invalid argument in filter scale"],
      ["magick a.png -resize 200x b.png", "magick: unable to open image"],
    ];
    for (const [cmd, out] of cases) {
      const hint = dnaRecallHint(cmd, out, { dnaDir });
      expect(hint, "must point at the image-ratio lesson for: " + cmd).toContain(SLUG);
    }
  });

  it("PRECISION: an unrelated failure never gets the image-ratio pointer", () => {
    const hint = dnaRecallHint("git merge feature", "CONFLICT (content): merge conflict in a.js", {
      dnaDir: resolveDnaDir(),
    });
    expect(hint || "").not.toContain(SLUG);
  });
  it("RECALL via the universal tool-failure funnel (recallOnFailure): image TOOLS too", () => {
    const cases = [
      { tool: "generate_image", text: "Image generation failed: invalid size", trigger: "tool_failure" },
      { tool: "edit_image", text: "cannot resize image", trigger: "tool_failure" },
      { tool: "take_screenshot", text: "Failed to write /tmp/shot.png", trigger: "tool_failure" },
    ];
    for (const c of cases) {
      const hint = recallOnFailure(c);
      expect(hint, "tool funnel must surface it for: " + c.tool).toContain(SLUG);
    }
  });

  it("PRECISION: tool failures with no image surface stay silent", () => {
    expect(recallOnFailure({ tool: "web_click", text: "selector timeout after 5000ms" })).toBeNull();
    expect(recallOnFailure({ tool: "git_commit", text: "nothing to commit" })).toBeNull();
  });
});
