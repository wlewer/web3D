"""
P1 语音导览（audio_guide）测试
==========================================================================
保护的是**线上语义**，不是实现细节：

- 「合成绝不阻塞发布」：`ensure_audio` 只做缓存命中检查，未命中返回 None 且**绝不合成**；
- 「合成失败 ≠ 发布失败」：`_synth` 抛异常 ⇒ 静默返回 None，attach_audio 不抛、不出键；
- 「内容寻址」：hash 四要素（规则版本/音色/语速/文本）任一变化 ⇒ 缓存失效重合成；
- 「原子写并发」：并发预热同一文本只留一个完好 mp3，无 .tmp 残留；
- 「总开关缺省开」：仅作者显式关闭才下发 `audioGuide.enabled=false`（旧清单零破坏）。

★ 全程**不访问网络**：`_synth` 被替身替换（真实 edge-tts 需出网，单测不可依赖）。
"""
import asyncio
import os
import sys
import types
from types import SimpleNamespace

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import audio_guide as ag  # noqa: E402
from app.services.scene_manifest import build_manifest  # noqa: E402
from app.services import tts_backends  # noqa: E402
from app.services.tts_backends.cosyvoice_backend import CosyVoiceBackend  # noqa: E402


@pytest.fixture
def tmp_audio(tmp_path, monkeypatch):
    """把音频目录指向临时目录，并用替身替换真实合成（不触网）。"""
    directory = tmp_path / "audio-guide"
    directory.mkdir()
    monkeypatch.setattr(ag, "audio_dir", lambda: directory)
    synth_calls = []

    async def fake_synth(cleaned, voice, rate, key):
        synth_calls.append(key)
        # 模拟真实路径：先写 .tmp 再原子改名
        tmp = directory / f"{key}.mp3.tmp"
        tmp.write_bytes(b"ID3-fake-mp3-bytes")
        os.replace(tmp, directory / f"{key}.mp3")
        return f"{ag.AUDIO_REL_PREFIX}/{key}.mp3"

    monkeypatch.setattr(ag, "_synth", fake_synth)
    return directory, synth_calls


@pytest.fixture
def real_synth(tmp_path, monkeypatch):
    """★ 走**真实 `_synth` 代码路径**（不替换它），只把最外层的 `edge_tts` 换成替身。

    必要性：上面 `tmp_audio` 夹具替换了 `_synth` 本身，等于**把真正的落盘代码排除在测试之外**，
    于是「并发共用固定 tmp 名」这类缺陷测不出来（现管的例子：详见下面两条用例的注释）。
    """
    monkeypatch.setattr(ag, "_SYNTH_LOCKS", {})  # 用例间互斥状态隔离
    directory = tmp_path / "audio-guide"
    directory.mkdir()
    monkeypatch.setattr(ag, "audio_dir", lambda: directory)

    chunks = [b"AAA", b"BBB", b"CCC", b"DDD"]
    stats = {"started": 0, "inflight": 0, "max": 0}
    fake = types.ModuleType("edge_tts")

    class Communicate:
        def __init__(self, text, voice, rate=None):
            stats["started"] += 1

        async def stream(self):
            # 每次 yield 都 await ⇒ 与其它协程**真正交错**（模仿网络流式返回）
            stats["inflight"] += 1
            stats["max"] = max(stats["max"], stats["inflight"])
            try:
                for c in chunks:
                    await asyncio.sleep(0.01)
                    yield {"type": "audio", "data": c}
            finally:
                stats["inflight"] -= 1

    fake.Communicate = Communicate
    monkeypatch.setitem(sys.modules, "edge_tts", fake)
    return directory, stats, b"".join(chunks)


# ── 清洗规则（与前端 audioGuide.ts 同口径） ──────────────────────────────
def test_compose_speech_joins_with_pause():
    assert ag.compose_speech(["标题", "正文"]) == "标题。正文"
    assert ag.compose_speech([None, "标题", "  ", "正文"]) == "标题。正文"
    assert ag.compose_speech(["标题。", "正文"]) == "标题。正文"


