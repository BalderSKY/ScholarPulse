#!/usr/bin/env python3
"""Validate HF PaperPulse static data bundles against schema/paper.schema.json."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = ROOT / "schema" / "paper.schema.json"
DATA_DIR = ROOT / "data"

ID_RE = re.compile(
    r"^([0-9]{4}\.[0-9]{4,5}(v[0-9]+)?|(?:gh|hn|rss|arxiv|s2|pmid|pmc|medrxiv|biorxiv|doi)-[a-z0-9][a-z0-9._-]{2,80})$"
)
DATE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
CONTENT_PATH_RE = re.compile(r"^content/[a-zA-Z0-9._-]+\.md$")
CONTENT_SOURCES = {
    "hf_md",
    "arxiv_html",
    "ar5iv_html",
    "arxiv_tex",
    "pdf_extracted",
    "abstract_only",
    "github_readme",
    "web_article",
    "rss_summary",
    "pmc_oa_fulltext",
    "pubmed_abstract",
}
ITEM_TYPES = {"paper", "repo", "blog", "discussion"}
DISCIPLINES = {"ai-cs", "medicine", "github-radar"}
REPO_CATEGORIES = {"math_formal", "paper_code", "ai_system", "devtools", "science", "general"}
STUDY_DESIGNS = {
    "rct",
    "meta_analysis",
    "guideline",
    "cohort",
    "case_control",
    "case_report",
    "basic_science",
    "preprint",
    "review",
    "other",
}
EVIDENCE_LEVELS = {"I", "II", "III", "IV", "V", "basic", "preprint"}


def _validate_with_jsonschema(instance: Any, schema: dict[str, Any], def_name: str) -> list[str]:
    try:
        from jsonschema import Draft202012Validator  # type: ignore
    except ImportError:
        return []

    sub_schema = {
        "$schema": schema["$schema"],
        "$defs": schema["$defs"],
        "$ref": f"#/$defs/{def_name}",
    }
    validator = Draft202012Validator(sub_schema)
    return [
        f"{'.'.join(str(p) for p in err.absolute_path) or '<root>'}: {err.message}"
        for err in sorted(validator.iter_errors(instance), key=lambda e: list(e.absolute_path))
    ]


def _check_str(obj: dict[str, Any], key: str, errors: list[str], prefix: str, allow_null: bool = False) -> None:
    if key not in obj:
        errors.append(f"{prefix}.{key}: missing required field")
        return
    val = obj[key]
    if val is None and allow_null:
        return
    if not isinstance(val, str) or (not allow_null and len(val) == 0):
        errors.append(f"{prefix}.{key}: expected non-empty string")


def _validate_metrics(metrics: Any, prefix: str, errors: list[str]) -> None:
    if not isinstance(metrics, dict):
        errors.append(f"{prefix}: expected object")
        return
    for key in ("upvotes", "github_stars"):
        val = metrics.get(key)
        if not isinstance(val, int) or isinstance(val, bool) or val < 0:
            errors.append(f"{prefix}.{key}: expected integer >= 0")
    score = metrics.get("relevance_score")
    if not isinstance(score, (int, float)) or isinstance(score, bool) or not (0 <= score <= 10):
        errors.append(f"{prefix}.relevance_score: expected number in [0, 10]")


def _validate_links(links: Any, prefix: str, errors: list[str]) -> None:
    if not isinstance(links, dict):
        errors.append(f"{prefix}: expected object")
        return
    for key in ("hf_url", "arxiv_url", "pdf_url", "github_repo", "project_page"):
        _check_str(links, key, errors, prefix, allow_null=True)
    for key in ("primary_url", "discussion_url"):
        if key in links:
            _check_str(links, key, errors, prefix, allow_null=True)


def _validate_study_card(card: Any, prefix: str, errors: list[str]) -> None:
    if not isinstance(card, dict):
        errors.append(f"{prefix}: expected object")
        return
    for key in ("one_liner_zh", "pain_point", "key_results", "limitations", "why_read"):
        _check_str(card, key, errors, prefix)
    if isinstance(card.get("one_liner_zh"), str) and len(card["one_liner_zh"]) > 120:
        errors.append(f"{prefix}.one_liner_zh: exceeds maxLength 120")
    methods = card.get("core_method")
    if not isinstance(methods, list) or not (1 <= len(methods) <= 5) or not all(
        isinstance(m, str) and len(m) > 0 for m in methods
    ):
        errors.append(f"{prefix}.core_method: expected array of 1..5 non-empty strings")


def _validate_common_paper(item: Any, prefix: str, errors: list[str], data_dir: Path) -> None:
    if not isinstance(item, dict):
        errors.append(f"{prefix}: expected object")
        return
    pid = item.get("id")
    if not isinstance(pid, str) or not ID_RE.match(pid):
        errors.append(f"{prefix}.id: invalid item id '{pid}'")
    if "item_type" in item and item["item_type"] not in ITEM_TYPES:
        errors.append(f"{prefix}.item_type: invalid value '{item['item_type']}'")
    if "discipline" in item and item["discipline"] not in DISCIPLINES:
        errors.append(f"{prefix}.discipline: invalid value '{item['discipline']}'")
    if "clinical_card" in item and item["clinical_card"] is not None:
        cc = item["clinical_card"]
        if not isinstance(cc, dict):
            errors.append(f"{prefix}.clinical_card: expected object or null")
        else:
            if cc.get("study_design") not in STUDY_DESIGNS:
                errors.append(f"{prefix}.clinical_card.study_design: invalid value '{cc.get('study_design')}'")
            if cc.get("evidence_level") not in EVIDENCE_LEVELS:
                errors.append(f"{prefix}.clinical_card.evidence_level: invalid value '{cc.get('evidence_level')}'")
    if "repo_card" in item and item["repo_card"] is not None:
        rc = item["repo_card"]
        if not isinstance(rc, dict):
            errors.append(f"{prefix}.repo_card: expected object or null")
        else:
            if rc.get("category") not in REPO_CATEGORIES:
                errors.append(f"{prefix}.repo_card.category: invalid value '{rc.get('category')}'")
    date = item.get("date")
    if not isinstance(date, str) or not DATE_RE.match(date):
        errors.append(f"{prefix}.date: invalid YYYY-MM-DD '{date}'")
    _check_str(item, "title_en", errors, prefix)
    _check_str(item, "title_zh", errors, prefix)
    authors = item.get("authors")
    if not isinstance(authors, list) or not all(isinstance(a, str) and len(a) > 0 for a in authors):
        errors.append(f"{prefix}.authors: expected list of non-empty strings")
    _check_str(item, "published_at", errors, prefix, allow_null=True)
    _validate_metrics(item.get("metrics"), f"{prefix}.metrics", errors)
    _validate_links(item.get("links"), f"{prefix}.links", errors)
    tags = item.get("tags")
    if not isinstance(tags, list) or not all(isinstance(t, str) and len(t) > 0 for t in tags):
        errors.append(f"{prefix}.tags: expected list of non-empty strings")
    src = item.get("content_source")
    if src not in CONTENT_SOURCES:
        errors.append(f"{prefix}.content_source: invalid value '{src}'")
    cpath = item.get("content_path")
    if not isinstance(cpath, str) or not CONTENT_PATH_RE.match(cpath):
        errors.append(f"{prefix}.content_path: invalid path '{cpath}'")
    else:
        full_md = data_dir / cpath
        if not full_md.is_file() or full_md.stat().st_size == 0:
            errors.append(f"{prefix}.content_path: referenced markdown missing or empty ({full_md})")


def validate_data_dir(data_dir: Path = DATA_DIR) -> list[str]:
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    errors: list[str] = []

    index_path = data_dir / "index.json"
    if not index_path.is_file():
        errors.append(f"Missing {index_path}")
    else:
        index_obj = json.loads(index_path.read_text(encoding="utf-8"))
        errors.extend(
            f"index.json:{e}" for e in _validate_with_jsonschema(index_obj, schema, "IndexManifest")
        )
        _check_str(index_obj, "updated_at", errors, "index.json")
        dates = index_obj.get("available_dates")
        if not isinstance(dates, list) or not all(isinstance(d, str) and DATE_RE.match(d) for d in dates):
            errors.append("index.json.available_dates: expected list of YYYY-MM-DD strings")
        recent = index_obj.get("recent_papers")
        if not isinstance(recent, list):
            errors.append("index.json.recent_papers: expected array")
        else:
            for idx, item in enumerate(recent):
                prefix = f"index.json.recent_papers[{idx}]"
                _validate_common_paper(item, prefix, errors, data_dir)
                if isinstance(item, dict):
                    _check_str(item, "one_liner_zh", errors, prefix)

    daily_dir = data_dir / "daily"
    daily_files = sorted(daily_dir.glob("*.json")) if daily_dir.is_dir() else []
    if not daily_files:
        errors.append(f"No daily JSON bundles found in {daily_dir}")

    for daily_file in daily_files:
        bundle = json.loads(daily_file.read_text(encoding="utf-8"))
        rel = daily_file.relative_to(data_dir).as_posix()
        errors.extend(
            f"{rel}:{e}" for e in _validate_with_jsonschema(bundle, schema, "DailyBundle")
        )
        if not isinstance(bundle.get("date"), str) or not DATE_RE.match(bundle["date"]):
            errors.append(f"{rel}.date: invalid YYYY-MM-DD")
        _check_str(bundle, "generated_at", errors, rel)
        papers = bundle.get("papers")
        if not isinstance(papers, list):
            errors.append(f"{rel}.papers: expected array")
            continue
        for idx, paper in enumerate(papers):
            prefix = f"{rel}.papers[{idx}]"
            _validate_common_paper(paper, prefix, errors, data_dir)
            if isinstance(paper, dict):
                _check_str(paper, "hf_ai_summary", errors, prefix, allow_null=True)
                _validate_study_card(paper.get("study_card"), f"{prefix}.study_card", errors)

    # Validate optional biomedical & GitHub radar seed manifests if present
    for seed_name in ("med-seed.json", "github-seed.json"):
        seed_path = data_dir / seed_name
        if seed_path.is_file():
            seed_obj = json.loads(seed_path.read_text(encoding="utf-8"))
            errors.extend(
                f"{seed_name}:{e}" for e in _validate_with_jsonschema(seed_obj, schema, "IndexManifest")
            )
            for idx, item in enumerate(seed_obj.get("recent_papers", [])):
                prefix = f"{seed_name}.recent_papers[{idx}]"
                _validate_common_paper(item, prefix, errors, data_dir)
                if isinstance(item, dict):
                    _check_str(item, "one_liner_zh", errors, prefix)
            for idx, paper in enumerate(seed_obj.get("papers", [])):
                prefix = f"{seed_name}.papers[{idx}]"
                _validate_common_paper(paper, prefix, errors, data_dir)
                if isinstance(paper, dict):
                    _check_str(paper, "hf_ai_summary", errors, prefix, allow_null=True)
                    _validate_study_card(paper.get("study_card"), f"{prefix}.study_card", errors)

    return errors


def main() -> int:
    target = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DATA_DIR
    errors = validate_data_dir(target)
    if errors:
        for err in errors:
            print(f"[FAIL] {err}", file=sys.stderr)
        return 1
    daily_count = len(list((target / "daily").glob("*.json")))
    print(f"PASS: validated index.json and {daily_count} daily bundle(s) in {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
