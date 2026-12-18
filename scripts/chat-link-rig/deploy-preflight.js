/* AME u255 / R157 - deploy.js preflight() segment, lifted byte-verbatim (no edits).
   The zone below is identical to deploy.js before the split; deploy.js keeps the stub
   and the call sites. Every identifier resolves through the scope object (zero renames). */

'use strict';

// Names the lifted zone closes over in deploy.js module scope. Passed in, never redefined,
// so the segment stays byte-identical to the pre-split source.
module.exports = function makePreflight(scope) {
  const {
    ALLOW_DIRTY_LABEL, ALLOW_STALE_STAMP, DEFAULT_PAGES_PROJECT, REQUIRED_FILES,
    REQUIRED_LOCAL_MARKERS, ROOT, WEB, WRANGLER_PKG, computeBuildIdProvenance,
    dirtyTreeGuard, fs, has, line, mark, mask, os, path, report, resolveKey, run, sha,
    spawnSync, val, wranglerOauth,
  } = scope;

function preflight() {
  line('');
  line('\u2500\u2500 PREFLIGHT \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500');

  const major = Number(process.versions.node.split('.')[0]);
  mark('P0', 'node >= 18', major >= 18 ? 'PASS' : 'FAIL', 'v' + process.versions.node);

  const missing = REQUIRED_FILES.filter((f) => !fs.existsSync(path.join(WEB, f)));
  mark('P1', 'deploy artifact complete', missing.length ? 'FAIL' : 'PASS',
    missing.length ? 'missing: ' + missing.join(', ') : REQUIRED_FILES.length + '/' + REQUIRED_FILES.length + ' files in deploy/chat-web');

  const fps = [];
  for (const f of ['index.html', 'chat.js', 'sw.js', 'strings.js', '_worker.js']) {
    const p = path.join(WEB, f);
    if (!fs.existsSync(p)) continue;
    const b = fs.readFileSync(p);
    fps.push({ file: f, sha: sha(b), bytes: b.length });
  }
  mark('P2', 'local fingerprint', 'INFO', fps.map((f) => f.file + '=' + f.sha + '/' + f.bytes + 'B').join('  '));
  report.fingerprints = fps;

  for (const m of REQUIRED_LOCAL_MARKERS) {
    const p = path.join(WEB, m.file);
    const body = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    // W172: a marker may be a literal needle or a regex. Regexes exist because
    // syntax-anchored needles rot on refactor and turn into a permanent red.
    const hit = m.re ? m.re.test(body) : body.includes(m.needle);
    const label = m.re ? String(m.re) : m.needle;
    mark('P3', 'marker ' + m.file + ':' + label, hit ? 'PASS' : 'FAIL', m.why);
  }

  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const br = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
  const dirtyCount = (dirty.stdout || '').trim().split('\n').filter(Boolean).length;
  // W202 — P4 measures the ARTIFACT, not the repo. "ops/x.sh is dirty" must not
  // block a deploy (that turns the gate permanently red and everyone learns to
  // ignore it); "sw.js equals no commit" must.
  let dg = null;
  try {
    dg = dirtyTreeGuard.measure({ repoRoot: ROOT, artifactRoot: WEB, allowDirtyLabel: ALLOW_DIRTY_LABEL });
  } catch (e) {
    dg = null;
    report.dirtyGateError = String((e && e.message) || e);
  }
  report.dirtyGate = dg ? {
    gate: 'dirty-tree-guard',
    verdict: dg.verdict,
    exit: dg.exit,
    labelProven: dg.labelProven === true,
    forced: false,
    head: dg.head,
    artifactRoot: dg.artifactRoot,
    trackedDirty: dg.counts && dg.counts.trackedDirty,
    presentButUntracked: dg.counts && dg.counts.presentButUntracked,
    missingFromDisk: dg.counts && dg.counts.missingFromDisk,
    skippedTracked: dg.counts && dg.counts.skippedTracked,
    reasons: dg.reasons || [],
  } : { gate: 'dirty-tree-guard', verdict: 'UNMEASURABLE', exit: 2, labelProven: false, forced: false, reasons: [String(report.dirtyGateError)] };
  const dgDirty = report.dirtyGate.verdict !== 'CLEAN';
  const DIRTY_DETAIL = report.dirtyGate.verdict +
    ' tracked=' + String(report.dirtyGate.trackedDirty) +
    ' untracked=' + String(report.dirtyGate.presentButUntracked) +
    ' missing=' + String(report.dirtyGate.missingFromDisk) +
    ' skipped=' + String(report.dirtyGate.skippedTracked) +
    ' repoDirty=' + String(dirtyCount) +
    ' labelProven=' + (report.dirtyGate.labelProven ? 'yes' : 'NO');
  report.dirtyGate.detail = DIRTY_DETAIL;
  mark('P4', 'git state', !dgDirty ? 'PASS' : (ALLOW_DIRTY_LABEL ? 'WARN' : 'FAIL'),
    'HEAD ' + (head.stdout || '').trim() + ' on ' + (br.stdout || '').trim() + (dirtyCount ? ', ' + dirtyCount + ' uncommitted file(s)' : ', clean') + '  \u2502 ' + DIRTY_DETAIL);

  const token = resolveKey(['CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN'], 'api_token', ['CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN']);
  const acct = resolveKey(['CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID'], 'account_id', ['CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID']);
  const proj = resolveKey(['CF_PAGES_PROJECT', 'CLOUDFLARE_PAGES_PROJECT'], 'pages_project', ['CF_PAGES_PROJECT', 'CLOUDFLARE_PAGES_PROJECT']);
  const projectOverride = val('project', null);

  report.credentials = {
    api_token: { source: token.source, masked: mask(token.value) },
    account_id: { source: acct.source, masked: mask(acct.value) },
    pages_project: { source: projectOverride ? 'cli:--project' : proj.source, masked: projectOverride || mask(proj.value) },
  };

  // W8: wrangler OAuth counts as a valid credential path — wrangler resolves the
  // account from the OAuth token itself, so no account id env var is needed.
  const oauth = wranglerOauth();
  const oauthUsable = !!(oauth && oauth.pagesWrite && !oauth.expired); // W11: expired token is NOT usable
  // W139-H: "a non-TTY shell cannot refresh it" was FALSE and it was the single
  // sentence that kept six heartbeats blocked. wrangler refreshes on demand.
  const oauthExpiredNote =
    oauth && oauth.expired
      ? ' (access token expired at ' + oauth.expiresAt + ' AND the live probe failed \u2014 run: wrangler login)'
      : oauth && oauth.refreshedByProbe
        ? ' (on-disk expiry was stale; wrangler refreshed it on demand \u2014 verified by live probe)'
        : oauth && oauth.probeAccountId
          ? ' (account confirmed by live probe: ' + oauth.probeAccountId.slice(0, 6) + '\u2026)'
          : '';
  const oauthNote = oauth
    ? 'wrangler-oauth' + (oauth.pagesWrite ? ' (pages:write)' : ' (MISSING pages:write — run: wrangler login)') +
      ' ' + oauth.path.replace(os.homedir(), '~')
    : null;

  // Project name: CLI > env/keychain/file > wrangler OAuth default (verified live).
  const projResolved = projectOverride
    ? { value: projectOverride, source: 'cli:--project' }
    : proj.value
      ? { value: proj.value, source: proj.source }
      : oauthUsable
        ? { value: DEFAULT_PAGES_PROJECT, source: 'wrangler-oauth default (verified: wrangler pages project list)' }
        : { value: null, source: proj.source };

  report.credentials = {
    api_token: { source: token.source, masked: mask(token.value) },
    account_id: { source: acct.value ? acct.source : oauthUsable ? 'wrangler-oauth' : acct.source, masked: mask(acct.value) },
    pages_project: { source: projResolved.source, masked: mask(projResolved.value) },
    wrangler_oauth: oauth ? { path: oauth.path, pagesWrite: oauth.pagesWrite, expired: oauth.expired, expiresAt: oauth.expiresAt } : null,
  };

  mark('P5', 'credential: API token', token.value || oauthUsable ? 'PASS' : 'FAIL',
    token.value ? token.source + ' ' + mask(token.value) : (oauthNote + oauthExpiredNote) || token.source + ' ' + mask(token.value));
  mark('P6', 'credential: account id', acct.value || oauthUsable ? 'PASS' : 'FAIL',
    acct.value ? acct.source + ' ' + mask(acct.value) : oauthUsable ? 'wrangler-oauth (resolved by wrangler)' : acct.source + ' ' + mask(acct.value));
  mark('P7', 'credential: pages project', projResolved.value ? 'PASS' : 'FAIL',
    projResolved.source + ' ' + (projResolved.value || '(unknown — pass --project=<name>)'));

  const wr = spawnSync('npx', ['--no-install', 'wrangler', '--version'], { cwd: ROOT, encoding: 'utf8' });
  const wrLocal = fs.existsSync(path.join(ROOT, 'node_modules', '.bin', 'wrangler'));
  mark('P8', 'wrangler availability', (wr.status === 0 || wrLocal) ? 'PASS' : 'WARN',
    wr.status === 0 ? (wr.stdout || '').trim() : wrLocal ? 'local node_modules/.bin/wrangler' : 'not installed \u2014 will fetch ' + WRANGLER_PKG + ' on deploy');

  // P9 — asset stamp. The custom domain forces max-age=14400 on JS assets, so
  // a deploy with an unchanged ?v= is invisible to phones for up to 4h. Stamp
  // BEFORE shipping, not after (this is the step a human always forgets).
  // W234/P9-3 D9c — "must stamp" is now an INVARIANT, not a warning.
  // Measured 2026-10-27 (W234): a `--no-stamp` run reported P9 as WARN, and
  // `blocked` is computed from FAIL||ERROR only — so the loudest-sounding step
  // in the pipeline was silently OPTIONAL. A stale ?v= is exactly what keeps
  // Boss's phone on a Sept build for up to 4h, which is the whole mission.
  // A WARN an operator cannot see is the same as no check at all. Skipping the
  // stamp now REQUIRES saying so out loud with --allow-stale-stamp.
  if (has('--no-stamp')) {
    if (ALLOW_STALE_STAMP) {
      mark('P9', 'asset stamp', 'WARN',
        'SKIPPED ON PURPOSE (--no-stamp --allow-stale-stamp) — phones may serve stale JS for up to 4h; ' +
        'this upload cannot be reported as a clean release');
    } else {
      mark('P9', 'asset stamp', 'FAIL',
        '--no-stamp skips the ?v= refresh, so phones may keep running the previous JS for up to 4h ' +
        '(custom domain forces max-age=14400). Refusing to upload. Drop --no-stamp to stamp normally, ' +
        'or say it out loud with --no-stamp --allow-stale-stamp.');
    }
  } else {
    const st = run('node', [path.join(__dirname, 'stamp-assets.js')], { capture: true });
    const stOut = ((st.stdout || '') + (st.stderr || '')).trim().split('\n');
    // W187 P5: stamp-assets.js has a THREE-valued exit contract
    //   0 = fresh/stamped · 1 = genuine drift · 2 = cannot run.
    // Reading only `=== 0` folded a crash into FAIL — i.e. it asserted the
    // artifact had drifted when the stamper never got to look at it.
    const stExit = typeof st.status === 'number' ? st.status : null;
    const stState = stExit === 0 ? 'PASS' : stExit === 1 ? 'FAIL' : 'ERROR';
    // W230: the stamper now has two MORE non-zero values, and neither is a crash:
    //   3 = REFUSED by recovery preflight (nothing written: the 4-file recovery
    //       pack could not be built from this tree) and
    //   4 = stamped while UNCERTIFIED (only reachable with --allow-uncertified).
    // Folding those into "could not run" would throw away the one line that tells
    // the operator which command to type next. Both stay ERROR, so P6 still
    // blocks the upload — deploying a tree whose own recovery pack cannot be
    // built is the W226 shape this whole mission exists to stop.
    const stRefused = stExit === 3 || stExit === 4;
    mark('P9', 'asset stamp', stState,
      stRefused
        ? (stExit === 3
          ? 'REFUSED by recovery preflight (exit 3, nothing written) — the recovery pack cannot be built from this tree; ' +
            (stOut.find((l) => /remedy/.test(l)) || '').trim().replace(/^\s*/, '') +
            ' | detail: node scripts/chat-link-rig/recovery-preflight.js'
          : 'stamped while UNCERTIFIED (exit 4) — the recovery pack stays unbuildable until the baseline is re-emitted: node scripts/chat-link-rig/prod-lineage-guard.js emit')
        : stState === 'PASS'
        ? (stOut.slice(-1)[0] || 'stamp-assets exited 0')
        : stState === 'FAIL'
          ? (stOut.slice(-1)[0] || 'stamp-assets exited 1 (drift)')
          : 'stamper could not run (exit ' + (stExit === null ? 'spawn-error' : stExit) + ') — this says NOTHING about whether the artifact drifted');
    if (st.status === 0) report.buildId = (stOut.join(' ').match(/buildId ([0-9a-f]{10})/) || [])[1] || null;
  }

  // ── W213 (PLAN unit P3): buildid.txt PROVENANCE GATE (fail-closed) ──────
  // W211 measured the root of every clean-checkout red: .gitignore:80 `deploy/`
  // hid deploy/chat-web/buildid.txt from git entirely, so ANY clone / worktree /
  // CI checkout lacked it. A deploy from such a tree uploads a manifest with no
  // buildid.txt at all — Pages then keeps the PREVIOUS value, the stamp gate
  // reads an id that provenance cannot reproduce, and no phone ever sees a new
  // ?v=. W211 committed the file; W212 made its fixtures portable. Neither made
  // the defect IMPOSSIBLE to reintroduce: until now nothing in the pipeline ever
  // asked "is buildid.txt tracked?" before uploading.
  //
  // This gate asks, and it is fail-closed under the same three-valued contract
  // as P9 and P4:  PASS = provenance proven · FAIL = the artifact provably
  // cannot carry a reproducible stamp · ERROR = the check could not run (which
  // also blocks — see the `blocked` computation at the end of preflight()).
  // There is deliberately NO --allow-untracked-buildid escape hatch: every
  // legitimate deploy path has the file tracked, so an override here would only
  // ever be used to re-create the exact bug this gate exists to catch.
  const buildIdRel = path.join('deploy', 'chat-web', 'buildid.txt');
  const buildIdAbs = path.join(WEB, 'buildid.txt');
  const biExists = fs.existsSync(buildIdAbs);
  const biValue = biExists ? fs.readFileSync(buildIdAbs, 'utf8').trim() : '';
  // git must be ASKED, not assumed: a tarball has no index, and "no index" is
  // not the same fact as "the file is untracked". Different verdicts, different
  // fixes — so they must not collapse into one red.
  const biGit = spawnSync('git', ['ls-files', '--error-unmatch', '--', buildIdRel], { cwd: ROOT, encoding: 'utf8' });
  const biIgnore = spawnSync('git', ['check-ignore', '-q', '--', buildIdRel], { cwd: ROOT, encoding: 'utf8' });
  const biGitRan = typeof biGit.status === 'number' && !biGit.error;
  const biTracked = biGit.status === 0;
  const biIgnoredNow = biIgnore.status === 0;
  report.buildIdFile = {
    path: buildIdRel,
    exists: biExists,
    tracked: biTracked,
    gitIgnored: biIgnoredNow,
    bytes: biExists ? fs.statSync(buildIdAbs).size : 0,
    value: biValue || null,
    gitExit: typeof biGit.status === 'number' ? biGit.status : null,
  };
  const biVerdict = computeBuildIdProvenance({
    path: buildIdRel,
    exists: biExists,
    value: biValue,
    bytes: report.buildIdFile.bytes,
    gitRan: biGitRan,
    tracked: biTracked,
    gitIgnored: biIgnoredNow,
    gitErrorCode: (biGit.error && biGit.error.code) || null,
  });
  const biState = biVerdict.state;
  const biDetail = biVerdict.detail;
  mark('P10', 'buildid provenance', biState, biDetail);

  // W176 / F24 — deploy() must receive the RESOLVED project, not the raw one.
  // `proj` above is the bare env/keychain/file lookup and its value is null on a
  // machine whose only credential is wrangler's OAuth token — which is exactly
  // the machine W175 certified as "ready to ship". Returning raw `proj` there
  // made deploy() invoke wrangler with `--project-name=null`:
  //   Could not route to /client/v4/accounts/null/pages/projects/null [code: 7003]
  // This stayed invisible for 170+ waves because every prior run ended at
  // --dry-run, which returns from deploy() *before* wrangler is ever spawned.
  return {
    // W187 P6: ERROR (a check that could not run) must also block — otherwise
    // giving P9 an honest ERROR status would have turned a crash into fail-OPEN.
    blocked: report.preflight.some((c) => c.status === 'FAIL' || c.status === 'ERROR'),
    token: token,
    acct: acct,
    proj: proj,
    projResolved: projResolved,
    oauthUsable: oauthUsable,
  };
}

  return preflight;
};