def test_clean_for_tts_strips_markdown_url_emoji():
    assert ag.clean_for_tts("**重点** [官网](https://a.com) 🔥") == "重点 官网"
    assert ag.clean_for_tts("见 https://x.com/y 页") == "见 页"
    assert ag.clean_for_tts("- 一\n* 二") == "一 二"


def test_clean_for_tts_truncates_long_text():
    out = ag.clean_for_tts("字" * (ag.MAX_TTS_CHARS + 50))
    assert "已省略后续" in out
    assert len(out) < ag.MAX_TTS_CHARS + 20


def test_has_speakable_text_rejects_empty_punctuation_image_only():
    assert ag.has_speakable_text("正文") is True
    assert ag.has_speakable_text(["", None, "   "]) is False
    assert ag.has_speakable_text("。。，、；：！？") is False
    # ★ 仅图片 ⇒ 不算正文（设计 §3.1）
    assert ag.has_speakable_text("![展图](https://x.com/a.jpg)") is False


# ── hash 契约 ────────────────────────────────────────────────────────────
def test_tts_hash_deterministic_and_sensitive_to_all_inputs():
    h1 = ag.tts_hash("同一段文本")
    h2 = ag.tts_hash("同一段文本")
    assert h1 == h2
    # ★ 规则版本必须入 hash：否则清洗规则升级后旧音频不重合成，文本与音频口径静默漂移
    assert ag.tts_hash("同一段文本", rule_version="2") != h1
    assert ag.tts_hash("同一段文本", voice="zh-CN-YunxiNeural") != h1
    assert ag.tts_hash("同一段文本", rate="+10%") != h1
    assert ag.tts_hash("另一段文本") != h1


def test_tts_hash_cleans_before_hashing():
    # 清洗后等价 ⇒ 同 hash（只改排版不该重合成）
    assert ag.tts_hash("**重点**") == ag.tts_hash("重点")


# ── 发布路径：只做命中检查，绝不合成 ─────────────────────────────────────
def test_ensure_audio_miss_returns_none_and_never_synthesizes(tmp_audio):
    _dir, synth_calls = tmp_audio
    # ★ 核心语义：未命中返回 None（前台降级无按钮），且**绝不触发合成**（发布零阻塞）
    assert ag.ensure_audio("一段文本") is None
    assert synth_calls == []


def test_ensure_audio_hit_returns_relative_url(tmp_audio):
    directory, _ = tmp_audio
    key = ag.tts_hash("一段文本")
    (directory / f"{key}.mp3").write_bytes(b"ID3-fake")
    assert ag.ensure_audio("一段文本") == f"{ag.AUDIO_REL_PREFIX}/{key}.mp3"


def test_ensure_audio_rejects_empty_file(tmp_audio):
    directory, _ = tmp_audio
    key = ag.tts_hash("一段文本")
    (directory / f"{key}.mp3").write_bytes(b"")  # 半截产物
    assert ag.ensure_audio("一段文本") is None


def test_ensure_audio_returns_none_for_non_speakable(tmp_audio):
    assert ag.ensure_audio("") is None
    assert ag.ensure_audio("。。") is None


# ── attach_audio：命中才出键 ─────────────────────────────────────────────
def test_attach_audio_omits_key_when_cache_miss(tmp_audio):
    manifest = {
        "room": {"description": "空间介绍文字"},
        "products": [{
            "alias": "商品A",
            "info": {"summary": "商品介绍文字"},
            "notes": [{"title": "标注1", "description": "标注正文"}],
        }],
    }
    ag.attach_audio(manifest)
    # 未预热 ⇒ 全部不出键（前台自动降级为「无按钮」）
    assert "audioUrl" not in manifest["room"]
    assert "audioUrl" not in manifest["products"][0]
    assert "audioUrl" not in manifest["products"][0]["notes"][0]


