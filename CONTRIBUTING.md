# Contributing to YOY AI

First — thank you. YOY is a large, fast-moving desktop agent, and it will never be
finished. Every bug you find and every fix you send makes it better for everyone.

This guide tells you how to get from "I found a problem" to "my fix is merged".

---

## Before you start

| Question | Answer |
|---|---|
| Do I need to sign anything? | Yes — a one-time **CLA** (`CLA.md`). A bot asks you on your first PR. |
| Can I work on anything? | Yes, but **open an issue first** for anything bigger than a small fix. |
| What licence will my code be under? | **Apache-2.0**. Same as the rest of the project. |
| Do I keep copyright of my work? | Yes. The CLA grants a licence, it does not transfer ownership. |

---

## The two fastest ways to help

### 1. Report a bug properly

A vague report costs us a day. A good report costs you ten minutes and saves us both.

A good bug report includes:

- **What you expected** vs **what actually happened**
- **Exact steps to reproduce**, numbered
- **Your version and platform** (Settings → About)
- **The logs** — Settings → Advanced → Export diagnostics
- **A screenshot or short screen recording** if it is visual
- **Whether it happens every time** or only sometimes

If you can tell us *which provider and model* you were using, that alone often
pinpoints the bug in minutes.

### 2. Improve the docs

Half of all "bugs" are documentation gaps. If something confused you, the docs are
wrong and you are the best person to fix them — you still remember what it was like
not to know.

---

## Development setup

```bash
# 1. Fork the repo on GitHub, then clone your fork
git clone https://github.com/<your-handle>/yoyai-app.git
cd yoyai-app

# 2. Install dependencies
npm ci

# 3. Run the app in development
npm run dev

# 4. Run the test suite before you change anything
npm test
# → This must be green on your machine before you start.
#   If it is not, tell us in an issue — do not work around it.

# 4b. Run the files vitest does NOT run: the node:test-only and script-style tests
npm run test:node
# → 54 guard files are kept out of the vitest glob on purpose (43 node:test-only, 11 script-style).
#   scripts/run-node-tests.js runs them all. Same rule as above: green, or red with a ledger reason.
```

**Requirements:** Node.js 22+ and the platform toolchain for the app you are
building. Platform-specific build notes live in `docs/`.

---

## What we will and will not merge

### We will merge, happily

- Bug fixes with a **regression test** that fails before your change and passes after
- Documentation fixes, typo fixes, clearer error messages
- Performance improvements with **before/after measurements**
- New provider/model adapters that follow the existing adapter contract
- Accessibility fixes
- Translation improvements
- Small, focused refactors that make the next fix easier

### We will likely decline

- **Large rewrites with no preceding issue.** Open the issue first. A 3,000-line PR
  that arrives unannounced will sit unmerged, and everyone ends up frustrated.
- **Changes without tests**, when the change is testable.
- **New mandatory dependencies.** Every dependency is a security and maintenance
  liability for every user. Justify it in the issue.
- **Changes that break the "bring your own key" model.** YOY never proxies user keys
  through YOY servers. This is a hard rule.
- **Telemetry that is on by default** or that collects more than it needs.
- **Anything that removes a user's ability to approve or deny an agent action.**

---

## Pull request checklist

Before you open a PR, confirm all of these:

- [ ] The suite is green: `npm test`
- [ ] The other runner is green: `npm run test:node` (the files the vitest glob excludes)
- [ ] I added a test that **fails without my fix**
- [ ] I ran the relevant platform build (`npm run build`) locally
- [ ] I updated `docs/` if behaviour changed
- [ ] My commit messages describe **why**, not just what
- [ ] I did not commit any secrets, keys, tokens, or `.env` files
- [ ] I did not add telemetry or network calls that were not there before
- [ ] I signed the CLA
- [ ] My PR description explains the problem and links the issue

### Commit messages

We use conventional prefixes so the changelog can be generated automatically:

```
fix(updater): retry once on transient 502 from the release feed
feat(providers): add Groq adapter with streaming support
docs(readme): clarify that YOY never proxies API keys
test(memory): cover the empty-state recall path
chore(deps): bump electron to 40.x
```

---

## Review expectations

- A maintainer will respond within **7 days**. If nobody has, ping the PR — that is
  a process failure on our side, not a judgement on your work.
- Expect at least one round of review comments. That is normal.
- We may push commits directly onto your branch for small fixes. Say in the PR if you
  would rather we did not.
- If your PR is declined, we will tell you **why** and, where possible, what shape of
  change we would accept instead.

---

## Community standards

Be decent to each other. Specifically:

- Critique code, not people
- Assume the other person is acting in good faith
- "This is wrong because X" is welcome; "this is stupid" is not
- No harassment, no discrimination, no doxxing — this is a permanent ban, no warnings
- English is not everyone's first language; do not police grammar in discussion
- Beginners' questions are welcome, in issues and in Discussions

---

## Where to talk

| What | Where |
|---|---|
| Bug reports, feature requests | **Issues** |
| Questions, show-and-tell, ideas | **Discussions** |
| Security vulnerabilities | **security@yoyai.io** — never a public issue |
| Trademark / licensing questions | **legal@yoyai.io** |

---

## A note on scope and honesty

YOY is built by a very small team. We will sometimes be slow. We will sometimes say
"not now" to a good idea because it does not fit the current direction — that is not
a rejection of your effort.

What we promise in return: we will not silently close your PR, we will not ignore a
security report, and we will not pretend a decision was technical when it was
strategic.
