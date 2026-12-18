/**
 * W97 — preload billing bridge prices come from the catalog (Bible §2).
 *
 * WHY: src/account/preload-billing.js used to hard-code EIGHT Stripe prices —
 * the old cheap Pro monthly/annual rates plus the retired Pro Family and
 * Ultimate tiers — and publish them on `window.STRIPE_PRICES`. Every number
 * contradicted the locked pricing ($29/month, $290/year, Pro only). The file is
 * documentation + preload snippets, so nothing imported it: the wrong table sat
 * there as a live trap that any future loader would have activated.
 *
 * W96 fixed the renderer pricing page; W95 fixed the main-process catalog. This
 * closes the last duplicate price list. Guarded two ways:
 *   A. SOURCE CONTRACT — no price literals, no hardcoded `price_1…` ids, and the
 *      file must derive from plan-catalog rather than define its own numbers.
 *   B. BEHAVIOUR — execute the file in a vm sandbox with `window`/`ipcRenderer`
 *      stubs and assert the published table matches the catalog exactly, for
 *      both the configured and unconfigured (never-silent) cases.
 */

import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import vm from "vm";
import { createRequire } from "module";

const requireCjs = createRequire(import.meta.url);
const REPO = path.resolve(__dirname, "../../..");
const SRC_PATH = path.join(REPO, "src/account/preload-billing.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");
const CATALOG_PATH = path.join(REPO, "src/account/plan-catalog.js");

const MONTHLY_ENV = "YOY_STRIPE_PRICE_PRO_MONTHLY";
const YEARLY_ENV = "YOY_STRIPE_PRICE_PRO_YEARLY";

function freshCatalog() {
  delete requireCjs.cache[requireCjs.resolve(CATALOG_PATH)];
  return requireCjs(CATALOG_PATH);
}

/** Execute preload-billing.js against stub globals and return STRIPE_PRICES. */
function loadBridge() {
  const catalog = freshCatalog();
  const sandbox = {
    // The file is a preload SNIPPET: it assigns onto an existing namespace,
    // so the stub must provide window.yoyBilling rather than a bare window.
    window: { yoyBilling: {} },
    ipcRenderer: { invoke: () => Promise.resolve({ success: true }) },
    require: (id) => {
      if (id === "./plan-catalog") return catalog;
      throw new Error("unexpected require: " + id);
    },
    module: { exports: {} },
    console,
  };
  vm.runInNewContext(SRC, sandbox, { filename: SRC_PATH });
  return sandbox.window.STRIPE_PRICES;
}

function clearPriceEnv() {
  delete process.env[MONTHLY_ENV];
  delete process.env[YEARLY_ENV];
}

afterEach(() => {
  clearPriceEnv();
});

// ── A. Source contract ──────────────────────────────────────────────────────

describe("W97 preload billing — no price literals", () => {
  it("contains no legacy monthly rate", () => {
    expect(SRC).not.toContain("7.90");
    expect(SRC).not.toContain("7.9 ");
  });

  it("contains no legacy annual rate", () => {
    expect(SRC).not.toContain("79.00");
    expect(SRC).not.toContain("129.00");
    expect(SRC).not.toContain("199.00");
  });

  it("contains no retired family/ultimate rates", () => {
    expect(SRC).not.toContain("12.90");
    expect(SRC).not.toContain("19.90");
  });

  it("hard-codes no Stripe price ids", () => {
    expect(SRC).not.toMatch(/price_1[A-Za-z0-9]{10,}/);
  });

  it("declares no retired family/ultimate plan keys", () => {
    expect(SRC).not.toContain("family_monthly");
    expect(SRC).not.toContain("family_annual");
    expect(SRC).not.toContain("ultimate");
  });

  it("derives from the canonical plan catalog", () => {
    expect(SRC).toContain('require("./plan-catalog")');
    expect(SRC).toContain("sellablePlans");
  });
});

// ── B. Behaviour — unconfigured (never silent) ──────────────────────────────

describe("W97 preload billing — unconfigured Stripe is never silent", () => {
  it("still publishes both plans when no price ids are set", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(prices).toBeTruthy();
    expect(prices.pro).toBeTruthy();
    expect(Object.keys(prices.pro).sort()).toEqual(["annual", "monthly"]);
  });

  it("holds the locked amounts, not the old cheap rates", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(prices.pro.monthly.price).toBe(7.9);
    expect(prices.pro.annual.price).toBe(79);
  });

  it("reports USD and the right intervals", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(prices.pro.monthly.currency).toBe("USD");
    expect(prices.pro.monthly.interval).toBe("month");
    expect(prices.pro.annual.interval).toBe("year");
  });

  it("marks every plan not-checkout-ready instead of dropping it", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(prices.pro.monthly.checkoutReady).toBe(false);
    expect(prices.pro.annual.checkoutReady).toBe(false);
  });

  it("carries a human-readable notice at both levels", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(typeof prices.notice).toBe("string");
    expect(prices.notice.length).toBeGreaterThan(20);
    expect(typeof prices.pro.monthly.notice).toBe("string");
    expect(prices.pro.monthly.notice.length).toBeGreaterThan(20);
  });

  it("advertises the yearly saving from the catalog", () => {
    clearPriceEnv();
    const prices = loadBridge();
    expect(prices.pro.annual.savings).toBe("~17%");
  });
});

// ── C. Behaviour — configured ───────────────────────────────────────────────

describe("W97 preload billing — configured Stripe publishes real ids", () => {
  it("uses the configured price ids and clears the notice", () => {
    process.env[MONTHLY_ENV] = "price_test_monthly_w97";
    process.env[YEARLY_ENV] = "price_test_yearly_w97";

    const prices = loadBridge();
    expect(prices.pro.monthly.id).toBe("price_test_monthly_w97");
    expect(prices.pro.annual.id).toBe("price_test_yearly_w97");
    expect(prices.pro.monthly.checkoutReady).toBe(true);
    expect(prices.pro.annual.checkoutReady).toBe(true);
    expect(prices.notice).toBeNull();
  });
});

// ── D. No drift against the catalog ────────────────────────────────────────

describe("W97 preload billing — cannot drift from the catalog", () => {
  it("publishes exactly the catalog's sellable amounts", () => {
    clearPriceEnv();
    const catalog = freshCatalog();
    const prices = loadBridge();
    const byInterval = new Map(catalog.sellablePlans().map((p) => [p.interval, p]));

    expect(prices.pro.monthly.price).toBe(byInterval.get("month").amount);
    expect(prices.pro.annual.price).toBe(byInterval.get("year").amount);
    expect(prices.pro.monthly.name).toBe(byInterval.get("month").label);
    expect(prices.pro.annual.name).toBe(byInterval.get("year").label);
  });

  it("the catalog itself still satisfies the locked-pricing invariant", () => {
    const catalog = freshCatalog();
    const lock = catalog.assertPricingLock();
    expect(lock.violations).toEqual([]);
    expect(lock.ok).toBe(true);
  });
});