def test_attach_audio_emits_key_when_cache_hit(tmp_audio):
    directory, _ = tmp_audio
    texts = ["空间介绍文字", "商品A。商品介绍文字", "标注1。标注正文"]
    for t in texts:
        key = ag.tts_hash(t)
        (directory / f"{key}.mp3").write_bytes(b"ID3-fake")
    manifest = {
        "room": {"description": "空间介绍文字"},
        "products": [{
            "alias": "商品A",
            "info": {"summary": "商品介绍文字"},
            "notes": [{"title": "标注1", "description": "标注正文"}],
        }],
    }
    ag.attach_audio(manifest)
    assert manifest["room"]["audioUrl"].endswith(".mp3")
    assert manifest["products"][0]["audioUrl"].endswith(".mp3")
    assert manifest["products"][0]["notes"][0]["audioUrl"].endswith(".mp3")


def test_negative_control_trigger_matches_frontend(tmp_audio):
    """★ 阴性对照：触发条件必须与**前端渲染**一致，否则白合成永不显示的音频。

    前端 ProductPanel 的出按钮条件：空间有 description / 商品有 summary 或 tagline /
    标注有 description。若后端放宽成「有 alias 就合成」，像「悟空」（只有名字）、
    「标注 2」（只有标题）这类条目会被合成出**界面上永远不会出现按钮**的音频。
    """
    directory, _ = tmp_audio
    # 缓存里**故意预先放好**这些条目的音频，排除「未命中」这个干扰因素
    for t in ["悟空", "标注 2"]:
        (directory / f"{ag.tts_hash(t)}.mp3").write_bytes(b"ID3-fake")

    manifest = {
        "room": {"description": None},
        "products": [{
            "alias": "悟空",
            "info": {},                                   # 无 summary / tagline
            "notes": [{"title": "标注 2", "description": None}],  # 无正文
        }],
    }
    ag.attach_audio(manifest)
    assert "audioUrl" not in manifest["room"]
    assert "audioUrl" not in manifest["products"][0]
    assert "audioUrl" not in manifest["products"][0]["notes"][0]


def test_tagline_alone_is_enough_to_emit(tmp_audio):
    """只有 tagline 也算有正文（与前端 `(summary || tagline)` 同触发）。"""
    directory, _ = tmp_audio
    (directory / f"{ag.tts_hash('汉堡包。酥脆')}.mp3").write_bytes(b"ID3-fake")
    manifest = {"room": None, "products": [{"alias": "汉堡包", "info": {"tagline": "酥脆"}, "notes": []}]}
    ag.attach_audio(manifest)
    assert "audioUrl" in manifest["products"][0]


def test_attach_audio_never_raises_on_malformed_manifest(tmp_audio):
    # ★ 合成链路的任何异常都不得中断发布
    bad = {"room": "not-a-dict", "products": [None, "x", {"notes": [None]}]}
    ag.attach_audio(bad)  # 不抛


# ── 预热 + 失效 ──────────────────────────────────────────────────────────
@pytest.mark.asyncio
async def test_warm_then_attach_produces_url(tmp_audio):
    directory, synth_calls = tmp_audio
    texts = ["空间介绍文字"]
    n = await ag.warm_texts(texts)
    assert n == 1
    assert len(synth_calls) == 1
    manifest = {"room": {"description": "空间介绍文字"}, "products": []}
    ag.attach_audio(manifest)
    assert "audioUrl" in manifest["room"]


@pytest.mark.asyncio
async def test_warm_dedups_same_text(tmp_audio):
    _dir, synth_calls = tmp_audio
    # 同一文本重复提交 ⇒ 只合成一次（内容寻址天然全局去重）
    await ag.warm_texts(["同一段", "同一段", "同一段"])
    assert len(synth_calls) == 1


