# ScholarPulse

**本地优先的多学科科研情报流、双语全文精读器、前置知识树与 AI Agent 科研工作台（PWA + Android APK）**

[English](README.md) · [简体中文](README_ZH.md) · [在线 PWA 预览](https://baldersky.github.io/ScholarPulse/) · [下载 Android APK](https://github.com/BalderSKY/ScholarPulse/releases/latest)

---

## 核心特性

- **多学科完全隔离空间**：内置 **AI / 计算机前沿**、**生物医学 / 临床循证（EBM/PICO）** 与 **GitHub 开源雷达** 三大空间，并支持自由新建空间；各空间的信息源、关注/屏蔽主题、笔记与 Agent 权限完全隔离。
- **智能来源分析与纯 TS 全文解析**：支持粘贴任意链接、DOI、arXiv ID、PMID、PMCID、GitHub 仓库，或直接导入本地 `.pdf` / `.md` / `.tex` / `.txt` / `.html` 文件；自动分级检索并转换 HF Markdown、arXiv HTML/ar5iv、arXiv TeX 源码、Europe PMC JATS XML 及原生 PDF（支持 ToUnicode CMap、Form XObject 等复杂排版）。
- **视口懒翻译与双语精读**：支持在阅读页顶栏或底部「排版」弹层中随时切换 **原文 / 双语对照 / 纯中文**，内置免 Key 神经机翻（Google NMT + MyMemory 自动容灾）、DeepL（支持 `:fx` 免费版及 XML 公式/代码保护）与 BYOK 大模型精译，并自带乱码清洗与防配额告警污染机制。
- **内置 AI 指挥窗与游戏技能气泡板**：
  - 支持半屏伴随 / 全屏深聊 / 贴边悬浮球三态自由拖拽，深度适配移动端输入法与 Android 系统返回键。
  - 长按发送键唤出游戏风 **技能气泡板**（覆盖思维导图、流程图、图表、安全 SVG 画布、联网搜图、本地检索、界面直控等 19 项能力）。
  - 兼容任意 OpenAI 接口（DeepSeek / OpenAI / Claude / Gemini / OpenRouter 等）以及本机免 Key 网关（Ollama / LM Studio / Magpie）。
- **AI 前置知识树**：根据论文正文与引用反推多层级前置依赖 DAG，支持 Semantic Scholar 校验、节点掌握度打卡、流式因果讲解与 SVG / Markdown 导出。
- **中 / 英文双语界面**：支持在「设置 → 界面语言」或左侧抽屉底部一键切换中文 / English，即时生效并持久化到本地，同时联动 AI 助手默认回复语言。
- **4 套护眼主题与每日定时推送**：亮色、战术暗、护眼纸感、OLED 纯黑 4 套主题；支持 Android 本机每日定时简报通知及 ntfy / Bark / 飞书 / 钉钉 / 企微 / 自定义 Webhook。全部 API Key 仅存本机且导出备份默认自动脱敏。

## 快速开始

### 1. 下载 Android 安装包（手机推荐）

前往 [GitHub Releases](https://github.com/BalderSKY/ScholarPulse/releases/latest) 下载最新版 `ScholarPulse-v3.7.14.apk`，直接安装（支持 Android 8.0+ / API 26+）。

### 2. 在线 PWA 体验

直接访问 GitHub Pages 预览站：**[https://baldersky.github.io/ScholarPulse/](https://baldersky.github.io/ScholarPulse/)**（支持添加到手机主屏幕离线使用）。

### 3. 本地源码运行与测试

环境要求：Node.js 22+、`pnpm` 10+、Python 3.12+ 与 `uv`（可选，用于数据同步流水线）。

```bash
# 安装前端依赖
pnpm --dir web install

# 启动本地开发服务
pnpm dev

# 运行类型检查、Schema 校验、Python 流水线测试与 TS 单元测试
pnpm typecheck
pnpm test

# 构建生产包并运行 21 项移动端 Playwright E2E 测试
pnpm build
pnpm test:e2e
```

### 4. 零 Gradle 构建 Android APK

需配置 Android SDK Build-Tools 35、Platform 35 与 JDK 11+：

```bash
pnpm build:apk
# 产物路径：android-shell/build/hf-paper-pulse-debug.apk
```

## 开源协议

[MIT](LICENSE)
