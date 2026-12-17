"""LLM study-card enrichment, deterministic fallback, and idempotent merge."""

from __future__ import annotations

import copy
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Callable, Mapping

from jsonschema import Draft202012Validator
from openai import OpenAI

try:
    from .fetcher import build_paper_links, normalize_paper
except ImportError:
    from fetcher import build_paper_links, normalize_paper

logger = logging.getLogger(__name__)

SCHEMA_PATH = Path(__file__).resolve().parent.parent / "schema" / "paper.schema.json"
_VALIDATOR_CACHE: dict[str, Draft202012Validator] = {}

TAG_RULES: tuple[tuple[str, str], ...] = (
    ("coding agent", "Coding Agent"),
    ("multi-agent", "Multi-Agent"),
    ("tool use", "Tool Use"),
    ("context engineering", "Context Engineering"),
    ("context management", "Context Management"),
    ("memory", "Memory"),
    ("reasoning", "Reasoning"),
    ("benchmark", "Benchmark"),
    ("harness", "Harness"),
    ("agent", "AI Agent"),
)

SYSTEM_PROMPT = """You are an AI research editor curating papers for a mobile-first AI Agent engineering feed.
Return STRICT valid JSON with the following exact keys:
{
  "title_zh": "Concise, accurate Chinese translation of the paper title",
  "tags": ["2 to 4 concise topic tags, e.g. Coding Agent, Tool Use, Memory, Context Management, Multi-Agent, Reasoning, Benchmark, Harness"],
  "relevance_score": 8.5,
  "study_card": {
    "one_liner_zh": "One crisp Chinese takeaway sentence (<= 100 chars, max 120 chars)",
    "pain_point": "What specific problem or bottleneck existing systems/methods suffer from (Chinese)",
    "core_method": [
      "Key technical contribution 1 (Chinese)",
      "Key technical contribution 2 (Chinese)"
    ],
    "key_results": "Main quantitative or qualitative experimental findings (Chinese)",
    "limitations": "Key caveats, assumptions, or remaining gaps (Chinese)",
    "why_read": "Practical value for AI Agent builders and researchers (Chinese)"
  }
}
Constraints:
- relevance_score must be a number between 0 and 10 (focus on AI Agents, coding agents, tool use, memory, context management, reasoning, benchmarks, harnesses).
- core_method must be a list of 1 to 3 concise non-empty strings.
- one_liner_zh must be <= 120 characters.
- Do not include markdown fences or extra keys.
"""


def get_schema_validator(def_name: str = "PaperItem") -> Draft202012Validator:
    if def_name not in _VALIDATOR_CACHE:
        schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        sub_schema = {
            "$schema": schema["$schema"],
            "$defs": schema["$defs"],
            "$ref": f"#/$defs/{def_name}",
        }
        _VALIDATOR_CACHE[def_name] = Draft202012Validator(sub_schema)
    return _VALIDATOR_CACHE[def_name]


def validate_against_schema(instance: Any, def_name: str = "PaperItem") -> list[str]:
    validator = get_schema_validator(def_name)
    return [
        f"{'.'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in sorted(
            validator.iter_errors(instance), key=lambda e: list(e.absolute_path)
        )
    ]


def _truncate(text: str, max_len: int) -> str:
    cleaned = re.sub(r"\s+", " ", text).strip()
    if len(cleaned) <= max_len:
        return cleaned
    if max_len <= 3:
        return cleaned[:max_len]
    return cleaned[: max_len - 3].rstrip() + "..."


def _clamp_score(value: Any, default: float = 5.0) -> float:
    if isinstance(value, bool):
        return default
    try:
        score = float(value)
    except (TypeError, ValueError):
        return default
    return round(min(max(score, 0.0), 10.0), 1)


def _derive_tags_and_score(paper: dict[str, Any]) -> tuple[list[str], float]:
    parts = [
        paper.get("title") or "",
        paper.get("summary") or "",
        paper.get("ai_summary") or "",
        " ".join(paper.get("ai_keywords") or []),
    ]
    searchable = " ".join(parts).lower()

    tags: list[str] = []
    matched_count = 0
    for keyword, label in TAG_RULES:
        if keyword in searchable:
            matched_count += 1
            if label not in tags:
                tags.append(label)

    if not tags:
        for kw in paper.get("ai_keywords") or []:
            cleaned = str(kw).strip()
            if cleaned and cleaned not in tags:
                tags.append(cleaned[:40])
            if len(tags) >= 3:
                break

    if not tags:
        tags = ["AI Research"]

    upvotes = int(paper.get("upvotes") or 0)
    stars = int(paper.get("github_stars") or 0)
    score = (
        4.2
        + min(matched_count, 3) * 1.1
        + min(upvotes / 25.0, 1.8)
        + min(stars / 200.0, 0.7)
    )
    return tags[:4], _clamp_score(score)