@pytest.mark.asyncio
async def test_negative_control_random_hash_key_breaks_cache(tmp_audio):
    """★ 阴性对照：把 hash 改成随机 key ⇒ 每次都当作未命中、重复合成（缓存可观测）。"""
    directory, synth_calls = tmp_audio
    counter = {"n": 0}

    def random_hash(text, voice=ag.DEFAULT_VOICE, rate=ag.DEFAULT_RATE, rule_version=ag.CLEAN_RULE_VERSION):
        counter["n"] += 1
        return f"random-{counter['n']}"

    import app.services.audio_guide as mod
    original = mod.tts_hash
    mod.tts_hash = random_hash
    try:
        await mod.warm_texts(["同一段"])
        await mod.warm_texts(["同一段"])  # 缓存本应命中，但因 hash 随机 ⇒ 再次合成
        assert len(synth_calls) == 2
    finally:
        mod.tts_hash = original


@pytest.mark.asyncio
async def test_synth_failure_degrades_silently(tmp_audio, monkeypatch):
    """★ 合成失败 ≠ 发布失败：返回 None、不出键、不抛异常。"""
    async def boom(*_args, **_kwargs):
        raise RuntimeError("edge-tts 出网失败")

    monkeypatch.setattr(ag, "_synth", boom)
    assert await ag.ensure_audio_async("一段文本") is None
    manifest = {"room": {"description": "一段文本"}, "products": []}
    ag.attach_audio(manifest)  # 不抛
    assert "audioUrl" not in manifest["room"]


@pytest.mark.asyncio
async def test_concurrent_warm_leaves_single_clean_file(tmp_audio):
    """★ 并发预热同一文本：最终只留一个完好 mp3，且无 .tmp 残留。"""
    directory, _ = tmp_audio
    await asyncio.gather(
        ag.ensure_audio_async("并发文本"),
        ag.ensure_audio_async("并发文本"),
        ag.ensure_audio_async("并发文本"),
    )
    mp3s = list(directory.glob("*.mp3"))
    tmps = list(directory.glob("*.tmp"))
    assert len(mp3s) == 1
    assert tmps == []
    assert mp3s[0].stat().st_size > 0


@pytest.mark.asyncio
async def test_concurrent_warm_real_synth_leaves_single_clean_file(real_synth):
    """★★ 并发预热同一文本 —— 走**真实落盘路径**。

    ★ 阴性对照（旧写法必红，已实测）：
      旧实现所有并发协程共用 ` {key}.mp3.tmp` 这一个路径 ——
        · Windows：后开句柄 / `os.replace` 撞 WinError 32 ⇒ 6 路里只有 1 路成功（断言 all(...) 变红）；
        · Linux（无强制文件锁）：第二次 `open(tmp,'wb')` 会**截断**前一个协程已写的字节，
          两个流交错写入同一偏移 ⇒ 产物是两份音频搅在一起的残帧（断言 `== expect` 变红），
          而 `os.replace` 照样把它原子推上线 ⇒ 用户听到杂音且极难复现。
      修法：tmp 文件名带 pid+uuid（每次尝试唯一）+ 按 hash 的进程内互斥。
    """
    directory, stats, expect = real_synth
    results = await asyncio.gather(*[ag.ensure_audio_async("并发同一文本") for _ in range(6)])
    mp3s = list(directory.glob("*.mp3"))
    assert len(mp3s) == 1
    assert mp3s[0].read_bytes() == expect
    assert list(directory.glob("*.tmp")) == []
    assert all(isinstance(r, str) and r for r in results), "并发不应有任何一路失败"
    assert stats["started"] == 1, "同一文本只应真正打一次 TTS"


