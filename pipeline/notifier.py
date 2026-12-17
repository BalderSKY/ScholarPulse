"""Multi-channel push notifications (ntfy, Feishu, DingTalk, WeCom, Bark, Webhook) with digest aggregation."""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import time
from email.header import Header
from typing import Any, Mapping
from urllib.parse import quote, urlencode

import httpx

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT = 15.0
USER_AGENT = "HF-PaperPulse/0.1"


def _encode_header_value(value: str) -> str:
    cleaned = " ".join(value.splitlines()).strip()
    if cleaned.isascii():
        return cleaned
    return Header(cleaned, "utf-8").encode(maxlinelen=1000)


def _paper_score(paper: dict[str, Any]) -> float:
    metrics = paper.get("metrics") or {}
    try:
        return float(metrics.get("relevance_score", 0.0))
    except (TypeError, ValueError):
        return 0.0


def _source_tag(paper: dict[str, Any]) -> str:
    sources = paper.get("sources") or []
    if len(sources) >= 2:
        short = [s.split(":", 1)[-1].upper() for s in sources[:3]]
        return f"[{'+'.join(short)}]"
    label = paper.get("source_label")
    if label:
        return f"[{label}]"
    return ""


def _paper_reason(paper: dict[str, Any]) -> str:
    bd = paper.get("score_breakdown") or {}
    if isinstance(bd, dict) and bd.get("why_recommended"):
        return str(bd["why_recommended"]).strip()
    return (
        (paper.get("study_card") or {}).get("one_liner_zh")
        or paper.get("one_liner_zh")
        or paper.get("title_en")
        or ""
    )


def _paper_upvotes(paper: dict[str, Any]) -> int:
    metrics = paper.get("metrics") or {}
    try:
        return int(metrics.get("upvotes", 0))
    except (TypeError, ValueError):
        return 0


def build_notifications(
    new_papers: list[dict[str, Any]],
    *,
    date: str,
    config: dict[str, Any] | None = None,
    env: Mapping[str, str] | None = None,
) -> list[dict[str, Any]]:
    """Filter qualifying newly added items and build individual or digest payloads."""
    notif_cfg = (config or {}).get("notifications", config or {})
    min_score = float(notif_cfg.get("min_push_score", 7.5))
    max_individual = int(notif_cfg.get("max_individual_pushes", 3))
    env_pwa = (env or {}).get("PWA_BASE_URL", "").strip()
    pwa_base_url = str(
        env_pwa or notif_cfg.get("pwa_base_url", "https://example.github.io/hf-paper-pulse")
    ).rstrip("/")

    qualifying = [p for p in new_papers if _paper_score(p) >= min_score]
    qualifying.sort(
        key=lambda p: (_paper_score(p), _paper_upvotes(p), str(p.get("id", ""))),
        reverse=True,
    )

    if not qualifying:
        return []

    if len(qualifying) <= max_individual:
        messages: list[dict[str, Any]] = []
        for paper in qualifying:
            paper_id = str(paper["id"])
            score = _paper_score(paper)
            title_zh = paper.get("title_zh") or paper.get("title_en") or paper_id
            reason = _paper_reason(paper)
            src_badge = _source_tag(paper)
            title = f"PaperPulse ({score:.1f}) {src_badge} | {title_zh}".replace("  |", " |")
            body = reason or title_zh
            deep_link = f"{pwa_base_url}/#/paper/{paper_id}"
            messages.append(
                {
                    "event": "paper_alert",
                    "date": date,
                    "title": title,
                    "body": body,
                    "deep_link": deep_link,
                    "papers": [
                        {
                            "id": paper_id,
                            "title_zh": title_zh,
                            "title_en": paper.get("title_en", ""),
                            "relevance_score": score,
                            "one_liner_zh": reason,
                            "sources": paper.get("sources") or ["hf"],
                        }
                    ],
                }
            )
        return messages

    digest_top_k = max(1, int(notif_cfg.get("digest_top_k", 3)))
    top_items = qualifying[:digest_top_k]
    lines = []
    for idx, p in enumerate(top_items, start=1):
        src_badge = _source_tag(p)
        badge_prefix = f"{src_badge} " if src_badge else ""
        reason = _paper_reason(p)
        suffix = f" — {reason[:42]}" if reason else ""
        lines.append(
            f"{idx}. {badge_prefix}{p.get('title_zh') or p.get('title_en') or p.get('id')} ({_paper_score(p):.1f}){suffix}".strip()
        )
    deep_link = f"{pwa_base_url}/#/?date={date}"
    return [
        {
            "event": "daily_digest",
            "date": date,
            "title": f"PaperPulse {date}: {len(qualifying)} 条高权重前沿情报",
            "body": "\n".join(lines),
            "deep_link": deep_link,
            "papers": [
                {
                    "id": str(p["id"]),
                    "title_zh": p.get("title_zh") or p.get("title_en") or str(p["id"]),
                    "title_en": p.get("title_en", ""),
                    "relevance_score": _paper_score(p),
                    "one_liner_zh": _paper_reason(p),
                    "sources": p.get("sources") or ["hf"],
                }
                for p in qualifying
            ],
        }
    ]


