"""Unit tests for pipeline/enricher.py."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import enricher


def _sample_raw_paper() -> dict[str, Any]:
    return {
        "id": "2512.01234",
        "date": "2026-12-08",
        "title": "RepoGraph-R1: Hierarchical Context Compaction for Coding Agents",
        "summary": (
            "Coding agents struggle when tool logs overflow context windows. "
            "We build a dependency graph to compact tool traces dynamically. "
            "On SWE-bench Verified, resolution improves by 7.6pp with 63% fewer tokens."
        ),
        "upvotes": 68,
        "ai_summary": "Dependency-aware hierarchical context compaction for coding agents.",
        "ai_keywords": ["coding agent", "context management"],
        "github_repo": "https://github.com/agent-systems/repograph-r1",
        "github_stars": 412,
        "project_page": "https://agent-systems.github.io/repograph-r1",
        "authors": ["Lin Wei", "Elena Rostova"],
        "published_at": "2026-12-07T18:00:00Z",
    }


class FakeLLMClient:
    def __init__(self, responses: list[Any]) -> None:
        self.responses = list(responses)
        self.calls: list[dict[str, Any]] = []
        self.chat = SimpleNamespace(
            completions=SimpleNamespace(create=self._create)
        )

    def _create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        next_item = self.responses.pop(0)
        if isinstance(next_item, Exception):
            raise next_item
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=next_item))]
        )


def test_enrich_paper_retries_with_exponential_backoff_and_validates() -> None:
    valid_payload = {
        "title_zh": "RepoGraph-R1：面向编码代理的分层上下文压缩",
        "tags": ["Coding Agent", "Context Management"],
        "relevance_score": 9.4,
        "study_card": {
            "one_liner_zh": "用依赖图分层压缩替代滑动窗口，长程修仓 token 降 63% 且解决率反升。" + ("！" * 100),
            "pain_point": "长程工具调用日志撑爆上下文窗口。",
            "core_method": [
                "构建文件-符号-失败轨迹依赖图。",
                "执行查询条件压缩保留关键约束。",
            ],
            "key_results": "SWE-bench Verified 提升 7.6pp，token 下降 63%。",
            "limitations": "动态反射语言依赖召回率偏低。",
            "why_read": "可直接接入现有 Coding Agent Harness。",
        },
    }
    fake_llm = FakeLLMClient(
        [
            RuntimeError("rate limit 429"),
            TimeoutError("upstream timeout"),
            json.dumps(valid_payload, ensure_ascii=False),
        ]
    )
    sleeps: list[float] = []

    item = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="hf_md",
        content_path="content/2512.01234.md",
        dry_run=False,
        llm_client=fake_llm,
        sleep_fn=sleeps.append,
    )

    assert len(fake_llm.calls) == 3
    assert fake_llm.calls[0]["response_format"] == {"type": "json_object"}
    assert sleeps == [1.0, 2.0]
    assert item["title_zh"] == "RepoGraph-R1：面向编码代理的分层上下文压缩"
    assert item["metrics"]["relevance_score"] == 9.4
    assert len(item["study_card"]["one_liner_zh"]) <= 120
    assert enricher.validate_against_schema(item, "PaperItem") == []


def test_enrich_paper_falls_back_cleanly_after_exhausted_retries() -> None:
    fake_llm = FakeLLMClient(
        [
            RuntimeError("boom 1"),
            RuntimeError("boom 2"),
            RuntimeError("boom 3"),
        ]
    )
    sleeps: list[float] = []

    item = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="arxiv_html",
        content_path="content/2512.01234.md",
        llm_client=fake_llm,
        sleep_fn=sleeps.append,
    )

    assert len(fake_llm.calls) == 3
    assert sleeps == [1.0, 2.0]
    assert "Coding Agent" in item["tags"]
    assert 0.0 <= item["metrics"]["relevance_score"] <= 10.0
    assert enricher.validate_against_schema(item, "PaperItem") == []


def test_enrich_paper_dry_run_and_missing_key_skip_llm() -> None:
    fake_llm = FakeLLMClient([AssertionError("LLM must not be called in dry-run")])

    dry_item = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="abstract_only",
        content_path="content/2512.01234.md",
        dry_run=True,
        llm_client=fake_llm,
    )
    assert len(fake_llm.calls) == 0
    assert enricher.validate_against_schema(dry_item, "PaperItem") == []

    # Missing LLM_API_KEY also degrades gracefully without throwing
    no_key_item = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="abstract_only",
        content_path="content/2512.01234.md",
        dry_run=False,
        llm_client=None,
        env={},
    )
    assert enricher.validate_against_schema(no_key_item, "PaperItem") == []


def test_idempotent_merge_preserves_study_card_and_skips_llm() -> None:
    existing = {
        "id": "2512.01234",
        "date": "2026-12-08",
        "title_en": "RepoGraph-R1: Hierarchical Context Compaction for Coding Agents",
        "title_zh": "已生成的中文标题",
        "authors": ["Lin Wei", "Elena Rostova"],
        "published_at": "2026-12-07T18:00:00Z",
        "metrics": {"upvotes": 40, "github_stars": 200, "relevance_score": 9.5},
        "links": {
            "hf_url": "https://huggingface.co/papers/2512.01234",
            "arxiv_url": "https://arxiv.org/abs/2512.01234",
            "pdf_url": "https://arxiv.org/pdf/2512.01234.pdf",
            "github_repo": None,
            "project_page": None,
        },
        "tags": ["Coding Agent", "Context Management"],
        "hf_ai_summary": "Existing summary.",
        "study_card": {
            "one_liner_zh": "保留原有精读卡片一句话总结",
            "pain_point": "原有痛点分析",
            "core_method": ["原有核心方法"],
            "key_results": "原有实验结果",
            "limitations": "原有局限",
            "why_read": "原有推荐理由",
        },
        "content_source": "hf_md",
        "content_path": "content/2512.01234.md",
    }

    updated_raw = _sample_raw_paper()
    updated_raw["upvotes"] = 99
    updated_raw["github_stars"] = 555

    fake_llm = FakeLLMClient([AssertionError("LLM must NOT be called for existing ID")])
    merged = enricher.enrich_paper(
        updated_raw,
        date="2026-12-08",
        content_source="abstract_only",
        content_path="content/2512.01234.md",
        existing_paper=existing,
        llm_client=fake_llm,
    )

    assert len(fake_llm.calls) == 0
    assert merged["title_zh"] == "已生成的中文标题"
    assert merged["tags"] == ["Coding Agent", "Context Management"]
    assert merged["study_card"] == existing["study_card"]
    assert merged["content_source"] == "hf_md"
    assert merged["content_path"] == "content/2512.01234.md"
    assert merged["metrics"]["upvotes"] == 99
    assert merged["metrics"]["github_stars"] == 555
    assert merged["metrics"]["relevance_score"] == 9.5
    assert merged["links"]["github_repo"] == "https://github.com/agent-systems/repograph-r1"
    assert merged["links"]["project_page"] == "https://agent-systems.github.io/repograph-r1"
    assert enricher.validate_against_schema(merged, "PaperItem") == []


def test_fallback_existing_paper_upgrades_when_llm_available() -> None:
    fallback_existing = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="hf_md",
        content_path="content/2512.01234.md",
        dry_run=True,
    )
    assert fallback_existing["enrichment_source"] == "fallback"

    llm_payload = {
        "title_zh": "升级后的中文标题",
        "tags": ["Coding Agent", "Context Management"],
        "relevance_score": 9.2,
        "study_card": {
            "one_liner_zh": "补强后的精读一句话总结",
            "pain_point": "长上下文膨胀导致推理精度下降",
            "core_method": ["图结构压缩", "查询条件筛选"],
            "key_results": "token 降低 63%",
            "limitations": "动态反射依赖漏检",
            "why_read": "Coding Agent 必读",
        },
    }
    fake_llm = FakeLLMClient([json.dumps(llm_payload, ensure_ascii=False)])

    upgraded = enricher.enrich_paper(
        _sample_raw_paper(),
        date="2026-12-08",
        content_source="hf_md",
        content_path="content/2512.01234.md",
        existing_paper=fallback_existing,
        llm_client=fake_llm,
    )
    assert len(fake_llm.calls) == 1
    assert upgraded["enrichment_source"] == "llm"
    assert upgraded["title_zh"] == "升级后的中文标题"
    assert enricher.validate_against_schema(upgraded, "PaperItem") == []