@pytest.mark.asyncio
async def test_concurrent_multi_worker_synth_never_shares_tmp(real_synth):
    """★★ 模拟**多 worker 进程**（uvicorn 多副本）同时合成同一文本 —— 直 `_synth`。

    ★ 为何必须绕过 `ensure_audio_async`：那是**进程内**并发，已被按 hash 的 asyncio 锁串行化，
      单测里根本撞不到 tmp 冲突 —— 而**多进程没有共享内存锁**，只剩「唯一 tmp 名」这一道防线。
      所以本用例刻意下沉一层直接并发调 `_synth`，才是这部分防御的真实对照。

    ★ 阴性对照（把 tmp 名改回固定的 `{key}.mp3.tmp` 必红，已实测）：内容不再是单份干净字节。
    """
    directory, stats, expect = real_synth
    key = ag.tts_hash("跨进程文本")
    results = await asyncio.gather(
        *[ag._synth("跨进程文本", ag.DEFAULT_VOICE, ag.DEFAULT_RATE, key) for _ in range(6)]
    )
    assert all(isinstance(r, str) and r for r in results), "多进程并发不应有失败"
    mp3s = list(directory.glob("*.mp3"))
    assert len(mp3s) == 1
    assert mp3s[0].read_bytes() == expect, "产物必须是**单份完整**音频（共用 tmp 名会截断/交错）"
    assert list(directory.glob("*.tmp")) == []


@pytest.mark.asyncio
async def test_warm_texts_throttles_outbound_concurrency(real_synth, monkeypatch):
    """★ 批量预热必须**限制出网并发**：几十条文本一哄而上只会触发上游限流。

    阴性对照：把 `CONCURRENCY` 放大到 99（或去掉信号量）⇒ `max` 会超过阈值，断言变红。
    """
    monkeypatch.setattr(ag, "CONCURRENCY", 2)
    directory, stats, _ = real_synth
    texts = [f"第{i}段完全不同的讲解文本" for i in range(8)]
    ok = await ag.warm_texts(texts)
    assert ok == 8
    assert stats["max"] <= 2
    assert len(list(directory.glob("*.mp3"))) == 8


# ── 总开关 ───────────────────────────────────────────────────────────────
def test_audio_guide_enabled_defaults_true():
    assert ag.audio_guide_enabled(SimpleNamespace(data=None)) is True
    assert ag.audio_guide_enabled(SimpleNamespace(data={})) is True
    assert ag.audio_guide_enabled(SimpleNamespace(data={"audioGuide": {}})) is True


def test_audio_guide_enabled_false_only_when_explicit():
    assert ag.audio_guide_enabled(SimpleNamespace(data={"audioGuide": {"enabled": False}})) is False
    assert ag.audio_guide_enabled(SimpleNamespace(data={"audioGuide": {"enabled": True}})) is True


# ── 与 build_manifest 集成 ───────────────────────────────────────────────
def _scene(data=None):
    return SimpleNamespace(
        id="s1", name="测试场景", data=data,
        room={"model": {}, "transform": {}, "defaultCamera": None, "description": "空间介绍"},
        cruise={"enabled": False, "intervalMs": 4000},
        panels=None,
    )


_INST = {
    "instanceId": "i1",
    "alias": "商品A",
    "model": {},
    "transform": {},
    "info": {"summary": "商品介绍"},
    "notes": [{"id": "n1", "title": "标注", "description": "标注正文"}],
}


def test_build_manifest_no_audio_key_when_not_warmed(tmp_audio):
    """首次发布（未预热）⇒ 不出 audioUrl，且**不下发 audioGuide 键**（零破坏）。"""
    m = build_manifest(_scene(), [_INST])
    assert "audioUrl" not in m["room"]
    assert "audioUrl" not in m["products"][0]
    assert "audioGuide" not in m  # 缺省开 ⇒ 不下发


def test_build_manifest_emits_audio_url_when_cached(tmp_audio):
    directory, _ = tmp_audio
    for t in ["空间介绍", "商品A。商品介绍", "标注。标注正文"]:
        (directory / f"{ag.tts_hash(t)}.mp3").write_bytes(b"ID3-fake")
    m = build_manifest(_scene(), [_INST])
    assert "audioUrl" in m["room"]
    assert "audioUrl" in m["products"][0]
    assert "audioUrl" in m["products"][0]["notes"][0]


