"""Two-stage algorithmic ranking engine (Stage 1 multi-factor + Stage 2 LLM semantic reranker)."""

from __future__ import annotations

import json
import logging
import math
import os
import re
from datetime import datetime, timezone
from typing import Any, Callable, Mapping

from openai import OpenAI

logger = logging.getLogger(__name__)

DEFAULT_WEIGHTS: dict[str, float] = {
    "resonance": 0.24,
    "popularity": 0.24,
    "topic_match": 0.26,
    "freshness": 0.12,
    "authority": 0.14,
}

DEFAULT_TOPICS: list[dict[str, Any]] = [
    {"keyword": "coding agent", "label": "Coding Agent", "weight": 3.0},
    {"keyword": "context engineering", "label": "Context Engineering", "weight": 2.8},
    {"keyword": "context management", "label": "Context Management", "weight": 2.6},
    {"keyword": "multi-agent", "label": "Multi-Agent", "weight": 2.6},
    {"keyword": "tool use", "label": "Tool Use", "weight": 2.4},
    {"keyword": "memory", "label": "Memory", "weight": 2.4},
    {"keyword": "harness", "label": "Harness", "weight": 2.4},
    {"keyword": "agent", "label": "AI Agent", "weight": 2.2},
    {"keyword": "reasoning", "label": "Reasoning", "weight": 2.0},
    {"keyword": "benchmark", "label": "Benchmark", "weight": 1.8},
    {"keyword": "mcp", "label": "MCP", "weight": 2.2},
    {"keyword": "robotics", "label": "Robotics", "weight": 1.8},
    {"keyword": "vla", "label": "VLA", "weight": 1.8},
    {"keyword": "inference", "label": "Inference", "weight": 1.8},
    {"keyword": "multimodal", "label": "Multimodal", "weight": 1.6},
    {"keyword": "world model", "label": "World Model", "weight": 1.8},
]

SOURCE_DISPLAY: dict[str, str] = {
    "hf": "HF",
    "arxiv": "arXiv",
    "github": "GitHub",
    "hn": "HN",
}

RERANK_SYSTEM_PROMPT = """You are a senior AI research & engineering curator ranking daily multi-source intelligence (papers, repos, lab blogs, HN discussions).
Given a JSON list of candidate items and the user's interest topics, return STRICT JSON:
{
  "scores": {
    "<item_id>": {
      "llm_score": 8.6,
      "why_recommended": "一句中文推荐理由（<=60字，点明突破点或与Agent/系统的关联）"
    }
  }
}
Rules:
- llm_score must be a number in [0, 10] measuring novelty, technical depth, and relevance to the interest topics.
- Reward concrete engineering breakthroughs, verified benchmarks, and cross-source consensus; penalize fluff.
- Output STRICT valid JSON only, no markdown fences."""


def _clamp(value: float, lo: float = 0.0, hi: float = 10.0) -> float:
    return round(min(max(float(value), lo), hi), 1)


def _normalize_weights(raw: Mapping[str, Any] | None) -> dict[str, float]:
    weights = dict(DEFAULT_WEIGHTS)
    if isinstance(raw, Mapping):
        for k in weights:
            if k in raw:
                try:
                    val = float(raw[k])
                    if val >= 0:
                        weights[k] = val
                except (TypeError, ValueError):
                    pass
    total = sum(weights.values())
    if total <= 0:
        return dict(DEFAULT_WEIGHTS)
    return {k: v / total for k, v in weights.items()}


def _source_short_name(src: str) -> str:
    if src in SOURCE_DISPLAY:
        return SOURCE_DISPLAY[src]
    if src.startswith("rss:"):
        return src.split(":", 1)[1].upper()
    return src.upper()


def compute_resonance_score(sources: list[str]) -> float:
    n = len(set(sources))
    if n >= 4:
        return 10.0
    if n == 3:
        return 9.0
    if n == 2:
        return 7.4
    return 3.2


