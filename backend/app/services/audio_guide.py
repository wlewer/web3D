"""
展厅图文自动语音导览 —— 服务端合成与内容寻址缓存（P1/P2）
================================================================

规格：docs/04-开发文档/展厅图文自动语音导览设计方案-v1.0.md §4.1 / §9.4(B1) / §260(P2)

★ 三条铁律（改动前必读）
1. **合成绝不阻塞发布**：`build_manifest`（发布快照装配）只调用 `ensure_audio()`
   做**缓存命中检查** —— 未命中则**该条不出 audioUrl**（前台自动降级为「无按钮」），
   **绝不 await 合成**，也**绝不发布后回改快照**（发布快照是只读终态，回改违背 publish 语义）。
2. **合成失败 ≠ 发布失败**：任何异常只 `logger.warning` 并返回 None；发布永不 500。
3. **内容寻址**：hash = sha1(规则版本|音色|语速|清洗后文本|后端)。同一文本全场景共享一份音频；
   **规则版本 + 后端必入 hash** —— 规则升级或换后端后旧音频自动失效重合成，避免口径静默漂移。

★ 合成后端可换（P2）：`ensure_audio_async` 委托 `get_active_backend()`（edge-tts ⇄ cosyvoice），
  通过 `AUDIO_GUIDE_BACKEND` / `AUDIO_GUIDE_DEVICE` 配置；接口不变、产物同构。
  磁盘原子写入统一在 `_persist`（唯一 tmp + os.replace），两后端共享并发防护。

★ 与前端的关系：`CLEAN_RULE_VERSION` 与清洗规则必须与
  `src/web-frontend/src/showroom/audioGuide.ts` **严格同口径**（前后端各一份实现，
  但规则描述与版本号必须一致；任一侧变更都要同步另一侧并自增版本号）。

@date 2026-10-17 / P2 后端抽象 2026-10-18
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
import unicodedata
import uuid
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

from app.services.tts_backends import get_active_backend
from app.utils.model_path import get_project_root

logger = logging.getLogger(__name__)

# ── 常量（与前端 audioGuide.ts 必须一致） ────────────────────────────────
MAX_TTS_CHARS = 800
CLEAN_RULE_VERSION = "1"

# 默认音色＝晓晓（zh-CN-XiaoxiaoNeural），由用户听选对比页确认；可用 AUDIO_GUIDE_VOICE 覆盖。
DEFAULT_VOICE = os.environ.get("AUDIO_GUIDE_VOICE", "zh-CN-XiaoxiaoNeural")
DEFAULT_RATE = os.environ.get("AUDIO_GUIDE_RATE", "+0%")

# 相对 URL 前缀：/app 已挂载到 backend/static（见 main.py:528），
# 前端 resolveAudioUrl() 会拼上 getEngineBase() origin，与模型同源 ⇒
# 小程序业务域名白名单天然覆盖音频（设计 §9.2 的跨平台根因）。
AUDIO_REL_PREFIX = "/app/audio-guide"

# ── 正则（与前端同口径；注意 Python re 不支持 \p{...}） ──────────────────
_MD_IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_MD_LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
_EMOJI_RE = re.compile(
    "["
    "\U0001F000-\U0001FAFF"
    "\u2190-\u21FF"
    "\u2600-\u27BF"
    "\u2B00-\u2BFF"
    "\uFE0F"
    "\u200D"
    "]"
)
_MD_MARK_RE = re.compile(r"[`*_#>~|]")
_LIST_BULLET_RE = re.compile(r"^\s*[-*+\u2022]\s+", re.MULTILINE)
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([。，、；：！？,.!?;:])")


def audio_dir() -> Path:
    """音频产物目录（backend/static/audio-guide/）。路径走 get_project_root() 单一真源。"""
    return get_project_root() / "backend" / "static" / "audio-guide"


# ── 清洗（与前端 audioGuide.ts 同规则、同版本） ──────────────────────────
def compose_speech(parts: Iterable[Any] | Any) -> str:
    """多段按「标题。正文」拼接，段间补句号形成自然停顿。"""
    if isinstance(parts, str) or parts is None:
        parts = [parts]
    segs = [str(p).strip() for p in parts if isinstance(p, str) and p.strip()]
    joined = "。".join(segs)
    return re.sub(r"\u3002{2,}", "\u3002", joined)  # 连续句号归一（段尾已带句号时）


def clean_for_tts(raw: str, max_chars: int = MAX_TTS_CHARS) -> str:
    """清洗为适合 TTS 朗读的纯文本（规则与 CLEAN_RULE_VERSION 绑定）。"""
    if not raw:
        return ""
    s = raw
    s = _MD_IMAGE_RE.sub("", s)          # ① 图片整体丢弃（仅图片 ⇒ 空 ⇒ 不出按钮）
    s = _MD_LINK_RE.sub(r"\1", s)        # ② 链接保留文案
    s = _URL_RE.sub("", s)               # ② 裸 URL 丢弃
    s = _EMOJI_RE.sub("", s)             # ③ emoji / 变体选择符 / 零宽连字
    s = _LIST_BULLET_RE.sub("", s)       # ④ 行首列表符号
    s = _MD_MARK_RE.sub("", s)           # ④ Markdown 强调 / 引用 / 标题符号
    s = re.sub(r"\s+", " ", s).strip()   # ⑤ 空白归一（朗读停顿）
    s = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", s)  # ⑥ 标点前多余空格归一
    if len(s) > max_chars:               # ⑦ 超长截断
        s = f"{s[:max_chars].rstrip()}…（内容较长，已省略后续）"
    return s


def has_speakable_text(parts: Iterable[Any] | Any) -> bool:
    """空 / 纯标点 / 仅图片 ⇒ False ⇒ 不合成、不出 audioUrl（设计 §3.1 自动降噪）。"""
    cleaned = clean_for_tts(compose_speech(parts))
    for ch in cleaned:
        if ch.isspace():
            continue
        # Unicode 大类 P=Punctuation、S=Symbol（前端用 \p{P}\p{S}，Python 无该语法）
        if unicodedata.category(ch)[0] in ("P", "S"):
            continue
        return True
    return False


def build_speech_text(parts: Iterable[Any] | Any, max_chars: int = MAX_TTS_CHARS) -> str:
    return clean_for_tts(compose_speech(parts), max_chars)


def tts_hash(text: str, voice: str = DEFAULT_VOICE, rate: str = DEFAULT_RATE,
             rule_version: str = CLEAN_RULE_VERSION, backend: Optional[str] = None) -> str:
    """内容寻址 key。★ 规则版本必入 —— 规则升级后旧音频自动失效重合成。

    ★ `backend` 必入 hash：换合成后端（edge-tts ⇄ cosyvoice）产出的音频不同，
      不进 hash 会让「新后端」误用「旧后端」的缓存音频。默认用当前激活后端名。
    """
    cleaned = clean_for_tts(text)
    backend = backend or get_active_backend().name
    raw = f"{rule_version}|{voice}|{rate}|{cleaned}|{backend}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


# ── 发布路径：只做命中检查，绝不合成 ─────────────────────────────────────
def ensure_audio(text: Any) -> Optional[str]:
    """发布路径专用：**只做缓存命中检查**，命中返回相对 URL，未命中/无正文返回 None。

    ★ 本函数**永不合成、永不 await、永不抛异常** —— 保证发布主流程零阻塞、零 500。
    """
    try:
        cleaned = build_speech_text(text)
        if not has_speakable_text(cleaned):
            return None
        key = tts_hash(cleaned)
        path = audio_path_for(key)
        if path.exists() and path.stat().st_size > 0:
            return rel_url_for(key)
        return None
    except Exception as exc:  # noqa: BLE001 —— 降级是设计，不是掩盖
        logger.warning("[audio-guide] 命中检查失败，降级无语音: %s", exc)
        return None


# ── 路径 / URL 辅助（按当前激活后端扩展名） ──────────────────────────────
def audio_path_for(key: str) -> Path:
    """当前激活后端产物的磁盘路径（扩展名随后端：edge-tts=mp3 / cosyvoice=wav）。"""
    return audio_dir() / f"{key}.{get_active_backend().suffix}"


def rel_url_for(key: str) -> str:
    """当前激活后端产物的相对 URL（与前端 resolveAudioUrl 拼 origin 同源）。"""
    return f"{AUDIO_REL_PREFIX}/{key}.{get_active_backend().suffix}"


def _persist(key: str, data: bytes, suffix: str) -> Optional[str]:
    """★ 跨平台安全落盘：**唯一 tmp（pid + uuid）+ `os.replace` 原子改名**。

    两个后端都经此函数写入 ⇒ 自然共享「并发不写坏」防御（P1 实锤的跨平台竞态修复）：
      · Windows：固定 tmp 名会撞 WinError 32（另一句柄占用）⇒ 白白失败；
      · Linux（无强制文件锁）：第二次 `open(tmp,'wb')` 会**截断**前一协程已写字节、
        两流交错 ⇒ 残帧被 `os.replace` 推上线 ⇒ 用户听到杂音。
    唯一 tmp 保证任何时刻只有一个句柄在写某路径；`os.replace` 保证不会写出半截文件。
    """
    directory = audio_dir()
    directory.mkdir(parents=True, exist_ok=True)
    final = directory / f"{key}.{suffix}"
    if final.exists() and final.stat().st_size > 0:  # 并发双跑兜底
        return f"{AUDIO_REL_PREFIX}/{key}.{suffix}"
    tmp = directory / f"{key}.{suffix}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        with open(tmp, "wb") as fp:
            fp.write(data)
        if not tmp.exists() or tmp.stat().st_size == 0:
            raise RuntimeError("合成产物为空")
        os.replace(tmp, final)  # ★ 原子改名：多协程 / 多进程并发也不会写坏
        return f"{AUDIO_REL_PREFIX}/{key}.{suffix}"
    except Exception as exc:  # noqa: BLE001
        logger.warning("[audio-guide] 落盘失败（不影响发布）: %s", exc)
        try:
            if tmp.exists():
                tmp.unlink()
        except Exception:  # noqa: BLE001
            pass
        return None


# ── 预热路径：异步合成 ───────────────────────────────────────────────────
async def _synth(cleaned: str, voice: str, rate: str, key: str) -> Optional[str]:
    """合成并原子落盘；返回相对 URL，失败返回 None。

    ★ 委托给**当前激活后端**（`get_active_backend()`）：P2 的 CosyVoice 等本地模型
      只需替换后端实现，外层接口不变（设计 §260）。字节产出在后端内，磁盘写入统一走
      `_persist` ⇒ 跨平台原子写防御对两个后端天然生效（竞态防护不丢失）。
    """
    be = get_active_backend()
    data = await be.synth(cleaned, voice, rate, key)
    if data is None:
        return None
    return _persist(key, data, be.suffix)


# ── 并发控制 ──────────────────────────────────────────────────────────────
# 按 hash 的进程内互斥：同一文本只会有**一路**真正去请求 TTS，其余等待后直接命中
# （既省微软额度，也避免同 key 的合成彼此干扰）。
_SYNTH_LOCKS: Dict[str, asyncio.Lock] = {}
_SYNTH_LOCKS_CAP = 1024
# 批量预热的并发上限：一个展厅几十条文本时**不要**同时打出几十路出网请求
# （现实后果是被上游限流 ⇒ 反而更慢/更多失败）。可环境变量覆写。
CONCURRENCY = max(1, int(os.environ.get("AUDIO_GUIDE_CONCURRENCY", "4")))


def _lock_for(key: str) -> asyncio.Lock:
    lock = _SYNTH_LOCKS.get(key)
    if lock is None:
        # 字典只放极轻的 Lock；超限整体清空 —— 被清掉的 key 最多重复合成一次，
        # 正确性不受影响（唯一 tmp 已保证不写坏文件），仅多花一次配额。
        if len(_SYNTH_LOCKS) > _SYNTH_LOCKS_CAP:
            _SYNTH_LOCKS.clear()
        lock = asyncio.Lock()
        _SYNTH_LOCKS[key] = lock
    return lock


async def ensure_audio_async(text: Any, voice: str = DEFAULT_VOICE, rate: str = DEFAULT_RATE) -> Optional[str]:
    """预热用：命中即返回，未命中则异步合成（同文本并发只走一次真实调用）。"""
    try:
        cleaned = build_speech_text(text)
        if not has_speakable_text(cleaned):
            return None
        key = tts_hash(cleaned, voice, rate)
        # ★ 锁内二次探活：等在锁外的协程获锁后往往已经有人合成完了（最常见路径）
        async with _lock_for(key):
            if audio_path_for(key).exists() and audio_path_for(key).stat().st_size > 0:
                return rel_url_for(key)
            return await _synth(cleaned, voice, rate, key)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[audio-guide] 预热异常: %s", exc)
        return None


async def warm_texts(texts: Iterable[Any]) -> int:
    """批量预热（发布弹窗打开时调用，fire-and-forget）。返回本次成功合成的条数。

    ★ 两道节流：① 同文本去重（内容寻址天然全局共享）；② 出网并发不超过 `CONCURRENCY`
      ——几十条文本同时打出几十路请求只会被上游限流。
    """
    seen: set[str] = set()
    todo: List[str] = []
    for raw in texts:
        cleaned = build_speech_text(raw)
        if not has_speakable_text(cleaned):
            continue
        key = tts_hash(cleaned)
        if key in seen:
            continue
        seen.add(key)
        if not audio_path_for(key).exists():
            todo.append(cleaned)
    if not todo:
        return 0

    semaphore = asyncio.Semaphore(CONCURRENCY)

    async def _throttled(one: str) -> Optional[str]:
        async with semaphore:
            return await ensure_audio_async(one)

    results = await asyncio.gather(*(_throttled(t) for t in todo), return_exceptions=True)
    return sum(1 for r in results if isinstance(r, str) and r)


# ── 清单装配：给 manifest 补 audioUrl ────────────────────────────────────
def _iter_speech_targets(manifest: Dict[str, Any]):
    """产出 `(宿主dict, 文本片段列表)`，遍历顺序即装配顺序。

    ★ ★★ **触发条件必须与前端渲染严格同口径**（这是本函数存在的唯一理由）：
        前端 ProductPanel 的按钮出现条件是 ——
          · 空间介绍：`room.description` 非空
          · 商品：`info.summary` 或 `info.tagline` 非空（朗读内容含 alias）
          · 标注：`note.description` 非空（朗读内容含 title）
      若后端放宽（例如「有 alias 就合成」），就会给**永不显示按钮**的条目白合成音频
      （实测：悟空/伊娃 只有名字、多个标注只有标题，都被误合成），
      既浪费存储与调用，又制造「manifest 有 audioUrl、界面却没按钮」的不一致。
    """
    room = manifest.get("room")
    if isinstance(room, dict) and str(room.get("description") or "").strip():
        yield room, [room.get("description")]

    for product in manifest.get("products") or []:
        if not isinstance(product, dict):
            continue
        info = product.get("info") or {}
        if str(info.get("summary") or "").strip() or str(info.get("tagline") or "").strip():
            yield product, [product.get("alias"), info.get("tagline"), info.get("summary")]
        for note in product.get("notes") or []:
            if not isinstance(note, dict):
                continue
            if str(note.get("description") or "").strip():
                yield note, [note.get("title"), note.get("description")]

    # ★ 展签面板（2026-11-09「默认开启解读播放」）：只有**显式勾了 autoRead** 的展签才合成。
    #   触发口径与展厅点击朗读严格一致（showroom/narration.ts）：
    #     component='sign' 且 autoRead===True 且（title 或 text 非空）。
    #   缺省不合成 = 旧场景零变化；文本与前端同一套清洗规则（compose_speech + clean_for_tts）。
    for panel in manifest.get("panels") or []:
        if not isinstance(panel, dict) or panel.get("component") != "sign":
            continue
        if panel.get("autoRead") is not True:
            continue
        if str(panel.get("text") or "").strip() or str(panel.get("title") or "").strip():
            yield panel, [panel.get("title"), panel.get("text")]


def attach_audio(manifest: Dict[str, Any]) -> None:
    """给已装配好的 manifest 补 `audioUrl`（**只做命中检查**）。

    未命中 ⇒ **不出键**（前台同一渲染分支自动降级为「无按钮」），
    绝不返回占位 URL，也绝不在发布路径触发合成。
    """
    try:
        for holder, parts in _iter_speech_targets(manifest):
            url = ensure_audio(parts)
            if url:
                holder["audioUrl"] = url
    except Exception as exc:  # noqa: BLE001
        logger.warning("[audio-guide] attach_audio 异常，已降级（发布继续）: %s", exc)


def audio_guide_enabled(scene: Any) -> bool:
    """场景级「语音导览」总开关（缺省 True）。

    ★ 零迁移落点：`scenes.data` 是既有的「预留扩展 JSON 列」（models/scene.py:70），
      不需新增列即可承载开关（设计 §3.2）。缺省/未设置 = 开启。
    """
    data = getattr(scene, "data", None)
    if isinstance(data, dict):
        flag = data.get("audioGuide")
        if isinstance(flag, dict) and "enabled" in flag:
            return bool(flag["enabled"])
    return True


def collect_speech_texts(manifest: Dict[str, Any]) -> List[str]:
    """从 manifest 抽取全部待合成文本（预热端点用）。

    ★ 与 `attach_audio` **共用 `_iter_speech_targets` 同一触发口径** —— 避免
      「预热合成了 A、发布时却给 B 出键」的错配（预热白做、发布无音频）。
    """
    texts = [compose_speech(parts) for _holder, parts in _iter_speech_targets(manifest)]
    return [t for t in texts if has_speakable_text(t)]
