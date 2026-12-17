"""Unit tests for pipeline/fetcher.py."""

from __future__ import annotations

import json

import httpx
import pytest

import fetcher


def test_normalize_paper_nested_and_top_level_fallbacks() -> None:
    nested_item = {
        "title": "Top-level fallback title",
        "publishedAt": "2026-12-07T18:00:00Z",
        "paper": {
            "id": "2512.01234",
            "title": "RepoGraph-R1: Coding Agent Compaction",
            "summary": "A coding agent paper.",
            "upvotes": 42,
            "ai_summary": "Reduces token usage for coding agents.",
            "ai_keywords": ["coding agent", "context management"],
            "githubRepo": "https://github.com/org/repograph",
            "githubStars": 310,
            "projectPage": "https://repograph.dev",
            "authors": [{"name": "Alice Chen"}, {"user": {"fullname": "Bob Li"}}],
        },
    }
    norm = fetcher.normalize_paper(nested_item, date="2026-12-08")
    assert norm["id"] == "2512.01234"
    assert norm["date"] == "2026-12-08"
    assert norm["title"] == "RepoGraph-R1: Coding Agent Compaction"
    assert norm["upvotes"] == 42
    assert norm["github_stars"] == 310
    assert norm["github_repo"] == "https://github.com/org/repograph"
    assert norm["project_page"] == "https://repograph.dev"
    assert norm["authors"] == ["Alice Chen", "Bob Li"]
    assert norm["published_at"] == "2026-12-07T18:00:00Z"
    assert norm["links"]["hf_url"] == "https://huggingface.co/papers/2512.01234"
    assert norm["links"]["arxiv_url"] == "https://arxiv.org/abs/2512.01234"
    assert norm["links"]["pdf_url"] == "https://arxiv.org/pdf/2512.01234.pdf"

    # Missing optional fields & top-level-only fields must never raise
    sparse_item = {
        "id": "2512.99999",
        "title": "Sparse Paper",
        "upvotes": None,
        "githubStars": -5,
        "authors": ["Solo Researcher", "", None],
    }
    sparse = fetcher.normalize_paper(sparse_item)
    assert sparse["id"] == "2512.99999"
    assert sparse["title"] == "Sparse Paper"
    assert sparse["summary"] == ""
    assert sparse["upvotes"] == 0
    assert sparse["github_stars"] == 0
    assert sparse["ai_summary"] is None
    assert sparse["ai_keywords"] == []
    assert sparse["github_repo"] is None
    assert sparse["project_page"] is None
    assert sparse["authors"] == ["Solo Researcher"]
    assert sparse["published_at"] is None


def test_fetch_daily_papers_sends_params_and_auth() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        return httpx.Response(
            200,
            json=[
                {
                    "paper": {
                        "id": "2512.00001",
                        "title": "Tool Use Benchmark",
                        "upvotes": 10,
                    }
                }
            ],
        )

    transport = httpx.MockTransport(handler)
    with httpx.Client(transport=transport) as client:
        papers = fetcher.fetch_daily_papers(
            date="2026-12-08",
            limit=50,
            sort="trending",
            hf_token="hf_secret_token",
            client=client,
        )

    assert "date=2026-12-08" in str(captured["url"])
    assert "limit=50" in str(captured["url"])
    assert "sort=trending" in str(captured["url"])
    assert captured["auth"] == "Bearer hf_secret_token"
    assert len(papers) == 1
    assert papers[0]["id"] == "2512.00001"


