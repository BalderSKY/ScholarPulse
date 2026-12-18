<p align="right">
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="https://baldersky.github.io/ScholarPulse/">在线 PWA 预览</a> · <a href="https://github.com/BalderSKY/ScholarPulse/releases/latest">下载 Android APK</a>
</p>

<p align="center">
  <img src="./assets/readme/zh/hero.gif" width="100%" alt="ScholarPulse：本地优先的多学科科研工作台，支持 Android APK、Web PWA、中英文双语界面、稀有度情报流、双语 KaTeX 精读、前置技能树与 19 项 AI 技能气泡板。">
</p>

ScholarPulse 将每日 **arXiv**、**PubMed** 与 **GitHub** 开源前沿转化为专注、离线可用的移动端与网页科研工作台——无需注册账号，在设备本地完成 PDF/TeX 全文解析、双语 KaTeX 精读、前置技能树反推与 AI 指挥窗协作。

---

<p align="center">
  <img src="./assets/readme/zh/section-screens.svg" width="100%" alt="01 实机移动端界面：情报筛选、双语精读、前置知识树与 AI 技能板一体闭环。">
</p>

<p align="center">
  <img src="./assets/readme/showcase-zh.png" width="100%" alt="ScholarPulse 四大核心移动端实机截图：多学科战术情报流、双语对照与排版翻译弹窗、AI 前置技能树 DAG 以及长按发送键呼出的游戏风技能气泡板。">
</p>

| 核心界面 | 你能直接做什么 |
| --- | --- |
| **多学科战术情报流** | 在完全隔离的 **AI / CS**、**生物医学 / 临床循证**、**GitHub 开源雷达** 或自定义空间间秒切，实时调节 5 因子排序权重、一键屏蔽噪音标签并同步多源更新。 |
| **双语对照 + KaTeX 精读** | 移动端全屏宽中英等对比度双语卡片、0ms 目录直达跳转与双路视口抢占翻译；所有翻译、全文镜像与工具统一收纳在底部 3 页签「排版」控制中心，正文画布零干扰。 |
| **AI 前置技能树** | 基于论文正文与引用反推多层级前置依赖 DAG，支持节点下钻、掌握度打卡、流式因果讲解与 SVG / Markdown 导出。 |
| **悬浮指挥窗 + 技能气泡板** | 支持悬浮球 / 半屏伴随 / 全屏深聊自由拖拽；**长按发送键**呼出 19 项技能气泡（思维导图、流程图、图表、安全 SVG、联网搜图、本地检索与界面直控）。 |

---

<p align="center">
  <img src="./assets/readme/zh/section-pipeline.svg" width="100%" alt="02 端侧全文解析链路：粘贴任意链接、DOI 或本地 PDF，在设备本地完成全文转化。">
</p>

<p align="center">
  <img src="./assets/readme/zh/pipeline.gif" width="100%" alt="ScholarPulse 动态四阶段端侧流水线：学术链接、DOI、PMID、GitHub 仓库与本地 PDF 经 5 级纯 TS 全文提取进入本地 IndexedDB v7 缓存与双语翻译引擎，驱动隔离空间、前置技能树与 19 项 AI 技能气泡板。">
</p>

- **任意入口直接导入**：支持粘贴 arXiv 链接/编号、DOI、PubMed PMID / PMCID、OpenReview 链接、GitHub 仓库，或直接选取本地 `.pdf` / `.tex` / `.md` / `.txt` / `.html` 文件。
- **可配置 11 源合法 OA 聚合与原生提取**：默认「自动选取最佳」，覆盖 Europe PMC、OpenAlex、Unpaywall、CORE v3、Semantic Scholar、arXiv/ar5iv/TeX、medRxiv/bioRxiv、ChinaXiv、PubScholar、NSFC-OR 与 SinoMed，并支持内置网页一键提取正文与目录覆写为 App 原生排版。
- **快而干净的双语体验**：批量免 Key 神经机翻（多节点自动容灾 + 429 冷却熔断）、可选 DeepL（支持 `:fx` 免费版）或任意 OpenAI 兼容模型；支持跳章节即时抢占的双路并发翻译与乱码自动清洗。

---

<p align="center">
  <img src="./assets/readme/zh/section-start.svg" width="100%" alt="03 10 秒快速上手：Android 安装包、在线 PWA 或本地源码，随开随用。">
</p>

### 方式一 · 直接安装 Android APK（手机推荐）

前往 **[GitHub Releases](https://github.com/BalderSKY/ScholarPulse/releases/latest)** 下载正式签名版 `ScholarPulse-v3.7.29-release.apk`（v2+v3 正式签名、非调试包、默认强制 HTTPS），直接安装（支持 Android 8.0+ / API 26+）。

### 方式二 · 打开在线 PWA 预览站

在手机或桌面浏览器打开 **[https://baldersky.github.io/ScholarPulse/](https://baldersky.github.io/ScholarPulse/)**，点击「添加到主屏幕」即可像原生应用一样离线使用。

### 方式三 · 本地源码启动

环境要求：Node.js 22+ 与 `pnpm` 10+。

```bash
git clone https://github.com/BalderSKY/ScholarPulse.git
cd ScholarPulse
pnpm --dir web install
pnpm dev
```

### 上手推荐体验

1. **中 / 英文界面随时切换**：在「设置 → 界面语言」或左侧空间抽屉底部一键切换 `中文` / `English`，并自动联动 AI 助手默认回复语言。
2. **导入手头论文**：点击情报流顶栏链接图标，粘贴任意 DOI / arXiv / 链接，或直接导入手机里的本地 PDF。
3. **解锁 AI 指挥窗**：在「设置」中填入任意 OpenAI 兼容 API（DeepSeek / OpenAI / Claude / Gemini / OpenRouter 等）或连接免 Key 本地网关（Ollama / LM Studio / Magpie），回到首页**长按发送键**即可呼出游戏风技能气泡板。

---

## 隐私安全、主题与每日简报

- **100% 本地优先**：收藏、阅读进度、段落摘录、知识树与偏好设置全部保存在本机 IndexedDB v7，离线照常阅读。
- **凭据不出设备**：API Key 与推送 Webhook 密钥仅存本机，导出 JSON 备份时默认自动脱敏。
- **4 套护眼主题**：亮色、战术暗、护眼纸感、OLED 纯黑，可在排版弹层、设置页或侧边栏随时切换。
- **零服务器每日推送**：支持 Android 本机每日定时简报通知，也可按需绑定 ntfy、Bark、飞书、钉钉、企微或自定义 Webhook。

## 开源协议

[MIT](./LICENSE)
