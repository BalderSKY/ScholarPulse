"""Unit tests for pipeline/notifier.py."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx

import notifier


def _make_paper(paper_id: str, score: float, title_zh: str) -> dict[str, Any]:
    return {
        "id": paper_id,
        "date": "2026-12-08",
        "title_en": f"Paper {paper_id}",
        "title_zh": title_zh,
        "metrics": {"upvotes": 30, "github_stars": 120, "relevance_score": score},
        "study_card": {"one_liner_zh": f"{title_zh} 的核心结论"},
    }


def _enabled_config() -> dict[str, Any]:
    return {
        "notifications": {
            "min_push_score": 7.5,
            "max_individual_pushes": 3,
            "pwa_base_url": "https://example.github.io/hf-paper-pulse/",
            "bark": {"enabled": True, "url_env": "BARK_URL"},
            "ntfy": {"enabled": True, "url_env": "NTFY_URL", "token_env": "NTFY_TOKEN"},
            "webhook": {
                "enabled": True,
                "url_env": "WEBHOOK_URL",
                "secret_env": "WEBHOOK_SECRET",
            },
        }
    }


def test_notify_individual_papers_and_filters_low_score() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"ok": True})

    papers = [
        _make_paper("2512.01234", 9.5, "分层上下文压缩"),
        _make_paper("2512.01987", 8.1, "闭环执行验证"),
        _make_paper("2512.03105", 6.8, "低分忽略论文"),
    ]
    env = {
        "BARK_URL": "https://api.day.app/testkey/",
        "NTFY_URL": "https://ntfy.sh/hf-paper-pulse",
        "NTFY_TOKEN": "tk_ntfy",
        "WEBHOOK_URL": "https://hooks.example.com/papers",
        "WEBHOOK_SECRET": "sec_123",
    }

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = notifier.notify_new_papers(
            papers,
            date="2026-12-08",
            config=_enabled_config(),
            env=env,
            client=client,
        )

    # 2 qualifying papers * 3 channels = 6 requests
    assert result == {"messages": 2, "sent": 6, "errors": 0}
    assert len(requests) == 6

    bark_reqs = [r for r in requests if str(r.url).startswith("https://api.day.app/")]
    assert len(bark_reqs) == 2
    first_bark = urlparse(str(bark_reqs[0].url))
    qs = parse_qs(first_bark.query)
    assert qs["url"] == ["https://example.github.io/hf-paper-pulse/#/paper/2512.01234"]
    assert "分层上下文压缩" in unquote(first_bark.path)

    ntfy_reqs = [r for r in requests if str(r.url).startswith("https://ntfy.sh/")]
    assert len(ntfy_reqs) == 2
    assert ntfy_reqs[0].method == "POST"
    assert ntfy_reqs[0].headers["Click"] == "https://example.github.io/hf-paper-pulse/#/paper/2512.01234"
    assert ntfy_reqs[0].headers["Authorization"] == "Bearer tk_ntfy"
    assert "Title" in ntfy_reqs[0].headers

    webhook_reqs = [r for r in requests if str(r.url).startswith("https://hooks.example.com/")]
    assert len(webhook_reqs) == 2
    assert webhook_reqs[0].headers["X-Webhook-Secret"] == "sec_123"
    payload = json.loads(webhook_reqs[0].content.decode("utf-8"))
    assert payload["event"] == "paper_alert"
    assert payload["deep_link"] == "https://example.github.io/hf-paper-pulse/#/paper/2512.01234"


def test_notify_aggregates_more_than_three_papers_into_single_digest() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json={"ok": True})

    papers = [
        _make_paper("2512.00001", 7.8, "第四高分论文"),
        _make_paper("2512.00002", 9.6, "第一高分论文"),
        _make_paper("2512.00003", 8.9, "第二高分论文"),
        _make_paper("2512.00004", 8.4, "第三高分论文"),
        _make_paper("2512.00005", 7.5, "第五高分论文"),
    ]
    env = {"WEBHOOK_URL": "https://hooks.example.com/digest"}
    cfg = _enabled_config()
    cfg["notifications"]["bark"]["enabled"] = False
    cfg["notifications"]["ntfy"]["enabled"] = False

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = notifier.notify_new_papers(
            papers,
            date="2026-12-08",
            config=cfg,
            env=env,
            client=client,
        )

    assert result == {"messages": 1, "sent": 1, "errors": 0}
    assert len(requests) == 1
    payload = json.loads(requests[0].content.decode("utf-8"))
    assert payload["event"] == "daily_digest"
    assert payload["deep_link"] == "https://example.github.io/hf-paper-pulse/#/?date=2026-12-08"
    assert "1. 第一高分论文 (9.6)" in payload["body"]
    assert "2. 第二高分论文 (8.9)" in payload["body"]
    assert "3. 第三高分论文 (8.4)" in payload["body"]
    assert "第四高分论文" not in payload["body"]
    assert len(payload["papers"]) == 5


def test_notify_handles_network_errors_without_crashing() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "day.app" in str(request.url):
            raise httpx.ConnectError("connection refused")
        if "ntfy.sh" in str(request.url):
            return httpx.Response(503, text="service unavailable")
        return httpx.Response(200, json={"ok": True})

    papers = [_make_paper("2512.01234", 9.0, "容错测试论文")]
    env = {
        "BARK_URL": "https://api.day.app/key",
        "NTFY_URL": "https://ntfy.sh/topic",
        "WEBHOOK_URL": "https://hooks.example.com/ok",
    }

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = notifier.notify_new_papers(
            papers,
            date="2026-12-08",
            config=_enabled_config(),
            env=env,
            client=client,
        )

    assert result == {"messages": 1, "sent": 1, "errors": 2}


def test_notify_allows_pwa_base_url_env_override() -> None:
    captured: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(200, json={"ok": True})

    papers = [_make_paper("2512.01234", 9.0, "公开部署测试论文")]
    env = {
        "WEBHOOK_URL": "https://hooks.example.com/ok",
        "PWA_BASE_URL": "https://scholarpulse.myorg.org/",
    }
    cfg = _enabled_config()
    cfg["notifications"]["bark"]["enabled"] = False
    cfg["notifications"]["ntfy"]["enabled"] = False

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = notifier.notify_new_papers(
            papers,
            date="2026-12-08",
            config=cfg,
            env=env,
            client=client,
        )

    assert result == {"messages": 1, "sent": 1, "errors": 0}
    assert captured[0]["deep_link"] == "https://scholarpulse.myorg.org/#/paper/2512.01234"
