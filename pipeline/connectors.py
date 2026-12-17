"""Pluggable multi-source connectors (HF, arXiv, GitHub, Hacker News, RSS/Atom) & cross-source fusion."""

from __future__ import annotations

import hashlib
import logging
import os
import re
import xml.etree.ElementTree as ET
from datetime import date as Date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import httpx
from bs4 import BeautifulSoup
from markdownify import markdownify

try:
    from .fetcher import (
        ARXIV_ID_RE,
        DEFAULT_TIMEOUT,
        USER_AGENT,
        build_paper_links,
        fetch_daily_papers,
        fetch_paper_content,
    )
except ImportError:
    from fetcher import (
        ARXIV_ID_RE,
        DEFAULT_TIMEOUT,
        USER_AGENT,
        build_paper_links,
        fetch_daily_papers,
        fetch_paper_content,
    )

logger = logging.getLogger(__name__)

ARXIV_API_URL = "https://export.arxiv.org/api/query"
GITHUB_SEARCH_URL = "https://api.github.com/search/repositories"
HN_ALGOLIA_URL = "https://hn.algolia.com/api/v1/search_by_date"

ARXIV_URL_EXTRACT_RE = re.compile(
    r"(?:arxiv\.org/(?:abs|pdf|html)/|huggingface\.co/papers/|arxiv[:\s]+)([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?)",
    re.IGNORECASE,
)
GITHUB_URL_EXTRACT_RE = re.compile(
    r"https?://github\.com/([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)",
    re.IGNORECASE,
)
TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "ref",
    "source",
}


def strip_arxiv_version(arxiv_id: str) -> str:
    return re.sub(r"v\d+$", "", arxiv_id.strip())


def extract_arxiv_id(text: str | None) -> str | None:
    if not text:
        return None
    m = ARXIV_URL_EXTRACT_RE.search(text)
    if m:
        return strip_arxiv_version(m.group(1))
    return None


def extract_github_repo(text: str | None) -> str | None:
    if not text:
        return None
    m = GITHUB_URL_EXTRACT_RE.search(text)
    if not m:
        return None
    repo = m.group(1).rstrip("/")
    if repo.endswith(".git"):
        repo = repo[:-4]
    parts = repo.split("/")
    if len(parts) != 2 or parts[0].lower() in {"topics", "search", "orgs", "features", "trending"}:
        return None
    return f"https://github.com/{parts[0]}/{parts[1]}"


def normalize_github_slug(repo_url: str | None) -> str | None:
    if not repo_url:
        return None
    extracted = extract_github_repo(repo_url)
    if not extracted:
        return None
    return extracted.replace("https://github.com/", "").lower()


def normalize_url(url: str | None) -> str | None:
    if not url or not isinstance(url, str):
        return None
    cleaned = url.strip()
    if not cleaned.startswith(("http://", "https://")):
        return None
    parsed = urlparse(cleaned)
    query_pairs = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=False)
        if k.lower() not in TRACKING_PARAMS
    ]
    path = parsed.path.rstrip("/") or "/"
    return urlunparse(
        (
            parsed.scheme.lower(),
            parsed.netloc.lower(),
            path,
            "",
            urlencode(query_pairs),
            "",
        )
    )


def slugify_id(prefix: str, raw: str) -> str:
    slug = re.sub(r"[^a-z0-9._-]+", "-", raw.lower()).strip("-._")
    if len(slug) > 64:
        digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]
        slug = f"{slug[:50].rstrip('-._')}-{digest}"
    if len(slug) < 3:
        digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:10]
        slug = f"item-{digest}"
    return f"{prefix}-{slug}"