def test_build_manifest_emits_disabled_flag_and_skips_audio(tmp_audio):
    """作者显式关闭 ⇒ 下发 audioGuide.enabled=false，且**不装配任何 audioUrl**。"""
    directory, _ = tmp_audio
    for t in ["空间介绍", "商品A。商品介绍", "标注。标注正文"]:
        (directory / f"{ag.tts_hash(t)}.mp3").write_bytes(b"ID3-fake")
    m = build_manifest(_scene(data={"audioGuide": {"enabled": False}}), [_INST])
    assert m["audioGuide"] == {"enabled": False}
    assert "audioUrl" not in m["room"]
    assert "audioUrl" not in m["products"][0]


def test_build_manifest_survives_audio_module_failure(tmp_audio, monkeypatch):
    """★ 语音导览整体异常 ⇒ 发布照常产出清单（降级，不中断）。"""

    def boom(_manifest):
        raise RuntimeError("磁盘不可写")

    monkeypatch.setattr("app.services.scene_manifest.attach_audio", boom)
    m = build_manifest(_scene(), [_INST])
    assert m["products"][0]["alias"] == "商品A"
    assert "audioUrl" not in m["products"][0]


# ── P2：可换合成后端（接口不变，CPU/GPU 可选 + 自动切换） ─────────────────
def _ensure_default_backend(monkeypatch):
    """测试间隔离：清掉可能污染的 env 与后端缓存，回到默认 edge-tts。"""
    monkeypatch.delenv("AUDIO_GUIDE_BACKEND", raising=False)
    monkeypatch.delenv("AUDIO_GUIDE_DEVICE", raising=False)
    tts_backends.reset_backend_cache()


def test_p2_backend_selection_default_edge_tts(monkeypatch):
    _ensure_default_backend(monkeypatch)
    assert tts_backends.get_active_backend().name == "edge-tts"


def test_p2_backend_selection_from_env(monkeypatch):
    _ensure_default_backend(monkeypatch)
    monkeypatch.setenv("AUDIO_GUIDE_BACKEND", "cosyvoice")
    tts_backends.reset_backend_cache()
    assert tts_backends.get_active_backend().name == "cosyvoice"
    monkeypatch.setenv("AUDIO_GUIDE_BACKEND", "edge-tts")
    tts_backends.reset_backend_cache()
    assert tts_backends.get_active_backend().name == "edge-tts"


def test_p2_unknown_backend_falls_back_to_edge_tts(monkeypatch):
    _ensure_default_backend(monkeypatch)
    monkeypatch.setenv("AUDIO_GUIDE_BACKEND", "not-a-real-backend")
    tts_backends.reset_backend_cache()
    assert tts_backends.get_active_backend().name == "edge-tts"


def test_p2_resolve_device_auto_picks_cuda_when_available(monkeypatch):
    """★ `device=auto` 在有 CUDA 时自动选 cuda，无则 cpu。"""
    fake_cuda = types.ModuleType("torch.cuda")
    fake_cuda.is_available = lambda: True
    fake_torch = types.ModuleType("torch")
    fake_torch.cuda = fake_cuda
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    assert CosyVoiceBackend.resolve_device("auto") == "cuda"


def test_p2_resolve_device_auto_falls_back_to_cpu(monkeypatch):
    fake_cuda = types.ModuleType("torch.cuda")
    fake_cuda.is_available = lambda: False
    fake_torch = types.ModuleType("torch")
    fake_torch.cuda = fake_cuda
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    assert CosyVoiceBackend.resolve_device("auto") == "cpu"


def test_p2_resolve_device_explicit_cpu_cuda(monkeypatch):
    assert CosyVoiceBackend.resolve_device("cpu") == "cpu"
    assert CosyVoiceBackend.resolve_device("cuda") == "cuda"


