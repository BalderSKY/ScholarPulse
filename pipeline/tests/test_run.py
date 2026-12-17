"""End-to-end tests for pipeline/run.py."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx

import run
from schema.validate import validate_data_dir


class CountingLLMClient:
    def __init__(self) -> None:
        self.call_count = 0
        self.chat = SimpleNamespace(
            completions=SimpleNamespace(create=self._create)
        )

    def _create(self, **kwargs: Any) -> Any:
        self.call_count += 1
        user_msg = kwargs["messages"][1]["content"]
        score = 9.2 if "2512.01234" in user_msg else 8.3
        payload = {
            "title_zh": f"中文精读标题 #{self.call_count}",
            "tags": ["Coding Agent", "Harness"],
            "relevance_score": score,
            "study_card": {
                "one_liner_zh": f"第 {self.call_count} 篇论文的一句话中文精读总结",
                "pain_point": "现有 Agent 存在长程上下文退化问题。",
                "core_method": ["提出结构化依赖压缩机制。", "增加闭环执行验证。"],
                "key_results": "在主流基准测试上显著提升成功率并降低 token 成本。",
                "limitations": "复杂动态环境仍需人工定义契约。",
                "why_read": "适合 Agent 工程团队直接借鉴落地。",
            },
        }
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=json.dumps(payload, ensure_ascii=False)
                    )
                )
            ]
        )


def test_run_pipeline_end_to_end_and_idempotent_rerun(tmp_path: Path) -> None:
    webhook_posts: list[dict[str, Any]] = []
    phase = {"step": 1}

    long_md = "# Paper Full Markdown\n\n" + ("Detailed coding agent evaluation analysis. " * 20)

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://huggingface.co/api/daily_papers"):
            if "date=2026-12-07" in url:
                return httpx.Response(
                    200,
                    json=[
                        {
                            "paper": {
                                "id": "2512.00500",
                                "title": "Memory Tree for Multi-Agent Systems",
                                "summary": "Long-term memory consolidation for agents.",
                                "upvotes": 31,
                                "ai_summary": "Memory tree for agents.",
                                "ai_keywords": ["memory", "multi-agent"],
                                "authors": [{"name": "Sofia Lindholm"}],
                                "publishedAt": "2026-12-06T12:00:00Z",
                            }
                        }
                    ],
                )
            if "date=2026-12-08" in url:
                papers = [
                    {
                        "paper": {
                            "id": "2512.01234",
                            "title": "RepoGraph-R1: Coding Agent Compaction",
                            "summary": "Hierarchical context compaction for coding agents.",
                            "upvotes": 50 if phase["step"] == 1 else 88,
                            "githubRepo": "https://github.com/org/repograph",
                            "githubStars": 200 if phase["step"] == 1 else 450,
                            "ai_summary": "Reduces coding agent tokens by 63%.",
                            "ai_keywords": ["coding agent"],
                            "authors": [{"name": "Lin Wei"}],
                            "publishedAt": "2026-12-07T18:00:00Z",
                        }
                    },
                    {
                        "paper": {
                            "id": "2512.09999",
                            "title": "Low-Light Photo Filter",
                            "summary": "Simple photo denoising.",
                            "upvotes": 4,
                            "githubStars": 10,
                            "authors": [{"name": "Ignored Author"}],
                        }
                    },
                ]
                if phase["step"] == 2:
                    papers.append(
                        {
                            "paper": {
                                "id": "2512.01987",
                                "title": "VeriHarness: Tool Use Verification",
                                "summary": "Closed-loop verification harness for tool use.",
                                "upvotes": 44,
                                "authors": [{"name": "Marcus Vance"}],
                                "publishedAt": "2026-12-07T16:00:00Z",
                            }
                        }
                    )
                return httpx.Response(200, json=papers)
            return httpx.Response(200, json=[])

        if url == "https://huggingface.co/papers/2512.01234.md":
            return httpx.Response(200, text=long_md)

        if url.startswith("https://huggingface.co/papers/") or url.startswith(
            "https://arxiv.org/html/"
        ):
            return httpx.Response(404)

        if url == "https://hooks.example.com/pulse":
            webhook_posts.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(200, json={"ok": True})

        return httpx.Response(404)

    config_path = tmp_path / "config.yaml"
    config_path.write_text(
        """
filter:
  keywords: ["agent", "coding agent", "multi-agent", "tool use", "memory", "harness"]
  min_upvotes: 25
  min_github_stars: 100
index_window_days: 30
notifications:
  min_push_score: 7.5
  max_individual_pushes: 3
  pwa_base_url: "https://example.github.io/hf-paper-pulse"
  bark:
    enabled: false
  ntfy:
    enabled: false
  webhook:
    enabled: true
    url_env: "WEBHOOK_URL"
