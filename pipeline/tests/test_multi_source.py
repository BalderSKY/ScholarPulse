"""Offline unit & integration tests for multi-source connectors, 2-stage ranker, and 6-channel push."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import yaml

import connectors
import notifier
import ranker
import run as run_mod


ARXIV_ATOM_XML = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2612.11111v1</id>
    <published>2026-12-08T01:00:00Z</published>
    <title>GraphAgent: Context Engineering for Coding Agents</title>
    <summary>We propose GraphAgent with repo code at https://github.com/acme/graph-agent for long-horizon coding agent memory.</summary>
    <author><name>Alice Chen</name></author>
    <category term="cs.AI"/>
  </entry>
</feed>
"""

RSS_XML = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>OpenAI News</title>
    <item>
      <title>Introducing Next-Gen Reasoning Harness for Multi-Agent Workflows</title>
      <link>https://openai.com/news/reasoning-harness?utm_source=rss</link>
      <description>&lt;p&gt;We share engineering lessons on tool use, memory compaction, and evaluation harnesses.&lt;/p&gt;</description>
      <pubDate>Tue, 08 Dec 2026 02:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>
"""


def _build_mock_transport(captured_posts: list[tuple[str, bytes]]) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if request.method == "POST":
            captured_posts.append((url, request.content))
            return httpx.Response(200, json={"ok": True})

        if "huggingface.co/api/daily_papers" in url:
            return httpx.Response(
                200,
                json=[
                    {
                        "paper": {
                            "id": "2612.11111",
                            "title": "GraphAgent: Context Engineering for Coding Agents",
                            "summary": "GraphAgent solves long-horizon coding agent memory bottlenecks.",
                            "upvotes": 88,
                            "githubRepo": "https://github.com/acme/graph-agent",
                            "githubStars": 640,
                            "authors": [{"name": "Alice Chen"}],
                            "publishedAt": "2026-12-08T01:00:00Z",
                        }
                    }
                ],
            )
        if "huggingface.co/papers/2612.11111.md" in url:
            return httpx.Response(200, text="# GraphAgent\n\n## 1. Introduction\n\n" + ("Detailed method prose. " * 40))
        if "export.arxiv.org/api/query" in url:
            return httpx.Response(200, text=ARXIV_ATOM_XML)
        if "api.github.com/search/repositories" in url:
            return httpx.Response(
                200,
                json={
                    "items": [
                        {
                            "full_name": "acme/agent-sandbox",
                            "html_url": "https://github.com/acme/agent-sandbox",
                            "description": "Fast deterministic sandbox harness for coding agents and MCP tools",
                            "stargazers_count": 1450,
                            "forks_count": 120,
                            "topics": ["ai-agent", "mcp"],
                            "language": "Rust",
                            "owner": {"login": "acme"},
                            "pushed_at": "2026-12-08T03:00:00Z",
                        }
                    ]
                },
            )
        if "raw.githubusercontent.com/acme/agent-sandbox" in url:
            return httpx.Response(200, text="# agent-sandbox\n\n" + ("Fast Rust sandbox for coding agents. " * 15))
        if "hn.algolia.com/api/v1/search_by_date" in url:
            return httpx.Response(
                200,
                json={
                    "hits": [
                        {
                            "objectID": "99001122",
                            "title": "GraphAgent hits 68% on SWE-bench",
                            "url": "https://arxiv.org/abs/2612.11111",
                            "points": 320,
                            "num_comments": 140,
                            "author": "pg_fan",
                            "created_at": "2026-12-08T04:00:00Z",
                        },
                        {
                            "objectID": "99002233",
                            "title": "Show HN: Minimal LLM Inference Engine in 400 lines of C",
                            "url": "https://example.org/llm-c",
                            "points": 210,
                            "num_comments": 85,
                            "author": "c_hacker",
                            "created_at": "2026-12-08T05:00:00Z",
                        },
                    ]
                },
            )
        if "openai.com/news/rss.xml" in url:
            return httpx.Response(200, text=RSS_XML)
        return httpx.Response(404, text="not found")

    return httpx.MockTransport(handler)


def test_cross_source_fusion_merges_arxiv_across_hf_arxiv_and_hn() -> None:
    captured: list[tuple[str, bytes]] = []
    sources_cfg = {
        "sources": {
            "hf_daily": {"enabled": True, "label": "HuggingFace", "authority_score": 8.5},
            "arxiv_api": {"enabled": True, "categories": ["cs.AI"], "authority_score": 7.5},
            "github_trending": {"enabled": True, "queries": ["topic:ai-agent"], "authority_score": 8.2},
            "hacker_news": {"enabled": True, "min_points": 40, "keywords": ["agent", "llm"], "authority_score": 8.0},
            "rss_feeds": [
                {
                    "id": "openai",
                    "name": "OpenAI News",
                    "url": "https://openai.com/news/rss.xml",
                    "item_type": "blog",
                    "authority_score": 9.6,
                }
            ],
        }
    }
    with httpx.Client(transport=_build_mock_transport(captured)) as client:
        merged = connectors.fetch_all_sources("2026-12-08", sources_cfg, client=client)

    by_id = {item["id"]: item for item in merged}
    # 2612.11111 appeared in HF + arXiv + HN -> fused into ONE item with 3 sources!
    assert "2612.11111" in by_id
    fused = by_id["2612.11111"]
    assert set(fused["sources"]) == {"hf", "arxiv", "hn"}
    assert fused["upvotes"] == 88
    assert fused["github_stars"] == 640
    assert fused["hn_points"] == 320
    assert fused["links"]["discussion_url"] == "https://news.ycombinator.com/item?id=99001122"

    # Non-paper sources also present with clean item_type
    assert any(item["item_type"] == "repo" and item["id"].startswith("gh-") for item in merged)
    assert any(item["item_type"] == "discussion" and item["id"].startswith("hn-") for item in merged)
    assert any(item["item_type"] == "blog" and item["id"].startswith("rss-") for item in merged)


def test_two_stage_ranker_blends_llm_score_and_degrades_gracefully() -> None:
    now = datetime(2026, 12, 8, 6, 0, tzinfo=timezone.utc)
    items = [
        {
            "id": "2612.11111",
            "item_type": "paper",
            "sources": ["hf", "arxiv", "hn"],
            "source_label": "HuggingFace",
            "source_authority": 8.5,
            "title": "GraphAgent: Context Engineering for Coding Agents",
            "summary": "Coding agent memory benchmark harness.",
            "upvotes": 88,
            "github_stars": 640,
            "hn_points": 320,
            "comments": 140,
            "published_at": "2026-12-08T01:00:00Z",
            "links": {"arxiv_url": "https://arxiv.org/abs/2612.11111", "github_repo": "https://github.com/acme/graph-agent"},
        },
        {
            "id": "hn-99002233",
            "item_type": "discussion",
            "sources": ["hn"],
            "source_label": "Hacker News",
            "source_authority": 8.0,
            "title": "Minor note on random topic",
            "summary": "A brief side note.",
            "upvotes": 0,
            "github_stars": 0,
            "hn_points": 50,
            "comments": 10,
            "published_at": "2026-12-05T01:00:00Z",
            "links": {"primary_url": "https://example.org/note"},
        },
    ]

    # Stage 1 only (no LLM key)
    stage1_ranked = ranker.rerank_items_two_stage(items, env={}, now=now)
    assert stage1_ranked[0]["id"] == "2612.11111"
    bd0 = stage1_ranked[0]["score_breakdown"]
    assert bd0["resonance"] == 9.0
    assert bd0["llm_score"] is None
    assert "跨源共振" in bd0["why_recommended"]
    assert bd0["total"] > stage1_ranked[1]["score_breakdown"]["total"]

    # Stage 2 with mocked LLM client
    class FakeClient:
        def __init__(self, **_kwargs):
            self.chat = SimpleNamespace(
                completions=SimpleNamespace(
                    create=lambda **_c: SimpleNamespace(
                        choices=[
                            SimpleNamespace(
                                message=SimpleNamespace(
                                    content=json.dumps(
                                        {
                                            "scores": {
                                                "2612.11111": {
                                                    "llm_score": 9.8,
                                                    "why_recommended": "图压缩直击长程编码 Agent 内存瓶颈",
                                                }
                                            }
                                        },
                                        ensure_ascii=False,
                                    )
                                )
                            )
                        ]
                    )
                )
            )

    stage2_ranked = ranker.rerank_items_two_stage(
        items,
        env={"LLM_API_KEY": "test-dummy-key"},
        now=now,
        llm_client_factory=FakeClient,
    )
    assert stage2_ranked[0]["score_breakdown"]["llm_score"] == 9.8
    assert "图压缩" in stage2_ranked[0]["score_breakdown"]["why_recommended"]


def test_six_channel_push_and_multi_source_end_to_end_pipeline(tmp_path: Path) -> None:
    captured_posts: list[tuple[str, bytes]] = []
    config_path = tmp_path / "config.yaml"
    sources_path = tmp_path / "sources.yaml"
    data_dir = tmp_path / "data"

    config_path.write_text(
        yaml.safe_dump(
            {
                "multi_source": True,
                "sources_config": "sources.yaml",
                "index_window_days": 30,
                "notifications": {
                    "min_push_score": 6.0,
                    "max_individual_pushes": 2,
                    "pwa_base_url": "https://pulse.example.dev",
                    "ntfy": {"enabled": True},
                    "feishu": {"enabled": True},
                    "dingtalk": {"enabled": True},
                    "wecom": {"enabled": True},
                },
            }
        ),
        encoding="utf-8",
    )
    sources_path.write_text(
        yaml.safe_dump(
            {
                "sources": {
                    "hf_daily": {"enabled": True, "label": "HuggingFace", "authority_score": 8.5},
                    "arxiv_api": {"enabled": True, "categories": ["cs.AI"], "authority_score": 7.5},
                    "github_trending": {"enabled": True, "queries": ["topic:ai-agent"], "authority_score": 8.2},
                    "hacker_news": {"enabled": True, "min_points": 40, "keywords": ["agent", "llm"], "authority_score": 8.0},
                    "rss_feeds": [
                        {
                            "id": "openai",
                            "name": "OpenAI News",
                            "url": "https://openai.com/news/rss.xml",
                            "item_type": "blog",
                            "authority_score": 9.6,
                        }
                    ],
                },
                "ranking": {"max_daily_items": 20},
            }
        ),
        encoding="utf-8",
    )

    env = {
        "NTFY_URL": "https://ntfy.example.dev/paperpulse",
        "FEISHU_WEBHOOK_URL": "https://open.feishu.cn/open-apis/bot/v2/hook/demo",
        "FEISHU_SECRET": "feishu-test-secret",
        "DINGTALK_WEBHOOK_URL": "https://oapi.dingtalk.com/robot/send?access_token=demo",
        "DINGTALK_SECRET": "SECdemo",
        "WECOM_WEBHOOK_URL": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo",
    }

    with httpx.Client(transport=_build_mock_transport(captured_posts)) as client:
        res = run_mod.run_pipeline(
            date="2026-12-08",
            days=1,
            config_path=config_path,
            sources_path=sources_path,
            multi_source=True,
            data_dir=data_dir,
            no_push=False,
            dry_run=True,
            http_client=client,
            env=env,
            now_fn=lambda: datetime(2026, 12, 8, 8, 0, tzinfo=timezone.utc),
        )

    assert res["index_paper_count"] == 4
    assert res["push_results"]["2026-12-08"]["sent"] == 4
    assert res["push_results"]["2026-12-08"]["errors"] == 0

    posted_urls = [u for u, _ in captured_posts]
    assert any("ntfy.example.dev" in u for u in posted_urls)
    assert any("open.feishu.cn" in u for u in posted_urls)
    assert any("oapi.dingtalk.com" in u and "sign=" in u for u in posted_urls)
    assert any("qyapi.weixin.qq.com" in u for u in posted_urls)

    # Verify Feishu HMAC signature field present
    feishu_body = json.loads([b for u, b in captured_posts if "open.feishu.cn" in u][0].decode("utf-8"))
    assert "sign" in feishu_body and "timestamp" in feishu_body