def test_p2_tts_hash_includes_backend_so_switching_re_synthesizes(monkeypatch):
    """★ hash 必含后端名：换后端（edge-tts ⇄ cosyvoice）必须触发重合成，否则新后端误用旧缓存。"""
    _ensure_default_backend(monkeypatch)
    h_edge = ag.tts_hash("同一段文本", backend="edge-tts")
    h_cosy = ag.tts_hash("同一段文本", backend="cosyvoice")
    assert h_edge != h_cosy
    # 默认走当前激活后端（edge-tts），口径一致
    assert ag.tts_hash("同一段文本") == h_edge


def test_p2_cosyvoice_backend_uses_wav_suffix(monkeypatch):
    _ensure_default_backend(monkeypatch)
    be = CosyVoiceBackend()
    assert be.name == "cosyvoice"
    assert be.suffix == "wav"  # 本地模型原生 wav，零转码依赖


@pytest.mark.asyncio
async def test_p2_cosyvoice_unavailable_degrades_to_none(monkeypatch):
    """★ CosyVoice 依赖（torch/cosyvoice/模型）缺失 ⇒ synth 返回 None，绝不抛出。"""
    _ensure_default_backend(monkeypatch)
    be = CosyVoiceBackend(device="auto")  # 未设模型路径 + 本机多半无 torch/cosyvoice
    result = await be.synth("一段文本", ag.DEFAULT_VOICE, ag.DEFAULT_RATE, "k")
    assert result is None  # 静默降级（具体原因见日志）


@pytest.mark.asyncio
async def test_p2_negative_control_no_gpu_service_degrades_publish(monkeypatch, tmp_path):
    """★ P2 阴性对照（设计 §260）：拔掉 GPU 服务 ⇒ 发布静默降级为无 audioUrl，非 500。

    模拟：当前激活后端是 cosyvoice，但其 synth 一律返回 None（GPU/模型不可用）。
    预期：预热返回 None、发布清单不出 audioUrl、且全程不抛异常（发布绝不 500）。

    ★ 注意：本用例**不**用 `tmp_audio` 夹具——它会把 `ag._synth` 替成写 .mp3 的假合成器，
      与「cosyvoice 静默降级」的意图冲突；这里自行把 `audio_dir` 指向临时目录即可。
    """
    _ensure_default_backend(monkeypatch)
    directory = tmp_path / "audio-guide"
    directory.mkdir()
    monkeypatch.setattr(ag, "audio_dir", lambda: directory)

    class FakeCosyBackend:
        name = "cosyvoice"
        suffix = "wav"

        async def synth(self, *args, **kwargs):
            return None  # GPU 服务不在

    monkeypatch.setattr(ag, "get_active_backend", lambda: FakeCosyBackend())

    # 预热路径：无合成 ⇒ None（不会写任何音频文件）
    assert await ag.ensure_audio_async("空间介绍文字") is None
    assert list(directory.glob("*.wav")) == []

    # 发布清单装配：文本可朗读但因无音频 ⇒ 不出 audioUrl，且绝不抛
    manifest = {"room": {"description": "空间介绍文字"}, "products": []}
    ag.attach_audio(manifest)
    assert "audioUrl" not in manifest["room"]


# ── P2：真实推理数据流转（只替 cosyvoice/torch 外部依赖，自己的转换逻辑真跑） ──
def _install_fake_cosyvoice(monkeypatch, fake_model_class):
    """在 sys.modules 挂一个最小 cosyvoice 包，使 `from cosyvoice.cli.cosyvoice import CosyVoice` 可用。"""
    cosy = types.ModuleType("cosyvoice")
    cli = types.ModuleType("cosyvoice.cli")
    cc = types.ModuleType("cosyvoice.cli.cosyvoice")
    cc.CosyVoice = fake_model_class
    cosy.cli = cli
    cli.cosyvoice = cc
    monkeypatch.setitem(sys.modules, "cosyvoice", cosy)
    monkeypatch.setitem(sys.modules, "cosyvoice.cli", cli)
    monkeypatch.setitem(sys.modules, "cosyvoice.cli.cosyvoice", cc)


