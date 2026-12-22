# YOY AI Agent

**YOY means _You Own Your AI_.**

Your own AI. Remembers you. Runs your computer. Speaks your language.

Most AI agents live in the cloud. YOY lives on **your** computer — it sees your
screen, moves your mouse, and works the sites you're **already logged into**,
without you ever handing over a password. It remembers you across every
conversation, and **you** choose the AI brain inside.

[⬇ Get YOY for Mac — Free](https://github.com/yoy-ai/yoyai-app/releases/latest)
·
[Website](https://yoyai.io)
·
[Discussions](https://github.com/yoy-ai/yoyai-app/discussions)

---

## Why YOY is different

### 🖱️ It works your real computer, not a sandbox

YOY takes control of your real browser — Chrome, Safari or Edge — and works inside
every website and cloud app you are already logged in to: clicking, typing, filling
forms, finishing tasks end to end. It also drives your desktop and the apps on it,
right in front of you. You watch it work. No password is ever handed over.

Cloud agents are trapped in a headless sandbox: they can read a page, but they
cannot touch your actual desktop, your actual files, or the session you are actually
signed into.

### 🧠 Memory that actually remembers you

Most assistants start from zero every time, and most "memory" features blur earlier
details as soon as the context window compacts. YOY's **DCI Memory Architecture**
layers long-term facts, daily context, semantic recall and learned lessons into one
living memory that keeps learning about you.

- **92.73%** long-term memory accuracy on the LoCoMo benchmark
- Layered recall: long-term knowledge, daily logs, semantic search, learned lessons
- **No context-compaction amnesia**
- Point YOY at your existing folders and documents — they become searchable
  knowledge instantly
- **Export and import anytime.** Your memories live locally on your machine. Bring
  memories in from ChatGPT, Claude or Gemini and use them immediately.

### 🔑 Bring Your Own Key — 300+ models, 35 providers

Use your preferred provider and your own AI model, any time — paying them directly at
**wholesale API rates**, not the retail markup a usual chat app charges. Save multiple
keys and let YOY follow your order when a preferred route is unavailable.

No lock-in: YOY never forces you onto a model, and never proxies your key through
YOY servers.

### 🛡️ Local-first and permission-aware

- Memories, work and data stay **on your computer**
- **No inbound ports** opened for attackers to find
- Grant or revoke any permission at any time, with fine-grained control
- Keys stored in OS-encrypted storage (macOS Keychain / Windows DPAPI)
- YOY never sends your keys anywhere

### ❤️ An AI that actually cares — built on an emotional engine

YOY runs a real emotional engine: three layers of state — instant feeling, a mood
that drifts like a person's, and emotional memory that keeps what mattered. It is not
a machine pretending to care, and it has hard safeguards against ever faking it.

### 🔌 Extensions that add real reach

Connect YOY into the apps you already use — Gmail, Calendar, Notion, GitHub, Figma,
Shopify, Blender, AutoCAD and **170+ official MCP apps**. Tell YOY "install Notion"
and it is connected.

### 🎙️ Built-in voices, 60+ languages

Natural voice comes in the box — no setup, no extra apps. Speak to YOY and hear it
answer back, across 60+ languages, with 80+ local voices.

---

## What you get

Documents, spreadsheets, charts, diagrams, images, video, music — plus everyday
office work: reports, analysis, PDFs, data files, presentations — and real control of
your desktop and apps. One owned workspace, ready across Apple and Windows.

---

## Install

| Platform | Download |
|---|---|
| **macOS** (Apple Silicon & Intel) | [Latest release](https://github.com/yoy-ai/yoyai-app/releases/latest) |
| **Windows** | [Latest release](https://github.com/yoy-ai/yoyai-app-windows/releases/latest) |

YOY is **free**. There is no subscription, no seat count, and no feature gate. You
pay only your own AI provider for the tokens you use, at their wholesale rate.

### macOS first launch

YOY is signed and notarized by Apple. On first launch macOS will ask for the
permissions YOY needs — Accessibility (to control the mouse and keyboard), Screen
Recording (to see the screen), and Microphone (for voice). Each one is optional and
revocable at any time in **System Settings → Privacy & Security**.

### Updating

YOY updates itself. It checks the release feed for this repository, verifies the
signature, and installs in the background. You can also check manually in
**Settings → About → Check for updates**.

---

## 🌐 Website in your language

**23 languages built in** — interface, memory, documents and agent output:

> English · 繁體中文(香港) · 繁體中文(台灣) · 简体中文 · 日本語 · 한국어 · हिन्दी · العربية · Español · Français · Deutsch · Italiano · Nederlands · Polski · Português · Русский · Українська · Türkçe · ไทย · Tiếng Việt · Bahasa Indonesia · Bahasa Melayu · Filipino

The yoyai.io website is localised into the same 23 languages — each page
speaks that market's language (product name, pricing, download instructions and FAQ):

| | |
|---|---|
| [English](https://yoyai.io/) | [繁體中文（香港）](https://yoyai.io/zh-hant/) |
| [繁體中文（台灣）](https://yoyai.io/zh-tw/) | [简体中文](https://yoyai.io/zh-hans/) |
| [日本語](https://yoyai.io/ja/) | [한국어](https://yoyai.io/ko/) |
| [हिन्दी](https://yoyai.io/hi/) | [العربية](https://yoyai.io/ar/) |
| [Español](https://yoyai.io/es/) | [Français](https://yoyai.io/fr/) |
| [Deutsch](https://yoyai.io/de/) | [Italiano](https://yoyai.io/it/) |
| [Português (Brasil)](https://yoyai.io/pt/) | [Русский](https://yoyai.io/ru/) |
| [Українська](https://yoyai.io/uk/) | [Türkçe](https://yoyai.io/tr/) |
| [ไทย](https://yoyai.io/th/) | [Tiếng Việt](https://yoyai.io/vi/) |
| [Bahasa Indonesia](https://yoyai.io/id/) | [Bahasa Melayu](https://yoyai.io/ms/) |
| [Polski](https://yoyai.io/pl/) | [Nederlands](https://yoyai.io/nl/) |
| [Filipino](https://yoyai.io/fil/) |  |

A good AI agent should not require you to speak English to use it.

---

## Build from source

```bash
git clone https://github.com/yoy-ai/yoyai-app.git
cd yoyai-app
npm ci
npm run dev     # development
npm test        # test suite
npm run build   # production build for your platform
```

**Requirements:** Node.js 22+, and the platform toolchain for the app you are
building. Platform build notes live in `docs/`.

---

## Contributing

YOY is large and fast-moving, and it will never be finished. Bug reports and pull
requests are genuinely welcome — see **[CONTRIBUTING.md](CONTRIBUTING.md)** for the
development setup, the PR checklist, and what we will and will not merge.

- Found a bug? [Open an issue](https://github.com/yoy-ai/yoyai-app/issues)
- Have a question or an idea? [Discussions](https://github.com/yoy-ai/yoyai-app/discussions)
- Found a **security** problem? **Do not open a public issue** — email
  **security@yoyai.io** (see [SECURITY.md](SECURITY.md))

A one-time [Contributor License Agreement](CLA.md) is required before your first pull
request is merged.

---

## Licence

The source code in this repository is licensed under the **Apache License 2.0** — see
[LICENSE](LICENSE). You may use, modify and redistribute it, including commercially,
provided you keep the notices intact.

**The YOY name and logo are not covered by the code licence.** See
[TRADEMARK.md](TRADEMARK.md).

`Copyright 2026 YOY AI Limited.`

---

## Repository layout

| Path | What it is |
|---|---|
| `src/` | Application source |
| `docs/` | Documentation and platform build notes |
| `CLA.md` | Contributor License Agreement |
| `TRADEMARK.md` | Trademark policy |
| `SECURITY.md` | Vulnerability disclosure policy |
| `CONTRIBUTING.md` | How to contribute |
| `NOTICE` | Attribution notice (Apache-2.0 §4d) |

---

<p align="center">
  <strong>YOY — You Own Your AI.</strong><br/>
  <a href="https://yoyai.io">yoyai.io</a>
</p>
