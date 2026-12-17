# ScholarPulse

**Local-First Multi-Discipline Research Intelligence, Bilingual Full-Text Reader, Prerequisite Knowledge Tree & AI Agent Workspace (PWA + Android APK)**

[English](README.md) · [简体中文](README_ZH.md) · [Live Web Preview](https://baldersky.github.io/ScholarPulse/) · [Download Android APK](https://github.com/BalderSKY/ScholarPulse/releases/latest)

---

## Why ScholarPulse?

Modern researchers drown in daily arXiv preprints, top journals, clinical trials, and GitHub releases — yet most readers require cloud accounts, choke on PDF/LaTeX equations on mobile, or trap notes in proprietary silos.

**ScholarPulse** runs 100% local-first in your browser or Android WebView shell (IndexedDB v7), with zero account lock-in, full offline support, and bring-your-own-key (or keyless local gateway) AI superpowers.

## Key Features

- **Isolated Multi-Discipline Workspaces**: Out-of-the-box spaces for **AI / CS Research**, **Biomedical & Clinical (EBM/PICO)**, and **GitHub OSS Radar**, plus unlimited custom spaces with completely isolated sources, topics, notes, and Agent permissions.
- **Smart Full-Text Ingestion & Pure-TS PDF/TeX Parser**: Paste any URL, DOI, arXiv ID, PMID, PMCID, or GitHub repo — or import local `.pdf` / `.md` / `.tex` / `.txt` / `.html` files. Automatically discovers open-access full text (HF Markdown, arXiv HTML/ar5iv, arXiv TeX source, Europe PMC JATS XML, and native PDF extraction with ToUnicode CMap & Form XObject support).
- **Viewport-Aware Bilingual Reader & KaTeX Math**: Switch between **Original / Bilingual / Chinese** right from the reader bar or the bottom Display popover. Supports keyless Google NMT + MyMemory failover, DeepL (`:fx` free tier supported with XML math/code protection), or BYOK LLM translation — with built-in mojibake & quota-banner sanitization.
- **Built-in AI Research Agent & Skill Bubble Board**:
  - Bottom-anchored draggable chat sheet (half-screen / fullscreen / floating orb) with IME-safe input and Android Back-key handling.
  - Long-press the Send button to open the game-style **Skill Bubble Board** (19 capabilities across 10 declarative UI views: mindmaps, flowcharts, charts, safe SVG canvases, web image crawling, local search, feed & theme control).
  - Works with any OpenAI-compatible API (OpenAI, DeepSeek, Claude, Gemini, OpenRouter, or keyless local gateways like Ollama / LM Studio / Magpie).
- **AI Prerequisite Knowledge Tree**: Reverse-engineer any paper or topic into an interactive multi-depth prerequisite DAG with Semantic Scholar verification, mastery tracking, streaming explanations, and SVG/Markdown export.
- **Bilingual UI (English / 简体中文)**: Switch between English and Chinese instantly in **Settings → Language** or from the left command drawer footer — persisted locally and synced to the AI Assistant's default reply language.
- **4 Reading Themes & Daily Push Briefings**: Light, Tactical Dark, Sepia, and OLED Pure Black themes; local Android daily alarm briefings + optional ntfy, Bark, Feishu, DingTalk, WeCom, or custom webhook channels. All API keys stay strictly on-device and are redacted by default on JSON backup export.

## Quick Start

### 1. Download Android APK (Recommended on Mobile)

Grab the latest `ScholarPulse-v3.7.14.apk` from [GitHub Releases](https://github.com/BalderSKY/ScholarPulse/releases/latest) and install directly on Android 8.0+ (API 26+).

### 2. Try the Web PWA

Open the live GitHub Pages preview at **[https://baldersky.github.io/ScholarPulse/](https://baldersky.github.io/ScholarPulse/)** (installable as a PWA on mobile & desktop).

### 3. Run Locally from Source

Prerequisites: Node.js 22+, `pnpm` 10+, Python 3.12+ & `uv` (optional, for the data sync pipeline).

```bash
# Install frontend dependencies
pnpm --dir web install

# Start local dev server
pnpm dev

# Run typecheck, schema validation, Python pipeline tests & TS unit tests
pnpm typecheck
pnpm test

# Run production build & 21 mobile Playwright E2E tests
pnpm build
pnpm test:e2e
```

### 4. Build Android APK (Zero-Gradle)

Requires Android SDK Build-Tools 35 & Platform 35 (`aapt2`, `d8`, `zipalign`, `apksigner`) and JDK 11+:

```bash
pnpm build:apk
# Output: android-shell/build/hf-paper-pulse-debug.apk
```

## Project Structure

```text
ScholarPulse/
├── web/                 # React 19 + Vite + Tailwind + Dexie v7 PWA frontend & Playwright E2E
├── android-shell/       # Lightweight zero-Gradle Android WebView shell (Java 11, SSRF-hardened proxy)
├── pipeline/            # Optional Python (uv) multi-source daily sync & ranking pipeline
├── schema/              # Canonical JSON Schema & validator for paper bundles
├── data/                # Bundled offline sample papers & multi-discipline seeds
└── .github/workflows/   # CI checks & GitHub Pages PWA deployment
```

## Privacy & Security

- **Local-First Storage**: Bookmarks, reading history, structured notes, knowledge trees, and settings live in your device's IndexedDB.
- **Credential Isolation**: API keys and push webhook secrets are never committed, never sent to third parties other than the endpoint you configure, and automatically redacted when exporting JSON backups.
- **SSRF & XSS Hardening**: The Android native proxy blocks private/link-local/IP-literal SSRF targets; Markdown & SVG renderers sanitize URLs and strip executable markup.

## License

[MIT](LICENSE)
