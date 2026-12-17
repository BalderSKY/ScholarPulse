#!/usr/bin/env python3
"""CLI orchestrator for the HF PaperPulse daily sync pipeline."""

from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import date as Date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

import httpx
import yaml

PIPELINE_DIR = Path(__file__).resolve().parent
if str(PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(PIPELINE_DIR))

try:
    from .connectors import fetch_all_sources, fetch_item_markdown
    from .enricher import enrich_paper, validate_against_schema
    from .fetcher import (
        ARXIV_ID_RE,
        fetch_daily_papers,
        fetch_paper_content,
        matches_filter,
    )
    from .notifier import notify_new_papers
    from .ranker import rerank_items_two_stage
except ImportError:
    from connectors import fetch_all_sources, fetch_item_markdown
    from enricher import enrich_paper, validate_against_schema
    from fetcher import (
        ARXIV_ID_RE,
        fetch_daily_papers,
        fetch_paper_content,
        matches_filter,
    )
    from notifier import notify_new_papers
    from ranker import rerank_items_two_stage

logger = logging.getLogger(__name__)

DEFAULT_CONFIG_PATH = PIPELINE_DIR / "config.yaml"
DEFAULT_SOURCES_PATH = PIPELINE_DIR / "sources.yaml"
DEFAULT_DATA_DIR = PIPELINE_DIR.parent / "data"
DATE_FILE_RE = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
MULTI_ID_RE = r"^([0-9]{4}\.[0-9]{4,5}(v[0-9]+)?|(?:gh|hn|rss|arxiv|s2)-[a-z0-9][a-z0-9._-]{2,80})$"


def _utc_now_iso(now_fn: Callable[[], datetime] | None = None) -> str:
    now = now_fn() if now_fn else datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    else:
        now = now.astimezone(timezone.utc)
    return now.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def load_config(config_path: Path) -> dict[str, Any]:
    with config_path.open("r", encoding="utf-8") as fh:
        loaded = yaml.safe_load(fh)
    return loaded if isinstance(loaded, dict) else {}


def resolve_target_dates(end_date_str: str | None, days: int) -> list[str]:
    if days < 1:
        raise ValueError("--days must be >= 1")
    if end_date_str:
        try:
            end_date = Date.fromisoformat(end_date_str)
        except ValueError as exc:
            raise ValueError(f"Invalid --date '{end_date_str}', expected YYYY-MM-DD") from exc
    else:
        end_date = datetime.now(timezone.utc).date()

    start_date = end_date - timedelta(days=days - 1)
    return [
        (start_date + timedelta(days=offset)).isoformat()
        for offset in range(days)
    ]


