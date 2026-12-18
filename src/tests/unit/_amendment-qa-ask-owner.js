/**
 * _amendment-qa-ask-owner.js — r28 G5 declared amendments (2026-11-19)
 *
 * 3023bdd31 (chore(lint) cleanup #4) folded the Memory-QA V2/V3 `ask` twins
 * (700 ms settle, empty-attachment contract) into single owner `_qaAsk` at
 * the V2 site in qa-behavioral-packs.js, but landed without re-anchoring the
 * r28 G5 byte-verbatim head pin — same shape as the #4127 _wiringFail re-pin
 * (#4129). W61 route: keep the pin hard, declare the drift. Any FUTURE
 * undeclared edit still fails G5.
 */
const AMENDMENTS = [
  {
    id: "QAASK-V1-HONESTY",
    from: '  const ask = async (msg) => {\n    const r = await window.YOY.sendMessage({\n      sessionId: currentSessionId,\n      message: msg,\n      attachments: [],\n    });\n    await new Promise((res) => setTimeout(res, 800));\n    return r?.response || "";\n  };',
    to: '  // [deep-audit w57] success:false must be an ERROR, not "": an empty string made the checker score the MODEL as\n  // wrong for a failure that was the app\'s. One inline bridge call keeps the W1110/W66/W67 site counts valid.\n  const ask = async (msg) => {\n    const r = await window.YOY.sendMessage({ sessionId: currentSessionId, message: msg, attachments: [] });\n    if (window.assertIpcOk) window.assertIpcOk(r, "Memory QA prompt");\n    else if (r && (r.success === false || r.ok === false))\n      throw new Error("Memory QA prompt failed: " + (r.error || r.message || "unknown error"));\n    await new Promise((res) => setTimeout(res, 800));\n    return r?.response || "";\n  };',
    why: "deep-audit w57: V1 ask() rejects on success:false instead of scoring an empty answer as a model failure",
  },
  {
    id: "QAASK-V2-OWNER",
    from: '  const ask = async (msg) => {\n    const r = await window.YOY.sendMessage({\n      sessionId: currentSessionId,\n      message: msg,\n      attachments: [],\n    });\n    await new Promise((res) => setTimeout(res, 700));\n    return r?.response || "";\n  };\n  showToast("Running Memory QA V2...", "success");',
    to: '// ── One owner for "send a QA prompt and wait for the reply" ───────────────────\n// The Memory-QA V2 and V3 runners had byte-identical copies of this helper. Same 700 ms settle window, same\n// empty-attachment contract; a fix here must not have to be made twice.\nconst _QA_SETTLE_MS = 700;\nfunction _qaAsk(msg) {\n  // [deep-audit w57] same failure rule as V1, in the promise-chain shape this helper has always used (no new\n  // unprotected await — the W67 ratchet stays at 7). success:false rejects instead of becoming an empty answer.\n  return window.YOY\n    .sendMessage({\n      sessionId: currentSessionId,\n      message: msg,\n      attachments: [],\n    })\n    .then((r) => {\n      if (window.assertIpcOk) window.assertIpcOk(r, \"Memory QA prompt\");\n      else if (r && (r.success === false || r.ok === false))\n        throw new Error(\"Memory QA prompt failed: \" + (r.error || r.message || \"unknown error\"));\n      return new Promise((res) => setTimeout(() => res(r?.response || \"\"), _QA_SETTLE_MS));\n    });\n}\n\n  const ask = _qaAsk;\n  showToast("Running Memory QA V2...", "success");',
    why: "3023bdd31 folded V2/V3 ask twins to single owner _qaAsk; owner block lands at the V2 site",
  },
  {
    id: "QAASK-V3-DEREF",
    from: '  const ask = async (msg) => {\n    const r = await window.YOY.sendMessage({\n      sessionId: currentSessionId,\n      message: msg,\n      attachments: [],\n    });\n    await new Promise((res) => setTimeout(res, 700));\n    return r?.response || "";\n  };\n  showToast("Running Memory QA V3...", "success");',
    to: '  const ask = _qaAsk;\n  showToast("Running Memory QA V3...", "success");',
    why: "3023bdd31: V3 site now dereferences the owner instead of carrying its own copy",
  },
];
module.exports = { AMENDMENTS };