def _split_sentences(text: str) -> list[str]:
    cleaned = re.sub(r"\s+", " ", text or "").strip()
    if not cleaned:
        return []
    parts = re.split(r"(?<=[.!?。！？])\s+", cleaned)
    return [p.strip() for p in parts if p.strip()]


def build_fallback_enrichment(paper: dict[str, Any]) -> dict[str, Any]:
    """Deterministic, schema-compliant fallback when LLM is disabled or unavailable."""
    title_en = (paper.get("title") or "").strip() or f"Paper {paper.get('id', '')}".strip()
    ai_summary = (paper.get("ai_summary") or "").strip()
    summary = (paper.get("summary") or "").strip()
    primary_text = ai_summary or summary or title_en

    tags, score = _derive_tags_and_score(paper)
    sentences = _split_sentences(primary_text)
    first_sentence = sentences[0] if sentences else primary_text

    one_liner = _truncate(first_sentence, 120)
    pain_point = _truncate(
        sentences[0] if sentences else f"聚焦 {title_en} 所解决的核心任务与工程瓶颈。",
        360,
    )

    core_method: list[str] = []
    if len(sentences) >= 2:
        core_method.extend(_truncate(s, 240) for s in sentences[1:3])
    keywords = [str(k).strip() for k in (paper.get("ai_keywords") or []) if str(k).strip()]
    if not core_method and keywords:
        core_method.append(f"核心关键词与技术路径：{', '.join(keywords[:5])}。")
    if not core_method:
        core_method.append(_truncate(primary_text, 240))

    key_results = (
        _truncate(sentences[-1], 300)
        if len(sentences) >= 3
        else "详见论文实验章节与基准评测结果（当前为自动降级摘要模式）。"
    )
    limitations = "当前条目由规则降级模式生成，细节局限与适用边界请参考正文。"

    upvotes = int(paper.get("upvotes") or 0)
    stars = int(paper.get("github_stars") or 0)
    why_read = (
        f"命中主题 {', '.join(tags[:3])}（HF Upvotes: {upvotes}, GitHub Stars: {stars}），"
        "适合快速浏览方法思路并决定是否精读原文。"
    )

    return {
        "title_zh": title_en,
        "tags": tags,
        "relevance_score": score,
        "study_card": {
            "one_liner_zh": one_liner,
            "pain_point": pain_point,
            "core_method": core_method[:3],
            "key_results": key_results,
            "limitations": limitations,
            "why_read": why_read,
        },
    }


def _sanitize_enrichment(raw: dict[str, Any], paper: dict[str, Any]) -> dict[str, Any]:
    """Normalize LLM JSON output so it strictly conforms to PaperItem constraints."""
    fallback = build_fallback_enrichment(paper)
    if not isinstance(raw, dict):
        return fallback

    title_zh = str(raw.get("title_zh") or "").strip() or fallback["title_zh"]

    raw_tags = raw.get("tags")
    tags: list[str] = []
    if isinstance(raw_tags, list):
        for tag in raw_tags:
            cleaned = str(tag).strip()
            if cleaned and cleaned not in tags:
                tags.append(cleaned)
    if not tags:
        tags = fallback["tags"]

    relevance_score = _clamp_score(
        raw.get("relevance_score"), default=fallback["relevance_score"]
    )

    raw_card = raw.get("study_card")
    if not isinstance(raw_card, dict):
        return {
            "title_zh": title_zh,
            "tags": tags,
            "relevance_score": relevance_score,
            "study_card": fallback["study_card"],
        }

    fb_card = fallback["study_card"]
    one_liner_zh = _truncate(
        str(raw_card.get("one_liner_zh") or "").strip() or fb_card["one_liner_zh"],
        120,
    )
    pain_point = str(raw_card.get("pain_point") or "").strip() or fb_card["pain_point"]
    key_results = (
        str(raw_card.get("key_results") or "").strip() or fb_card["key_results"]
    )
    limitations = (
        str(raw_card.get("limitations") or "").strip() or fb_card["limitations"]
    )
    why_read = str(raw_card.get("why_read") or "").strip() or fb_card["why_read"]

    raw_methods = raw_card.get("core_method")
    core_method: list[str] = []
    if isinstance(raw_methods, list):
        for entry in raw_methods:
            cleaned = str(entry).strip()
            if cleaned:
                core_method.append(cleaned)
    elif isinstance(raw_methods, str) and raw_methods.strip():
        core_method.append(raw_methods.strip())
    if not core_method:
        core_method = fb_card["core_method"]
    core_method = core_method[:3]

    return {
        "title_zh": title_zh,
        "tags": tags,
        "relevance_score": relevance_score,
        "study_card": {
            "one_liner_zh": one_liner_zh,
            "pain_point": pain_point,
            "core_method": core_method,
            "key_results": key_results,
            "limitations": limitations,
            "why_read": why_read,
        },
    }