def compute_popularity_score(item: Mapping[str, Any]) -> float:
    upvotes = max(0, int(item.get("upvotes") or 0))
    stars = max(0, int(item.get("github_stars") or 0))
    hn_points = max(0, int(item.get("hn_points") or 0))
    comments = max(0, int(item.get("comments") or 0))

    # Log-normalized curves calibrated so strong daily signals land in 7.0..9.5
    s_hf = min(10.0, (math.log1p(upvotes) / math.log1p(120)) * 10.0) if upvotes > 0 else 0.0
    s_gh = min(10.0, (math.log1p(stars) / math.log1p(2500)) * 10.0) if stars > 0 else 0.0
    s_hn = min(10.0, (math.log1p(hn_points) / math.log1p(450)) * 10.0) if hn_points > 0 else 0.0
    s_cm = min(10.0, (math.log1p(comments) / math.log1p(250)) * 8.0) if comments > 0 else 0.0

    signals = sorted([s_hf, s_gh, s_hn, s_cm], reverse=True)
    if signals[0] <= 0:
        # Official lab RSS blogs have no upvotes/stars metric; use authority-calibrated baseline
        if item.get("item_type") == "blog":
            auth = float(item.get("source_authority") or 8.0)
            return _clamp(max(5.5, min(8.2, auth - 1.2)))
        return 2.5
    # Primary signal dominates, secondary signal adds cross-metric lift
    return _clamp(signals[0] * 0.8 + signals[1] * 0.25)


def compute_topic_match(
    item: Mapping[str, Any],
    interest_topics: list[dict[str, Any]] | None = None,
) -> tuple[float, list[str]]:
    topics = interest_topics if interest_topics else DEFAULT_TOPICS
    text = " ".join(
        [
            str(item.get("title") or item.get("title_en") or ""),
            str(item.get("summary") or ""),
            str(item.get("ai_summary") or ""),
            " ".join(str(k) for k in (item.get("ai_keywords") or [])),
        ]
    ).lower()

    matched_labels: list[str] = []
    weight_sum = 0.0
    for rule in topics:
        raw_kws = rule.get("keywords")
        if isinstance(raw_kws, list) and raw_kws:
            kws = [str(k).strip().lower() for k in raw_kws if str(k).strip()]
        else:
            single = str(rule.get("keyword") or "").strip().lower()
            kws = [single] if single else []
        label = str(rule.get("label") or (kws[0] if kws else "")).strip()
        w = float(rule.get("weight") or 1.5)
        if kws and any(kw in text for kw in kws):
            weight_sum += w
            if label and label not in matched_labels:
                matched_labels.append(label)

    if weight_sum <= 0:
        return 2.8, matched_labels
    score = min(10.0, 3.4 + weight_sum * 1.15)
    return _clamp(score), matched_labels[:4]