def _clean_html_snippet(raw_html: str) -> str:
    if not raw_html:
        return ""
    if "<" not in raw_html:
        return re.sub(r"\s+", " ", raw_html).strip()
    soup = BeautifulSoup(raw_html, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    return re.sub(r"\s+", " ", soup.get_text(" ")).strip()


def _parse_iso_or_rfc2822(value: str | None) -> str | None:
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    except Exception:
        return None


def _base_non_paper_links(
    *,
    primary_url: str | None = None,
    github_repo: str | None = None,
    project_page: str | None = None,
    discussion_url: str | None = None,
) -> dict[str, str | None]:
    return {
        "hf_url": None,
        "arxiv_url": None,
        "pdf_url": None,
        "github_repo": github_repo,
        "project_page": project_page or primary_url,
        "primary_url": primary_url,
        "discussion_url": discussion_url,
    }


def fetch_hf_source(
    date: str,
    cfg: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    limit = int(cfg.get("limit", 60))
    label = str(cfg.get("label", "HuggingFace"))
    authority = float(cfg.get("authority_score", 8.5))
    raw_items = fetch_daily_papers(date=date, limit=limit, client=client)
    results: list[dict[str, Any]] = []
    for item in raw_items:
        pid = strip_arxiv_version(str(item.get("id") or ""))
        if not ARXIV_ID_RE.match(pid):
            continue
        item = dict(item)
        item["id"] = pid
        item["item_type"] = "paper"
        item["sources"] = ["hf"]
        item["source_label"] = label
        item["source_authority"] = authority
        item["hn_points"] = 0
        item["comments"] = 0
        links = dict(item.get("links") or build_paper_links(pid))
        links.setdefault("primary_url", links.get("hf_url"))
        links.setdefault("discussion_url", None)
        item["links"] = links
        results.append(item)
    return results


def fetch_arxiv_source(
    date: str,
    cfg: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    categories = [str(c).strip() for c in (cfg.get("categories") or ["cs.AI", "cs.CL", "cs.LG"]) if str(c).strip()]
    max_results = int(cfg.get("max_results", 40))
    label = str(cfg.get("label", "arXiv"))
    authority = float(cfg.get("authority_score", 7.5))
    query = " OR ".join(f"cat:{c}" for c in categories)

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        resp = http.get(
            ARXIV_API_URL,
            params={
                "search_query": query,
                "start": 0,
                "max_results": max_results,
                "sortBy": "submittedDate",
                "sortOrder": "descending",
            },
            headers={"User-Agent": USER_AGENT},
        )
        resp.raise_for_status()
        xml_text = resp.text
    finally:
        if owns_client:
            http.close()

    ns = {"atom": "http://www.w3.org/2005/Atom"}
    root = ET.fromstring(xml_text)
    results: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", ns):
        id_url = (entry.findtext("atom:id", default="", namespaces=ns) or "").strip()
        arxiv_id = extract_arxiv_id(id_url)
        if not arxiv_id or not ARXIV_ID_RE.match(arxiv_id):
            continue
        title = re.sub(r"\s+", " ", (entry.findtext("atom:title", default="", namespaces=ns) or "")).strip()
        summary = re.sub(r"\s+", " ", (entry.findtext("atom:summary", default="", namespaces=ns) or "")).strip()
        if not title:
            continue
        published = _parse_iso_or_rfc2822(entry.findtext("atom:published", default="", namespaces=ns))
        authors = [
            re.sub(r"\s+", " ", (a.findtext("atom:name", default="", namespaces=ns) or "")).strip()
            for a in entry.findall("atom:author", ns)
        ]
        authors = [a for a in authors if a]
        entry_cats = [c.attrib.get("term", "") for c in entry.findall("atom:category", ns) if c.attrib.get("term")]
        github_repo = extract_github_repo(summary)
        links = build_paper_links(arxiv_id, github_repo=github_repo)
        links["primary_url"] = links["arxiv_url"]
        links["discussion_url"] = None

        results.append(
            {
                "id": arxiv_id,
                "date": date,
                "item_type": "paper",
                "sources": ["arxiv"],
                "source_label": f"{label} {entry_cats[0]}" if entry_cats else label,
                "source_authority": authority,
                "title": title,
                "summary": summary,
                "ai_summary": None,
                "ai_keywords": entry_cats[:4],
                "upvotes": 0,
                "github_stars": 0,
                "hn_points": 0,
                "comments": 0,
                "github_repo": github_repo,
                "project_page": None,
                "authors": authors,
                "published_at": published,
                "links": links,
            }
        )
    return results


def fetch_github_source(
    date: str,
    cfg: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    queries = [str(q).strip() for q in (cfg.get("queries") or ["topic:ai-agent stars:>=30"]) if str(q).strip()]
    lookback_days = int(cfg.get("lookback_days", 14))
    max_results = int(cfg.get("max_results", 25))
    label = str(cfg.get("label", "GitHub"))
    authority = float(cfg.get("authority_score", 8.2))

    try:
        anchor = Date.fromisoformat(date)
    except ValueError:
        anchor = datetime.now(timezone.utc).date()
    since_date = (anchor - timedelta(days=lookback_days)).isoformat()

    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": USER_AGENT,
    }
    gh_token = os.getenv("GITHUB_TOKEN")
    if gh_token:
        headers["Authorization"] = f"Bearer {gh_token}"

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    seen_full_names: set[str] = set()
    results: list[dict[str, Any]] = []
    per_query = max(5, min(20, max_results))

    try:
        for raw_q in queries:
            q = f"{raw_q} pushed:>={since_date}" if "pushed:" not in raw_q else raw_q
            try:
                resp = http.get(
                    GITHUB_SEARCH_URL,
                    params={"q": q, "sort": "stars", "order": "desc", "per_page": per_query},
                    headers=headers,
                )
                resp.raise_for_status()
                payload = resp.json()
            except Exception as exc:
                logger.warning("GitHub search query '%s' failed: %s", raw_q, exc)
                continue

            for repo in payload.get("items") or []:
                if not isinstance(repo, dict):
                    continue
                full_name = str(repo.get("full_name") or "").strip()
                if not full_name or full_name.lower() in seen_full_names:
                    continue
                seen_full_names.add(full_name.lower())

                html_url = str(repo.get("html_url") or f"https://github.com/{full_name}").strip()
                desc = str(repo.get("description") or "").strip()
                stars = max(0, int(repo.get("stargazers_count") or 0))
                forks = max(0, int(repo.get("forks_count") or 0))
                topics = [str(t).strip() for t in (repo.get("topics") or []) if str(t).strip()]
                lang = str(repo.get("language") or "").strip()
                if lang and lang not in topics:
                    topics.append(lang)
                owner = (repo.get("owner") or {}).get("login") or full_name.split("/")[0]
                homepage = str(repo.get("homepage") or "").strip() or None
                pushed_at = _parse_iso_or_rfc2822(repo.get("pushed_at") or repo.get("updated_at"))

                arxiv_id = extract_arxiv_id(f"{desc} {homepage or ''}")
                if arxiv_id and ARXIV_ID_RE.match(arxiv_id):
                    links = build_paper_links(arxiv_id, github_repo=html_url, project_page=homepage)
                    links["primary_url"] = html_url
                    links["discussion_url"] = None
                    item_id = arxiv_id
                    item_type = "paper"
                else:
                    links = _base_non_paper_links(
                        primary_url=html_url,
                        github_repo=html_url,
                        project_page=homepage or html_url,
                    )
                    item_id = slugify_id("gh", full_name)
                    item_type = "repo"

                results.append(
                    {
                        "id": item_id,
                        "date": date,
                        "item_type": item_type,
                        "sources": ["github"],
                        "source_label": label,
                        "source_authority": authority,
                        "title": f"{full_name}: {desc}" if desc and len(desc) < 90 else full_name,
                        "summary": desc or f"Open-source repository {full_name} ({stars} stars, {forks} forks).",
                        "ai_summary": None,
                        "ai_keywords": topics[:6],
                        "upvotes": 0,
                        "github_stars": stars,
                        "hn_points": 0,
                        "comments": forks,
                        "github_repo": html_url,
                        "project_page": homepage,
                        "authors": [str(owner)],
                        "published_at": pushed_at,
                        "links": links,
                    }
                )
                if len(results) >= max_results:
                    return results
    finally:
        if owns_client:
            http.close()

    return results


def fetch_hacker_news_source(
    date: str,
    cfg: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    min_points = int(cfg.get("min_points", 45))
    max_results = int(cfg.get("max_results", 30))
    keywords = [str(k).lower().strip() for k in (cfg.get("keywords") or []) if str(k).strip()]
    label = str(cfg.get("label", "Hacker News"))
    authority = float(cfg.get("authority_score", 8.0))

    try:
        anchor = Date.fromisoformat(date)
    except ValueError:
        anchor = datetime.now(timezone.utc).date()
    start_ts = int(datetime(anchor.year, anchor.month, anchor.day, tzinfo=timezone.utc).timestamp()) - 48 * 3600
    end_ts = int(datetime(anchor.year, anchor.month, anchor.day, 23, 59, 59, tzinfo=timezone.utc).timestamp()) + 12 * 3600

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        resp = http.get(
            HN_ALGOLIA_URL,
            params={
                "tags": "story",
                "numericFilters": f"points>={min_points},created_at_i>={start_ts},created_at_i<={end_ts}",
                "hitsPerPage": max(40, max_results * 2),
            },
            headers={"User-Agent": USER_AGENT},
        )
        resp.raise_for_status()
        payload = resp.json()
    finally:
        if owns_client:
            http.close()

    results: list[dict[str, Any]] = []
    for hit in payload.get("hits") or []:
        if not isinstance(hit, dict):
            continue
        title = str(hit.get("title") or "").strip()
        if not title:
            continue
        story_url = str(hit.get("url") or "").strip()
        object_id = str(hit.get("objectID") or "").strip()
        hn_url = f"https://news.ycombinator.com/item?id={object_id}" if object_id else None
        points = max(0, int(hit.get("points") or 0))
        num_comments = max(0, int(hit.get("num_comments") or 0))
        author = str(hit.get("author") or "hn-user").strip()
        created_at = _parse_iso_or_rfc2822(hit.get("created_at"))
        story_text = _clean_html_snippet(str(hit.get("story_text") or ""))

        searchable = f"{title} {story_url} {story_text}".lower()
        if keywords and not any(kw in searchable for kw in keywords):
            continue

        arxiv_id = extract_arxiv_id(f"{story_url} {title} {story_text}")
        gh_repo = extract_github_repo(story_url)

        if arxiv_id and ARXIV_ID_RE.match(arxiv_id):
            item_id = arxiv_id
            item_type = "paper"
            links = build_paper_links(arxiv_id, github_repo=gh_repo)
            links["primary_url"] = story_url or links["arxiv_url"]
            links["discussion_url"] = hn_url
        elif gh_repo:
            gh_slug = normalize_github_slug(gh_repo) or object_id
            item_id = slugify_id("gh", gh_slug)
            item_type = "repo"
            links = _base_non_paper_links(
                primary_url=gh_repo,
                github_repo=gh_repo,
                project_page=gh_repo,
                discussion_url=hn_url,
            )
        else:
            item_id = slugify_id("hn", object_id or title)
            item_type = "discussion"
            links = _base_non_paper_links(
                primary_url=story_url or hn_url,
                project_page=story_url or hn_url,
                discussion_url=hn_url,
            )

        summary = story_text or f"Hacker News discussion ({points} points, {num_comments} comments): {title}"
        results.append(
            {
                "id": item_id,
                "date": date,
                "item_type": item_type,
                "sources": ["hn"],
                "source_label": label,
                "source_authority": authority,
                "title": title,
                "summary": summary,
                "ai_summary": None,
                "ai_keywords": ["Hacker News"],
                "upvotes": 0,
                "github_stars": 0,
                "hn_points": points,
                "comments": num_comments,
                "github_repo": gh_repo,
                "project_page": story_url or hn_url,
                "authors": [author],
                "published_at": created_at,
                "links": links,
            }
        )
        if len(results) >= max_results:
            break

    return results


def fetch_rss_feed_source(
    date: str,
    feed_cfg: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    feed_id = str(feed_cfg.get("id") or "feed").strip().lower()
    feed_name = str(feed_cfg.get("name") or feed_id).strip()
    url = str(feed_cfg.get("url") or "").strip()
    if not url:
        return []
    item_type = str(feed_cfg.get("item_type") or "blog").strip()
    if item_type not in {"paper", "repo", "blog", "discussion"}:
        item_type = "blog"
    authority = float(feed_cfg.get("authority_score", 8.5))
    max_items = int(feed_cfg.get("max_items", 8))

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        resp = http.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml"})
        resp.raise_for_status()
        xml_text = resp.text
    finally:
        if owns_client:
            http.close()

    root = ET.fromstring(xml_text)
    tag_name = root.tag.lower()
    results: list[dict[str, Any]] = []

    if tag_name.endswith("feed"):
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        entries = root.findall("atom:entry", ns) or root.findall("entry")
        for entry in entries[:max_items]:
            title = (
                entry.findtext("atom:title", default="", namespaces=ns)
                or entry.findtext("title", default="")
                or ""
            ).strip()
            link_el = entry.find("atom:link[@rel='alternate']", ns)
            if link_el is None:
                link_el = entry.find("atom:link", ns)
            if link_el is None:
                link_el = entry.find("link")
            link = (link_el.attrib.get("href", "") if link_el is not None else "").strip()
            summary_raw = (
                entry.findtext("atom:summary", default="", namespaces=ns)
                or entry.findtext("atom:content", default="", namespaces=ns)
                or entry.findtext("summary", default="")
                or entry.findtext("content", default="")
                or ""
            )
            published_raw = (
                entry.findtext("atom:published", default="", namespaces=ns)
                or entry.findtext("atom:updated", default="", namespaces=ns)
                or entry.findtext("published", default="")
                or entry.findtext("updated", default="")
            )
            author = (
                entry.findtext("atom:author/atom:name", default="", namespaces=ns)
                or feed_name
            ).strip()
            if not title:
                continue
            summary = _clean_html_snippet(summary_raw) or title
            arxiv_id = extract_arxiv_id(f"{link} {summary}")
            gh_repo = extract_github_repo(f"{link} {summary}")
            norm_link = normalize_url(link) or f"{feed_id}:{title}"
            item_id = arxiv_id if (arxiv_id and ARXIV_ID_RE.match(arxiv_id)) else slugify_id(
                "rss", f"{feed_id}-{hashlib.sha1(norm_link.encode('utf-8')).hexdigest()[:12]}"
            )
            resolved_type = "paper" if (arxiv_id and ARXIV_ID_RE.match(arxiv_id)) else item_type
            links = (
                build_paper_links(arxiv_id, github_repo=gh_repo, project_page=link or None)
                if resolved_type == "paper" and arxiv_id
                else _base_non_paper_links(primary_url=link or None, github_repo=gh_repo, project_page=link or None)
            )
            if resolved_type == "paper":
                links["primary_url"] = link or links.get("arxiv_url")
                links["discussion_url"] = None

            results.append(
                {
                    "id": item_id,
                    "date": date,
                    "item_type": resolved_type,
                    "sources": [f"rss:{feed_id}"],
                    "source_label": feed_name,
                    "source_authority": authority,
                    "title": title,
                    "summary": summary[:2000],
                    "raw_html": summary_raw,
                    "ai_summary": None,
                    "ai_keywords": [feed_name],
                    "upvotes": 0,
                    "github_stars": 0,
                    "hn_points": 0,
                    "comments": 0,
                    "github_repo": gh_repo,
                    "project_page": link or None,
                    "authors": [author],
                    "published_at": _parse_iso_or_rfc2822(published_raw),
                    "links": links,
                }
            )
    else:
        items = root.findall(".//item")
        for entry in items[:max_items]:
            title = (entry.findtext("title") or "").strip()
            link = (entry.findtext("link") or "").strip()
            desc_raw = (
                entry.findtext("{http://purl.org/rss/1.0/modules/content/}encoded")
                or entry.findtext("description")
                or ""
            )
            pub_date = entry.findtext("pubDate") or entry.findtext("{http://purl.org/dc/elements/1.1/}date")
            creator = entry.findtext("{http://purl.org/dc/elements/1.1/}creator") or entry.findtext("author") or feed_name
            if not title:
                continue
            summary = _clean_html_snippet(desc_raw) or title
            arxiv_id = extract_arxiv_id(f"{link} {summary}")
            gh_repo = extract_github_repo(f"{link} {summary}")
            norm_link = normalize_url(link) or f"{feed_id}:{title}"
            item_id = arxiv_id if (arxiv_id and ARXIV_ID_RE.match(arxiv_id)) else slugify_id(
                "rss", f"{feed_id}-{hashlib.sha1(norm_link.encode('utf-8')).hexdigest()[:12]}"
            )
            resolved_type = "paper" if (arxiv_id and ARXIV_ID_RE.match(arxiv_id)) else item_type
            links = (
                build_paper_links(arxiv_id, github_repo=gh_repo, project_page=link or None)
                if resolved_type == "paper" and arxiv_id
                else _base_non_paper_links(primary_url=link or None, github_repo=gh_repo, project_page=link or None)
            )
            if resolved_type == "paper":
                links["primary_url"] = link or links.get("arxiv_url")
                links["discussion_url"] = None

            results.append(
                {
                    "id": item_id,
                    "date": date,
                    "item_type": resolved_type,
                    "sources": [f"rss:{feed_id}"],
                    "source_label": feed_name,
                    "source_authority": authority,
                    "title": title,
                    "summary": summary[:2000],
                    "raw_html": desc_raw,
                    "ai_summary": None,
                    "ai_keywords": [feed_name],
                    "upvotes": 0,
                    "github_stars": 0,
                    "hn_points": 0,
                    "comments": 0,
                    "github_repo": gh_repo,
                    "project_page": link or None,
                    "authors": [str(creator).strip() or feed_name],
                    "published_at": _parse_iso_or_rfc2822(pub_date),
                    "links": links,
                }
            )

    return results


def _canonical_merge_key(item: dict[str, Any]) -> str:
    pid = str(item.get("id") or "").strip()
    if ARXIV_ID_RE.match(pid):
        return f"arxiv:{strip_arxiv_version(pid)}"
    links = item.get("links") or {}
    gh_slug = normalize_github_slug(item.get("github_repo") or links.get("github_repo"))
    if gh_slug and item.get("item_type") == "repo":
        return f"github:{gh_slug}"
    primary_url = normalize_url(links.get("primary_url") or item.get("project_page"))
    if primary_url:
        return f"url:{primary_url}"
    title_norm = re.sub(r"[^a-z0-9]+", "", str(item.get("title") or "").lower())
    return f"title:{title_norm[:80] or pid}"


def merge_multi_source_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate items across sources and fuse cross-platform popularity & resonance signals."""
    merged_by_key: dict[str, dict[str, Any]] = {}
    order: list[str] = []

    for raw in items:
        key = _canonical_merge_key(raw)
        if key not in merged_by_key:
            copy_item = dict(raw)
            copy_item["sources"] = list(dict.fromkeys(raw.get("sources") or ["hf"]))
            copy_item["links"] = dict(raw.get("links") or {})
            copy_item["ai_keywords"] = list(dict.fromkeys(raw.get("ai_keywords") or []))
            copy_item["authors"] = list(dict.fromkeys(raw.get("authors") or []))
            merged_by_key[key] = copy_item
            order.append(key)
            continue

        cur = merged_by_key[key]
        # Union sources & boost authority to max seen
        for s in raw.get("sources") or []:
            if s not in cur["sources"]:
                cur["sources"].append(s)
        cur["source_authority"] = max(
            float(cur.get("source_authority") or 7.0),
            float(raw.get("source_authority") or 7.0),
        )
        # Prefer paper type if any source identifies an arXiv paper
        if raw.get("item_type") == "paper" and cur.get("item_type") != "paper":
            cur["item_type"] = "paper"
            if ARXIV_ID_RE.match(str(raw.get("id") or "")):
                cur["id"] = strip_arxiv_version(str(raw["id"]))
        # Fuse heterogeneous community signals (keep max)
        cur["upvotes"] = max(int(cur.get("upvotes") or 0), int(raw.get("upvotes") or 0))
        cur["github_stars"] = max(int(cur.get("github_stars") or 0), int(raw.get("github_stars") or 0))
        cur["hn_points"] = max(int(cur.get("hn_points") or 0), int(raw.get("hn_points") or 0))
        cur["comments"] = max(int(cur.get("comments") or 0), int(raw.get("comments") or 0))

        # Prefer richer summary & metadata
        if len(str(raw.get("summary") or "")) > len(str(cur.get("summary") or "")):
            cur["summary"] = raw["summary"]
        if not cur.get("ai_summary") and raw.get("ai_summary"):
            cur["ai_summary"] = raw["ai_summary"]
        if not cur.get("github_repo") and raw.get("github_repo"):
            cur["github_repo"] = raw["github_repo"]
        if not cur.get("project_page") and raw.get("project_page"):
            cur["project_page"] = raw["project_page"]
        if not cur.get("published_at") and raw.get("published_at"):
            cur["published_at"] = raw["published_at"]

        for kw in raw.get("ai_keywords") or []:
            if kw not in cur["ai_keywords"]:
                cur["ai_keywords"].append(kw)
        if not cur["authors"] and raw.get("authors"):
            cur["authors"] = list(raw["authors"])

        cur_links = cur.get("links") or {}
        for lk, lv in (raw.get("links") or {}).items():
            if lv and not cur_links.get(lk):
                cur_links[lk] = lv
        cur["links"] = cur_links

    return [merged_by_key[k] for k in order]


def fetch_all_sources(
    date: str,
    sources_config: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> list[dict[str, Any]]:
    """Fault-isolated orchestration across all configured connectors."""
    src_cfg = sources_config.get("sources") if isinstance(sources_config, dict) else {}
    if not isinstance(src_cfg, dict):
        src_cfg = {}

    collected: list[dict[str, Any]] = []
    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        hf_cfg = src_cfg.get("hf_daily") or {}
        if hf_cfg.get("enabled", True):
            try:
                items = fetch_hf_source(date, hf_cfg, client=http)
                logger.info("Connector hf_daily returned %d items", len(items))
                collected.extend(items)
            except Exception as exc:
                logger.warning("Connector hf_daily failed: %s", exc)

        arxiv_cfg = src_cfg.get("arxiv_api") or {}
        if arxiv_cfg.get("enabled", False):
            try:
                items = fetch_arxiv_source(date, arxiv_cfg, client=http)
                logger.info("Connector arxiv_api returned %d items", len(items))
                collected.extend(items)
            except Exception as exc:
                logger.warning("Connector arxiv_api failed: %s", exc)

        gh_cfg = src_cfg.get("github_trending") or {}
        if gh_cfg.get("enabled", False):
            try:
                items = fetch_github_source(date, gh_cfg, client=http)
                logger.info("Connector github_trending returned %d items", len(items))
                collected.extend(items)
            except Exception as exc:
                logger.warning("Connector github_trending failed: %s", exc)

        hn_cfg = src_cfg.get("hacker_news") or {}
        if hn_cfg.get("enabled", False):
            try:
                items = fetch_hacker_news_source(date, hn_cfg, client=http)
                logger.info("Connector hacker_news returned %d items", len(items))
                collected.extend(items)
            except Exception as exc:
                logger.warning("Connector hacker_news failed: %s", exc)

        for feed_cfg in src_cfg.get("rss_feeds") or []:
            if not isinstance(feed_cfg, dict) or feed_cfg.get("enabled") is False:
                continue
            try:
                items = fetch_rss_feed_source(date, feed_cfg, client=http)
                logger.info("Connector rss:%s returned %d items", feed_cfg.get("id", "feed"), len(items))
                collected.extend(items)
            except Exception as exc:
                logger.warning("Connector rss:%s failed: %s", feed_cfg.get("id", "feed"), exc)
    finally:
        if owns_client:
            http.close()

    return merge_multi_source_items(collected)


def fetch_item_markdown(
    item: dict[str, Any],
    *,
    client: httpx.Client | None = None,
) -> tuple[str, str]:
    """Fetch best-available Markdown body for paper, repo, blog, or discussion items."""
    item_id = str(item.get("id") or "")
    item_type = str(item.get("item_type") or "paper")
    title = str(item.get("title") or item_id).strip()
    summary = str(item.get("summary") or "").strip()
    links = item.get("links") or {}

    if item_type == "paper" and ARXIV_ID_RE.match(item_id):
        return fetch_paper_content(
            paper_id=item_id,
            title=title,
            summary=summary,
            client=client,
        )

    owns_client = client is None
    http = client or httpx.Client(timeout=20.0, follow_redirects=True)
    try:
        if item_type == "repo":
            gh_slug = normalize_github_slug(item.get("github_repo") or links.get("github_repo"))
            if gh_slug:
                for branch in ("HEAD", "main", "master"):
                    try:
                        readme_url = f"https://raw.githubusercontent.com/{gh_slug}/{branch}/README.md"
                        resp = http.get(readme_url, headers={"User-Agent": USER_AGENT})
                        if resp.status_code == 200 and len(resp.text.strip()) >= 200:
                            body = resp.text.strip()[:35000]
                            return f"# {title}\n\n{body}\n", "github_readme"
                    except Exception:
                        continue
            repo_url = links.get("github_repo") or links.get("primary_url") or ""
            md = [
                f"# {title}",
                "",
                "## Repository Overview",
                "",
                summary or "Open-source AI repository.",
                "",
                f"- **GitHub**: {repo_url}" if repo_url else "",
                f"- **Stars**: {item.get('github_stars', 0)}",
            ]
            return "\n".join(line for line in md if line is not None).strip() + "\n", "rss_summary"

        # Blog / Discussion: convert embedded RSS HTML if rich, otherwise clean article brief
        raw_html = str(item.get("raw_html") or "").strip()
        if raw_html and "<" in raw_html and len(raw_html) >= 350:
            converted = markdownify(raw_html, heading_style="ATX").strip()
            if len(converted) >= 240:
                return f"# {title}\n\n{converted[:30000]}\n", "web_article"

        primary_url = links.get("primary_url") or links.get("project_page") or ""
        discussion_url = links.get("discussion_url") or ""
        md_lines = [
            f"# {title}",
            "",
            "## Summary",
            "",
            summary or title,
            "",
        ]
        if primary_url:
            md_lines.append(f"- **Original Link**: [{primary_url}]({primary_url})")
        if discussion_url and discussion_url != primary_url:
            md_lines.append(f"- **Community Discussion**: [{discussion_url}]({discussion_url})")
        return "\n".join(md_lines).strip() + "\n", "rss_summary"
    finally:
        if owns_client:
            http.close()