def _send_bark(
    http: httpx.Client, bark_url: str, message: dict[str, Any]
) -> bool:
    base = bark_url.rstrip("/")
    encoded_title = quote(message["title"], safe="")
    encoded_body = quote(message["body"], safe="")
    encoded_url = quote(message["deep_link"], safe="")
    endpoint = f"{base}/{encoded_title}/{encoded_body}?url={encoded_url}"
    response = http.get(endpoint, headers={"User-Agent": USER_AGENT})
    response.raise_for_status()
    return True


def _send_ntfy(
    http: httpx.Client,
    ntfy_url: str,
    message: dict[str, Any],
    token: str | None = None,
) -> bool:
    headers = {
        "Title": _encode_header_value(message["title"]),
        "Click": message["deep_link"],
        "User-Agent": USER_AGENT,
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    response = http.post(
        ntfy_url,
        content=message["body"].encode("utf-8"),
        headers=headers,
    )
    response.raise_for_status()
    return True


def _send_webhook(
    http: httpx.Client,
    webhook_url: str,
    message: dict[str, Any],
    secret: str | None = None,
) -> bool:
    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    if secret:
        headers["X-Webhook-Secret"] = secret
    response = http.post(webhook_url, json=message, headers=headers)
    response.raise_for_status()
    return True


def _send_feishu(
    http: httpx.Client,
    webhook_url: str,
    message: dict[str, Any],
    secret: str | None = None,
) -> bool:
    payload: dict[str, Any] = {
        "msg_type": "interactive",
        "card": {
            "header": {
                "title": {"tag": "plain_text", "content": message["title"]},
                "template": "blue",
            },
            "elements": [
                {"tag": "markdown", "content": f"{message['body']}\n\n[打开完整情报流]({message['deep_link']})"}
            ],
        },
    }
    if secret:
        ts = str(int(time.time()))
        string_to_sign = f"{ts}\n{secret}"
        hmac_code = hmac.new(string_to_sign.encode("utf-8"), digestmod=hashlib.sha256).digest()
        payload["timestamp"] = ts
        payload["sign"] = base64.b64encode(hmac_code).decode("utf-8")
    response = http.post(webhook_url, json=payload, headers={"User-Agent": USER_AGENT})
    response.raise_for_status()
    try:
        res_json = response.json()
        if isinstance(res_json, dict) and res_json.get("code", 0) not in (0, None):
            raise RuntimeError(f"Feishu webhook error code={res_json.get('code')}: {res_json.get('msg', '')}")
    except ValueError:
        pass
    return True


def _send_dingtalk(
    http: httpx.Client,
    webhook_url: str,
    message: dict[str, Any],
    secret: str | None = None,
) -> bool:
    target = webhook_url
    if secret:
        ts = str(int(time.time() * 1000))
        string_to_sign = f"{ts}\n{secret}"
        hmac_code = hmac.new(
            secret.encode("utf-8"),
            string_to_sign.encode("utf-8"),
            digestmod=hashlib.sha256,
        ).digest()
        sign = base64.b64encode(hmac_code).decode("utf-8")
        sep = "&" if "?" in target else "?"
        target = f"{target}{sep}{urlencode({'timestamp': ts, 'sign': sign})}"
    payload = {
        "msgtype": "markdown",
        "markdown": {
            "title": message["title"],
            "text": f"### {message['title']}\n\n{message['body']}\n\n[点击进入阅读]({message['deep_link']})",
        },
    }
    response = http.post(target, json=payload, headers={"User-Agent": USER_AGENT})
    response.raise_for_status()
    try:
        res_json = response.json()
        if isinstance(res_json, dict) and res_json.get("errcode", 0) not in (0, None):
            raise RuntimeError(f"DingTalk webhook errcode={res_json.get('errcode')}: {res_json.get('errmsg', '')}")
    except ValueError:
        pass
    return True


def _send_wecom(
    http: httpx.Client,
    webhook_url: str,
    message: dict[str, Any],
) -> bool:
    payload = {
        "msgtype": "markdown",
        "markdown": {
            "content": f"**{message['title']}**\n{message['body']}\n[点击查看完整情报]({message['deep_link']})",
        },
    }
    response = http.post(webhook_url, json=payload, headers={"User-Agent": USER_AGENT})
    response.raise_for_status()
    try:
        res_json = response.json()
        if isinstance(res_json, dict) and res_json.get("errcode", 0) not in (0, None):
            raise RuntimeError(f"WeCom webhook errcode={res_json.get('errcode')}: {res_json.get('errmsg', '')}")
    except ValueError:
        pass
    return True


def _resolve_channel_url(
    channel_cfg: dict[str, Any],
    environ: Mapping[str, str],
    default_env: str,
) -> str:
    env_name = str(channel_cfg.get("url_env", default_env))
    url = environ.get(env_name, "").strip()
    if not url:
        return ""
    # Explicit enabled=False in config disables channel; omitted or True enables when env secret exists
    if "enabled" in channel_cfg and channel_cfg["enabled"] is False:
        return ""
    return url


def notify_new_papers(
    new_papers: list[dict[str, Any]],
    *,
    date: str,
    config: dict[str, Any] | None = None,
    env: Mapping[str, str] | None = None,
    client: httpx.Client | None = None,
) -> dict[str, int]:
    """Send notifications across enabled channels without raising on network errors."""
    environ = env if env is not None else os.environ
    notif_cfg = (config or {}).get("notifications", config or {})
    messages = build_notifications(new_papers, date=date, config=config, env=environ)

    summary = {"messages": len(messages), "sent": 0, "errors": 0}
    if not messages:
        return summary

    bark_cfg = notif_cfg.get("bark") or {}
    ntfy_cfg = notif_cfg.get("ntfy") or {}
    webhook_cfg = notif_cfg.get("webhook") or {}
    feishu_cfg = notif_cfg.get("feishu") or {}
    dingtalk_cfg = notif_cfg.get("dingtalk") or {}
    wecom_cfg = notif_cfg.get("wecom") or {}

    bark_url = _resolve_channel_url(bark_cfg, environ, "BARK_URL")
    ntfy_url = _resolve_channel_url(ntfy_cfg, environ, "NTFY_URL")
    ntfy_token = environ.get(ntfy_cfg.get("token_env", "NTFY_TOKEN"), "").strip() or None
    webhook_url = _resolve_channel_url(webhook_cfg, environ, "WEBHOOK_URL")
    webhook_secret = environ.get(webhook_cfg.get("secret_env", "WEBHOOK_SECRET"), "").strip() or None
    feishu_url = _resolve_channel_url(feishu_cfg, environ, "FEISHU_WEBHOOK_URL")
    feishu_secret = environ.get(feishu_cfg.get("secret_env", "FEISHU_SECRET"), "").strip() or None
    dingtalk_url = _resolve_channel_url(dingtalk_cfg, environ, "DINGTALK_WEBHOOK_URL")
    dingtalk_secret = environ.get(dingtalk_cfg.get("secret_env", "DINGTALK_SECRET"), "").strip() or None
    wecom_url = _resolve_channel_url(wecom_cfg, environ, "WECOM_WEBHOOK_URL")

    if not any((bark_url, ntfy_url, webhook_url, feishu_url, dingtalk_url, wecom_url)):
        logger.info("No push notification channels enabled with configured URLs.")
        return summary

    owns_client = client is None
    http = client or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=True)
    try:
        for message in messages:
            dispatches = [
                ("Bark", bark_url, lambda: _send_bark(http, bark_url, message)),
                ("ntfy", ntfy_url, lambda: _send_ntfy(http, ntfy_url, message, token=ntfy_token)),
                ("Webhook", webhook_url, lambda: _send_webhook(http, webhook_url, message, secret=webhook_secret)),
                ("Feishu", feishu_url, lambda: _send_feishu(http, feishu_url, message, secret=feishu_secret)),
                ("DingTalk", dingtalk_url, lambda: _send_dingtalk(http, dingtalk_url, message, secret=dingtalk_secret)),
                ("WeCom", wecom_url, lambda: _send_wecom(http, wecom_url, message)),
            ]
            for name, active_url, fn in dispatches:
                if not active_url:
                    continue
                try:
                    fn()
                    summary["sent"] += 1
                except Exception as exc:
                    summary["errors"] += 1
                    logger.warning("%s notification failed: %s", name, exc)
    finally:
        if owns_client:
            http.close()

    return summary