def filter_muted_items(
    items: list[dict[str, Any]],
    mute_topics: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """Filter or tag items matching mute_topics exported from Research Studio."""
    if not mute_topics:
        return list(items), 0
    kept: list[dict[str, Any]] = []
    hidden_count = 0
    for raw in items:
        text = " ".join(
            [
                str(raw.get("title") or raw.get("title_en") or ""),
                str(raw.get("summary") or ""),
                str(raw.get("ai_summary") or ""),
                " ".join(str(k) for k in (raw.get("ai_keywords") or [])),
            ]
        ).lower()
        hide = False
        demote = False
        for rule in mute_topics:
            if not isinstance(rule, dict):
                continue
            raw_kws = rule.get("keywords")
            kws = (
                [str(k).strip().lower() for k in raw_kws if str(k).strip()]
                if isinstance(raw_kws, list)
                else ([str(rule.get("keyword") or "").strip().lower()] if rule.get("keyword") else [])
            )
            if kws and any(kw in text for kw in kws):
                if str(rule.get("behavior") or "hide").strip().lower() == "demote":
                    demote = True
                else:
                    hide = True
        if hide:
            hidden_count += 1
            continue
        entry = dict(raw)
        if demote:
            entry["_muted_demote"] = True
        kept.append(entry)
    return kept, hidden_count


def compute_freshness_score(
    published_at: str | None,
    *,
    now: datetime | None = None,
    half_life_hours: float = 36.0,
) -> float:
    if not published_at:
        return 7.5
    try:
        dt = datetime.fromisoformat(str(published_at).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return 7.5

    ref = now or datetime.now(timezone.utc)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    age_hours = max(0.0, (ref - dt).total_seconds() / 3600.0)
    hl = max(6.0, float(half_life_hours))
    decay = 10.0 * (0.5 ** (age_hours / hl))
    return _clamp(max(1.5, decay))


def compute_authority_score(item: Mapping[str, Any]) -> float:
    base = float(item.get("source_authority") or 7.2)
    bonus = 0.0
    links = item.get("links") or {}
    if item.get("github_repo") or links.get("github_repo"):
        bonus += 0.9
    if item.get("item_type") == "paper" and (links.get("arxiv_url") or links.get("hf_url")):
        bonus += 0.4
    if item.get("item_type") == "blog" and base >= 9.0:
        bonus += 0.4
    return _clamp(base + bonus)


def build_deterministic_reason(
    sources: list[str],
    matched_topics: list[str],
    breakdown: Mapping[str, float],
    item: Mapping[str, Any],
) -> str:
    parts: list[str] = []
    uniq_sources = list(dict.fromkeys(sources))
    if len(uniq_sources) >= 2:
        labels = "+".join(_source_short_name(s) for s in uniq_sources[:3])
        parts.append(f"跨源共振({labels})")
    elif item.get("source_label"):
        parts.append(str(item["source_label"]))

    if matched_topics:
        parts.append(f"命中 {'/'.join(matched_topics[:2])}")

    pop_bits: list[str] = []
    if int(item.get("upvotes") or 0) >= 20:
        pop_bits.append(f"HF {int(item['upvotes'])}赞")
    if int(item.get("github_stars") or 0) >= 100:
        pop_bits.append(f"GitHub {int(item['github_stars'])}★")
    if int(item.get("hn_points") or 0) >= 50:
        pop_bits.append(f"HN {int(item['hn_points'])}分")
    if pop_bits:
        parts.append(" · ".join(pop_bits[:2]))
    elif breakdown.get("authority", 0) >= 9.0:
        parts.append("官方前沿信源")

    return " · ".join(parts)[:80] if parts else "高潜力前沿情报"


def score_item_stage1(
    item: dict[str, Any],
    *,
    ranking_cfg: Mapping[str, Any] | None = None,
    now: datetime | None = None,
) -> tuple[dict[str, Any], list[str]]:
    cfg = ranking_cfg or {}
    weights = _normalize_weights(cfg.get("weights"))
    half_life = float(cfg.get("freshness_half_life_hours", 36.0))
    interest_topics = cfg.get("interest_topics") if isinstance(cfg.get("interest_topics"), list) else None

    sources = list(dict.fromkeys(item.get("sources") or ["hf"]))
    resonance = compute_resonance_score(sources)
    popularity = compute_popularity_score(item)
    topic_match, matched_topics = compute_topic_match(item, interest_topics)
    freshness = compute_freshness_score(item.get("published_at"), now=now, half_life_hours=half_life)
    authority = compute_authority_score(item)

    stage1_total = _clamp(
        resonance * weights["resonance"]
        + popularity * weights["popularity"]
        + topic_match * weights["topic_match"]
        + freshness * weights["freshness"]
        + authority * weights["authority"]
    )
    breakdown: dict[str, Any] = {
        "total": stage1_total,
        "resonance": resonance,
        "popularity": popularity,
        "topic_match": topic_match,
        "freshness": freshness,
        "authority": authority,
        "llm_score": None,
        "why_recommended": "",
    }
    breakdown["why_recommended"] = build_deterministic_reason(sources, matched_topics, breakdown, item)
    return breakdown, matched_topics


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw_text or "", flags=re.IGNORECASE).strip()
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE)
    if fence:
        cleaned = fence.group(1).strip()
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    parsed = json.loads(cleaned)
    return parsed if isinstance(parsed, dict) else {}