def _build_user_prompt(paper: dict[str, Any], content_excerpt: str = "") -> str:
    payload = {
        "id": paper.get("id"),
        "title": paper.get("title"),
        "authors": paper.get("authors") or [],
        "upvotes": paper.get("upvotes", 0),
        "github_stars": paper.get("github_stars", 0),
        "ai_keywords": paper.get("ai_keywords") or [],
        "ai_summary": paper.get("ai_summary") or "",
        "summary": paper.get("summary") or "",
    }
    if content_excerpt:
        payload["content_excerpt"] = content_excerpt[:4000]
    return (
        "Analyze the following paper metadata and generate the JSON study card.\n\n"
        + json.dumps(payload, ensure_ascii=False, indent=2)
    )


def call_llm_with_retry(
    paper: dict[str, Any],
    *,
    content_excerpt: str = "",
    config: dict[str, Any] | None = None,
    llm_client: Any = None,
    env: Mapping[str, str] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    max_retries: int | None = None,
    base_backoff: float = 1.0,
) -> dict[str, Any] | None:
    """Invoke OpenAI-compatible chat completions with exponential backoff retry."""
    environ = env if env is not None else os.environ
    llm_cfg = (config or {}).get("llm", {}) if isinstance(config, dict) else {}

    base_url = environ.get(llm_cfg.get("base_url_env", "LLM_BASE_URL")) or None
    api_key = environ.get(llm_cfg.get("api_key_env", "LLM_API_KEY")) or ""
    model = (
        environ.get(llm_cfg.get("model_env", "LLM_MODEL"))
        or llm_cfg.get("default_model")
        or "gpt-4o-mini"
    )
    retries = max(
        1, int(max_retries if max_retries is not None else llm_cfg.get("max_retries", 3))
    )
    timeout_seconds = float(llm_cfg.get("timeout_seconds", 60))

    if llm_client is None:
        if not api_key.strip():
            logger.info("LLM_API_KEY not configured; using deterministic fallback.")
            return None
        client_kwargs: dict[str, Any] = {
            "api_key": api_key.strip(),
            "timeout": timeout_seconds,
        }
        if base_url and base_url.strip():
            client_kwargs["base_url"] = base_url.strip()
        llm_client = OpenAI(**client_kwargs)

    user_prompt = _build_user_prompt(paper, content_excerpt=content_excerpt)
    last_error: Exception | None = None

    for attempt in range(1, retries + 1):
        try:
            response = llm_client.chat.completions.create(
                model=model,
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
                response_format={"type": "json_object"},
                temperature=0.2,
            )
            content = response.choices[0].message.content
            if not content:
                raise ValueError("LLM returned empty message content")
            parsed = json.loads(content)
            if not isinstance(parsed, dict):
                raise ValueError("LLM JSON payload is not an object")
            return parsed
        except Exception as exc:
            last_error = exc
            logger.warning(
                "LLM enrichment attempt %d/%d failed for %s: %s",
                attempt,
                retries,
                paper.get("id"),
                exc,
            )
            if attempt < retries:
                sleep_fn(base_backoff * (2 ** (attempt - 1)))

    logger.error(
        "LLM enrichment exhausted %d retries for %s (%s); degrading to fallback.",
        retries,
        paper.get("id"),
        last_error,
    )
    return None


