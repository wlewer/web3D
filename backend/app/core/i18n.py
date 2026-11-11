# -*- coding: utf-8 -*-
"""后端固定文案 i18n —— 响应出口统一翻译（不改 158 处业务调用点）

设计：
  · 真源：backend/app/locales/zh-CN.json（中文原文为 key，由 scripts/i18n/backend-extract.mjs 抽取）
  · 译文：backend/app/locales/{en-US,ja-JP,ko-KR}.json（由 scripts/i18n/backend-sync.mjs 生成，本地文件）
  · 运行时零外部依赖：只读本地 JSON；文件改动自动热加载（改译文不用重启）
  · 缺失即回落中文，任何异常都不抛给调用方 —— i18n 永远不能把接口搞挂

用法：
  在 main.py 注册异常处理器，把 HTTPException.detail 按请求语言替换：
      detail = translate_detail(exc.detail, lang)
"""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any, Dict, Optional

SUPPORTED = ("zh-CN", "en-US", "fr-FR", "ru-RU", "es-ES", "ar-SA", "de-DE", "pt-BR", "ja-JP", "ko-KR")
FALLBACK = "zh-CN"

_DIR = Path(__file__).resolve().parent.parent / "locales"

_lock = threading.Lock()
_maps: Dict[str, Dict[str, str]] = {}
_mtimes: Dict[str, float] = {}


def _read(lang: str) -> Dict[str, str]:
    """读一个语言包（只收字符串值；缺文件返回空表）"""
    path = _DIR / f"{lang}.json"
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        entries = data.get("entries") or {}
        return {k: v for k, v in entries.items() if isinstance(v, str)}
    except Exception:  # noqa: BLE001 —— i18n 不允许影响业务
        return {}


def table(lang: str) -> Dict[str, str]:
    """取语言表（按 mtime 热加载）"""
    if lang not in SUPPORTED or lang == FALLBACK:
        return {}
    path = _DIR / f"{lang}.json"
    try:
        mtime = path.stat().st_mtime if path.is_file() else 0.0
    except OSError:
        mtime = 0.0
    with _lock:
        if _mtimes.get(lang) != mtime:
            _maps[lang] = _read(lang)
            _mtimes[lang] = mtime
        return _maps.get(lang, {})


_LANG_PREFIX = {
    "zh": "zh-CN", "en": "en-US", "fr": "fr-FR", "ru": "ru-RU",
    "es": "es-ES", "ar": "ar-SA", "de": "de-DE", "pt": "pt-BR", "ja": "ja-JP", "ko": "ko-KR",
}


def normalize_lang(value: Optional[str]) -> str:
    """把 Accept-Language / ?lang= 归一化成支持的 8 种语言之一（联合国六语 + 日韩）"""
    if not value:
        return FALLBACK
    raw = str(value).strip()
    # 先尝试整串精确匹配（?lang=ja-JP）
    for code in SUPPORTED:
        if raw.lower() == code.lower():
            return code
    # 再按 Accept-Language 优先级解析：zh-CN,zh;q=0.9,en;q=0.8
    for part in raw.split(","):
        tag = part.split(";")[0].strip().lower()
        if not tag:
            continue
        prefix = tag.split("-")[0]
        if prefix in _LANG_PREFIX:
            return _LANG_PREFIX[prefix]
    return FALLBACK


_PLACEHOLDER = re.compile(r"\{[a-zA-Z_][a-zA-Z0-9_]*\}")


def translate(text: str, lang: str) -> str:
    """整句精确匹配翻译；未命中回落原文"""
    if not text or lang == FALLBACK:
        return text
    hit = table(lang).get(text)
    if hit:
        return hit
    # 未翻译（或该语言暂为骨架）→ 回落英文，而不是中文：国际用户至少可读
    hit_en = table("en-US").get(text)
    return hit_en or text


def translate_detail(detail: Any, lang: str) -> Any:
    """翻译 HTTPException.detail：字符串→查表；结构化（422）→原样保留"""
    if isinstance(detail, str):
        return translate(detail, lang)
    if isinstance(detail, dict):
        message = detail.get("message")
        if isinstance(message, str):
            out = dict(detail)
            out["message"] = translate(message, lang)
            return out
    return detail


def stats() -> Dict[str, int]:
    """各语言包条目数（供巡检/调试）"""
    return {lang: len(table(lang)) for lang in SUPPORTED if lang != FALLBACK}
