// r137 — P1c completion guard (BOSS DIRECTIVE 2026-10-20, AME Cycle 137):
// the undecided path. C75 shipped detect+auto-choose; the boss spec's last
// clause — 唔識揀就 snapshot 報告 (can't decide -> snapshot + report) — was
// missing: detector action:"none" returned silently. C137 adds
// _reportUndecidedBanner: CDP Page.captureScreenshot -> os.tmpdir()/
// yoy-cookie-banner/ PNG + loud warn, non-fatal, zero overhead when decided.
// This locks structure + behavior so a refactor cannot re-silence it.
import { describe, it, expect } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const TOOLS = path.join(__dirname, "..", "..", "tools");
const BANNER = path.join(TOOLS, "cdp-cookie-banner.js");
const STATE = path.join(TOOLS, "cdp-state.js");

const bannerSrc = fs.readFileSync(BANNER, "utf8");
const mod = require(BANNER);

describe("r137 Cookie Banner undecided-path report (P1c completion, AME C137)", () => {
  it("T1: structural — undecided branch snapshots + warns + never silent", () => {
    expect(bannerSrc).toContain('res.action === "none"');
    expect(bannerSrc).toContain("_reportUndecidedBanner");
    expect(bannerSrc).toContain('captureScreenshot({ format: "png" })');
    expect(bannerSrc).toContain("yoy-cookie-banner");
    expect(bannerSrc).toMatch(/UNDECIDED banner/);
    // evidence path rides the sweep result
    expect(bannerSrc).toContain("undecided: rep");
  });

  it("T2: behavioral — action:none -> PNG written to tmpdir + reported:true + path returned", async () => {
    const st = require(STATE);
    st.reset();
    const png = Buffer.from("89504e470d0a1a0a" + "c137babe" + "c137babe", "hex"); // png magic + payload
    let shots = 0;
    st.set("_cdpRuntime", {
      evaluate: async () => ({
        result: {
          value: JSON.stringify({
            banner: true,
            selector: "#cookie-banner",
            action: "none",
            note: "no actionable button matched",
          }),
        },
      }),
    });
    st.set("_cdpPage", {
      captureScreenshot: async () => {
        shots++;
        return { data: png.toString("base64") };
      },
    });
    const r = await mod.ensureCookieBannerDismissal();
    expect(r.ok).toBe(true);
    expect(r.action).toBe("none");
    expect(shots).toBe(1);
    expect(r.undecided.reported).toBe(true);
    expect(r.undecided.screenshot).toContain(path.join(os.tmpdir(), "yoy-cookie-banner"));
    expect(fs.existsSync(r.undecided.screenshot)).toBe(true);
    expect(fs.statSync(r.undecided.screenshot).size).toBe(png.length);
    fs.rmSync(r.undecided.screenshot, { force: true });
    st.reset();
  });

  it("T3: behavioral — screenshot failure is non-fatal: ok:true, reported:false, never throws", async () => {
    const st = require(STATE);
    st.reset();
    st.set("_cdpRuntime", {
      evaluate: async () => ({
        result: { value: JSON.stringify({ banner: true, action: "none" }) },
      }),
    });
    st.set("_cdpPage", {
      captureScreenshot: async () => {
        throw new Error("Page crashed");
      },
    });
    const r = await mod.ensureCookieBannerDismissal();
    expect(r.ok).toBe(true);
    expect(r.undecided.reported).toBe(false);
    // no page client at all -> still structured, never throws
    st.set("_cdpPage", null);
    const r2 = await mod.ensureCookieBannerDismissal();
    expect(r2.ok).toBe(true);
    expect(r2.undecided.reported).toBe(false);
    st.reset();
  });

  it("T4: zero overhead — decided banners (reject/essential/accept) never screenshot", async () => {
    const st = require(STATE);
    st.reset();
    let shots = 0;
    st.set("_cdpRuntime", {
      evaluate: async () => ({
        result: {
          value: JSON.stringify({
            banner: true,
            action: "reject",
            via: "hard:#onetrust-reject-all-handler",
          }),
        },
      }),
    });
    st.set("_cdpPage", {
      captureScreenshot: async () => {
        shots++;
        return { data: "" };
      },
    });
    const r = await mod.ensureCookieBannerDismissal();
    expect(r.action).toBe("reject");
    expect(r.undecided).toBeUndefined();
    expect(shots).toBe(0);
    st.reset();
  });

  it("T5: no collision — C75 surfaces intact (exports trio, no Target.*, no new state seam, W50 ratchet)", () => {
    expect(Object.keys(mod).sort()).toEqual([
      "BANNER_DETECTOR_SRC",
      "ensureCookieBannerDismissal",
      "wireCookieBannerSentinel",
    ]);
    expect(bannerSrc.includes("Target.")).toBe(false);
    expect(fs.readFileSync(STATE, "utf8").includes("_cookie")).toBe(false);
    // W50 ratchet scoped to C137's addition: every catch inside
    // _reportUndecidedBanner logs. (The in-page detector IIFE's empty catches
    // are r77 G10's domain — no logger exists in browser page context;
    // benign-by-design there, whole-file ratchet stays green in r77.)
    const fnStart = bannerSrc.indexOf("async function _reportUndecidedBanner");
    const fnEnd = bannerSrc.indexOf("// ── Standalone sweep", fnStart);
    const body = bannerSrc.slice(fnStart, fnEnd);
    expect(fnStart, "helper present").toBeGreaterThan(-1);
    const catches = [...body.matchAll(/catch\s*(\(_\)|\(e\))?\s*\{/g)].length;
    const warns = (body.match(/logger\?\.warn\?\.|\/\* ignore \*\//g) || []).length;
    expect(catches).toBe(2); // mkdirSync catch + outer catch — both log
    expect(warns).toBeGreaterThanOrEqual(catches);
  });
});
