/**
 * Built-in high-quality Chinese translations for the bundled sample papers so
 * users can experience paragraph-level bilingual reading + KaTeX math right out
 * of the box (including offline / standalone HTML), while any newly synced paper
 * automatically translates via the user's BYOK LLM and caches into IndexedDB.
 */

const PRESET_BY_PAPER: Record<string, Record<string, string>> = {
  '2512.01234': {
    '# RepoGraph-R1: Hierarchical Context Compaction for Long-Horizon Coding Agents':
      '# RepoGraph-R1：面向长程编码代理的分层上下文压缩框架',
    '## 1. Introduction': '## 1. 引言',
    'Long-horizon software engineering agents routinely accumulate over $10^5$ tokens of shell logs, diffs, and stack traces across 40+ tool calls. Naive sliding windows drop critical invariants, while quadratic self-attention scales as $O(n^2)$ with respect to context length $n$.':
      '长程软件工程代理在超过 40 轮工具调用中，通常会累积超过 $10^5$ 个 token 的终端日志、代码 diff 与异常堆栈。朴素滑动窗口会丢弃关键不变量，而自注意力机制的计算复杂度随上下文长度 $n$ 呈二次方 $O(n^2)$ 增长。',
    'We formulate context compaction as a budgeted subgraph selection problem over a repository dependency graph $G = (V, E)$.':
      '我们将上下文压缩形式化为仓库依赖图 $G = (V, E)$ 上的受预算约束子图选择问题。',
    '## 2. Method Overview': '## 2. 方法总览',
    '### 2.1 Attention & Relevance Scoring': '### 2.1 注意力与相关性打分',
    'Given a query embedding $Q$, historical evidence keys $K$, and compressed value representations $V$, standard scaled dot-product attention is written as:':
      '给定查询向量 $Q$、历史证据键 $K$ 以及压缩后的值表示 $V$，标准缩放点积注意力可写为：',
    'RepoGraph-R1 replaces flat token retention with a three-tier salience score:':
      'RepoGraph-R1 用三层显著性评分替代扁平 token 保留策略：',
    '### 2.2 Query-Conditioned Compaction Algorithm': '### 2.2 查询条件压缩算法',
    '## 3. Experimental Results': '## 3. 实验结果',
    'The wide comparison table below intentionally spans multiple benchmark columns to validate mobile horizontal scroll wrapping without overflowing a 375px viewport:':
      '下方宽对比表展示了多项基准指标与上下文开销（在手机端支持独立横向滚动，不会撑破 375px 视口）：',
    '### 3.1 Architecture Diagram Preview': '### 3.1 架构流程图预览',
    '## 4. Limitations and Deployment Notes': '## 4. 局限性与部署说明',
    'Dynamic reflection and generated runtime code reduce static edge recall. Pairing lightweight AST indexing with test-time stack traces recovers 94% of missed call edges.':
      '动态反射与运行时生成代码会降低静态依赖边的召回率；将轻量 AST 索引与测试期调用堆栈结合后，可恢复 94% 的漏检调用边。',
  },
  '2512.01987': {
    '# VeriHarness: Closed-Loop Execution Verification for Autonomous Tool-Use Agents':
      '# VeriHarness：自主工具代理的闭环执行验证底座',
    '## 1. Motivation': '## 1. 研究动机',
    'Agent benchmarks that grade only final repository state miss silent fallbacks, disabled assertions, and mock leakage. Let $p$ be the single-trial success probability; reliability across $k$ independent runs decays as $p^k$ rather than improving like $1 - (1 - p)^k$.':
      '仅评估仓库最终状态的代理基准会漏掉静默降级、关闭断言与 Mock 泄漏。设 $p$ 为单次执行成功概率，连续 $k$ 次独立运行的可靠率按 $p^k$ 衰减，而非像 $1 - (1 - p)^k$ 那样递增。',
    '## 2. Two-Channel Verification Architecture': '## 2. 双通道验证架构',
    '### 2.1 Deterministic Receipt Ledger': '### 2.1 确定性收据账本',
    'Every sandbox execution writes an immutable receipt containing command exit codes, SHA-256 artifact digests, and boundary checks.':
      '每次沙箱执行都会写入不可篡改的收据，记录命令退出码、产物 SHA-256 摘要与边界校验结果。',
    '### 2.2 Cross-Family Blind Auditor': '### 2.2 跨模型家族盲审器',
    'A verifier model from an independent provider family inspects only the specification, sanitized diff, and test output to flag silent fallback shortcuts.':
      '来自独立模型家族的验证器仅查看规格说明、脱敏 diff 与测试输出，用于标记静默降级等偷懒捷径。',
    '## 3. Benchmark Matrix': '## 3. 基准对比矩阵',
    '## 4. Engineering Takeaways': '## 4. 工程落地要点',
    '1. Always bind approvals to exact content digests so stale review receipts cannot be replayed after code edits.\n2. Treat missing prerequisites as exit code `2` (blocked) rather than exit code `1` (defect).':
      '1. 始终将审批绑定到精确内容摘要，防止代码修改后复用过期的历史审查回执。\n2. 将前置条件缺失标记为退出码 `2`（阻断），与退出码 `1`（实现缺陷）严格区分。',
  },
  '2512.02410': {
    '# Episodic-MemTree: Structured Long-Term Memory Consolidation for Multi-Session Agents':
      '# Episodic-MemTree：面向跨会话代理的结构化长期记忆巩固树',
    '## 1. Problem Formulation': '## 1. 问题定义',
    'Flat vector stores fail when preferences or architectural constraints evolve across sessions. We model memory as a typed forest where each node stores `(kind, claim, evidence_uri, valid_from, superseded_by)`.':
      '当用户偏好或架构约束跨会话演进时，扁平向量库极易失效。我们将记忆建模为带类型的森林结构，每个节点存储 `(kind, claim, evidence_uri, valid_from, superseded_by)`。',
    '## 2. Consolidation Policy': '## 2. 巩固与冲突消解策略',
    'When a new observation arrives, MemTree retrieves the top-$k$ candidate claims in the same topic subtree and checks logical contradiction before committing an edge.':
      '每当新观察到达时，MemTree 会在同一主题子树中检索前 $k$ 条候选陈述，并在提交关联边前执行逻辑冲突检测。',
    '## 3. Key Empirical Gains': '## 3. 核心实验收益',
    '- Outdated citation rate drops by **41%** on multi-week assistant benchmarks.\n- Minimum sufficient subgraph retrieval reduces prompt bloat by **38%**.':
      '- 在跨周助手基准上，过期信息误引率下降 **41%**。\n- 最小充分子图检索将提示词膨胀降低 **38%**。',
  },
  '2512.02891': {
    '# Budgeted Swarm Routing: Cost-Aware Subagent Orchestration under Heterogeneous Models':
      '# 预算感知蜂群路由：异构模型下的成本可控子代理编排',
    '## 1. Overview': '## 1. 概述',
    'Heterogeneous multi-agent workflows combine fast read-only scouts with frontier planners. We solve a constrained knapsack problem over expected step difficulty $d_t$ and remaining dollar budget $B_t$.':
      '异构多代理工作流将高速只读侦察模型与前沿规划模型结合。我们在预期步骤难度 $d_t$ 与剩余美元预算 $B_t$ 上求解带约束背包问题。',
    '## 2. Routing Thresholds': '## 2. 路由阈值分工',
    '- **Explorer tier**: codebase search, log summarization, schema extraction.\n- **Frontier tier**: architectural design, root-cause debugging, final verification.':
      '- **探索档位**：代码库检索、日志摘要、结构化 Schema 抽取。\n- **前沿档位**：架构设计、根因调试与最终验收。',
    '## 3. Results': '## 3. 实验结果',
    'Achieves 99.1% of all-frontier accuracy while cutting total token spend by 52.7%.':
      '在保持全员前沿模型 99.1% 准确率的同时，将总 token 花费削减 52.7%。',
  },
  '2512.03105': {
    '# PocketBench: On-Device Latency and Energy Benchmarks for Quantized Mobile VLMs':
      '# PocketBench：端侧量化视觉语言模型的延迟与能耗基准',
    '## Abstract (Fallback Summary)': '## 摘要（降级正文）',
    '> Content source: `abstract_only` — full paper text unavailable from upstream mirrors; displaying structured abstract and metadata.':
      '> 正文来源：`abstract_only` —— 上游镜像暂无完整全文，当前展示结构化摘要与元数据。',
    'On-device deployment of 4-bit vision-language models is often evaluated only via cold-start throughput. PocketBench measures sustained 10-minute multimodal workloads across 14 smartphones, capturing time-to-first-token (TTFT), thermal throttling onset, and battery drain per 100 queries.':
      '4-bit 视觉语言模型的端侧部署往往只测冷启动吞吐。PocketBench 在 14 款智能手机上实测持续 10 分钟的多模态负载，采集首字延迟（TTFT）、热降频触发点以及每百次查询的电池消耗。',
    '## Highlights': '## 核心亮点',
    '- Most flagship handsets throttle by 35%–55% after 4 minutes of continuous VLM inference.\n- Keeping the vision encoder at 8-bit while quantizing the language backbone to 4-bit yields the best accuracy-per-joule frontier.':
      '- 多数旗舰机在持续 VLM 推理 4 分钟后出现 35%–55% 降频。\n- 视觉编码器保持 8-bit、语言主干量化为 4-bit 可获得最优的精度/焦耳能效前沿。',
  },
};

export function lookupPresetTranslation(paperId: string, normalizedRaw: string): string | null {
  const table = PRESET_BY_PAPER[paperId];
  if (!table) return null;
  return table[normalizedRaw.trim()] ?? null;
}

export function hasPresetTranslations(paperId: string): boolean {
  return Boolean(PRESET_BY_PAPER[paperId]);
}