def assemble_paper_item(
    paper: dict[str, Any],
    *,
    date: str,
    enrichment: dict[str, Any],
    content_source: str,
    content_path: str,
    enrichment_source: str = "fallback",
) -> dict[str, Any]:
    paper_id = str(paper["id"]).strip()
    title_en = (paper.get("title") or "").strip() or f"Paper {paper_id}"
    authors = [
        str(a).strip() for a in (paper.get("authors") or []) if str(a).strip()
    ]
    links_in = paper.get("links") if isinstance(paper.get("links"), dict) else {}
    item_type = str(paper.get("item_type") or "paper")
    if item_type == "paper" and re.match(r"^[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$", paper_id):
        links = build_paper_links(
            paper_id=paper_id,
            github_repo=paper.get("github_repo") or links_in.get("github_repo"),
            project_page=paper.get("project_page") or links_in.get("project_page"),
        )
        if links_in.get("primary_url"):
            links["primary_url"] = links_in["primary_url"]
        if links_in.get("discussion_url"):
            links["discussion_url"] = links_in["discussion_url"]
    else:
        links = {
            "hf_url": links_in.get("hf_url"),
            "arxiv_url": links_in.get("arxiv_url"),
            "pdf_url": links_in.get("pdf_url"),
            "github_repo": paper.get("github_repo") or links_in.get("github_repo"),
            "project_page": paper.get("project_page") or links_in.get("project_page"),
        }
        if links_in.get("primary_url"):
            links["primary_url"] = links_in["primary_url"]
        if links_in.get("discussion_url"):
            links["discussion_url"] = links_in["discussion_url"]

    score_breakdown = paper.get("score_breakdown") if isinstance(paper.get("score_breakdown"), dict) else None
    final_score = _clamp_score(
        score_breakdown["total"] if score_breakdown and "total" in score_breakdown else enrichment["relevance_score"]
    )
    metrics: dict[str, Any] = {
        "upvotes": max(0, int(paper.get("upvotes") or 0)),
        "github_stars": max(0, int(paper.get("github_stars") or 0)),
        "relevance_score": final_score,
    }
    if paper.get("hn_points"):
        metrics["hn_points"] = max(0, int(paper["hn_points"]))
    if paper.get("comments"):
        metrics["comments"] = max(0, int(paper["comments"]))
    sources_list = [str(s) for s in (paper.get("sources") or []) if str(s).strip()]
    if sources_list:
        metrics["source_count"] = len(set(sources_list))

    assembled: dict[str, Any] = {
        "id": paper_id,
        "date": date,
        "title_en": title_en,
        "title_zh": enrichment["title_zh"],
        "authors": authors,
        "published_at": paper.get("published_at") or None,
        "metrics": metrics,
        "links": links,
        "tags": enrichment["tags"],
        "hf_ai_summary": paper.get("ai_summary") or None,
        "study_card": enrichment["study_card"],
        "content_source": content_source,
        "content_path": content_path,
        "enrichment_source": enrichment_source,
    }
    if paper.get("item_type"):
        assembled["item_type"] = item_type
    if sources_list:
        assembled["sources"] = list(dict.fromkeys(sources_list))
    if paper.get("source_label"):
        assembled["source_label"] = str(paper["source_label"])
    if score_breakdown:
        assembled["score_breakdown"] = copy.deepcopy(score_breakdown)
    return assembled


def merge_existing_paper(
    existing: dict[str, Any], raw_paper: dict[str, Any]
) -> dict[str, Any]:
    """Idempotently refresh metrics & links while preserving LLM study card & metadata."""
    paper = normalize_paper(raw_paper) if "paper" in raw_paper else raw_paper
    merged = copy.deepcopy(existing)

    metrics = merged.setdefault("metrics", {})
    metrics["upvotes"] = max(int(metrics.get("upvotes") or 0), max(0, int(paper.get("upvotes") or 0)))
    metrics["github_stars"] = max(
        int(metrics.get("github_stars") or 0), max(0, int(paper.get("github_stars") or 0))
    )
    if paper.get("hn_points"):
        metrics["hn_points"] = max(int(metrics.get("hn_points") or 0), max(0, int(paper["hn_points"])))
    if paper.get("comments"):
        metrics["comments"] = max(int(metrics.get("comments") or 0), max(0, int(paper["comments"])))

    if isinstance(paper.get("score_breakdown"), dict):
        merged["score_breakdown"] = copy.deepcopy(paper["score_breakdown"])
        metrics["relevance_score"] = _clamp_score(paper["score_breakdown"].get("total", metrics.get("relevance_score", 5.0)))
    else:
        metrics["relevance_score"] = _clamp_score(metrics.get("relevance_score", 5.0))

    if paper.get("sources"):
        combined_sources = list(dict.fromkeys([*(merged.get("sources") or []), *(paper.get("sources") or [])]))
        merged["sources"] = combined_sources
        metrics["source_count"] = len(combined_sources)
    if paper.get("item_type") and not merged.get("item_type"):
        merged["item_type"] = paper["item_type"]
    if paper.get("source_label") and not merged.get("source_label"):
        merged["source_label"] = paper["source_label"]

    existing_links = merged.get("links") or {}
    raw_links = paper.get("links") if isinstance(paper.get("links"), dict) else {}
    paper_id = str(merged.get("id") or paper.get("id") or "").strip()
    github_repo = paper.get("github_repo") or raw_links.get("github_repo") or existing_links.get("github_repo")
    project_page = paper.get("project_page") or raw_links.get("project_page") or existing_links.get("project_page")
    if (merged.get("item_type") or "paper") == "paper" and re.match(r"^[0-9]{4}\.[0-9]{4,5}(v[0-9]+)?$", paper_id):
        next_links = build_paper_links(
            paper_id=paper_id,
            github_repo=github_repo,
            project_page=project_page,
        )
        for extra_k in ("primary_url", "discussion_url"):
            val = raw_links.get(extra_k) or existing_links.get(extra_k)
            if val:
                next_links[extra_k] = val
        merged["links"] = next_links
    else:
        next_links = dict(existing_links)
        for lk, lv in raw_links.items():
            if lv and not next_links.get(lk):
                next_links[lk] = lv
        if github_repo:
            next_links["github_repo"] = github_repo
        if project_page:
            next_links["project_page"] = project_page
        merged["links"] = next_links

    if not merged.get("hf_ai_summary") and paper.get("ai_summary"):
        merged["hf_ai_summary"] = paper["ai_summary"]

    return merged


