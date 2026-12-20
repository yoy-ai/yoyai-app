#!/usr/bin/env python3
"""What can the per-session cap fix actually achieve? (ceiling analysis, not recall)

The cap change (1 -> 3) can only help when a question's gold turns share a session. This
computes the STRUCTURAL CEILING: with a cap of C, the maximum number of gold turns the
semantic lane can return is sum over sessions of min(turns_in_session, C). That is an
upper bound — it assumes every gold turn ranks inside the fetch window — so any measured
recall must be <= this. Labelled as a ceiling deliberately; it is NOT a recall claim.
"""
import json
import os
import re
from collections import Counter, defaultdict

BENCH = os.path.expanduser("~/YOY/Benchmark/data")
raw = json.load(open(os.path.join(BENCH, "locomo10.json")))
samples = json.load(open(os.path.join(BENCH, "t2-samples-v1.json")))
convs = raw if isinstance(raw, list) else list(raw.values())


def session_of(conv):
    m = {}
    cv = conv.get("conversation") or {}
    for k in cv:
        if re.match(r"^session_\d+$", k) and isinstance(cv[k], list):
            for t in cv[k]:
                if isinstance(t, dict) and t.get("dia_id"):
                    m[t["dia_id"]] = k
    return m


def ceiling(counts, cap):
    return sum(min(c, cap) for c in counts)


for cat in ("1", "2", "3", "4"):
    rows = []
    for q in samples["questions"]:
        if str(q.get("category")) != cat:
            continue
        conv = convs[q.get("conv", q.get("convIndex"))]
        gold = (conv.get("qa") or [])[q.get("qIndex", q.get("qi"))].get("evidence") or []
        if not gold:
            continue
        m = session_of(conv)
        per = Counter(m[g] for g in gold if m.get(g))
        if not per:
            continue
        total = len(gold)
        rows.append((total, ceiling(per.values(), 1), ceiling(per.values(), 3)))

    if not rows:
        continue
    n = len(rows)
    tot = sum(r[0] for r in rows)
    c1 = sum(r[1] for r in rows)
    c3 = sum(r[2] for r in rows)
    # how many questions could possibly reach ALL evidence
    all1 = sum(1 for t, a, _ in rows if a >= t)
    all3 = sum(1 for t, _, b in rows if b >= t)
    print(f"cat-{cat}: n={n} questions, {tot} gold turns")
    print(f"  ceiling cap=1: {c1}/{tot} turns ({100*c1/tot:.1f}%)   full-evidence possible: {all1}/{n}")
    print(f"  ceiling cap=3: {c3}/{tot} turns ({100*c3/tot:.1f}%)   full-evidence possible: {all3}/{n}")
    print(f"  delta        : +{c3-c1} turns ({100*(c3-c1)/tot:+.1f}pp), full-evidence questions +{all3-all1}")