def rerank_items_two_stage(
    items: list[dict[str, Any]],
    *,
    ranking_cfg: Mapping[str, Any] | None = None,
    llm_cfg: Mapping[str, Any] | None = None,
    env: Mapping[str, str] | None = None,
    now: datetime | None = None,
    llm_client_factory: Callable[..., Any] | None = None,
) -> list[dict[str, Any]]:
    """Run Stage 1 multi-factor scoring on all items, then Stage 2 LLM semantic rerank on Top-K."""
    if not items:
        return []

    cfg = ranking_cfg or {}
    top_k = max(1, int(cfg.get("llm_rerank_top_k", 30)))
    blend_alpha = min(max(float(cfg.get("llm_blend_alpha", 0.45)), 0.0), 1.0)
    max_daily = max(1, int(cfg.get("max_daily_items", 45)))

    mute_topics = cfg.get("mute_topics") if isinstance(cfg.get("mute_topics"), list) else None
    active_items, _ = filter_muted_items(items, mute_topics)

    scored_items: list[dict[str, Any]] = []
    for raw in active_items:
        entry = dict(raw)
        demoted = bool(entry.pop("_muted_demote", False))
        breakdown, matched_topics = score_item_stage1(entry, ranking_cfg=cfg, now=now)
        if demoted:
            breakdown["total"] = _clamp(float(breakdown["total"]) * 0.5)
        entry["score_breakdown"] = breakdown
        entry["matched_topics"] = matched_topics
        scored_items.append(entry)

    scored_items.sort(
        key=lambda x: (
            float(x["score_breakdown"]["total"]),
            len(x.get("sources") or []),
            int(x.get("upvotes") or 0) + int(x.get("github_stars") or 0) + int(x.get("hn_points") or 0),
        ),
        reverse=True,
    )

    # Stage 2: Optional LLM semantic rerank on Top-K candidates
    runtime_env = env if env is not None else os.environ
    lcfg = llm_cfg or {}
    api_key = (runtime_env.get(str(lcfg.get("api_key_env", "LLM_API_KEY"))) or "").strip()
    base_url = (runtime_env.get(str(lcfg.get("base_url_env", "LLM_BASE_URL"))) or "").strip() or None
    model = (
        runtime_env.get(str(lcfg.get("model_env", "LLM_MODEL")))
        or str(lcfg.get("default_model", "gpt-4o-mini"))
    ).strip()

    if api_key:
        candidates = scored_items[:top_k]
        interest_labels = [
            str(t.get("label") or t.get("keyword") or "")
            for t in (cfg.get("interest_topics") or DEFAULT_TOPICS)
            if isinstance(t, dict)
        ][:12]
        compact_payload = [
            {
                "id": c["id"],
                "type": c.get("item_type", "paper"),
                "sources": c.get("sources", ["hf"]),
                "title": str(c.get("title") or "")[:180],
                "summary": str(c.get("ai_summary") or c.get("summary") or "")[:280],
                "stage1_score": c["score_breakdown"]["total"],
            }
            for c in candidates
        ]
        try:
            factory = llm_client_factory or OpenAI
            client = factory(api_key=api_key, base_url=base_url) if base_url else factory(api_key=api_key)
            resp = client.chat.completions.create(
                model=model,
                temperature=0.2,
                messages=[
                    {"role": "system", "content": RERANK_SYSTEM_PROMPT},
                    {
                        "role": "user",
                        "content": json.dumps(
                            {"interest_topics": interest_labels, "candidates": compact_payload},
                            ensure_ascii=False,
                        ),
                    },
                ],
            )
            content = resp.choices[0].message.content if resp.choices else ""
            parsed = _extract_json_object(content or "")
            scores_map = parsed.get("scores") if isinstance(parsed.get("scores"), dict) else {}

            for cand in candidates:
                verdict = scores_map.get(cand["id"])
                if not isinstance(verdict, dict):
                    continue
                try:
                    llm_s = _clamp(float(verdict["llm_score"]))
                except (KeyError, TypeError, ValueError):
                    continue
                bd = cand["score_breakdown"]
                bd["llm_score"] = llm_s
                bd["total"] = _clamp((1.0 - blend_alpha) * bd["total"] + blend_alpha * llm_s)
                why = str(verdict.get("why_recommended") or "").strip()
                if why:
                    bd["why_recommended"] = why[:90]
            logger.info("Stage 2 LLM reranked %d/%d top candidates", len(scores_map), len(candidates))
        except Exception as exc:
            logger.warning("Stage 2 LLM rerank failed, cleanly degraded to Stage 1: %s", exc)

    scored_items.sort(
        key=lambda x: (
            float(x["score_breakdown"]["total"]),
            len(x.get("sources") or []),
            int(x.get("upvotes") or 0) + int(x.get("github_stars") or 0) + int(x.get("hn_points") or 0),
        ),
        reverse=True,
    )

    if len(scored_items) <= max_daily:
        return scored_items

    # Diversity floor: ensure every active channel (paper/repo/blog/discussion) gets represented
    min_per_type = {"paper": 12, "repo": 8, "blog": 5, "discussion": 4}
    selected: list[dict[str, Any]] = []
    selected_ids: set[str] = set()
    for item_type, quota in min_per_type.items():
        taken = 0
        for item in scored_items:
            if item["id"] in selected_ids:
                continue
            if str(item.get("item_type") or "paper") == item_type:
                selected.append(item)
                selected_ids.add(item["id"])
                taken += 1
                if taken >= quota or len(selected) >= max_daily:
                    break

    for item in scored_items:
        if len(selected) >= max_daily:
            break
        if item["id"] not in selected_ids:
            selected.append(item)
            selected_ids.add(item["id"])

    selected.sort(
        key=lambda x: (
            float(x["score_breakdown"]["total"]),
            len(x.get("sources") or []),
            int(x.get("upvotes") or 0) + int(x.get("github_stars") or 0) + int(x.get("hn_points") or 0),
        ),
        reverse=True,
    )
    return selected[:max_daily]