def _write_json(path: Path, data: Any) -> None:
    import os
    import tempfile

    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        tmp_path.replace(path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _load_existing_daily(daily_path: Path) -> dict[str, dict[str, Any]]:
    if not daily_path.is_file():
        return {}
    try:
        bundle = json.loads(daily_path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Failed to parse existing daily bundle %s: %s", daily_path, exc)
        return {}
    papers = bundle.get("papers") if isinstance(bundle, dict) else None
    if not isinstance(papers, list):
        return {}
    result: dict[str, dict[str, Any]] = {}
    for item in papers:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            result[item["id"]] = item
    return result


def _to_index_summary(paper: dict[str, Any]) -> dict[str, Any]:
    study_card = paper.get("study_card") or {}
    summary: dict[str, Any] = {
        "id": paper["id"],
        "date": paper["date"],
        "title_en": paper["title_en"],
        "title_zh": paper["title_zh"],
        "authors": paper["authors"],
        "published_at": paper["published_at"],
        "metrics": paper["metrics"],
        "links": paper["links"],
        "tags": paper["tags"],
        "one_liner_zh": study_card["one_liner_zh"],
        "content_source": paper["content_source"],
        "content_path": paper["content_path"],
    }
    for opt_key in ("item_type", "sources", "source_label", "score_breakdown", "enrichment_source"):
        if opt_key in paper and paper[opt_key] is not None:
            summary[opt_key] = paper[opt_key]
    return summary


def rebuild_index(
    data_dir: Path,
    *,
    index_window_days: int = 30,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Rebuild rolling N-day data/index.json sorted descending by date then relevance_score."""
    daily_dir = data_dir / "daily"
    daily_dir.mkdir(parents=True, exist_ok=True)

    dated_bundles: list[tuple[Date, str, dict[str, Any]]] = []
    for path in sorted(daily_dir.glob("*.json")):
        try:
            bundle_date = Date.fromisoformat(path.stem)
        except ValueError:
            continue
        bundle = json.loads(path.read_text(encoding="utf-8"))
        dated_bundles.append((bundle_date, path.stem, bundle))

    dated_bundles.sort(key=lambda entry: entry[0], reverse=True)
    available_dates = [entry[1] for entry in dated_bundles]

    recent_papers: list[dict[str, Any]] = []
    if dated_bundles:
        latest_date = dated_bundles[0][0]
        cutoff_date = latest_date - timedelta(days=max(1, index_window_days) - 1)
        for bundle_date, _date_str, bundle in dated_bundles:
            if bundle_date < cutoff_date:
                continue
            for paper in bundle.get("papers") or []:
                recent_papers.append(_to_index_summary(paper))

    recent_papers.sort(
        key=lambda p: (
            p["date"],
            float((p.get("metrics") or {}).get("relevance_score", 0.0)),
            int((p.get("metrics") or {}).get("upvotes", 0)),
            p["id"],
        ),
        reverse=True,
    )

    manifest = {
        "updated_at": _utc_now_iso(now_fn),
        "available_dates": available_dates,
        "recent_papers": recent_papers,
    }
    _write_json(data_dir / "index.json", manifest)
    return manifest


def validate_output_dir(data_dir: Path) -> list[str]:
    """Validate index.json, all daily bundles, and referenced Markdown files."""
    errors: list[str] = []

    index_path = data_dir / "index.json"
    if not index_path.is_file():
        errors.append(f"Missing {index_path}")
    else:
        index_obj = json.loads(index_path.read_text(encoding="utf-8"))
        errors.extend(
            f"index.json:{err}"
            for err in validate_against_schema(index_obj, "IndexManifest")
        )
        for idx, item in enumerate(index_obj.get("recent_papers") or []):
            cpath = item.get("content_path") if isinstance(item, dict) else None
            if isinstance(cpath, str):
                full_md = data_dir / cpath
                if not full_md.is_file() or full_md.stat().st_size == 0:
                    errors.append(
                        f"index.json.recent_papers[{idx}].content_path: missing or empty ({full_md})"
                    )

    daily_dir = data_dir / "daily"
    daily_files = sorted(daily_dir.glob("*.json")) if daily_dir.is_dir() else []
    if not daily_files:
        errors.append(f"No daily JSON bundles found in {daily_dir}")

    for daily_file in daily_files:
        bundle = json.loads(daily_file.read_text(encoding="utf-8"))
        rel = daily_file.relative_to(data_dir).as_posix()
        errors.extend(
            f"{rel}:{err}" for err in validate_against_schema(bundle, "DailyBundle")
        )
        for idx, paper in enumerate(bundle.get("papers") or []):
            cpath = paper.get("content_path") if isinstance(paper, dict) else None
            if isinstance(cpath, str):
                full_md = data_dir / cpath
                if not full_md.is_file() or full_md.stat().st_size == 0:
                    errors.append(
                        f"{rel}.papers[{idx}].content_path: missing or empty ({full_md})"
                    )

    return errors


def process_single_date(
    target_date: str,
    *,
    config: dict[str, Any],
    data_dir: Path,
    dry_run: bool = False,
    multi_source: bool = False,
    sources_config: dict[str, Any] | None = None,
    http_client: httpx.Client | None = None,
    llm_client: Any = None,
    env: Mapping[str, str] | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Fetch, fuse/rank, download content, enrich/merge, and save one daily bundle."""
    import re

    daily_path = data_dir / "daily" / f"{target_date}.json"
    content_dir = data_dir / "content"
    content_dir.mkdir(parents=True, exist_ok=True)

    existing_by_id = _load_existing_daily(daily_path)
    use_multi = bool(multi_source or config.get("multi_source"))

    if use_multi:
        raw_items = fetch_all_sources(
            date=target_date,
            sources_config=sources_config or {},
            client=http_client,
        )
        ranking_cfg = (sources_config or {}).get("ranking") if isinstance(sources_config, dict) else {}
        now_dt = now_fn() if now_fn else datetime.now(timezone.utc)
        ranked_items = rerank_items_two_stage(
            raw_items,
            ranking_cfg=ranking_cfg if isinstance(ranking_cfg, dict) else {},
            llm_cfg=config.get("llm") if isinstance(config.get("llm"), dict) else {},
            env={} if dry_run else env,
            now=now_dt,
        )
        deduped_raw: dict[str, dict[str, Any]] = {}
        multi_id_re = re.compile(MULTI_ID_RE)
        for raw in ranked_items:
            item_id = str(raw.get("id") or "").strip()
            if not multi_id_re.match(item_id):
                continue
            if item_id not in deduped_raw:
                deduped_raw[item_id] = raw
    else:
        raw_papers = fetch_daily_papers(date=target_date, client=http_client)
        deduped_raw = {}
        for raw in raw_papers:
            paper_id = str(raw.get("id") or "").strip()
            if not ARXIV_ID_RE.match(paper_id):
                logger.debug("Skipping paper with non-arXiv id: '%s'", paper_id)
                continue
            if paper_id not in deduped_raw:
                deduped_raw[paper_id] = raw

    processed_by_id: dict[str, dict[str, Any]] = {}
    newly_added: list[dict[str, Any]] = []

    for paper_id, raw in deduped_raw.items():
        existing = existing_by_id.get(paper_id)
        if not use_multi and existing is None and not matches_filter(raw, config):
            continue

        content_rel_path = f"content/{paper_id}.md"
        content_abs_path = data_dir / content_rel_path

        if existing is not None:
            content_source = existing.get("content_source", "abstract_only")
            existing_rel = existing.get("content_path") or content_rel_path
            existing_abs = data_dir / existing_rel
            if not existing_abs.is_file() or existing_abs.stat().st_size == 0:
                if use_multi:
                    md_text, content_source = fetch_item_markdown(raw, client=http_client)
                else:
                    md_text, content_source = fetch_paper_content(
                        paper_id=paper_id,
                        title=raw.get("title", ""),
                        summary=raw.get("summary", ""),
                        client=http_client,
                    )
                existing_abs.parent.mkdir(parents=True, exist_ok=True)
                existing_abs.write_text(md_text, encoding="utf-8")

            item = enrich_paper(
                raw,
                date=target_date,
                content_source=content_source,
                content_path=existing_rel,
                config=config,
                dry_run=dry_run,
                existing_paper=existing,
                llm_client=llm_client,
                env=env,
            )
            processed_by_id[paper_id] = item
        else:
            if use_multi:
                md_text, content_source = fetch_item_markdown(raw, client=http_client)
            else:
                md_text, content_source = fetch_paper_content(
                    paper_id=paper_id,
                    title=raw.get("title", ""),
                    summary=raw.get("summary", ""),
                    client=http_client,
                )
            content_abs_path.write_text(md_text, encoding="utf-8")

            item = enrich_paper(
                raw,
                date=target_date,
                content_source=content_source,
                content_path=content_rel_path,
                content_excerpt=md_text,
                config=config,
                dry_run=dry_run,
                existing_paper=None,
                llm_client=llm_client,
                env=env,
            )
            processed_by_id[paper_id] = item
            newly_added.append(item)

    # Preserve previously stored papers that were not returned in the latest API call
    for paper_id, existing in existing_by_id.items():
        if paper_id not in processed_by_id:
            existing_rel = existing.get("content_path") or f"content/{paper_id}.md"
            existing_abs = data_dir / existing_rel
            if not existing_abs.is_file() or existing_abs.stat().st_size == 0:
                md_text, _ = fetch_paper_content(
                    paper_id=paper_id,
                    title=existing.get("title_en", ""),
                    summary=existing.get("hf_ai_summary") or "",
                    client=http_client,
                )
                existing_abs.parent.mkdir(parents=True, exist_ok=True)
                existing_abs.write_text(md_text, encoding="utf-8")
            processed_by_id[paper_id] = existing

    ordered_papers = sorted(
        processed_by_id.values(),
        key=lambda p: (
            float((p.get("metrics") or {}).get("relevance_score", 0.0)),
            int((p.get("metrics") or {}).get("upvotes", 0)),
            p["id"],
        ),
        reverse=True,
    )

    bundle = {
        "date": target_date,
        "generated_at": _utc_now_iso(now_fn),
        "papers": ordered_papers,
    }
    _write_json(daily_path, bundle)
    return bundle, newly_added


def run_pipeline(
    *,
    date: str | None = None,
    days: int = 1,
    config_path: Path = DEFAULT_CONFIG_PATH,
    sources_path: Path | None = None,
    multi_source: bool = False,
    data_dir: Path = DEFAULT_DATA_DIR,
    no_push: bool = False,
    dry_run: bool = False,
    http_client: httpx.Client | None = None,
    llm_client: Any = None,
    env: Mapping[str, str] | None = None,
    now_fn: Callable[[], datetime] | None = None,
) -> dict[str, Any]:
    """Run the full pipeline across requested dates, rebuild index, validate, and notify."""
    config = load_config(config_path)
    use_multi = bool(multi_source or config.get("multi_source"))
    sources_config: dict[str, Any] = {}
    if use_multi:
        resolved_sources = sources_path
        if resolved_sources is None:
            cfg_rel = config.get("sources_config")
            resolved_sources = (
                (config_path.parent / str(cfg_rel)).resolve()
                if cfg_rel
                else DEFAULT_SOURCES_PATH
            )
        if resolved_sources.is_file():
            sources_config = load_config(resolved_sources)

    target_dates = resolve_target_dates(date, days)
    index_window_days = int(config.get("index_window_days", 30))

    new_by_date: dict[str, list[dict[str, Any]]] = {}
    bundles: dict[str, dict[str, Any]] = {}

    owns_client = http_client is None
    client = http_client or httpx.Client(timeout=30.0, follow_redirects=True)
    try:
        for target_date in target_dates:
            logger.info("Processing date %s (multi_source=%s, dry_run=%s)", target_date, use_multi, dry_run)
            bundle, newly_added = process_single_date(
                target_date,
                config=config,
                data_dir=data_dir,
                dry_run=dry_run,
                multi_source=use_multi,
                sources_config=sources_config,
                http_client=client,
                llm_client=llm_client,
                env=env,
                now_fn=now_fn,
            )
            bundles[target_date] = bundle
            new_by_date[target_date] = newly_added

        manifest = rebuild_index(
            data_dir, index_window_days=index_window_days, now_fn=now_fn
        )

        errors = validate_output_dir(data_dir)
        if errors:
            raise ValueError(
                "Schema validation failed:\n" + "\n".join(f"  - {e}" for e in errors)
            )

        push_results: dict[str, dict[str, int]] = {}
        if not no_push:
            for target_date, newly_added in new_by_date.items():
                if newly_added:
                    push_results[target_date] = notify_new_papers(
                        newly_added,
                        date=target_date,
                        config=config,
                        env=env,
                        client=client,
                    )
    finally:
        if owns_client:
            client.close()

    return {
        "dates": target_dates,
        "bundles": bundles,
        "new_counts": {d: len(items) for d, items in new_by_date.items()},
        "index_paper_count": len(manifest["recent_papers"]),
        "push_results": push_results,
    }


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Sync Hugging Face Daily Papers into HF PaperPulse static data."
    )
    parser.add_argument(
        "--date",
        default=None,
        help="Target end date in YYYY-MM-DD format (default: today UTC).",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=1,
        help="Number of days to backfill ending at --date (default: 1).",
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=DEFAULT_CONFIG_PATH,
        help=f"Path to config.yaml (default: {DEFAULT_CONFIG_PATH}).",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=DEFAULT_DATA_DIR,
        help=f"Target static data directory (default: {DEFAULT_DATA_DIR}).",
    )
    parser.add_argument(
        "--multi-source",
        action="store_true",
        help="Enable pluggable multi-source connectors (HF + arXiv + GitHub + HN + RSS) and 2-stage ranking.",
    )
    parser.add_argument(
        "--sources-config",
        type=Path,
        default=None,
        help=f"Path to sources.yaml (default: {DEFAULT_SOURCES_PATH}).",
    )
    parser.add_argument(
        "--no-push",
        action="store_true",
        help="Disable push notifications.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Skip LLM API calls and use deterministic fallback enrichment.",
    )
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None) -> int:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    args = parse_args(argv)
    try:
        result = run_pipeline(
            date=args.date,
            days=args.days,
            config_path=args.config.resolve(),
            sources_path=args.sources_config.resolve() if args.sources_config else None,
            multi_source=args.multi_source,
            data_dir=args.data_dir.resolve(),
            no_push=args.no_push,
            dry_run=args.dry_run,
        )
    except Exception as exc:
        logger.error("Pipeline failed: %s", exc)
        return 1

    logger.info(
        "Completed sync for %s (new papers: %s, index papers: %d)",
        ", ".join(result["dates"]),
        result["new_counts"],
        result["index_paper_count"],
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