def _has_llm_credentials(
    config: dict[str, Any] | None,
    llm_client: Any,
    env: Mapping[str, str] | None,
) -> bool:
    if llm_client is not None:
        return True
    environ = env if env is not None else os.environ
    llm_cfg = (config or {}).get("llm", {}) if isinstance(config, dict) else {}
    api_key = environ.get(llm_cfg.get("api_key_env", "LLM_API_KEY")) or ""
    return bool(api_key.strip())


def enrich_paper(
    raw_paper: dict[str, Any],
    *,
    date: str,
    content_source: str,
    content_path: str,
    content_excerpt: str = "",
    config: dict[str, Any] | None = None,
    dry_run: bool = False,
    existing_paper: dict[str, Any] | None = None,
    llm_client: Any = None,
    env: Mapping[str, str] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    """Produce a schema-validated PaperItem, upgrading prior fallback cards when LLM is available."""
    paper = normalize_paper(raw_paper, date=date) if "paper" in raw_paper else raw_paper

    if existing_paper is not None:
        existing_source = existing_paper.get("enrichment_source")
        should_upgrade = (
            not dry_run
            and existing_source == "fallback"
            and _has_llm_credentials(config, llm_client, env)
        )
        if not should_upgrade:
            merged = merge_existing_paper(existing_paper, paper)
            errors = validate_against_schema(merged, "PaperItem")
            if not errors:
                return merged
            logger.warning(
                "Existing paper %s failed schema validation after merge (%s); regenerating.",
                paper.get("id"),
                "; ".join(errors),
            )
        else:
            logger.info(
                "Upgrading prior fallback enrichment for %s now that LLM is configured.",
                paper.get("id"),
            )

    enrichment: dict[str, Any]
    enrichment_source = "fallback"
    if dry_run:
        enrichment = build_fallback_enrichment(paper)
    else:
        llm_raw = call_llm_with_retry(
            paper,
            content_excerpt=content_excerpt,
            config=config,
            llm_client=llm_client,
            env=env,
            sleep_fn=sleep_fn,
        )
        if llm_raw is not None:
            enrichment = _sanitize_enrichment(llm_raw, paper)
            enrichment_source = "llm"
        else:
            enrichment = build_fallback_enrichment(paper)

    item = assemble_paper_item(
        paper,
        date=date,
        enrichment=enrichment,
        content_source=content_source,
        content_path=content_path,
        enrichment_source=enrichment_source,
    )
    errors = validate_against_schema(item, "PaperItem")
    if errors:
        logger.warning(
            "Enriched paper %s failed schema validation (%s); falling back.",
            paper.get("id"),
            "; ".join(errors),
        )
        item = assemble_paper_item(
            paper,
            date=date,
            enrichment=build_fallback_enrichment(paper),
            content_source=content_source,
            content_path=content_path,
            enrichment_source="fallback",
        )
        fallback_errors = validate_against_schema(item, "PaperItem")
        if fallback_errors:
            raise ValueError(
                f"Fallback PaperItem invalid for {paper.get('id')}: {fallback_errors}"
            )
    return item
