"""Fetch daily papers and 3-tier Markdown content from Hugging Face and arXiv."""

from __future__ import annotations

import logging
import os
import re
from typing import Any
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup
from markdownify import markdownify

logger = logging.getLogger(__name__)

HF_DAILY_PAPERS_URL = "https://huggingface.co/api/daily_papers"
HF_PAPER_MD_URL = "https://huggingface.co/papers/{paper_id}.md"
ARXIV_HTML_URL = "https://arxiv.org/html/{paper_id}"
ARXIV_ID_RE = re.compile(r"^[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$")
MIN_CONTENT_LENGTH = 500
DEFAULT_TIMEOUT = 30.0
USER_AGENT = "HF-PaperPulse/0.1 (+https://github.com/hf-paper-pulse)"


def _to_non_negative_int(value: Any, default: int = 0) -> int:
    if value is None or isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return max(parsed, 0)


def _to_optional_str(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        return cleaned if cleaned else None
    return None


def _pick(paper: dict[str, Any], top: dict[str, Any], *keys: str) -> Any:
    for container in (paper, top):
        for key in keys:
            val = container.get(key)
            if val is None:
                continue
            if isinstance(val, str) and not val.strip():
                continue
            return val
    return None


def _extract_authors(raw_authors: Any) -> list[str]:
    if not isinstance(raw_authors, list):
        return []
    authors: list[str] = []
    for entry in raw_authors:
        name: str | None = None
        if isinstance(entry, str):
            name = _to_optional_str(entry)
        elif isinstance(entry, dict):
            name = _to_optional_str(entry.get("name"))
            if not name and isinstance(entry.get("user"), dict):
                name = _to_optional_str(
                    entry["user"].get("fullname") or entry["user"].get("name")
                )
        if name:
            authors.append(name)
    return authors


def _extract_keywords(raw_keywords: Any) -> list[str]:
    if not isinstance(raw_keywords, list):
        return []
    keywords: list[str] = []
    for item in raw_keywords:
        cleaned = _to_optional_str(item)
        if cleaned:
            keywords.append(cleaned)
    return keywords


def build_paper_links(
    paper_id: str,
    github_repo: str | None = None,
    project_page: str | None = None,
) -> dict[str, str | None]:
    return {
        "hf_url": f"https://huggingface.co/papers/{paper_id}",
        "arxiv_url": f"https://arxiv.org/abs/{paper_id}",
        "pdf_url": f"https://arxiv.org/pdf/{paper_id}.pdf",
        "github_repo": _to_optional_str(github_repo),
        "project_page": _to_optional_str(project_page),
    }


def normalize_paper(item: dict[str, Any], date: str | None = None) -> dict[str, Any]:
    """Defensively flatten a Hugging Face daily_papers item into a clean dictionary."""
    if not isinstance(item, dict):
        item = {}
    nested = item.get("paper")
    paper = nested if isinstance(nested, dict) else {}

    paper_id = _to_optional_str(_pick(paper, item, "id")) or ""
    title = _to_optional_str(_pick(paper, item, "title", "title_en")) or ""
    summary = _to_optional_str(_pick(paper, item, "summary")) or ""
    upvotes = _to_non_negative_int(_pick(paper, item, "upvotes"), default=0)
    ai_summary = _to_optional_str(
        _pick(paper, item, "ai_summary", "aiSummary", "hf_ai_summary")
    )
    ai_keywords = _extract_keywords(_pick(paper, item, "ai_keywords", "aiKeywords"))
    github_repo = _to_optional_str(_pick(paper, item, "githubRepo", "github_repo"))
    github_stars = _to_non_negative_int(
        _pick(paper, item, "githubStars", "github_stars"),
        default=0,
    )
    project_page = _to_optional_str(_pick(paper, item, "projectPage", "project_page"))
    authors = _extract_authors(_pick(paper, item, "authors"))
    published_at = _to_optional_str(_pick(paper, item, "publishedAt", "published_at"))

    normalized: dict[str, Any] = {
        "id": paper_id,
        "date": date or _to_optional_str(item.get("date")),
        "title": title,
        "summary": summary,
        "upvotes": upvotes,
        "ai_summary": ai_summary,
        "ai_keywords": ai_keywords,
        "github_repo": github_repo,
        "github_stars": github_stars,
        "project_page": project_page,
        "authors": authors,
        "published_at": published_at,
    }
    if paper_id:
        normalized["links"] = build_paper_links(
            paper_id=paper_id,
            github_repo=github_repo,
            project_page=project_page,
        )
    return normalized


def fetch_daily_papers(
    date: str,
    limit: int = 100,
    sort: str | None = None,
    hf_token: str | None = None,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    """Fetch and flatten daily papers from Hugging Face Daily Papers API."""
    params: dict[str, Any] = {"date": date, "limit": limit}
    if sort:
        params["sort"] = sort

    token = hf_token if hf_token is not None else os.getenv("HF_TOKEN")
    headers = {
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        response = http.get(HF_DAILY_PAPERS_URL, params=params, headers=headers)
        response.raise_for_status()
        payload = response.json()
    finally:
        if owns_client:
            http.close()

    if not isinstance(payload, list):
        logger.warning("Unexpected HF daily_papers payload type: %s", type(payload).__name__)
        return []

    papers: list[dict[str, Any]] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        normalized = normalize_paper(item, date=date)
        if normalized["id"]:
            papers.append(normalized)
    return papers


def matches_filter(raw_paper: dict[str, Any], config: dict[str, Any]) -> bool:
    """Check whether a paper passes topic whitelist OR hotness thresholds."""
    paper = normalize_paper(raw_paper) if "paper" in raw_paper else raw_paper
    filter_cfg = config.get("filter", config) if isinstance(config, dict) else {}

    min_upvotes = _to_non_negative_int(filter_cfg.get("min_upvotes"), default=25)
    min_github_stars = _to_non_negative_int(
        filter_cfg.get("min_github_stars"), default=100
    )

    upvotes = _to_non_negative_int(paper.get("upvotes"), default=0)
    github_stars = _to_non_negative_int(
        paper.get("github_stars", paper.get("githubStars")), default=0
    )
    if upvotes >= min_upvotes or github_stars >= min_github_stars:
        return True

    keywords = filter_cfg.get("keywords") or []
    text_parts: list[str] = []
    for field in ("title", "title_en", "summary", "ai_summary", "hf_ai_summary"):
        val = paper.get(field)
        if isinstance(val, str) and val.strip():
            text_parts.append(val)

    ai_keywords = paper.get("ai_keywords") or paper.get("aiKeywords") or []
    if isinstance(ai_keywords, list):
        text_parts.extend(str(kw) for kw in ai_keywords if kw)

    searchable = " ".join(text_parts).lower()
    return any(
        isinstance(kw, str) and kw.strip() and kw.strip().lower() in searchable
        for kw in keywords
    )


def _rewrite_arxiv_urls(container: Any, paper_id: str) -> None:
    base_url = f"https://arxiv.org/html/{paper_id}/"

    for img in container.find_all("img"):
        src = img.get("src")
        if not isinstance(src, str) or not src.strip():
            continue
        src = src.strip()
        if src.startswith("//"):
            img["src"] = f"https:{src}"
        elif not src.startswith(("http://", "https://", "data:")):
            img["src"] = urljoin(base_url, src)

    for anchor in container.find_all("a"):
        href = anchor.get("href")
        if not isinstance(href, str) or not href.strip():
            continue
        href = href.strip()
        if href.startswith("//"):
            anchor["href"] = f"https:{href}"
        elif not href.startswith(
            ("http://", "https://", "#", "mailto:", "javascript:", "data:")
        ):
            anchor["href"] = urljoin(base_url, href)


def _preserve_math_nodes(container: Any) -> None:
    for math_tag in container.find_all("math"):
        tex_annotation = math_tag.find(
            "annotation", attrs={"encoding": "application/x-tex"}
        )
        if tex_annotation and tex_annotation.get_text(strip=True):
            tex = tex_annotation.get_text(strip=True)
            if math_tag.get("display") == "block":
                replacement = f"\n\n$${tex}$$\n\n"
            else:
                replacement = f"${tex}$"
        else:
            replacement = math_tag.get_text(" ", strip=True)
        math_tag.replace_with(replacement)


def convert_arxiv_html_to_markdown(html: str, paper_id: str) -> str:
    """Clean arXiv HTML article body, rewrite relative links, and convert to Markdown."""
    soup = BeautifulSoup(html, "html.parser")
    for tag_name in ("nav", "header", "footer", "script", "style", "noscript"):
        for node in soup.find_all(tag_name):
            node.decompose()

    body = (
        soup.find("article")
        or soup.find("main")
        or soup.find("div", class_="ltx_page_main")
        or soup.body
        or soup
    )

    _preserve_math_nodes(body)
    _rewrite_arxiv_urls(body, paper_id)

    md = markdownify(str(body), heading_style="ATX")
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip()


def build_abstract_markdown(title: str, summary: str) -> str:
    safe_title = _to_optional_str(title) or "Untitled Paper"
    safe_summary = _to_optional_str(summary) or "Abstract not available."
    return f"# {safe_title}\n\n## Abstract\n\n{safe_summary}\n"


def fetch_paper_content(
    paper_id: str,
    title: str,
    summary: str,
    client: httpx.Client | None = None,
) -> tuple[str, str]:
    """3-tier paper content fetcher: hf_md -> arxiv_html -> abstract_only."""
    headers = {"User-Agent": USER_AGENT}
    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)

    try:
        # Tier 1: Hugging Face hosted Markdown
        try:
            hf_resp = http.get(
                HF_PAPER_MD_URL.format(paper_id=paper_id), headers=headers
            )
            if hf_resp.status_code == 200:
                hf_md = hf_resp.text.strip()
                if len(hf_md) >= MIN_CONTENT_LENGTH:
                    return hf_md, "hf_md"
        except httpx.HTTPError as exc:
            logger.debug("HF markdown fetch failed for %s: %s", paper_id, exc)

        # Tier 2: arXiv HTML cleaned to Markdown
        try:
            arxiv_resp = http.get(
                ARXIV_HTML_URL.format(paper_id=paper_id), headers=headers
            )
            if arxiv_resp.status_code == 200:
                arxiv_md = convert_arxiv_html_to_markdown(arxiv_resp.text, paper_id)
                if len(arxiv_md) >= MIN_CONTENT_LENGTH:
                    return arxiv_md, "arxiv_html"
        except httpx.HTTPError as exc:
            logger.debug("arXiv HTML fetch failed for %s: %s", paper_id, exc)
    finally:
        if owns_client:
            http.close()

    # Tier 3: Abstract fallback
    return build_abstract_markdown(title=title, summary=summary), "abstract_only"