def _install_fake_torch(monkeypatch):
    monkeypatch.setitem(sys.modules, "torch", types.ModuleType("torch"))


class _FakeTensor:
    """模拟 cosyvoice 返回的 torch.Tensor：squeeze/cpu/numpy/tolist 链最终给出一维浮点列表。"""

    def __init__(self, samples):
        self._samples = samples

    def squeeze(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self

    def tolist(self):
        return list(self._samples)


class _FakeCosyModel:
    def __init__(self, model_dir):
        self.model_dir = model_dir
        self.calls = []

    def inference_instruct2(self, text, instruct, speaker, stream=False, speed=1.0):
        self.calls.append({
            "text": text, "instruct": instruct, "speaker": speaker,
            "stream": stream, "speed": speed,
        })
        return [{"tts_speech": _FakeTensor([0.1, -0.2, 0.3, 0.4])}]


def test_p2_cosyvoice_rate_to_speed_mapping():
    """edge-tts 的 rate 字符串必须正确映射为 cosyvoice 倍速（限幅 0.5~2.0）。"""
    assert CosyVoiceBackend._rate_to_speed("+0%") == 1.0
    assert CosyVoiceBackend._rate_to_speed("+10%") == 1.1
    assert CosyVoiceBackend._rate_to_speed("-20%") == 0.8
    assert CosyVoiceBackend._rate_to_speed("garbage") == 1.0


@pytest.mark.asyncio
async def test_p2_cosyvoice_real_dataflow_produces_wav(monkeypatch):
    """★ 真实数据流转（只 stub 外部 cosyvoice/torch）：模型产出 → 张量 → 16bit PCM wav。"""
    _ensure_default_backend(monkeypatch)
    fake_model = _FakeCosyModel("dummy-dir")
    _install_fake_cosyvoice(monkeypatch, lambda d: fake_model)
    _install_fake_torch(monkeypatch)

    be = CosyVoiceBackend(device="cpu", model_dir="dummy-dir")
    data = await be.synth("一段讲解文本", "zh-CN-XiaoxiaoNeural", "+10%", "k")
    assert data is not None
    assert data[:4] == b"RIFF"  # 自己的转换逻辑真跑 ⇒ 出真 wav 头
    assert len(data) > 44  # wav 头(44B) + 至少 4 个 16bit 采样
    # 调用契约：speed 映射 + 默认中文女 speaker + 非流式
    assert fake_model.calls[0]["speed"] == 1.1
    assert fake_model.calls[0]["speaker"] == "中文女"
    assert fake_model.calls[0]["stream"] is False


@pytest.mark.asyncio
async def test_p2_cosyvoice_inference_failure_degrades(monkeypatch):
    """★ 推理异常（如 CUDA OOM）⇒ synth 返回 None（降级，不抛）。"""

    class _BoomModel:
        def __init__(self, d):
            pass

        def inference_instruct2(self, *args, **kwargs):
            raise RuntimeError("CUDA OOM")

    _ensure_default_backend(monkeypatch)
    _install_fake_cosyvoice(monkeypatch, _BoomModel)
    _install_fake_torch(monkeypatch)
    be = CosyVoiceBackend(device="auto", model_dir="dummy-dir")
    assert await be.synth("文本", "v", "+0%", "k") is None


@pytest.mark.asyncio
async def test_p2_cosyvoice_missing_dependency_degrades(monkeypatch):
    """★ 真实环境缺 torch/cosyvoice ⇒ import 失败 ⇒ 降级 None（对应默认测试环境）。"""
    _ensure_default_backend(monkeypatch)
    be = CosyVoiceBackend(device="auto")  # 本机未装 torch/cosyvoice，也未设模型路径
    assert await be.synth("文本", "v", "+0%", "k") is None
