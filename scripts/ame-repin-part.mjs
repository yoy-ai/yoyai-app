#!/usr/bin/env node
/**
 * ame-repin-part.mjs — recompute PART_BYTES / PART_LINES for a lineage test
 * from the LIVE part file (sweep-reversed), with the same measured-not-guessed
 * contract as ame-repin.mjs.
 */
import fs from "fs";
import { stripSweep } from "../src/tests/helpers/sweep1698-reverse.js";

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const testPath = get("--test");
const partPath = get("--part");
const write = args.includes("--write");
if (!testPath || !partPath) { console.error("usage: ame-repin-part.mjs --test <t.js> --part <file.js> [--write]"); process.exit(2); }

const stripped = stripSweep(fs.readFileSync(partPath, "utf8"));
const bytes = Buffer.byteLength(stripped, "utf8");
const lines = (stripped.match(/\n/g) || []).length;

let src = fs.readFileSync(testPath, "utf8");
const RE_B = /(const PART_BYTES = )(\d+)(;)/;
const RE_L = /(const PART_LINES = )(\d+)(;)/;
const mb = src.match(RE_B), ml = src.match(RE_L);
console.log(`\n=== ${testPath.split("/").pop()} (part ${partPath.split("/").pop()}) ===`);
if (mb) console.log(`  PART_BYTES  ${mb[2]} -> ${bytes} (${bytes - Number(mb[2]) >= 0 ? "+" : ""}${bytes - Number(mb[2])})`);
if (ml) console.log(`  PART_LINES  ${ml[2]} -> ${lines} (${lines - Number(ml[2]) >= 0 ? "+" : ""}${lines - Number(ml[2])})`);
if (write) {
  if (mb) src = src.replace(RE_B, `$1${bytes}$3`);
  if (ml) src = src.replace(RE_L, `$1${lines}$3`);
  fs.writeFileSync(testPath, src);
  console.log("  WRITTEN");
} else console.log("  (dry run — pass --write)");
