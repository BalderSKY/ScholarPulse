import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow detected (${metrics.scrollWidth} > ${metrics.innerWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

test.describe("HF PaperPulse Mobile E2E (iPhone 13 390x844 + 375x812)", () => {
  test("1. Feed renders papers, filters by tag and instant search, with zero overflow", async ({
    page,
  }) => {
    await page.goto("/#/");

    const cards = page.getByTestId("paper-card");
    await expect(cards).toHaveCount(5);
    await assertNoHorizontalOverflow(page, "Feed 390x844");

    // Verify 375x812 iPhone SE/Mini NFR requirement
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Feed 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Channel tag filter via compact Tags drawer
    await page.getByTestId("tag-drawer-toggle").click();
    await expect(page.getByTestId("tag-drawer-panel")).toBeVisible();
    const memoryChip = page.locator('[data-testid="tag-drawer-chip"][data-tag="Memory"]');
    await memoryChip.click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Episodic-MemTree");

    // Reset to all tags
    await page.locator('[data-testid="tag-chip"][data-tag="全部"]').click();
    await expect(cards).toHaveCount(5);

    // Instant local search
    const searchInput = page.getByTestId("search-input");
    await searchInput.fill("VeriHarness");
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("VeriHarness");

    await searchInput.fill("");
    await expect(cards).toHaveCount(5);
  });

  test("2. Reader renders study card, KaTeX math, scrollable wide table, lightbox, and Deep Link", async ({
    page,
  }) => {
    await page.goto("/#/");
    await page.locator('[data-testid="paper-card"][data-paper-id="2512.01234"]').click();

    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");
    await expect(page.getByTestId("study-card")).toBeVisible();
    // Clean reader canvas: study card starts collapsed so body content is visible immediately
    await expect(page.getByTestId("study-card-body")).toBeHidden();
    await expect(page.getByTestId("bilingual-control-bar")).toHaveCount(0);

    // Collapsible study card opens & closes on tap
    await page.getByTestId("study-card-toggle").click();
    await expect(page.getByTestId("study-card-body")).toBeVisible();
    await page.getByTestId("study-card-toggle").click();
    await expect(page.getByTestId("study-card-body")).toBeHidden();

    // KaTeX math nodes rendered
    const katexCount = await page.locator(".katex").count();
    expect(katexCount).toBeGreaterThanOrEqual(3);
    await expect(page.locator(".katex-display").first()).toBeVisible();

    // Wide table stays inside overflow wrapper without breaking page width
    const tableWrapper = page.getByTestId("markdown-table-wrapper").first();
    await expect(tableWrapper).toBeVisible();
    await assertNoHorizontalOverflow(page, "Reader 390x844");

    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Reader 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Image lightbox interaction
    await page.getByTestId("markdown-image-trigger").first().click();
    await expect(page.getByTestId("image-lightbox")).toBeVisible();
    await page.getByTestId("lightbox-close").click();
    await expect(page.getByTestId("image-lightbox")).toBeHidden();

    // Direct Deep Link access to second paper
    await page.goto("/#/paper/2512.01987");
    await expect(page.getByTestId("reader-title-zh")).toContainText("VeriHarness");
    await expect(page.locator(".katex").first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "DeepLink Reader 390x844");
  });

  test("3. Bookmark, personal note, and OLED dark theme persist in IndexedDB across reload", async ({
    page,
  }) => {
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");

    // Switch to OLED dark theme + font size L + verify in-page translation toggle inside Typography Popover
    await page.getByTestId("toolbar-typography-btn").click();
    await expect(page.getByTestId("typography-popover")).toBeVisible();
    await page.getByTestId("theme-oled").click();
    await page.getByTestId("font-size-L").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute("data-font-size", "L");

    await page.getByTestId("typography-bilingual-bilingual").click();
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute(
      "data-bilingual-mode",
      "bilingual",
    );
    await expect(page.getByTestId("typography-engine-free_nmt")).toBeVisible();
    await page.getByTestId("typography-bilingual-original").click();
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute(
      "data-bilingual-mode",
      "original",
    );

    // Bookmark + add personal note
    await page.getByTestId("toolbar-notes-btn").click();
    await expect(page.getByTestId("notes-sheet")).toBeVisible();
    await page.getByTestId("reader-bookmark-btn").click();

    const noteContent = "核心启发：依赖图分层压缩可直接接入母港长程上下文恢复流程。";
    await page.getByTestId("note-textarea").fill(noteContent);
    await expect(page.getByTestId("note-save-status")).toContainText("已自动保存");

    // Reload and verify IndexedDB persistence
    await page.reload();
    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute("data-font-size", "L");

    await page.getByTestId("toolbar-notes-btn").click();
    await expect(page.getByTestId("note-textarea")).toHaveValue(noteContent);

    // Check Library page reflects bookmark + note without overflow
    await page.goto("/#/library");
    await expect(page.getByTestId("library-bookmark-item")).toHaveCount(1);
    await expect(page.getByTestId("library-bookmark-item").first()).toContainText("RepoGraph-R1");
    await assertNoHorizontalOverflow(page, "Library 390x844");
  });

  test("4. Export Markdown includes YAML frontmatter, study card, and note; BYOK chat guides to Settings", async ({
    page,
  }) => {
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");

    const noteText = "E2E 验证笔记：关注 SWE-bench Verified +7.6pp 收益。";
    await page.getByTestId("toolbar-notes-btn").click();
    await page.getByTestId("note-textarea").fill(noteText);
    await expect(page.getByTestId("note-save-status")).toContainText("已自动保存");

    // Capture Markdown file download
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("export-markdown-btn").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain("2512.01234");

    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const exported = fs.readFileSync(filePath!, "utf8");
    expect(exported).toContain("---");
    expect(exported).toContain('id: "2512.01234"');
    expect(exported).toContain("RepoGraph-R1");
    expect(exported).toContain("SWE-bench Verified");
    expect(exported).toContain(noteText);

    // Close notes sheet & test BYOK chat drawer missing-key redirect to Settings
    await page.keyboard.press("Escape");
    await page.getByTestId("chat-fab").click();
    await expect(page.getByTestId("chat-drawer")).toBeVisible();
    await expect(page.getByTestId("chat-quick-prompt-0")).toBeVisible();
    await expect(page.getByTestId("chat-quick-prompt-1")).toBeVisible();
    await expect(page.getByTestId("chat-quick-prompt-2")).toBeVisible();
    await expect(page.getByTestId("chat-missing-key-prompt")).toBeVisible();

    await page.getByTestId("chat-goto-settings-btn").click();
    await expect(page.getByTestId("settings-api-base-url")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Settings 390x844");
  });

  test("5. Auto bilingual translation preserves KaTeX math and persists mode + cache in IndexedDB", async ({
    page,
  }) => {
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");

    // Switch to bilingual interleaved mode via unified 「排版」 drawer
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-bilingual-bilingual").click();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute(
      "data-bilingual-mode",
      "bilingual",
    );
    const zhBlocks = page.getByTestId("bilingual-zh-block");
    await expect(zhBlocks.first()).toBeVisible();
    await expect(page.getByTestId("reader-markdown")).toContainText("长程软件工程代理");

    // Verify headings & short sentences render Chinese translation INLINE right after original
    const inlineHeadingZh = page.locator('h2 [data-testid="bilingual-zh-block"][data-inline="true"]').first();
    await expect(inlineHeadingZh).toBeVisible();
    await expect(inlineHeadingZh).toContainText("引言");

    // Verify equal visual contrast & prominence for English original and Chinese translation cards
    const typographyHierarchy = await page.evaluate(() => {
      const pairs = Array.from(document.querySelectorAll('[data-testid="bilingual-pair"]'));
      const prosePair = pairs.find((el) => el.querySelector('[data-testid="bilingual-orig-block"] p') && el.querySelector('[data-testid="bilingual-zh-block"] p'));
      if (!prosePair) return null;
      const origCard = prosePair.querySelector('[data-testid="bilingual-orig-block"]')!;
      const zhCard = prosePair.querySelector('[data-testid="bilingual-zh-block"]')!;
      const origP = origCard.querySelector('p')!;
      const zhP = zhCard.querySelector('p')!;
      return {
        origSize: parseFloat(getComputedStyle(origP).fontSize),
        zhSize: parseFloat(getComputedStyle(zhP).fontSize),
        origColor: getComputedStyle(origP).color,
        zhColor: getComputedStyle(zhP).color,
        origBg: getComputedStyle(origCard).backgroundColor,
        zhBg: getComputedStyle(zhCard).backgroundColor,
        origRail: getComputedStyle(origCard).borderLeftColor,
        zhRail: getComputedStyle(zhCard).borderLeftColor,
      };
    });
    expect(typographyHierarchy).not.toBeNull();
    expect(Math.abs(typographyHierarchy!.zhSize - typographyHierarchy!.origSize)).toBeLessThanOrEqual(1);
    expect(typographyHierarchy!.origColor).toBe(typographyHierarchy!.zhColor);
    expect(typographyHierarchy!.origBg).toBe(typographyHierarchy!.zhBg);
    expect(typographyHierarchy!.origRail).not.toBe(typographyHierarchy!.zhRail);

    // Verify KaTeX display & inline math still intact inside bilingual mode
    await expect(page.locator(".katex-display").first()).toBeVisible();
    const katexCount = await page.locator(".katex").count();
    expect(katexCount).toBeGreaterThanOrEqual(6);

    await assertNoHorizontalOverflow(page, "Bilingual Reader 390x844");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Bilingual Reader 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Switch to Chinese-only mode via 「排版」 drawer and verify persistence across reload
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-bilingual-zh").click();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute("data-bilingual-mode", "zh");
    await page.reload();
    await expect(page.getByTestId("reader-markdown")).toHaveAttribute("data-bilingual-mode", "zh");
    await expect(page.getByTestId("bilingual-zh-block").first()).toBeVisible();
  });

  test("6. 2D Bézier learning map assistant generates DAG, persists mastery, exports SVG/MD, zero overflow", async ({
    page,
  }) => {
    await page.goto("/#/");
    await page.getByTestId("nav-map").click();
    await expect(page.getByTestId("bezier-map-svg")).toBeVisible();

    // Generate a topic-specific 2D Bézier learning map
    await page.getByTestId("map-topic-input").fill("跨会话长期记忆架构");
    await page.getByTestId("map-generate-btn").click();
    await expect(page.getByTestId("saved-map-pill").first()).toContainText("跨会话长期记忆架构");

    // Verify cubic Bézier SVG paths and nodes rendered
    const edges = page.getByTestId("bezier-edge");
    expect(await edges.count()).toBeGreaterThanOrEqual(2);
    const firstPathD = await edges.first().getAttribute("d");
    expect(firstPathD).toMatch(/^M .+ C /);

    const nodes = page.getByTestId("map-node");
    expect(await nodes.count()).toBeGreaterThanOrEqual(4);

    // Zero horizontal overflow at 390x844 and 375x812
    await assertNoHorizontalOverflow(page, "LearningMap 390x844");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "LearningMap 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Select a node and mark it mastered, then verify IndexedDB persistence across reload
    await nodes.first().click();
    await expect(page.getByTestId("map-node-detail")).toBeVisible();
    await page.getByTestId("map-toggle-mastered-btn").click();
    await expect(page.getByTestId("map-mastery-badge")).toContainText("1/");

    await page.reload();
    await expect(page.getByTestId("bezier-map-svg")).toBeVisible();
    await expect(page.getByTestId("map-mastery-badge")).toContainText("1/");

    // Export SVG & Markdown learning roadmap
    const svgDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("map-export-svg-btn").click();
    const svgDownload = await svgDownloadPromise;
    const svgText = fs.readFileSync((await svgDownload.path())!, "utf8");
    expect(svgText).toContain("<svg");
    expect(svgText).toContain('d="M ');

    const mdDownloadPromise = page.waitForEvent("download");
    await page.getByTestId("map-export-md-btn").click();
    const mdDownload = await mdDownloadPromise;
    const mdText = fs.readFileSync((await mdDownload.path())!, "utf8");
    expect(mdText).toContain("跨会话长期记忆架构");
    expect(mdText).toContain("- [x]");
  });

  test("7. Chinese-only TOC anchors stay intact and Settings JSON export redacts BYOK apiKey by default", async ({
    page,
  }) => {
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("reader-title-zh")).toContainText("RepoGraph-R1");

    // Switch to zh-only mode via 「排版」 drawer and verify heading anchors still match English TOC IDs
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-bilingual-zh").click();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();
    await expect(page.getByTestId("bilingual-zh-block").first()).toBeVisible();
    await expect(page.locator('[id="3-experimental-results"]')).toBeVisible();

    // Configure BYOK key in Settings and verify JSON backup redacts apiKey by default
    await page.goto("/#/settings");
    await page.getByTestId("settings-api-key").fill("demo-redaction-key-999");
    await page.getByTestId("settings-save-btn").click();
    await expect(page.getByTestId("settings-save-btn")).toContainText("已保存");

    const dlPromise = page.waitForEvent("download");
    await page.getByTestId("settings-export-json-btn").click();
    const dl = await dlPromise;
    const backupJson = JSON.parse(fs.readFileSync((await dl.path())!, "utf8")) as {
      apiKeyRedacted?: boolean;
      settings: Array<{ key: string; value: { apiKey?: string } }>;
    };
    expect(backupJson.apiKeyRedacted).toBe(true);
    const byokRow = backupJson.settings.find((s) => s.key === "byok");
    expect(byokRow?.value.apiKey).toBe("");
  });

  test("8. AI Agent reverse-engineers prerequisite tree with S2 verification, drill-down, and causal explanation", async ({
    page,
  }) => {
    let llmCallCount = 0;

    // Mock BYOK OpenAI-compatible endpoint
    await page.route("https://mock-agent.local/v1/chat/completions", async (route) => {
      llmCallCount += 1;
      const body = route.request().postDataJSON() as { stream?: boolean; messages?: Array<{ content?: string }> };
      const sysText = body.messages?.[0]?.content ?? "";

      if (body.stream) {
        const sse = [
          'data: {"choices":[{"delta":{"content":"### 1. 30 秒直觉\\n依赖图剪枝就像做菜只拿今天要用的食材。\\n### 2. 支撑当前论文\\n直接减少长程代理上下文噪声。"}}]}\n\n',
          "data: [DONE]\n\n",
        ].join("");
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: sse,
        });
        return;
      }

      if (sysText.includes("递归下钻")) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    nodes: [
                      {
                        id: "sub-attn",
                        type: "concept",
                        depth: 2,
                        title_zh: "缩放点积注意力复杂度",
                        title_en: "Scaled Dot-Product Attention Complexity",
                        summary: "标准自注意力的 O(n^2) 显存与计算瓶颈。",
                        prerequisite_why: "解释为何长窗口必须做子图压缩。",
                        key_formula: "\\text{Attn}(Q,K,V)=\\text{softmax}(QK^T/\\sqrt{d})V",
                        self_check_question: "序列长度翻倍时注意力计算量增加几倍？",
                        tags: ["Attention"],
                      },
                    ],
                    edges: [
                      {
                        from: "sub-attn",
                        to: "c-graph",
                        relation: "requires_math",
                        label: "数学根因",
                        causal_note: "二次复杂度催生了子图预算压缩",
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        });
        return;
      }

      // Initial 4-step Agent hypothesis response
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  nodes: [
                    {
                      id: "c-graph",
                      type: "concept",
                      depth: 1,
                      title_zh: "仓库依赖图受预算子图选择",
                      title_en: "Budgeted Subgraph Selection on Repo Dependency Graph",
                      summary: "将上下文筛选建模为带预算约束的图节点召回问题。",
                      prerequisite_why: "本文第 2 节核心算法直接建立在此形式化之上。",
                      tags: ["Graph", "Context"],
                    },
                    {
                      id: "p-lost",
                      type: "paper",
                      depth: 2,
                      title_zh: "Lost in the Middle：长上下文退化",
                      title_en: "Lost in the Middle: How Language Models Use Long Contexts",
                      summary: "揭示长上下文中段信息召回显著下降。",
                      prerequisite_why: "解释为何单纯扩窗无法解决长程编码代理退化。",
                      year: "2023",
                      search_query: "Lost in the Middle How Language Models Use Long Contexts",
                      tags: ["Long Context"],
                    },
                  ],
                  edges: [
                    {
                      from: "p-lost",
                      to: "c-graph",
                      relation: "replaces_bottleneck",
                      label: "动机来源",
                      causal_note: "针对中段遗忘瓶颈提出图压缩",
                    },
                    {
                      from: "c-graph",
                      to: "target:2512.01234",
                      relation: "builds_on",
                      label: "核心机制",
                      causal_note: "RepoGraph-R1 的核心压缩模块",
                    },
                  ],
                }),
              },
            },
          ],
        }),
      });
    });

    // Mock Semantic Scholar verification API
    await page.route("https://api.semanticscholar.org/graph/v1/paper/search**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [
            {
              title: "Lost in the Middle: How Language Models Use Long Contexts",
              year: 2023,
              citationCount: 1850,
              externalIds: { ArXiv: "2307.03172" },
              url: "https://arxiv.org/abs/2307.03172",
              abstract: "Language models struggle to access relevant information in the middle of long contexts.",
            },
          ],
        }),
      });
    });

    // Configure mocked BYOK in Settings
    await page.goto("/#/settings");
    await page.getByTestId("settings-api-base-url").fill("https://mock-agent.local/v1");
    await page.getByTestId("settings-api-key").fill("mock-agent-key");
    await page.getByTestId("settings-model").fill("mock-agent-model");
    await page.getByTestId("settings-save-btn").click();
    await expect(page.getByTestId("settings-save-btn")).toContainText("已保存");

    // Launch Prerequisite Knowledge Tree from unified 「排版 → 工具」 drawer
    await page.goto("/#/paper/2512.01234");
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-tab-tools").click();
    await page.getByTestId("reader-goto-map-btn").click();

    await expect(page.getByTestId("agent-step-timeline")).toBeVisible();
    await expect(page.getByTestId("map-node")).toHaveCount(3);
    await expect(page.getByTestId("map-notice")).toContainText("1/1 篇论文经 arXiv/S2 实证校验");

    // Click verified paper node and verify S2 citation badge + import button
    await page.locator('[data-testid="map-node"][data-node-id="p-lost"]').click();
    await expect(page.getByTestId("map-node-detail")).toContainText("arXiv/S2 已校验");
    await expect(page.getByTestId("map-node-detail")).toContainText("1,850");
    await expect(page.getByTestId("map-import-paper-btn")).toBeVisible();

    // Click concept node -> recursive drill-down adds 4th node
    await page.locator('[data-testid="map-node"][data-node-id="c-graph"]').click();
    await page.getByTestId("map-drilldown-btn").click();
    await expect(page.getByTestId("map-node")).toHaveCount(4);

    // Stream causal explanation for the concept node
    await page.getByTestId("map-explain-node-btn").click();
    await expect(page.getByTestId("map-node-explanation")).toContainText("依赖图剪枝就像做菜");
    expect(llmCallCount).toBeGreaterThanOrEqual(3);
  });

  test("9. Default light theme, date mission ribbon, and AI Workspace Command Drawer", async ({
    page,
  }) => {
    await page.goto("/#/");

    // Default theme is Light bright reading theme (v3.5+)
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Date Mission Ribbon + Full Calendar Jump + 30d time-scale tab
    await expect(page.getByTestId("date-mission-ribbon")).toBeVisible();
    await expect(page.getByTestId("feed-tab-month")).toBeVisible();
    await page.getByTestId("date-calendar-toggle").click();
    await expect(page.getByTestId("date-calendar-panel")).toBeVisible();
    await page.getByTestId("date-calendar-toggle").click();
    await expect(page.getByTestId("date-calendar-panel")).toBeHidden();
    const dateTiles = page.getByTestId("date-mission-tile");
    expect(await dateTiles.count()).toBeGreaterThanOrEqual(1);
    await expect(dateTiles.first()).toHaveAttribute("aria-pressed", "true");

    // Drawer starts hidden
    const drawer = page.getByTestId("agent-command-drawer");
    await expect(drawer).toBeHidden();

    // Open Top-Left Workspace & Navigation side-drawer
    await page.getByTestId("agent-drawer-trigger").click();
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("科研空间");
    await expect(drawer).toContainText("我的空间");

    // Zero horizontal overflow with drawer open on 390x844 and 375x812
    await assertNoHorizontalOverflow(page, "AgentDrawer 390x844");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "AgentDrawer 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Close drawer cleanly
    await page.getByTestId("agent-drawer-close").click();
    await expect(drawer).toBeHidden();

    // Multi-source channel defaults to "paper", feed title translate button defaults ON, & Weight Tuner HUD
    await expect(page.getByTestId("type-filter-paper")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("feed-translate-toggle")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("type-filter-all")).toBeVisible();
    await page.getByTestId("weight-tuner-toggle").click();
    await expect(page.getByTestId("weight-tuner-panel")).toBeVisible();
    await page.getByTestId("weight-preset-resonance").click();
    await assertNoHorizontalOverflow(page, "WeightTuner 390x844");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "WeightTuner 375x812");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("weight-tuner-toggle").click();
    await expect(page.getByTestId("weight-tuner-panel")).toBeHidden();

    // Tap card score pill to expand inline 5-factor breakdown drawer without leaving feed
    await page.getByTestId("paper-weighted-score").first().click();
    await expect(page.getByTestId("paper-score-breakdown").first()).toBeVisible();
    await page.getByTestId("paper-weighted-score").first().click();
    await expect(page.getByTestId("paper-score-breakdown")).toHaveCount(0);

    // Sticky header stays constant-height during scroll (zero vertical jitter/oscillation)
    const headerBefore = await page.locator("header").first().evaluate((el) => el.getBoundingClientRect().height);
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.waitForTimeout(150);
    const headerAfter = await page.locator("header").first().evaluate((el) => el.getBoundingClientRect().height);
    expect(Math.abs(headerAfter - headerBefore)).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));

    // Navigate to Learning Map via header button -> renders Bezier DAG canvas
    await page.getByTestId("nav-map").click();
    await expect(page.getByTestId("bezier-map-svg")).toBeVisible();
  });

  test("10. Unified 3-state Floating Agent Window controls live Feed & Theme UI in real time", async ({
    page,
  }) => {
    await page.goto("/#/");

    // Starts collapsed as draggable orb
    const orb = page.getByTestId("chat-fab");
    await expect(orb).toBeVisible();
    await expect(orb).toHaveAttribute("data-agent-state", "collapsed");

    // Tap orb -> opens non-blocking Half companion sheet
    await orb.click();
    const win = page.getByTestId("chat-drawer");
    await expect(win).toBeVisible();
    await expect(win).toHaveAttribute("data-agent-state", "half");
    await assertNoHorizontalOverflow(page, "FloatingAgent Half 390x844");

    // Send live UI control command -> Agent mutates Feed channel & Theme behind the floating window!
    await page
      .getByTestId("floating-agent-input")
      .fill("切开源频道按跨源爆款排，并切换护眼模式");
    await page.getByTestId("floating-agent-send-btn").click();

    await expect(page.getByTestId("agent-tool-trace").first()).toBeVisible();
    await expect(page.getByTestId("agent-ui-action-pill").first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
    await expect(page.getByTestId("type-filter-repo")).toHaveAttribute("aria-pressed", "true");

    // Expand to full 86vh deep chat & verify 375x812 zero overflow
    await page.getByTestId("floating-agent-resize-btn").click();
    await expect(win).toHaveAttribute("data-agent-state", "expanded");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "FloatingAgent Expanded 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Collapse cleanly back to orb
    await page.getByTestId("floating-agent-collapse-btn").click();
    await expect(win).toBeHidden();
    await expect(orb).toBeVisible();
  });

  test("11. Research Studio (/studio) manages sources, topics, YAML export, and Agent undo with Dexie v4 persistence", async ({
    page,
  }) => {
    await page.goto("/#/");
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await expect(page.getByTestId("paper-fulltext-badge").first()).toBeVisible();

    // Navigate to Research Studio via header button
    await page.getByTestId("nav-studio").click();
    await expect(page.getByTestId("studio-sources-panel")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Studio Sources 390x844");

    // Add a custom HTTPS RSS source & verify it persists in Dexie v4
    await page.getByTestId("studio-add-source-btn").click();
    await page.getByTestId("studio-source-name-input").fill("Anthropic Research");
    await page.getByTestId("studio-source-value-input").fill("https://www.anthropic.com/news/rss.xml");
    await page.getByTestId("studio-source-save-btn").click();
    await expect(page.getByTestId("studio-sources-panel")).toContainText("Anthropic Research");

    // Export YAML and confirm custom RSS is present in valid YAML
    await page.getByTestId("studio-export-yaml-btn").click();
    await expect(page.getByTestId("studio-yaml-textarea")).toHaveValue(/anthropic\.com\/news\/rss\.xml/);

    // Switch to Topics tab on /space, add a mute rule matching one fixture paper ("RepoGraph"), verify Feed hides it
    await page.getByTestId("space-tab-topics").click();
    await expect(page.getByTestId("studio-topics-panel")).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Space Topics 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByTestId("studio-add-topic-btn").click();
    await page.getByTestId("studio-polarity-mute").click();
    await page.getByTestId("studio-topic-label-input").fill("Mute RepoGraph");
    await page.getByTestId("studio-topic-keywords-input").fill("repograph");
    await page.getByTestId("studio-topic-save-btn").click();
    await expect(page.getByTestId("studio-topics-panel")).toContainText("Mute RepoGraph");

    // Return to Feed -> policy filter banner reports muted item and persists across reload;
    // multi-source channel & time tab selection also persists across reload
    await page.goto("/#/");
    await expect(page.getByTestId("feed-policy-filter-banner")).toBeVisible();
    await expect(page.getByTestId("feed-policy-filter-banner")).toContainText("屏蔽词 1 条");
    await page.getByTestId("type-filter-all").click();
    await page.getByTestId("feed-tab-trending").click();
    await page.reload();
    await expect(page.getByTestId("feed-policy-filter-banner")).toContainText("屏蔽词 1 条");
    await expect(page.getByTestId("type-filter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("feed-tab-trending")).toHaveAttribute("aria-selected", "true");

    // Use Floating Agent to add a boost topic, then click inline Undo button
    await page.getByTestId("chat-fab").click();
    await page.getByTestId("floating-agent-input").fill("把 RLVR 加入关注主题，权重 4.5倍");
    await page.getByTestId("floating-agent-send-btn").click();
    await expect(page.getByTestId("agent-undo-btn").first()).toBeVisible();
    await page.getByTestId("agent-undo-btn").first().click();
    await expect(page.getByTestId("agent-ui-action-pill").first()).toContainText("已撤销");
  });

  test("12. Phase 2 Notes Studio captures paragraph quick-quotes, topic notes with #tags/[[paperId]], search & persistence", async ({
    page,
  }) => {
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("paragraph-quote-btn").first()).toBeVisible();

    // Tap quick-quote button on a body paragraph -> toast appears
    await page.getByTestId("paragraph-quote-btn").first().click();
    await expect(page.getByTestId("reader-quote-toast")).toBeVisible();

    // Navigate to Notes Studio -> captured highlight is visible
    await page.goto("/#/studio?tab=notes");
    await expect(page.getByTestId("studio-notes-panel")).toBeVisible();
    await expect(page.getByTestId("studio-note-card").first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "Studio Notes 390x844");

    // Create standalone topic note with #tag and [[paperId]] bidirectional reference
    await page.getByTestId("studio-add-note-btn").click();
    await page.getByTestId("studio-note-title-input").fill("Context Graph Insights");
    await page
      .getByTestId("studio-note-body-input")
      .fill("Graph pruning beats naive truncation #agent [[2512.01234]]");
    await page.getByTestId("studio-note-save-btn").click();
    await expect(page.getByTestId("studio-notes-panel")).toContainText("Context Graph Insights");

    // Search + reload persistence + 375x812 zero overflow
    await page.reload();
    await page.getByTestId("studio-notes-search").fill("Graph pruning");
    await expect(page.getByTestId("studio-note-card")).toHaveCount(1);
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Studio Notes 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Click [[2512.01234]] wikilink -> jumps directly back to ReaderPage
    await page.getByTestId("studio-note-wikilink-2512.01234").first().click();
    await expect(page).toHaveURL(/#\/paper\/2512\.01234/);
    await expect(page.getByTestId("reader-title-zh")).toBeVisible();
  });

  test("13. Phase 3 Reading Telemetry manages Later queue, 30d heatmap, Done transition, Weekly Digest & Agent manage_reading", async ({
    page,
  }) => {
    await page.goto("/#/");
    const firstCard = page.getByTestId("paper-card").first();
    await expect(firstCard).toBeVisible();
    // Feed cards intentionally omit inline history/later & bookmark icon clutter
    await expect(page.getByTestId("later-queue-btn")).toHaveCount(0);
    await expect(page.getByTestId("bookmark-btn")).toHaveCount(0);

    const targetPaperId = (await firstCard.getAttribute("data-paper-id")) ?? "";
    expect(targetPaperId.length).toBeGreaterThan(0);

    // Enqueue target paper into Later queue via Floating Agent offline manage_reading
    await page.getByTestId("chat-fab").click();
    await page.getByTestId("floating-agent-input").fill(`把 ${targetPaperId} 加入稍后读`);
    await page.getByTestId("floating-agent-send-btn").click();
    await expect(page.getByTestId("chat-drawer")).toContainText("已更新阅读队列");
    await page.getByTestId("floating-agent-collapse-btn").click();

    // Navigate to Reading Studio -> verify 30-day heatmap & Later queue item
    await page.goto("/#/studio?tab=reading");
    await expect(page.getByTestId("reading-panel")).toBeVisible();
    await expect(page.getByTestId("reading-heatmap-grid")).toBeVisible();
    await expect(page.getByTestId("reading-heatmap-cell")).toHaveCount(30);
    await expect(
      page.locator(`[data-testid="reading-queue-item"][data-paper-id="${targetPaperId}"]`),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page, "Studio Reading 390x844");

    // Transition Later -> Done & verify persistence across reload
    await page.getByTestId("reading-mark-done-btn").first().click();
    await page.getByTestId("reading-filter-done").click();
    await expect(
      page.locator(`[data-testid="reading-queue-item"][data-paper-id="${targetPaperId}"]`),
    ).toBeVisible();

    await page.reload();
    await page.getByTestId("reading-filter-done").click();
    await expect(
      page.locator(`[data-testid="reading-queue-item"][data-paper-id="${targetPaperId}"]`),
    ).toBeVisible();

    // Generate Weekly Research Digest & verify zero overflow on 375x812
    await page.getByTestId("reading-weekly-digest-btn").click();
    const digestPreview = page.getByTestId("reading-weekly-digest-preview");
    await expect(digestPreview).toBeVisible();
    await expect(digestPreview).toContainText("本周研究简报");
    await expect(digestPreview).toContainText(targetPaperId);
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Studio Reading Digest 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Invoke Floating Agent "生成本周研究简报" -> executes manage_reading tool offline
    await page.getByTestId("chat-fab").click();
    await page.getByTestId("floating-agent-input").fill("生成本周研究简报");
    await page.getByTestId("floating-agent-send-btn").click();
    await expect(page.getByTestId("chat-drawer")).toContainText("本周研究简报");
    await expect(page.getByTestId("chat-drawer")).toContainText(targetPaperId);
  });

  test("14. v3.0 Milestone A: Workspace switcher, Researcher Onboarding Wizard & strict AI/Medicine isolation", async ({
    page,
  }) => {
    await page.goto("/#/");
    await expect(page.getByTestId("paper-card")).toHaveCount(5);
    // Default ai-cs workspace NEVER triggers onboarding modal
    await expect(page.getByTestId("researcher-onboarding-modal")).toBeHidden();
    await assertNoHorizontalOverflow(page, "Feed AI/CS with Switcher 390x844");

    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Feed AI/CS with Switcher 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Switch to Medicine workspace via Drawer -> Researcher Onboarding Wizard pops up automatically
    await page.getByTestId("agent-drawer-trigger").click();
    await expect(page.getByTestId("agent-command-drawer")).toBeVisible();
    await page.getByTestId("drawer-workspace-medicine").click();

    const modal = page.getByTestId("researcher-onboarding-modal");
    await expect(modal).toBeVisible();
    await assertNoHorizontalOverflow(page, "Onboarding Modal 390x844");

    // Expand optional discipline source pack, select medical AI subfield & add custom keywords CAR-T, GLP-1
    await page.getByTestId("onboarding-subfields-toggle").click();
    await page.getByTestId("onboarding-subfield-medical-ai").click();
    await page.getByTestId("onboarding-keywords-input").fill("CAR-T, GLP-1");
    await page.getByTestId("onboarding-complete-btn").click();
    await expect(modal).toBeHidden();

    // Reload -> onboardingCompleted persists in Dexie (does NOT re-pop!)
    await page.reload();
    await expect(page.getByTestId("agent-drawer-trigger")).toContainText("医学");
    await expect(page.getByTestId("researcher-onboarding-modal")).toBeHidden();

    // Verify CAR-T custom topic exists in Medicine Space Topics (/studio?tab=topics redirects to /space?tab=topics)
    await page.goto("/#/studio?tab=topics");
    await expect(page.getByTestId("studio-topics-panel")).toBeVisible();
    await expect(page.getByTestId("studio-topics-panel")).toContainText("CAR-T");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Space Medicine Topics 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Switch back to AI/CS -> CAR-T MUST NOT leak into AI/CS topics, and 5 AI papers remain intact
    await page.goto("/#/");
    await page.getByTestId("agent-drawer-trigger").click();
    await page.getByTestId("drawer-workspace-ai-cs").click();
    await expect(page.getByTestId("paper-card")).toHaveCount(5);

    await page.goto("/#/space?tab=topics");
    await expect(page.getByTestId("studio-topics-panel")).not.toContainText("CAR-T");
  });

  test("15. v3.0 Milestone B: Medical EBM Feed filters, PICO Study Card, quick-quote isolation & zero overflow", async ({
    page,
  }) => {
    await page.goto("/#/");
    await page.getByTestId("agent-drawer-trigger").click();
    await page.getByTestId("drawer-workspace-medicine").click();
    await expect(page.getByTestId("researcher-onboarding-modal")).toBeVisible();
    await page.getByTestId("onboarding-complete-btn").click();
    await expect(page.getByTestId("researcher-onboarding-modal")).toBeHidden();

    // Medical Feed renders offline biomedical seed items with clinical EBM badges
    const medCards = page.getByTestId("paper-card");
    await expect(medCards).toHaveCount(6);
    await expect(page.getByTestId("paper-clinical-badge").first()).toBeVisible();
    await assertNoHorizontalOverflow(page, "Medicine Feed 390x844");

    // Filter to RCT / Meta only -> 2 Level I trials/meta-analyses
    await page.getByTestId("clinical-filter-rct_meta").click();
    await expect(medCards).toHaveCount(2);

    // Open Semaglutide HFpEF Phase 3 RCT -> verify collapsed PICO header expands cleanly to 4-quadrant card, n = 1,248 & HR 0.72
    await page.locator('[data-testid="paper-card"][data-paper-id="pmid-39601234"]').click();
    await expect(page.getByTestId("clinical-study-card")).toBeVisible();
    await expect(page.getByTestId("clinical-evidence-pill")).toContainText("Level I");
    await expect(page.getByTestId("clinical-sample-size")).toContainText("n = 1,248");
    await page.getByTestId("clinical-study-card-toggle").click();
    await expect(page.getByTestId("clinical-primary-endpoint")).toContainText("HR 0.72");
    await expect(page.getByTestId("clinical-pico-p")).toBeVisible();
    await expect(page.getByTestId("clinical-pico-i")).toBeVisible();
    await expect(page.getByTestId("clinical-pico-c")).toBeVisible();
    await expect(page.getByTestId("clinical-pico-o")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Medicine Reader 390x844");

    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Medicine Reader 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Capture a paragraph quick-quote in Medicine workspace
    await page.getByTestId("paragraph-quote-btn").first().click();
    await expect(page.getByTestId("reader-quote-toast")).toBeVisible();

    // Verify highlight exists in Medicine Notes Library, and does NOT leak to AI/CS Notes Library
    await page.goto("/#/studio?tab=notes");
    await expect(page.getByTestId("studio-note-card")).toHaveCount(1);
    await page.goto("/#/");
    await page.getByTestId("agent-drawer-trigger").click();
    await page.getByTestId("drawer-workspace-ai-cs").click();
    await page.goto("/#/library?tab=notes");
    await expect(page.getByTestId("studio-note-card")).toHaveCount(0);
  });

  test("16. v3.0 Milestone C: Built-in Agent Permission Guard, inline Approval Card (deny & allow_once) & Audit Log Undo", async ({
    page,
  }) => {
    await page.goto("/#/studio?tab=permissions");
    await expect(page.getByTestId("studio-permissions-panel")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Studio Permissions 390x844");

    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Studio Permissions 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Switch L2_WRITE to 'ask' (每次确认)
    await page.getByTestId("perm-tier-L2_WRITE-ask").click();
    await expect(page.getByTestId("perm-tier-L2_WRITE-ask")).toHaveAttribute("aria-pressed", "true");

    // Open Floating Agent & request a L2_WRITE topic mutation -> Approval Card must appear inline
    await page.getByTestId("chat-fab").click();
    await page.getByTestId("floating-agent-input").fill("把 GLP-1 加入关注主题，权重 4.5倍");
    await page.getByTestId("floating-agent-send-btn").click();

    const approvalCard = page.getByTestId("agent-approval-card");
    await expect(approvalCard).toBeVisible();
    await page.getByTestId("agent-approve-deny-btn").click();
    await expect(approvalCard).toBeHidden();
    await expect(page.getByTestId("chat-drawer")).toContainText("PERMISSION_DENIED");

    // Verify audit log recorded 'denied'
    await expect(
      page.locator('[data-testid="agent-audit-log-item"][data-decision="denied"]').first(),
    ).toBeVisible();

    // Re-send & click '仅本次允许' (allow_once) -> executes & logs 'approved_once' with 1-click Undo
    await page.getByTestId("floating-agent-input").fill("把 GLP-1 加入关注主题，权重 4.5倍");
    await page.getByTestId("floating-agent-send-btn").click();
    await expect(approvalCard).toBeVisible();
    await page.getByTestId("agent-approve-once-btn").click();
    await expect(approvalCard).toBeHidden();

    // Collapse floating agent so we can click Audit Log Undo cleanly
    await page.getByTestId("floating-agent-collapse-btn").click();
    const approvedRow = page
      .locator('[data-testid="agent-audit-log-item"][data-decision="approved_once"]')
      .first();
    await expect(approvedRow).toBeVisible();
    await approvedRow.getByTestId("audit-undo-btn").click();
    await expect(approvedRow).toContainText("已撤销");
  });

  test("17. Game-Style Long-Press Send Skill Bubble Board, Pin-to-Tap & Draft Fusion", async ({
    page,
  }) => {
    await page.goto("/#/");
    await page.getByTestId("chat-fab").click();
    await expect(page.getByTestId("chat-drawer")).toBeVisible();

    const sendBtn = page.getByTestId("floating-agent-send-btn");
    const box = await sendBtn.boundingBox();
    expect(box).toBeTruthy();

    // Long-press Send (>=300ms) opens Skill Bubble Board
    await sendBtn.dispatchEvent("pointerdown", {
      pointerId: 1,
      clientX: box!.x + box!.width / 2,
      clientY: box!.y + box!.height / 2,
      button: 0,
      isPrimary: true,
    });
    await page.waitForTimeout(380);
    const board = page.getByTestId("agent-skill-bubble-board");
    await expect(board).toBeVisible();

    // Extended hold (~600ms+): Android WebView fires contextmenu & pointercancel — board must STAY visible!
    await sendBtn.dispatchEvent("contextmenu");
    await sendBtn.dispatchEvent("pointercancel", { pointerId: 1 });
    await page.waitForTimeout(160);
    await sendBtn.dispatchEvent("contextmenu");
    await expect(board).toBeVisible();
    await assertNoHorizontalOverflow(page, "SkillBubbleBoard 390x844");

    // Release in place keeps board pinned for comfortable tapping
    await sendBtn.dispatchEvent("pointerup", {
      pointerId: 1,
      clientX: box!.x + box!.width / 2,
      clientY: box!.y + box!.height / 2,
      button: 0,
      isPrimary: true,
    });
    await expect(board).toBeVisible();

    // Tap a prefill skill bubble with empty draft -> prefills composer input
    await page.getByTestId("skill-bubble-skill-search-images").click();
    await expect(board).toBeHidden();
    await expect(page.getByTestId("floating-agent-input")).toHaveValue("搜图：");

    // Draft fusion: type keyword, reopen board, tap mindmap/search skill -> fuses & casts
    await page.getByTestId("floating-agent-input").fill("MLA");
    await sendBtn.dispatchEvent("pointerdown", {
      pointerId: 2,
      clientX: box!.x + box!.width / 2,
      clientY: box!.y + box!.height / 2,
      button: 0,
      isPrimary: true,
    });
    await page.waitForTimeout(380);
    await expect(board).toBeVisible();
    await sendBtn.dispatchEvent("pointerup", {
      pointerId: 2,
      clientX: box!.x + box!.width / 2,
      clientY: box!.y + box!.height / 2,
      button: 0,
      isPrimary: true,
    });
    await page.getByTestId("skill-bubble-skill-search-images").click();
    await expect(board).toBeHidden();
    await expect(page.getByTestId("agent-tool-trace").first()).toBeVisible();
  });

  test("18. Chat Window IME Safety & Bottom-Anchored Drag-to-Top Fullscreen / Collapse UX", async ({
    page,
  }) => {
    await page.goto("/#/");
    await page.getByTestId("chat-fab").click();
    const drawer = page.getByTestId("chat-drawer");
    await expect(drawer).toHaveAttribute("data-agent-state", "half");

    // 1. IME CJK composing Enter & Android keyCode 229 must NEVER prematurely submit
    const input = page.getByTestId("floating-agent-input");
    await input.fill("正在输入中文拼音");
    await input.evaluate((el) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      const ev229 = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      Object.defineProperty(ev229, "keyCode", { value: 229 });
      el.dispatchEvent(ev229);
    });
    await expect(input).toHaveValue("正在输入中文拼音");
    await expect(page.getByTestId("agent-tool-trace")).toHaveCount(0);

    // 2. Drag handle upward past 76vh -> HUD pill shows expand prompt & snaps bottom-anchored fullscreen
    const handle = page.getByTestId("chat-drawer-drag-handle");
    const hBox = await handle.boundingBox();
    expect(hBox).toBeTruthy();
    const startX = hBox!.x + hBox!.width / 2;
    const startY = hBox!.y + hBox!.height / 2;

    await handle.dispatchEvent("pointerdown", { pointerId: 10, clientX: startX, clientY: startY, isPrimary: true });
    await handle.dispatchEvent("pointermove", { pointerId: 10, clientX: startX, clientY: startY - 280, isPrimary: true });
    await expect(page.getByTestId("chat-drag-feedback-pill")).toContainText("全屏");
    await handle.dispatchEvent("pointerup", { pointerId: 10, clientX: startX, clientY: startY - 280, isPrimary: true });

    await expect(drawer).toHaveAttribute("data-agent-state", "expanded");
    const expandedBox = await drawer.boundingBox();
    expect(expandedBox).toBeTruthy();
    expect(Math.abs(expandedBox!.y + expandedBox!.height - 844)).toBeLessThanOrEqual(3);
    await expect(page.getByTestId("floating-agent-resize-btn")).toContainText("半屏");

    // 3. Pull DOWN gently (~125px) from fullscreen via Header bar -> MUST exit fullscreen cleanly back to half!
    const header = page.getByTestId("chat-drawer-header");
    const hdrBox = await header.boundingBox();
    expect(hdrBox).toBeTruthy();
    const hx = hdrBox!.x + hdrBox!.width * 0.56;
    const hy = hdrBox!.y + hdrBox!.height / 2;
    await header.dispatchEvent("pointerdown", { pointerId: 12, clientX: hx, clientY: hy, isPrimary: true });
    await header.dispatchEvent("pointermove", { pointerId: 12, clientX: hx, clientY: hy + 125, isPrimary: true });
    await expect(page.getByTestId("chat-drag-feedback-pill")).toContainText("切回半屏");
    await header.dispatchEvent("pointerup", { pointerId: 12, clientX: hx, clientY: hy + 125, isPrimary: true });
    await expect(drawer).toHaveAttribute("data-agent-state", "half");
    await expect
      .poll(async () => (await drawer.boundingBox())?.height ?? 999)
      .toBeLessThan(560);

    // 4. Android Back hook (__paperPulseHandleBack) cleanly steps expanded -> half -> collapsed
    await page.getByTestId("floating-agent-resize-btn").click();
    await expect(drawer).toHaveAttribute("data-agent-state", "expanded");
    const back1 = await page.evaluate(() => (window as unknown as { __paperPulseHandleBack?: () => boolean }).__paperPulseHandleBack?.());
    expect(back1).toBe(true);
    await expect(drawer).toHaveAttribute("data-agent-state", "half");
    const back2 = await page.evaluate(() => (window as unknown as { __paperPulseHandleBack?: () => boolean }).__paperPulseHandleBack?.());
    expect(back2).toBe(true);
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId("chat-fab")).toBeVisible();

    // 5. Re-open & drag downward past collapse zone -> closes cleanly
    await page.getByTestId("chat-fab").click();
    await expect(drawer).toHaveAttribute("data-agent-state", "half");
    const hBox2 = await handle.boundingBox();
    expect(hBox2).toBeTruthy();
    const sy2 = hBox2!.y + hBox2!.height / 2;
    await handle.dispatchEvent("pointerdown", { pointerId: 11, clientX: startX, clientY: sy2, isPrimary: true });
    await handle.dispatchEvent("pointermove", { pointerId: 11, clientX: startX, clientY: sy2 + 340, isPrimary: true });
    await expect(page.getByTestId("chat-drag-feedback-pill")).toContainText("收起");
    await handle.dispatchEvent("pointerup", { pointerId: 11, clientX: startX, clientY: sy2 + 340, isPrimary: true });

    await expect(drawer).toBeHidden();
    await expect(page.getByTestId("chat-fab")).toBeVisible();
  });

  test("19. Functional Pages UX: Light-Theme Contrast, 2-Tap Cache Clear Confirm & Studio Lab Panel", async ({
    page,
  }) => {
    // Space Config General tab: 2-tap cache clear confirmation + ActionToast feedback
    await page.goto("/#/space?tab=general");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await assertNoHorizontalOverflow(page, "Space General 390x844");

    await page.getByRole("button", { name: "清空本空间缓存" }).click();
    await expect(page.getByText(/确认清空.*缓存/)).toBeVisible();
    await page.getByRole("button", { name: "清空", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("已清空");

    // Studio Lab tab renders all 6 visual/experimental templates cleanly on light theme & 375px width
    await page.goto("/#/studio?tab=lab");
    await expect(page.getByText("思维导图视图")).toBeVisible();
    await expect(page.getByText("架构/SVG 画布")).toBeVisible();
    await assertNoHorizontalOverflow(page, "Studio Lab 390x844");
    await page.setViewportSize({ width: 375, height: 812 });
    await assertNoHorizontalOverflow(page, "Studio Lab 375x812");
    await page.setViewportSize({ width: 390, height: 844 });

    // Seed an active filter_rank_rule into Dexie labExtensions -> verify FeedPage lab banner is 100% clickable:
    // expands rule details on tap, navigates via "管理", and vanishes immediately on 1-tap "停用"!
    await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("hf-paper-pulse-db");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const idb = req.result;
          const tx = idb.transaction("labExtensions", "readwrite");
          tx.objectStore("labExtensions").put({
            id: "lab-test-rule-1",
            workspaceId: "ai-cs",
            kind: "filter_rank_rule",
            name: "高分代码加权规则",
            description: "含代码高分论文置顶",
            enabled: true,
            pinnedTo: "none",
            version: 1,
            payload: {
              kind: "filter_rank_rule",
              match: "all",
              conditions: [{ field: "relevance_score", op: ">=", value: 7 }],
              effect: { boost: 1.5, pinTop: true },
            },
            history: [],
            circuitBreaker: { consecutiveErrors: 0, trippedAt: null, lastError: null },
            createdAt: Date.now(),
            updatedAt: Date.now(),
            deletedAt: null,
          });
          tx.oncomplete = () => {
            idb.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });

    await page.goto("/#/");
    const labSlot = page.getByTestId("feed-lab-slot");
    await expect(labSlot).toBeVisible();
    await page.getByTestId("feed-lab-toggle-btn").click();
    await expect(labSlot).toContainText("高分代码加权规则");
    await page.getByTestId("feed-lab-manage-btn").click();
    await expect(page).toHaveURL(/#\/studio\?tab=lab/);
    await page.goto("/#/");
    await expect(labSlot).toBeVisible();
    await page.getByTestId("feed-lab-disable-all-btn").click();
    await expect(labSlot).toBeHidden();
  });

  test("20. End-to-End Agent Tool-Calling Reliability: 422->tool_calls Fallback, LaTeX JSON Repair, Diagram/SVG Export, Self-Correction & Prose Recovery", async ({
    page,
  }) => {
    const mockApiUrl = "https://mock-llm.example.com/v1";
    let callIdx = 0;
    const seenRequestBodies: Array<Record<string, unknown>> = [];

    await page.route(`${mockApiUrl}/chat/completions`, async (route) => {
      callIdx += 1;
      const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
      seenRequestBodies.push(body);

      // Turn 1, Call 1: Simulate provider rejecting response_format: json_object with HTTP 422
      if (callIdx === 1) {
        await route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ error: { message: "response_format json_object unsupported" } }),
        });
        return;
      }

      // Turn 1, Call 2: Retry without response_format returns OpenAI native tool_calls with tool:action syntax
      if (callIdx === 2) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      function: {
                        name: "manage_topics:add_mute",
                        arguments: JSON.stringify({ label: "crypto", muteBehavior: "demote" }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        });
        return;
      }

      // Turn 1, Call 3: Unescaped LaTeX backslashes + trailing comma + mindmap & svg_canvas ui_blocks
      if (callIdx === 3) {
        const rawBrokenLatexJson = [
          "{",
          '  "thought": "已完成屏蔽规则写入，推导 \\alpha + \\sum_{i=1}^n \\underline{x}_i",',
          '  "final_answer": "已将 **crypto** 设为降权沉底（公式：$\\alpha + \\beta$），并生成思维导图与矢量图。",',
          '  "ui_blocks": [',
          '    { "type": "mindmap", "title": "Agent 修复链路", "root": { "label": "Agent 可靠性", "children": [{ "label": "JSON 修复" }, { "label": "工具自纠错" }] } },',
          '    { "type": "svg_canvas", "title": "架构示意", "width": 320, "height": 120, "elements": [{ "kind": "rect", "x": 16, "y": 20, "width": 120, "height": 60, "fill": "#2563eb" }, { "kind": "text", "x": 76, "y": 55, "text": "ReAct OK", "fill": "#ffffff", "anchor": "middle" }] },',
          "  ],",
          "}",
        ].join("\n");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ choices: [{ message: { content: rawBrokenLatexJson } }] }),
        });
        return;
      }

      // Turn 2, Call 4: Model emits an unknown tool -> Agent must feed TOOL_OBSERVATION error for self-correction
      if (callIdx === 4) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: "尝试调用不存在的工具",
                    action: "nonexistent_tool",
                    args: { query: "RepoGraph" },
                  }),
                },
              },
            ],
          }),
        });
        return;
      }

      // Turn 2, Call 5: Model self-corrects using legacy alias "search_papers" and stringified limit "3"
      if (callIdx === 5) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    thought: "改为合法工具检索本地论文",
                    action: "search_papers",
                    args: { query: "RepoGraph", limit: "3" },
                  }),
                },
              },
            ],
          }),
        });
        return;
      }

      // Turn 2, Call 6: Model returns plain Markdown prose (not JSON) -> Agent gracefully displays prose
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: "### 本地检索完成\n\n已定位论文 **RepoGraph-R1**，无需额外 JSON 包裹也可正常展示。",
              },
            },
          ],
        }),
      });
    });

    // Configure mock BYOK endpoint in Settings
    await page.goto("/#/settings");
    await page.getByTestId("settings-api-base-url").fill(mockApiUrl);
    await page.getByTestId("settings-api-key").fill("sk-mock-e2e-test-0001");
    await page.getByTestId("settings-model").fill("mock-agent-v1");
    await page.getByTestId("settings-save-btn").click();
    await expect(page.getByText("已保存")).toBeVisible();

    // Open Floating Agent in Agent mode & run Turn 1
    await page.goto("/#/");
    await page.getByTestId("chat-fab").click();
    await page.getByTestId("chat-mode-agent").click();
    await page.getByTestId("floating-agent-input").fill("降权屏蔽 crypto 并画修复链路思维导图");
    await page.getByTestId("floating-agent-send-btn").click();

    const chatDrawer = page.getByTestId("chat-drawer");
    await expect(chatDrawer).toContainText("已将 crypto 设为降权沉底");
    await expect(chatDrawer).toContainText("Agent 修复链路");
    await expect(chatDrawer).toContainText("架构示意");
    await expect(chatDrawer).not.toContainText("执行遇到异常");
    expect(seenRequestBodies[0]?.response_format).toBeTruthy();
    expect(seenRequestBodies[1]?.response_format).toBeUndefined();

    // Click SVG export button on rendered diagram & verify instant "已导出" confirmation feedback
    const downloadPromise = page.waitForEvent("download");
    const exportSvgBtn = chatDrawer.getByRole("button", { name: /SVG/i }).first();
    await exportSvgBtn.click();
    const dl = await downloadPromise;
    expect(dl.suggestedFilename()).toMatch(/\.svg$/i);
    await expect(chatDrawer).toContainText("已导出");

    // Run Turn 2: unknown tool -> self-correction -> legacy alias + string limit -> plain prose recovery
    await page.getByTestId("floating-agent-input").fill("查一下本地关于 RepoGraph 的论文");
    await page.getByTestId("floating-agent-send-btn").click();
    await expect(chatDrawer).toContainText("本地检索完成");
    await expect(chatDrawer).toContainText("RepoGraph-R1");
    await expect(chatDrawer).not.toContainText("执行遇到异常");
    expect(callIdx).toBe(6);

    // Verify Turn 1's muteBehavior='demote' actually persisted to Dexie Space Topics
    await page.getByTestId("floating-agent-collapse-btn").click();
    await page.goto("/#/space?tab=topics");
    await expect(page.getByTestId("studio-topics-panel")).toContainText("crypto");
    await expect(page.getByTestId("studio-topics-panel")).toContainText("降权");
  });

  test("21. Interface Language Switcher (Chinese / English) in Settings persists across reload and translates core UI", async ({
    page,
  }) => {
    await page.goto("/#/settings");
    await expect(page.getByTestId("settings-language-section")).toBeVisible();
    await expect(page.getByTestId("settings-page-title")).toHaveText("API 与设置");

    // Switch to English in Settings
    await page.getByTestId("settings-lang-en").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId("settings-page-title")).toHaveText("API & Settings");
    await assertNoHorizontalOverflow(page, "Settings EN 390x844");

    // Reload and confirm English preference persisted in IndexedDB
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId("settings-page-title")).toHaveText("API & Settings");

    // Feed renders English UI & English paper titles without overflow
    await page.goto("/#/");
    await expect(page.getByTestId("agent-drawer-trigger")).toContainText("AI / CS Research");
    await expect(page.getByTestId("feed-tab-today")).toContainText("Day");
    await expect(page.getByTestId("feed-unread-toggle")).toContainText("Unread");
    await assertNoHorizontalOverflow(page, "Feed EN 390x844");

    // Reader + unified Display popover render English controls cleanly with zero inline control clutter
    await page.goto("/#/paper/2512.01234");
    await expect(page.getByTestId("reader-back-btn")).toContainText("Feed");
    await expect(page.getByTestId("bilingual-control-bar")).toHaveCount(0);
    await page.getByTestId("toolbar-typography-btn").click();
    await expect(page.getByTestId("typography-popover")).toContainText("Translation");
    await expect(page.getByTestId("typography-bilingual-bilingual")).toHaveText("Bilingual");
    await expect(page.getByTestId("typography-tab-fulltext")).toContainText("Full Text");
    await expect(page.getByTestId("typography-tab-tools")).toContainText("Tools");
    await assertNoHorizontalOverflow(page, "Reader EN 390x844");

    // Drawer quick toggle switches cleanly back to Chinese
    await page.goto("/#/");
    await page.getByTestId("agent-drawer-trigger").click();
    await expect(page.getByTestId("agent-command-drawer")).toContainText("Workspaces");
    await page.getByTestId("drawer-lang-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByTestId("agent-command-drawer")).toContainText("科研空间");
  });

  test("22. Organized tag bar with counts/toggle/drawer and Feed scroll+filter memory when returning from Reader", async ({
    page,
  }) => {
    await page.goto("/#/");
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await expect(page.getByTestId("paper-fulltext-badge").first()).toBeVisible();

    // Switch to All tab so we have enough cards to scroll and test multiple tags
    await page.getByTestId("feed-tab-all").click();
    const initialCardCount = await page.getByTestId("paper-card").count();
    expect(initialCardCount).toBeGreaterThanOrEqual(3);

    // Pinned ALL chip stays visible; channel tag drawer opens cleanly and selects/clears tags
    const allChip = page.locator('[data-testid="tag-chip"][data-tag="全部"]');
    await expect(allChip).toHaveAttribute("aria-pressed", "true");

    const drawerToggle = page.getByTestId("tag-drawer-toggle");
    await drawerToggle.click();
    await expect(page.getByTestId("tag-drawer-panel")).toBeVisible();

    const firstTagChip = page.getByTestId("tag-drawer-chip").first();
    const tagLabel = (await firstTagChip.getAttribute("data-tag")) ?? "";
    expect(tagLabel.length).toBeGreaterThan(0);

    await firstTagChip.click();
    await expect(page.getByTestId("tag-drawer-panel")).toHaveCount(0);
    await expect(drawerToggle).toContainText(`#${tagLabel}`);

    // Clicking ALL clears the tag filter back to ALL
    await allChip.click();
    await expect(allChip).toHaveAttribute("aria-pressed", "true");

    // Scroll down in Feed, open a paper, scroll inside Reader, and navigate back -> exact card anchor & scrollY restored!
    const targetCard = page.getByTestId("paper-card").nth(3);
    const targetPaperId = (await targetCard.getAttribute("data-paper-id")) ?? "";
    expect(targetPaperId.length).toBeGreaterThan(0);
    await targetCard.scrollIntoViewIfNeeded();
    await page.waitForTimeout(80);
    const scrollBeforeOpen = await page.evaluate(() => Math.round(window.scrollY));
    expect(scrollBeforeOpen).toBeGreaterThan(100);
    const cardTopBefore = await targetCard.evaluate((el) => Math.round(el.getBoundingClientRect().top));

    await targetCard.click();
    await expect(page.getByTestId("reader-back-btn")).toBeVisible();
    // Scroll down inside Reader so window.scrollY changes completely before returning
    await page.evaluate(() => window.scrollTo(0, 600));
    await page.waitForTimeout(60);

    await page.getByTestId("reader-back-btn").click();
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await expect(page.getByTestId("feed-tab-all")).toHaveAttribute("aria-selected", "true");
    // Wait past the 280ms settle guard to confirm nothing snaps back to 0!
    await page.waitForTimeout(360);
    const scrollAfterBack = await page.evaluate(() => Math.round(window.scrollY));
    expect(scrollAfterBack).toBeGreaterThan(100);
    const cardTopAfter = await page
      .locator(`[data-paper-id="${targetPaperId}"]`)
      .evaluate((el) => Math.round(el.getBoundingClientRect().top));
    expect(Math.abs(cardTopAfter - cardTopBefore)).toBeLessThanOrEqual(32);

    // Hardware back (popstate) must also restore exact card position
    await page.locator(`[data-paper-id="${targetPaperId}"]`).click();
    await expect(page.getByTestId("reader-back-btn")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await page.waitForTimeout(360);
    const scrollAfterPopstate = await page.evaluate(() => Math.round(window.scrollY));
    expect(scrollAfterPopstate).toBeGreaterThan(100);

    // Scrolling back to top (0) and opening the first card must remember 0 (NOT snap back to old scrollY!)
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(80);
    await page.getByTestId("paper-card").first().click();
    await expect(page.getByTestId("reader-back-btn")).toBeVisible();
    await page.getByTestId("reader-back-btn").click();
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await page.waitForTimeout(360);
    const scrollAfterTopReturn = await page.evaluate(() => Math.round(window.scrollY));
    expect(scrollAfterTopReturn).toBeLessThanOrEqual(20);
  });

  test("23. Unfetchable / abstract-only medicine paper surfaces direct legal OA mirror links (Europe PMC / OpenAlex / CORE / Unpaywall / PubScholar / ChinaXiv / NSFC-OR / SinoMed)", async ({
    page,
  }) => {
    // Switch to Medicine workspace via Drawer & complete onboarding
    await page.goto("/#/");
    await expect(page.getByTestId("paper-card").first()).toBeVisible();
    await page.getByTestId("agent-drawer-trigger").click();
    await expect(page.getByTestId("agent-command-drawer")).toBeVisible();
    await page.getByTestId("drawer-workspace-medicine").click();

    const onboardingModal = page.getByTestId("researcher-onboarding-modal");
    if (await onboardingModal.isVisible().catch(() => false)) {
      await page.getByTestId("onboarding-complete-btn").click();
      await expect(onboardingModal).toBeHidden();
    }

    await expect(page.getByTestId("paper-card").first()).toBeVisible();

    // Medicine fixture includes a non-OA abstract-only card with mirror-fallback badge
    const mirrorCard = page.getByTestId("paper-card").filter({
      has: page.getByTestId("paper-mirror-fallback-badge"),
    });
    expect(await mirrorCard.count()).toBeGreaterThan(0);
    await mirrorCard.first().click();

    // Native Reader排版 stays front-and-center (never hidden behind an external link hub)
    await expect(page.getByTestId("reader-markdown")).toBeVisible({ timeout: 8000 });

    // Edge-to-edge full-screen-width verification for Study Card, Clinical PICO Card, and Bilingual Bubbles on mobile
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-bilingual-bilingual").click();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();
    const layoutMetrics = await page.evaluate(() => {
      const vw = window.innerWidth;
      const scrollW = document.documentElement.scrollWidth;
      const measure = (sel: string) => {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), width: Math.round(r.width) };
      };
      return {
        vw,
        scrollW,
        studyCard: measure('[data-testid="study-card"]'),
        clinicalCard: measure('[data-testid="clinical-study-card"]'),
        origBubble: measure('[data-testid="bilingual-orig-block"]'),
      };
    });
    expect(layoutMetrics.scrollW).toBeLessThanOrEqual(layoutMetrics.vw + 1);
    expect(layoutMetrics.studyCard?.left).toBeLessThanOrEqual(1);
    expect(layoutMetrics.studyCard?.width ?? 0).toBeGreaterThanOrEqual(layoutMetrics.vw - 2);
    if (layoutMetrics.clinicalCard) {
      expect(layoutMetrics.clinicalCard.left).toBeLessThanOrEqual(1);
      expect(layoutMetrics.clinicalCard.width).toBeGreaterThanOrEqual(layoutMetrics.vw - 2);
    }
    if (layoutMetrics.origBubble) {
      expect(layoutMetrics.origBubble.left).toBeLessThanOrEqual(1);
      expect(layoutMetrics.origBubble.width).toBeGreaterThanOrEqual(layoutMetrics.vw - 2);
    }

    // Inline reading canvas stays clutter-free (only 1-line summary banner); full-text & mirror tools live inside 「排版 → 全文与镜像」
    await expect(page.getByTestId("reader-summary-only-banner")).toBeVisible({ timeout: 8000 });
    await page.getByTestId("reader-open-fulltext-sheet-btn").click();
    await expect(page.getByTestId("reader-inapp-aggregators")).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("reader-inapp-fetch-europe_pmc")).toBeVisible();
    await expect(page.getByTestId("reader-inapp-fetch-openalex")).toBeVisible();
    await expect(page.getByTestId("reader-inapp-fetch-unpaywall")).toBeVisible();
    await expect(page.getByTestId("reader-inapp-fetch-core")).toBeVisible();

    await expect(page.getByTestId("reader-oa-mirror-links")).toBeVisible({ timeout: 8000 });
    for (const id of [
      "europe-pmc",
      "openalex",
      "core",
      "unpaywall",
      "pubscholar",
      "chinaxiv",
      "nsfc-or",
      "sinomed",
    ]) {
      const link = page.getByTestId(`reader-oa-mirror-${id}`);
      await expect(link).toBeVisible();
      const href = await link.getAttribute("href");
      expect(href).toMatch(/^https:\/\//i);
    }

    await page.getByTestId("reader-oa-copy-query").click();
    await expect(page.getByTestId("reader-oa-copy-feedback")).toBeVisible();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();

    // Verify live DOM HTML import overwrites the abstract in App-native Markdown AND populates native TOC!
    const longFiller = Array.from({ length: 8 }, (_, idx) =>
      `<p>Clinical observation paragraph ${idx + 1} evaluating randomized patient outcomes across tertiary centers with double-blind monitoring and standardized adverse-event reporting.</p>`,
    ).join("");
    await page.evaluate((filler) => {
      window.__paperPulseImportMirrorHtml?.(
        "https://europepmc.org/article/MED/39990001",
        "Imported Full Clinical Paper",
        `<article>
          <h2>1. Introduction</h2>
          ${filler}
          <h2>2. Methods and Cohort</h2>
          ${filler}
          <h2>3. Primary Outcomes</h2>
          <p>The primary composite endpoint improved significantly with hazard ratio 0.68 and high safety tolerance across subgroups.</p>
        </article>`,
      );
    }, longFiller);
    await expect(page.getByTestId("reader-markdown")).toContainText("1. Introduction");
    await expect(page.getByTestId("reader-markdown")).toContainText("2. Methods and Cohort");

    // Verify instant TOC jump lands cleanly at BOTH a mid-article section (exact top alignment)
    // AND a short tail section (bottom-of-page active heading highlight), even in pure-Chinese mode!
    await page.getByTestId("toolbar-typography-btn").click();
    await page.getByTestId("typography-tab-display").click();
    await page.getByTestId("typography-bilingual-zh").click();
    await page.getByLabel(/关闭排版面板|Close display panel/).click();
    await page.getByTestId("toolbar-toc-btn").click();
    await expect(page.getByTestId("toc-drawer")).toContainText("1. Introduction");
    await expect(page.getByTestId("toc-drawer")).toContainText("2. Methods and Cohort");
    await expect(page.getByTestId("toc-drawer")).toContainText("3. Primary Outcomes");

    // 1) Mid-article section must teleport right below the sticky header (~58px)
    await page.getByTestId("toc-item").filter({ hasText: "2. Methods and Cohort" }).click();
    await expect(page.getByTestId("toc-drawer")).toBeHidden();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const el = document.getElementById("2-methods-and-cohort");
          return el ? Math.round(el.getBoundingClientRect().top) : 9999;
        });
      }, { timeout: 1500 })
      .toBeLessThan(110);

    // Re-opening TOC drawer highlights the active mid-article section
    await page.getByTestId("toolbar-toc-btn").click();
    await expect(
      page.getByTestId("toc-item").filter({ hasText: "2. Methods and Cohort" }),
    ).toHaveAttribute("data-active", "true");

    // 2) Short tail section must scroll into view AND highlight as active at page bottom
    await page.getByTestId("toc-item").filter({ hasText: "3. Primary Outcomes" }).click();
    await expect(page.getByTestId("toc-drawer")).toBeHidden();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const el = document.getElementById("3-primary-outcomes");
          if (!el) return -1;
          const top = Math.round(el.getBoundingClientRect().top);
          return top >= 40 && top < window.innerHeight - 60 ? 1 : 0;
        });
      }, { timeout: 1500 })
      .toBe(1);

    await page.getByTestId("toolbar-toc-btn").click();
    await expect(
      page.getByTestId("toc-item").filter({ hasText: "3. Primary Outcomes" }),
    ).toHaveAttribute("data-active", "true");
    await page.getByLabel(/关闭目录|Close outline/).click();

    // Navigate to Sources config (/space?tab=sources) -> Aggregator system defaults to Auto-Best and is configurable
    await page.goto("/#/space?tab=sources");
    await expect(page.getByTestId("sources-aggregator-config")).toBeVisible();
    await expect(page.getByTestId("aggregator-mode-badge")).toContainText("自动选取最佳");

    await page.getByTestId("aggregator-mode-custom").click();
    await expect(page.getByTestId("aggregator-provider-list")).toBeVisible();
    await page.getByTestId("aggregator-toggle-core").click();
    await expect(page.getByTestId("aggregator-toggle-core")).toHaveAttribute("aria-checked", "false");

    // Persistence across reload & 1-tap reset back to Auto-Best
    await page.reload();
    await expect(page.getByTestId("aggregator-mode-badge")).toContainText("自定义");
    await page.getByTestId("aggregator-reset-btn").click();
    await expect(page.getByTestId("aggregator-mode-badge")).toContainText("自动选取最佳");
  });

  test("24. Stork-style hybrid keyword subscriptions: clean zero-hardcode canvas, quick-subscribe popover, boolean filter, OA & impact sort, zero overflow", async ({
    page,
  }) => {
    // Intercept external live API calls deterministically so test is fast & offline-safe
    await page.route("https://export.arxiv.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/xml", body: "<feed></feed>" }),
    );
    await page.route("https://api.openalex.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results: [] }) }),
    );
    await page.route("https://www.ebi.ac.uk/europepmc/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ resultList: { result: [] } }),
      }),
    );

    await page.goto("/");
    await expect(page.getByTestId("paper-card").first()).toBeVisible();

    // 1. Clean zero-hardcoded subscription bar on fresh boot
    await expect(page.getByTestId("stork-subscriptions-bar")).toBeVisible();
    await expect(page.getByTestId("stork-sub-chip")).toHaveCount(0);

    // 2. Quick-subscribe popover creates a live boolean subscription chip
    await page.getByTestId("stork-add-sub-btn").click();
    await expect(page.getByTestId("stork-quick-sub-popover")).toBeVisible();
    await page.getByTestId("stork-quick-sub-query").fill('Agent OR Memory');
    await page.getByTestId("stork-quick-sub-submit").click();

    await expect(page.getByTestId("stork-sub-chip")).toHaveCount(1);
    await expect(page.getByTestId("stork-sub-chip").first()).toContainText("Agent OR Memory");

    // 3. Compact OA filter & Impact sort toggle cleanly
    await page.getByTestId("feed-oa-toggle").click();
    await expect(page.getByTestId("feed-oa-toggle")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("feed-oa-toggle").click();

    await page.getByTestId("feed-sort-impact").click();
    await expect(page.getByTestId("feed-sort-impact")).toHaveAttribute("aria-pressed", "true");

    // 4. Search bar reveals inline Live Search & Subscribe controls
    await page.getByTestId("search-input").fill("Agent");
    await expect(page.getByTestId("feed-live-search-btn")).toBeVisible();
    await expect(page.getByTestId("feed-quick-subscribe-search-btn")).toBeVisible();

    // 5. Zero horizontal overflow on mobile viewport
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("25. Federated Search Workbench & AI Deep Research Matrix with NL-to-Boolean compiler and zero overflow", async ({
    page,
  }) => {
    await page.route("https://export.arxiv.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/xml", body: "<feed></feed>" }),
    );
    await page.route("https://api.openalex.org/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ results: [] }) }),
    );
    await page.route("https://www.ebi.ac.uk/europepmc/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ resultList: { result: [] } }),
      }),
    );

    await page.goto("/");
    await expect(page.getByTestId("paper-card").first()).toBeVisible();

    // Open Search Workbench from Feed header
    await page.getByTestId("feed-open-workbench-btn").click();
    await expect(page.getByTestId("search-workbench-modal")).toBeVisible();

    // Test NL -> Boolean compiler
    await page.getByTestId("sw-query-input").fill("Agent OR Memory");
    await page.getByTestId("sw-nl-compile-btn").click();
    await expect(page.getByTestId("sw-compiled-preview")).toBeVisible();

    // Switch to AI Deep Research mode & execute
    await page.getByTestId("sw-mode-deep").click();
    await page.getByTestId("sw-run-btn").click();
    await expect(page.getByTestId("sw-deep-research-view")).toBeVisible();

    // Save as live keyword subscription directly from workbench
    await page.getByTestId("sw-save-sub-btn").click();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
