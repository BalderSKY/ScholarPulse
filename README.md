<p align="right">
  <strong>English</strong> · <a href="./README_ZH.md">简体中文</a> · <a href="https://baldersky.github.io/ScholarPulse/">Live Web PWA</a> · <a href="https://github.com/BalderSKY/ScholarPulse/releases/latest">Android APK</a>
</p>

<p align="center">
  <img src="./assets/readme/en/hero.gif" width="100%" alt="ScholarPulse: local-first multi-discipline research workspace with Android APK, Web PWA, EN/ZH bilingual UI, rarity-scored paper feed, bilingual KaTeX reader, prerequisite tree, and 19-skill AI Agent.">
</p>

ScholarPulse turns daily **arXiv**, **PubMed**, and **GitHub** streams into a calm, offline-first reading workspace on Android and Web — with zero cloud accounts, on-device PDF/TeX full-text extraction, bilingual KaTeX reading, prerequisite knowledge trees, and a bring-your-own-key AI Agent.

---

<p align="center">
  <img src="./assets/readme/en/section-screens.svg" width="100%" alt="01 Live mobile screens: four research workflows built for one-hand reading.">
</p>

<p align="center">
  <img src="./assets/readme/showcase-en.png" width="100%" alt="Four live mobile screenshots of ScholarPulse: multi-discipline paper feed with rarity rails, bilingual KaTeX reader with display translation popover, interactive prerequisite knowledge tree DAG, and floating AI Agent with long-press game-style skill bubble board.">
</p>

| What you see | What it lets you do |
| --- | --- |
| **Multi-Discipline Feed** | Switch isolated spaces (**AI / CS**, **Biomedical & Clinical**, **GitHub OSS Radar**, or custom), tune 5-factor ranking weights, mute noisy topics in one tap, and sync live updates. |
| **Bilingual KaTeX Reader** | Full-width equal-contrast **Original / Bilingual / Chinese** cards, instant 0ms TOC jump with preemptive 2-lane translation, and a unified 3-tab **Display** control center (**Free NMT**, **DeepL**, or **BYOK LLM**). |
| **Prerequisite Knowledge Tree** | Reverse-engineer any paper or topic into a multi-depth prerequisite DAG, verify foundational papers, track mastery progress, and export SVG or Markdown outlines. |
| **AI Agent & Skill Bubble Board** | Drag between floating orb, half-screen, and fullscreen; **long-press Send** to cast 19 skills (mindmaps, flowcharts, charts, SVG canvases, web image search, local search, UI control). |

---

<p align="center">
  <img src="./assets/readme/en/section-pipeline.svg" width="100%" alt="02 How it works: paste any link or PDF to get bilingual full text on-device.">
</p>

<p align="center">
  <img src="./assets/readme/en/pipeline.gif" width="100%" alt="Animated four-stage ScholarPulse pipeline: academic URLs, DOIs, PMIDs, GitHub repos, and local PDFs pass through 5-tier pure TypeScript full-text extraction into local IndexedDB v7 storage, bilingual NMT/DeepL/BYOK translation, isolated workspaces, prerequisite trees, and a 19-skill AI Agent.">
</p>

- **Paste almost anything**: arXiv links or IDs, DOIs, PubMed PMIDs / PMCIDs, OpenReview URLs, GitHub repositories, or local `.pdf` / `.tex` / `.md` / `.txt` / `.html` files.
- **Configurable 11-source OA aggregation**: defaults to auto-best across Europe PMC, OpenAlex, Unpaywall, CORE v3, Semantic Scholar, arXiv/ar5iv/TeX, medRxiv/bioRxiv, ChinaXiv, PubScholar, NSFC-OR, and SinoMed — plus 1-tap in-app rendered DOM body & TOC extraction into native typography.
- **Clean, fast translations**: batched keyless neural translation (`dict-chrome-ex` multi-endpoint failover + 429 cooldown + MyMemory fallback), optional DeepL (`:fx` free tier supported), or any OpenAI-compatible model — with 2-lane viewport-preemptive scheduling and automatic mojibake filtering.

---

<p align="center">
  <img src="./assets/readme/en/section-start.svg" width="100%" alt="03 Get started in 10 seconds with Android APK, Web PWA, or local source.">
</p>

### Option 1 · Install Android APK (Recommended on Mobile)

Download `ScholarPulse-v3.7.29-release.apk` (release-signed v2+v3, non-debuggable, HTTPS-enforced) from **[GitHub Releases](https://github.com/BalderSKY/ScholarPulse/releases/latest)** and install directly on Android 8.0+ (API 26+).

### Option 2 · Open the Live Web PWA

Launch **[https://baldersky.github.io/ScholarPulse/](https://baldersky.github.io/ScholarPulse/)** in Chrome, Safari, or Edge and choose **Add to Home Screen** for offline access.

### Option 3 · Run Locally from Source

Requires Node.js 22+ and `pnpm` 10+.

```bash
git clone https://github.com/BalderSKY/ScholarPulse.git
cd ScholarPulse
pnpm --dir web install
pnpm dev
```

### First 3 Things to Try

1. **Switch interface language** in **Settings → Language** (`中文` / `English`) or tap the language pill at the bottom of the left drawer.
2. **Import any paper**: tap the link icon on the Feed header, paste an arXiv ID (e.g. `2512.01234`), DOI, or select a local PDF.
3. **Unlock AI superpowers**: connect any OpenAI-compatible API (OpenAI, DeepSeek, Claude, Gemini, OpenRouter) or a keyless local gateway (Ollama / LM Studio / Magpie) in **Settings**, then **long-press Send** in the floating chat window to open the Skill Bubble Board.

---

## Privacy, Themes & Daily Briefings

- **100% Local-First**: Bookmarks, reading history, structured highlights, knowledge trees, and settings live strictly in your device's IndexedDB v7.
- **Your Keys Never Leave Your Device**: API keys and push webhook secrets are redacted automatically when exporting JSON backups.
- **4 Reading Themes**: Light, Tactical Dark, Sepia, and OLED Pure Black — switchable from the reader Display popover, Settings, or the command drawer.
- **Daily Push Briefings**: Enable on-device Android scheduled notifications or connect ntfy, Bark, Feishu, DingTalk, WeCom, or custom webhooks with zero backend required.

## License

[MIT](./LICENSE)
