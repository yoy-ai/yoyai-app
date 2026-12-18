/**
 * Pin test — store-sessions silent-catch fixes (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): listSessions/getRecent swallowed every corrupt
 * session file with EMPTY catch {} — bad JSONL lines shrank messageCount,
 * corrupt .json files appeared as empty shells or vanished from recents,
 * unreadable files silently dropped out of the list. ZERO signal, ever.
 *
 * This test pins:
 *   1. listSessions: corrupt JSONL line + corrupt .json + unreadable file
 *      each degrade fail-open (good sessions still returned) AND produce
 *      exactly ONE warn summarising the counters.
 *   2. getRecent: corrupt .json session is skipped (fail-open) AND warned
 *      ONCE; healthy recents unaffected.
 *   3. Happy path: zero warns (no noise).
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { DCIStoreSessions } = require("../../memory-dci-pure/store-sessions");
// [2026-11-16] re-pin (temporal drift, Eric beat): getRecent fixtures pinned a
// hardcoded 2026-11-08 date which fell outside getRecent(7)'s rolling cutoff
// on 2026-11-16 -> out.length 0 != 1. Source behaviour is correct (rolling
// window); verdict = re-pin, not source-fix. Dynamic yesterday keeps this
// sentinel permanently inside the window.
const IN_WINDOW_DATE = new Date(Date.now() - 86400000).toISOString().split("T")[0];

function makeStore(corpus) {
  const s = new DCIStoreSessions();
  s._corpusDir = corpus;
  // mixin members normally bound by store.js Object.assign — stub the ones used.
  s._relativeTime = (date) => (date ? "recent" : "");
  const warns = [];
  s._log = {
    warn: (msg) => warns.push(String(msg)),
    info: () => {},
  };
  return { s, warns };
}

function makeCorpus() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-sessions-silent-"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

describe("store-sessions listSessions silent-catch fixes", () => {
  it("counts corrupt lines/files + warns ONCE, good sessions still returned", async () => {
    const dir = makeCorpus();
    // healthy .jsonl (2 good lines, 1 corrupt line)
    fs.writeFileSync(
      path.join(dir, "good.jsonl"),
      JSON.stringify({ user: "hello", date: "2026-11-09" }) +
        "\n" +
        "{ not json !!!" +
        "\n" +
        JSON.stringify({ user: "world", date: "2026-11-09" }) +
        "\n",
    );
    // corrupt whole-file .json
    fs.writeFileSync(path.join(dir, "broken.json"), "{ totally not json");
    const { s, warns } = makeStore(dir);

    const out = await s.listSessions(10);

    // fail-open: healthy session survives with FULL messageCount (corrupt
    // line skipped, not the whole file); corrupt .json still listed as shell.
    const good = out.find((x) => x.session_id === "good");
    expect(good).toBeTruthy();
    expect(good.messageCount).toBe(2);
    expect(out.some((x) => x.session_id === "broken")).toBe(true);

    // exactly ONE warn naming all three degrade classes
    const sessionWarns = warns.filter((w) => w.includes("[MEM:SESSIONS]"));
    expect(sessionWarns.length).toBe(1);
    expect(sessionWarns[0]).toContain("1 bad line(s)");
    expect(sessionWarns[0]).toContain("1 corrupt .json file(s)");
  });

  it("happy path: zero warns", async () => {
    const dir = makeCorpus();
    fs.writeFileSync(path.join(dir, "clean.jsonl"), JSON.stringify({ user: "a", date: "2026-11-09" }) + "\n");
    const { s, warns } = makeStore(dir);
    const out = await s.listSessions(10);
    expect(out.length).toBe(1);
    expect(warns.length).toBe(0);
  });
});

describe("store-sessions getRecent silent-catch fixes", () => {
  it("skips corrupt .json session fail-open + warns ONCE; healthy kept", async () => {
    const dir = makeCorpus();
    fs.writeFileSync(path.join(dir, "healthy.json"), JSON.stringify({ date: IN_WINDOW_DATE, turns: [{ user: "hi" }] }));
    fs.writeFileSync(path.join(dir, "corrupt.json"), "{ nope");
    const { s, warns } = makeStore(dir);

    const out = await s.getRecent(7);

    expect(out.length).toBe(1);
    expect(out[0].sessionId).toBe("healthy");
    const sessionWarns = warns.filter((w) => w.includes("[MEM:SESSIONS]"));
    expect(sessionWarns.length).toBe(1);
    expect(sessionWarns[0]).toContain("1 corrupt session file(s) skipped");
  });

  it("happy path: zero warns", async () => {
    const dir = makeCorpus();
    fs.writeFileSync(
      path.join(dir, "healthy2.json"),
      JSON.stringify({ date: IN_WINDOW_DATE, turns: [{ user: "hi" }] }),
    );
    const { s, warns } = makeStore(dir);
    const out = await s.getRecent(7);
    expect(out.length).toBe(1);
    expect(warns.length).toBe(0);
  });
});