def test_matches_filter_keywords_and_hotness() -> None:
    config = {
        "filter": {
            "keywords": [
                "agent",
                "coding agent",
                "multi-agent",
                "tool use",
                "memory",
                "context engineering",
                "context management",
                "reasoning",
                "benchmark",
                "harness",
            ],
            "min_upvotes": 25,
            "min_github_stars": 100,
        }
    }

    # Matches via keyword in title (case-insensitive)
    assert fetcher.matches_filter(
        {"title": "Execution HARNESS for Evaluators", "upvotes": 2, "github_stars": 0},
        config,
    )
    # Matches via keyword in ai_keywords
    assert fetcher.matches_filter(
        {
            "title": "Unrelated Title",
            "ai_keywords": ["Long-Term Memory"],
            "upvotes": 0,
            "github_stars": 0,
        },
        config,
    )
    # Matches via upvotes threshold
    assert fetcher.matches_filter(
        {"title": "Protein Folding v4", "upvotes": 25, "github_stars": 0},
        config,
    )
    # Matches via GitHub stars threshold
    assert fetcher.matches_filter(
        {"title": "CUDA Kernel Optimizer", "upvotes": 3, "github_stars": 100},
        config,
    )
    # Fails both keyword and hotness checks
    assert not fetcher.matches_filter(
        {
            "title": "Low-Light Image Denoising",
            "summary": "Improves PSNR on night photos.",
            "ai_summary": "Better denoising.",
            "ai_keywords": ["computer vision"],
            "upvotes": 12,
            "github_stars": 45,
        },
        config,
    )


def test_fetch_paper_content_tier1_hf_md() -> None:
    long_md = "# Full Paper\n\n" + ("Detailed technical content about coding agents. " * 20)

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == "https://huggingface.co/papers/2512.01234.md":
            return httpx.Response(200, text=long_md)
        pytest.fail(f"Unexpected fallback request: {request.url}")

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        md, source = fetcher.fetch_paper_content(
            "2512.01234", "Title", "Short summary", client=client
        )

    assert source == "hf_md"
    assert md.startswith("# Full Paper")
    assert len(md) >= 500


def test_fetch_paper_content_tier2_arxiv_html_cleans_and_rewrites_urls() -> None:
    body_text = "Our execution harness verifies multi-step agent trajectories reliably. " * 15
    arxiv_html = f"""
    <html>
      <head>
        <style>.hidden {{ display: none; }}</style>
        <script>console.log("bad script");</script>
      </head>
      <body>
        <header><h1>Site Banner Should Disappear</h1></header>
        <nav><a href="/home">Nav Item Should Disappear</a></nav>
        <article>
          <h1>VeriHarness Paper</h1>
          <p>{body_text}</p>
          <p>Inline math: <math><mi>x</mi><annotation encoding="application/x-tex">\\alpha + \\beta</annotation></math></p>
          <figure>
            <img src="figures/arch.png" alt="Architecture" />
          </figure>
          <p>See <a href="appendix/proofs.html">Appendix</a> and <a href="#sec1">Section 1</a>.</p>
        </article>
        <footer>Copyright Footer Should Disappear</footer>
      </body>
    </html>
    """

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith(".md"):
            return httpx.Response(200, text="Too short")
        if url == "https://arxiv.org/html/2512.01987":
            return httpx.Response(200, text=arxiv_html)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        md, source = fetcher.fetch_paper_content(
            "2512.01987", "VeriHarness Paper", "Fallback summary", client=client
        )

    assert source == "arxiv_html"
    assert "Site Banner Should Disappear" not in md
    assert "Nav Item Should Disappear" not in md
    assert "Copyright Footer Should Disappear" not in md
    assert "bad script" not in md
    assert "https://arxiv.org/html/2512.01987/figures/arch.png" in md
    assert "https://arxiv.org/html/2512.01987/appendix/proofs.html" in md
    assert "(#sec1)" in md
    assert "$\\alpha + \\beta$" in md


def test_fetch_paper_content_tier3_abstract_only() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        md, source = fetcher.fetch_paper_content(
            "2512.03105",
            "PocketBench",
            "Measures mobile VLM latency and energy.",
            client=client,
        )

    assert source == "abstract_only"
    assert "# PocketBench" in md
    assert "Measures mobile VLM latency and energy." in md