""",
        encoding="utf-8",
    )

    data_dir = tmp_path / "data"
    llm = CountingLLMClient()
    fixed_now = lambda: datetime(2026, 12, 8, 6, 0, 0, tzinfo=timezone.utc)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        # Step 1: 2-day backfill (2026-12-07 and 2026-12-08)
        res1 = run.run_pipeline(
            date="2026-12-08",
            days=2,
            config_path=config_path,
            data_dir=data_dir,
            no_push=False,
            dry_run=False,
            http_client=client,
            llm_client=llm,
            env={"WEBHOOK_URL": "https://hooks.example.com/pulse"},
            now_fn=fixed_now,
        )

        assert res1["dates"] == ["2026-12-07", "2026-12-08"]
        assert res1["new_counts"] == {"2026-12-07": 1, "2026-12-08": 1}
        assert llm.call_count == 2
        assert len(webhook_posts) == 2

        # Validate generated directory with official schema/validate.py
        assert validate_data_dir(data_dir) == []

        # Verify index sorting: newest date first
        index_obj = json.loads((data_dir / "index.json").read_text(encoding="utf-8"))
        assert index_obj["available_dates"] == ["2026-12-08", "2026-12-07"]
        assert [p["id"] for p in index_obj["recent_papers"]] == [
            "2512.01234",
            "2512.00500",
        ]

        first_title_zh = json.loads(
            (data_dir / "daily" / "2026-12-08.json").read_text(encoding="utf-8")
        )["papers"][0]["title_zh"]

        # Step 2: Re-run 2026-12-08 with updated metrics for existing ID + 1 new ID
        phase["step"] = 2
        webhook_posts.clear()
        res2 = run.run_pipeline(
            date="2026-12-08",
            days=1,
            config_path=config_path,
            data_dir=data_dir,
            no_push=False,
            dry_run=False,
            http_client=client,
            llm_client=llm,
            env={"WEBHOOK_URL": "https://hooks.example.com/pulse"},
            now_fn=fixed_now,
        )

        # Only the 1 newly added paper should call LLM and trigger webhook push
        assert res2["new_counts"] == {"2026-12-08": 1}
        assert llm.call_count == 3
        assert len(webhook_posts) == 1
        assert webhook_posts[0]["papers"][0]["id"] == "2512.01987"

        bundle_day2 = json.loads(
            (data_dir / "daily" / "2026-12-08.json").read_text(encoding="utf-8")
        )
        by_id = {p["id"]: p for p in bundle_day2["papers"]}
        assert by_id["2512.01234"]["title_zh"] == first_title_zh
        assert by_id["2512.01234"]["metrics"]["upvotes"] == 88
        assert by_id["2512.01234"]["metrics"]["github_stars"] == 450
        assert by_id["2512.01234"]["content_source"] == "hf_md"
        assert "2512.09999" not in by_id

        assert validate_data_dir(data_dir) == []


def test_rebuild_index_enforces_rolling_window(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    (data_dir / "daily").mkdir(parents=True)
    (data_dir / "content").mkdir(parents=True)

    for date_str, pid, score in (
        ("2026-10-01", "2510.00001", 9.9),
        ("2026-12-08", "2512.00001", 7.1),
        ("2026-12-08", "2512.00002", 9.4),
    ):
        (data_dir / "content" / f"{pid}.md").write_text("# Content\n", encoding="utf-8")

    def _bundle(date_str: str, items: list[tuple[str, float]]) -> dict[str, Any]:
        return {
            "date": date_str,
            "generated_at": f"{date_str}T04:00:00Z",
            "papers": [
                {
                    "id": pid,
                    "date": date_str,
                    "title_en": f"Paper {pid}",
                    "title_zh": f"论文 {pid}",
                    "authors": ["Author A"],
                    "published_at": None,
                    "metrics": {
                        "upvotes": 30,
                        "github_stars": 0,
                        "relevance_score": score,
                    },
                    "links": {
                        "hf_url": f"https://huggingface.co/papers/{pid}",
                        "arxiv_url": f"https://arxiv.org/abs/{pid}",
                        "pdf_url": f"https://arxiv.org/pdf/{pid}.pdf",
                        "github_repo": None,
                        "project_page": None,
                    },
                    "tags": ["AI Agent"],
                    "hf_ai_summary": None,
                    "study_card": {
                        "one_liner_zh": "一句话总结",
                        "pain_point": "痛点",
                        "core_method": ["方法一"],
                        "key_results": "结果",
                        "limitations": "局限",
                        "why_read": "推荐理由",
                    },
                    "content_source": "abstract_only",
                    "content_path": f"content/{pid}.md",
                }
                for pid, score in items
            ],
        }

    (data_dir / "daily" / "2026-10-01.json").write_text(
        json.dumps(_bundle("2026-10-01", [("2510.00001", 9.9)])), encoding="utf-8"
    )
    (data_dir / "daily" / "2026-12-08.json").write_text(
        json.dumps(
            _bundle("2026-12-08", [("2512.00001", 7.1), ("2512.00002", 9.4)])
        ),
        encoding="utf-8",
    )

    manifest = run.rebuild_index(data_dir, index_window_days=30)
    assert manifest["available_dates"] == ["2026-12-08", "2026-10-01"]
    # 2026-10-01 is outside the 30-day rolling window relative to 2026-12-08
    assert [p["id"] for p in manifest["recent_papers"]] == ["2512.00002", "2512.00001"]
    assert validate_data_dir(data_dir) == []


def test_cli_main_flags_and_invalid_date(tmp_path: Path, monkeypatch: Any) -> None:
    # Invalid date returns non-zero exit code
    assert run.main(["--date", "not-a-date", "--data-dir", str(tmp_path)]) == 1

    # Valid CLI dry-run returns 0 and produces schema-valid output
    monkeypatch.setattr(run, "fetch_daily_papers", lambda date, client=None: [])
    exit_code = run.main(
        [
            "--date",
            "2026-12-08",
            "--days",
            "1",
            "--dry-run",
            "--no-push",
            "--data-dir",
            str(tmp_path / "cli-data"),
        ]
    )
    assert exit_code == 0
    assert validate_data_dir(tmp_path / "cli-data") == []

