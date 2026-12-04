"""
入库自动压缩转换 + SOG 解包（2026-09-24，渐进加载 P0-A/P0-C）

核心诉求：传输体积是公网加载的最大瓶颈——435MB 原始 PLY @10Mbps ≈ 6 分钟，
而 SPZ/SOG 压缩格式体积只有 1/5~1/10。本服务在模型入库后**后台**自动处理：

① .ply/.splat ≥20MB → 转 .sog（splat-convert-service :3001）并切 model_url
② .sog ≥10MB → **解包成 meta.json+webp 流式目录**（纯 zipfile 成本极低）→
   Spark 对该目录原生流式渐进（按视点分页拉取 webp，GPU 着色器反解）——
   这补全了格式矩阵最后一块（SOG ZIP 解码在 GPU 内，CPU 无解包逻辑可复用，
   入库解包是零自研成本的渐进正解）

通用铁律：
- 原始文件**保留在磁盘**（可随时手工回滚，model_url_fallback 记录原 URL）
- 失败/超时**静默降级**：保持原 URL——渐进骨架管线已兜底加载体验，不阻塞入库
- 绝不阻塞上传/导入响应；失败不影响入库成功状态
"""
import asyncio
import logging
import os
import time
import urllib.parse
import zipfile
from datetime import datetime
from typing import Optional

from app.services import splat_client

logger = logging.getLogger(__name__)

# 骨架管线已兜底加载体验 → 只对「下载体积真疼」的大文件做转换
MIN_CONVERT_BYTES = 20 * 1024 * 1024
CONVERT_EXTS = {'.ply', '.splat'}
MIN_UNPACK_BYTES = 10 * 1024 * 1024          # .sog 解包阈值（解包成本极低，阈值放宽）
MIN_LOD_BYTES = 30 * 1024 * 1024             # ★ LOD 阈值（2026-10-10 设 50MB；2026-10-17 下调 30MB）：
                                             #   ≥30MB 即自动建分级 LOD，避免落单级 meta.json（首帧需整包解码）。
                                             #   小模型(<30MB) LOD 层数少收益低、转换分钟级不划算，仍走单级流式。


def should_auto_convert(abs_path: str) -> bool:
    """入库判定：是否值得后台转 SOG"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext not in CONVERT_EXTS:
            return False
        return os.path.getsize(abs_path) >= MIN_CONVERT_BYTES
    except OSError:
        return False


def should_unpack_sog(abs_path: str) -> bool:
    """入库判定：SOG ZIP 是否值得解包成流式目录"""
    try:
        return os.path.splitext(abs_path)[1].lower() == '.sog' and os.path.getsize(abs_path) >= MIN_UNPACK_BYTES
    except OSError:
        return False


# ★ LOD 自动闭环（2026-10-10，2026-10-11 扩展，2026-10-17 阈值 50→30MB）：≥30MB 的高斯源后台直出官方分级 LOD。
#   2026-10-11：纳入 .sog/.ksplat/.lcc —— 实测 splat-transform 3.10.0 源码(sog 归类为 'sog')
#   不支持 sog 直转 lod-meta，但两步归一化(sog→临时PLY→tag-lod)已验证可行且不额外叠损
#   (SOG→PLY 是 webp 逆量化无损)，故 SOG 存量也走 LOD 闭环。
LOD_EXTS = {'.ply', '.splat', '.spz', '.sog', '.ksplat', '.lcc'}


def should_build_lod(abs_path: str) -> bool:
    """入库判定：是否值得后台直出官方分级 LOD（lod-meta.json）"""
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        if ext not in LOD_EXTS:
            return False
        return os.path.getsize(abs_path) >= MIN_LOD_BYTES
    except OSError:
        return False


# ★★ 2026-11-23（用户诉求：「避免每个模型提交后都去自动转换——电脑扛不住动不动几小时的 LOD 建造」）：
#   入库自动/手动 LOD 总开关。开关值来自后台「LOD 转换参数」（settings.BUILTIN_LOD_CONVERT_DEFAULTS
#   .auto_lod_on_upload，**新默认 = False 手动**），面板与上传向导第 3/4 步同源可改。
#     · True  自动：≥30MB 源入库即排分级 LOD 建造（历史行为）。
#     · False 手动：入库只做廉价单级流式（SOG 转换/解包），LOD 等人工点「建造 LOD」。
#   客户端上传时传的 auto_lod 只表达「这一次要不要 LOD」，与本开关**同为真**才派发重通道；
#   开关读不到（DB 异常）按手动处理——宁可少转一次（随时可手动补），绝不多烧几小时 GPU。
_POLICY_TTL_SEC = 30.0
_policy_cache: dict = {"value": None, "ts": 0.0}


async def auto_lod_on_upload() -> bool:
    """读「入库自动建造 LOD」开关（30s TTL 缓存；异常/未初始化 → 手动 False）"""
    now = time.monotonic()
    cached = _policy_cache.get("value")
    if cached is not None and (now - float(_policy_cache.get("ts") or 0.0)) < _POLICY_TTL_SEC:
        return bool(cached)
    value = False
    try:
        from app.database import async_session_maker
        # 延迟 import：models.py → 本模块，顶层 import settings 会形成循环依赖
        from app.api.v1.settings import _load_lod_convert_defaults

        async with async_session_maker() as db:
            cfg = await _load_lod_convert_defaults(db)
        value = bool(cfg.get("auto_lod_on_upload", False))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[auto-convert] 读取 LOD 自动/手动开关失败，本次按手动模式（不自动建 LOD）: {e}")
        if cached is not None:
            value = bool(cached)
    _policy_cache["value"] = value
    _policy_cache["ts"] = now
    return value


def invalidate_auto_lod_policy() -> None:
    """配置保存后立即失效缓存，下一次入库就用新开关（不必等 TTL）。"""
    _policy_cache["value"] = None
    _policy_cache["ts"] = 0.0


async def schedule_auto_convert(
    model_id: str, abs_path: str, auto_lod: bool = True, expect_url: Optional[str] = None
) -> None:
    """入库后调度后台处理（fire-and-forget；绝不抛出、绝不阻塞响应）

    ★ 2026-11-23：因需读后台「自动/手动 LOD」开关，本函数改为 **async**，调用点必须 await。
      开关=手动（新默认）时，即便 auto_lod=True 也只走下面 auto_lod=False 的廉价路径 ⇒
      上传/替换/导入不再每个模型都自动排队几小时的 LOD 建造；随时手动「建造 LOD」即可。

    auto_lod=True（单传）：≥30MB 的 SOG/PLY/SPZ 等直接建造分级 LOD（两步归一化）；
    <30MB 则维持单级流式（SOG 廉价解包 / PLY·SPLAT 转 SOG）。
    auto_lod=False（批量上传，前端 ModelList.handleUploadSubmit 多文件时传 false）：
    ★★ 2026-10-18 修复回归——本参数曾被整个函数体忽略（下方旧注释误写「已不再使用」，
      恰好掩盖了回归），导致批量上传每个 ≥30MB 模型仍各自触发 LOD 建造、每个 ≥20MB
      仍各自并发 SOG 转换 ⇒ 内存被打满 ⇒ admin/models 列表接口 500/页面加载失败
      （用户实锤「提交的模型都进行了转换导致失败」）。现恢复前端契约：
      批量不做分钟级 LOD 重通道，仅走廉价单级流式（SOG 解包 / SOG 转换——后者经
      _CONVERT_GATE 串行）；LOD 由「批量转 LOD」按钮统一触发
      （batch_build_lod → _batch_lod_runner for 循环天然一个一个来）。

    expect_url：调度时该行 model_url 快照。任务落库前校验行上 model_url 仍是它——
    不等说明期间发生了再次替换/回滚，本次结果作废（★ 防并发替换竞态：连续替换
    A→B 时，A 的慢任务若不校验，完成后会把 DB 写回 A 的产物 URL，覆盖 B）。
    """
    try:
        ext = os.path.splitext(abs_path)[1].lower()
        # ★ 2026-11-23：分钟~小时级 LOD 重通道要「客户端要 + 后台开关=自动」两者都为真才派发；
        #   手动模式下退化成与 auto_lod=False 完全相同的廉价路径（SOG 转换/解包，单级流式）。
        want_lod = bool(auto_lod) and await auto_lod_on_upload()
        if want_lod:
            # ★ 2026-11-23：清掉上一次「暂不转换/停止」留下的取消标记。task_id 由 model_id 前 8 位
            #   生成，同一模型重新上传/替换后仍是同一个 id，旧标记会让新任务在拿锁第一行就判
            #   "任务已取消"而秒退（静默失败，列表里只看到一条莫名其妙的失败记录）。
            try:
                from app.api.v1.model_convert import _CANCELLED_TASKS as _CAN
                _CAN.discard(f"auto-lod-{model_id[:8]}")
            except Exception:  # noqa: BLE001
                pass
        if bool(auto_lod) and not want_lod and should_build_lod(abs_path):
            logger.info(
                f"[auto-lod] 入库自动转换=手动模式，跳过 LOD 建造: {os.path.basename(abs_path)}"
                f"（随时可在模型列表/上传向导点「建造 LOD」）"
            )
        if ext == '.sog' and should_unpack_sog(abs_path):
            # SOG：单传 ≥30MB 建造分级 LOD；批量/手动模式 降级廉价解包（单级流式，不占重通道）
            if should_build_lod(abs_path) and want_lod:
                _spawn(_lod_task(model_id, abs_path, expect_url))
            else:
                _spawn(_unpack_task(model_id, abs_path, expect_url))
        elif should_build_lod(abs_path):  # ≥30MB 高斯源
            if want_lod:
                # ★ 单传自动闭环：≥30MB 高斯源直出官方分级 LOD
                _spawn(_lod_task(model_id, abs_path, expect_url))
            elif should_auto_convert(abs_path):
                # ★ 批量/手动：跳过分钟级 LOD 重通道，仍走 SOG 廉价转换（经 _CONVERT_GATE 串行）
                _spawn(_convert_task(model_id, abs_path, expect_url))
            # else（如 .spz 无廉价转换通道）：不自动处理，等「批量转 LOD」按钮统一触发
        elif should_auto_convert(abs_path):
            _spawn(_convert_task(model_id, abs_path, expect_url))
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[auto-convert] 调度失败（忽略）: {e}")


# ★ 持有后台任务强引用：asyncio.create_task 的结果若无人引用，任务可能在执行中途
#   被 GC 消失（官方文档明确警告；LOD 建造分钟级，风险真实）。
_BG_TASKS: set = set()

# ★★ 2026-10-18 批量串行闸门（#198，用户实锤「批量上传满足 LOD 转换应该一个个串联转换，
#   避免同时转换占用内存影响转换资源速度」）：_convert_task 走 splat-convert-service
#   子进程做 PLY/SPLAT→SOG，内存/带宽双重；批量上传 N 个 ≥20MB 文件会在调度层同时
#   派发 N 个转换协程 ⇒ 内存陡增、互相拖慢。本进程内互斥闸门让它们一个一个来，
#   锁内双检 dst 是否已存在（排队等待期间前一个任务可能已把同一产物转换完成）。
#   注：LOD 建造已有机器级文件锁（model_convert._global_build_lock，跨 worker 有效），
#   不复用它的原因：该锁会写任务状态（status.json + ConvertTask DB 行），而自动转换
#   没有对应任务目录/记录，复用会向任务列表注入假记录；单 uvicorn 部署下进程锁等价串行。
_CONVERT_GATE = asyncio.Lock()


def _spawn(coro) -> None:
    """create_task + 模块级强引用 + 完成后自动移除"""
    t = asyncio.create_task(coro)
    _BG_TASKS.add(t)
    t.add_done_callback(_BG_TASKS.discard)


def model_url_to_abs(model_url: str) -> Optional[str]:
    """/static-models/xxx → models/xxx 绝对路径（供调度方换算磁盘路径）"""
    if not model_url or '/static-models/' not in model_url:
        return None
    rel = urllib.parse.unquote(model_url.split('/static-models/', 1)[1].split('?')[0])
    here = os.path.dirname(os.path.abspath(__file__))          # backend/app/services
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(here)))
    return os.path.join(project_root, 'models', rel)


def _project_models_dir() -> str:
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(here))), 'models')


async def _update_model_row(model_id: str, apply) -> bool:
    """独立会话更新模型行（apply(row) 内修改字段；返回行是否存在）"""
    from app.database import async_session_maker
    from app.models.model import Model3D
    from sqlalchemy import select

    async with async_session_maker() as db:
        row = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalars().first()
        if not row:
            logger.warning(f"[auto-convert] 模型记录不存在: {model_id}")
            return False
        apply(row)
        await db.commit()
        return True


async def _convert_task(model_id: str, abs_path: str, expect_url: Optional[str] = None) -> None:
    """后台任务：健康检查 → PLY 转 SOG → 更新 model_url/format/metadata"""
    src_name = os.path.basename(abs_path)
    try:
        if not await splat_client.check_health():
            logger.warning(f"[auto-convert] 转换服务不可用，保持原始格式: {src_name}")
            return

        dst = os.path.splitext(abs_path)[0] + '.sog'
        if os.path.exists(dst):
            logger.info(f"[auto-convert] SOG 已存在，跳过转换: {dst}")
        else:
            # ★ #198 串行闸门：批量上传的多个转换一个一个来（见 _CONVERT_GATE 注释）
            async with _CONVERT_GATE:
                # 双检：排队等待期间同一产物可能已被前一个任务转换完成
                if not os.path.exists(dst):
                    logger.info(f"[auto-convert] 开始 PLY→SOG: {src_name} ({os.path.getsize(abs_path)} bytes)")
                    result = await splat_client.convert_ply_to_sog(abs_path, dst)
                    logger.info(f"[auto-convert] 转换完成: {result}")

        if not os.path.exists(dst):
            logger.warning(f"[auto-convert] 转换产物缺失: {dst}")
            return
        sog_size = os.path.getsize(dst)
        if sog_size <= 0 or sog_size >= os.path.getsize(abs_path):
            logger.warning(f"[auto-convert] SOG 未变小（{sog_size}B），保持原始格式: {src_name}")
            return

        def apply(row):
            if expect_url and row.model_url != expect_url:
                logger.info(f"[auto-convert] 行已被后续替换改写（model_url 不匹配），放弃本次写入: {row.name}")
                return
            if row.format == 'sog':
                logger.info(f"[auto-convert] 已是 sog，跳过: {row.name}")
                return
            old_url = row.model_url
            filename = os.path.basename(dst)
            new_url = f"/static-models/{urllib.parse.quote(filename)}"

            row.model_url_fallback = old_url
            row.model_url = new_url
            row.format = 'sog'
            row.file_size = sog_size
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_converted': True,
                'converted_at': datetime.utcnow().isoformat(),
                'original_url': old_url,
                'original_format': os.path.splitext(abs_path)[1].lstrip('.'),
                'original_size': os.path.getsize(abs_path),
            })
            row.metadata_json = meta
            logger.info(
                f"[auto-convert] ✅ {row.name}: {src_name}({os.path.getsize(abs_path)//1048576}MB) "
                f"→ {filename}({sog_size//1048576}MB)，原始文件保留，model_url 已切换"
            )

        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001 —— 静默降级：转换失败绝不影响入库
        logger.warning(f"[auto-convert] 转换失败（保持原始格式，渐进骨架已兜底体验）: {src_name} — {e}")


async def _unpack_task(model_id: str, abs_path: str, expect_url: Optional[str] = None) -> None:
    """后台任务：SOG ZIP → 解包成 meta.json+webp 流式目录 → format=streaming（Spark 原生渐进）"""
    src_name = os.path.basename(abs_path)
    try:
        stem = os.path.splitext(src_name)[0]
        out_dir = os.path.join(_project_models_dir(), 'converted', stem)
        meta_path = os.path.join(out_dir, 'meta.json')

        if not os.path.exists(meta_path):
            os.makedirs(out_dir, exist_ok=True)
            with zipfile.ZipFile(abs_path) as zf:
                zf.extractall(out_dir)
            logger.info(f"[auto-unpack] SOG 解包完成: {src_name} → {out_dir}")

        if not os.path.exists(meta_path):
            logger.warning(f"[auto-unpack] 解包后无 meta.json（非标准 SOG 包）: {src_name}")
            return

        meta_rel = f"converted/{stem}/meta.json"
        stream_url = f"/static-models/{urllib.parse.quote(meta_rel)}"
        new_model_url = f"/static-models/{urllib.parse.quote('converted/' + stem + '/meta.json')}"

        def apply(row):
            if expect_url and row.model_url != expect_url:
                logger.info(f"[auto-unpack] 行已被后续替换改写（model_url 不匹配），放弃本次写入: {row.name}")
                return
            if row.format == 'streaming' and row.stream_url == stream_url:
                logger.info(f"[auto-unpack] 已是流式，跳过: {row.name}")
                return
            row.model_url_fallback = row.model_url
            row.model_url = new_model_url
            row.stream_url = stream_url
            row.format = 'streaming'
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_unpacked': True,
                'unpacked_at': datetime.utcnow().isoformat(),
                'original_sog_url': f"/static-models/{urllib.parse.quote(src_name)}",
            })
            row.metadata_json = meta
            logger.info(f"[auto-unpack] ✅ {row.name}: SOG → 流式目录（Spark 原生渐进），stream_url 已切换")

        await _update_model_row(model_id, apply)
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[auto-unpack] 解包失败（保持原始 SOG 直连）: {src_name} — {e}")


def _dir_size(path: str) -> int:
    """目录总大小（lod-meta.json + 全部分块 webp/json，与 import 端点同口径）"""
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            if name.lower().endswith(('.json', '.webp')):
                try:
                    total += os.path.getsize(os.path.join(root, name))
                except OSError:
                    pass
    return total


async def _lod_task(model_id: str, abs_path: str, expect_url: Optional[str] = None) -> None:
    """后台任务：官方分级 LOD（lod-meta.json + 分块）→ 原地升级记录为 lod-sog 流式

    ★ 2026-10-10 新增（上传自动 LOD 闭环）：
    - 只对 ≥30MB 的 .ply/.splat/.spz/.sog/.ksplat/.lcc 触发（should_build_lod，MIN_LOD_BYTES=30MB）；
    - 复用 model_convert._build_lod_official（100% 官方 splat-transform，国庆xxx 实证跑通）；
    - 成功后原地升级本记录（不新建条目）：stream_url→lod-meta.json、format=streaming、
      metadata_json.stream_format='lod-sog'；fallback 仅在 URL 变化时记录（幂等防污染）；
    - 失败静默降级：保持原 URL/原格式，绝不影响入库状态。
    """
    src_name = os.path.basename(abs_path)
    task_id = f"auto-lod-{model_id[:8]}"
    # ★ 2026-10-18：提到 try 外——延迟 import 若失败，except 分支引用 _src_ext 会抛
    #   NameError 被内层吞掉，连失败记录都写不进去（审查 P2-5）
    _src_ext = os.path.splitext(src_name)[1].lstrip('.') or 'unknown'
    try:
        # ★ 延迟 import：models.py → 本模块，顶层 import model_convert 会形成循环依赖
        from app.api.v1.model_convert import (
            _build_lod_official,
            _fmt_bytes,
            _load_lod_convert_config,
            _upsert_db_record,
            _write_status,
        )
        # ★ 2026-10-18：auto-lod 全流程落 ConvertTask（带 model_id）——此前只写 status.json
        #   磁盘文件，模型列表/转换记录/批次状态三处 UI 均不可见（用户看不到上传后 LOD 进度）。
        # ★ 2026-10-18 P0 串行化：初始落「queued 排队」语义——全机同一时间只执行一个 LOD
        #   建造（_build_lod_official 内 _global_build_lock 机器级锁排队），获锁后才翻转
        #   running。此前写 running 5 ⇒ 排队中的任务在模型列表也显示「转换中」，
        #   用户误以为多模型同时转换（2026-10-18 截图实证）。
        await _upsert_db_record(
            task_id, "queued", 0,
            "分级 LOD 已提交（全机同一时间只执行一个建造，前一个完成后自动开始）...",
            file_name=src_name, source_format=_src_ext,
            target_format="lod-sog", model_id=model_id,
            # ★ 2026-11-03（#62 展示准确性）：创建时就写源文件大小，避免列表显示空/0.0MB
            file_size=_fmt_bytes(os.path.getsize(abs_path)),
        )

        cfg = await _load_lod_convert_config()
        stem = os.path.splitext(src_name)[0]
        out_dir = os.path.join(_project_models_dir(), 'converted', stem)
        meta_path = os.path.join(out_dir, 'lod-meta.json')

        if not os.path.exists(meta_path):
            logger.info(f"[auto-lod] 开始官方分级 LOD 建造: {src_name} ({os.path.getsize(abs_path)} bytes)")
            # ★ 2026-11-03（#65 现场）：入队前的 exists 判定**不等于**开工时的判定——本协程会在
            #   机器级锁/进程内建造槽位上排队数小时，期间同一模型可能被批量任务建完并发布。
            #   不传 skip_if_exists 就会在拿到锁后从头重跑（实测会白烧 5 小时并覆盖刚发布的产物）。
            await _build_lod_official(task_id, abs_path, out_dir, cfg, skip_if_exists=True)

        if not os.path.exists(meta_path):
            logger.warning(f"[auto-lod] 产物缺失（lod-meta.json 未生成）: {out_dir}")
            await _upsert_db_record(
                task_id, "failed", 0,
                "LOD 建造产物缺失（lod-meta.json 未生成）",
                file_name=src_name, source_format=_src_ext,
                target_format="lod-sog", model_id=model_id,
            )
            return

        lod_meta_url = f"/static-models/{urllib.parse.quote('converted/' + stem + '/lod-meta.json')}"
        lod_size = _dir_size(out_dir)

        def apply(row):
            if expect_url and row.model_url != expect_url:
                logger.info(f"[auto-lod] 行已被后续替换改写（model_url 不匹配），放弃本次写入: {row.name}")
                return
            if row.format == 'streaming' and row.stream_url == lod_meta_url:
                logger.info(f"[auto-lod] 已是 lod 流式，跳过: {row.name}")
                return
            old_url = row.model_url
            # ★ 幂等防污染：仅在 URL 实际变化时记录 fallback（对齐 models.py 修复）
            if old_url != lod_meta_url:
                row.model_url_fallback = old_url
            row.model_url = lod_meta_url
            row.stream_url = lod_meta_url
            row.format = 'streaming'
            # ★ 同步写 stream_format 列（不只是 metadata_json）：前端 getModelBadge 按列显示
            #   LOD/SOG 青紫标签，且 frontend-route 按列路由 octree 渲染器（与建造过程路径
            #   _run_background_lod_build:2185 保持一致，避免三条 LOD 路径行为漂移）。
            row.stream_format = 'lod-sog'
            row.file_size = lod_size
            meta = row.metadata_json if isinstance(row.metadata_json, dict) else {}
            meta.update({
                'auto_lod': True,
                'lod_at': datetime.utcnow().isoformat(),
                'original_url': old_url,
                'original_format': os.path.splitext(abs_path)[1].lstrip('.'),
                'original_size': os.path.getsize(abs_path),
                'stream_format': 'lod-sog',
            })
            row.metadata_json = meta
            # ★ 2026-10-29 闭环修复：model_url 从上传目录改写到 converted/<stem>/ 时，
            #   把已生成的碰撞体（scene.voxel.json/.bin）一起搬过去——否则前端 ?collision=
            #   仍指向旧目录、列表探测也找不到 ⇒ 已能行走的模型升级 LOD 后行走按钮凭空消失。
            #   同卷 rename（O(1)），失败仅告警，绝不影响 LOD 主流程。
            try:
                from app.services.collision_convert import migrate_collision
                if migrate_collision(old_url, lod_meta_url, row.id):
                    # ★ 2026-11-23（用户实锤「标记有碰撞体但产物缺失」的根因复盘）：
                    #   搬家只挪了 scene.voxel.* 文件、**没改 metadata.collision.url**
                    #   ⇒ 巡检按旧地址判「产物缺失(高)」，前端 ?collision 也可能 404。
                    #   文件搬到哪，地址就指到哪：这里同步回填并重记 probed_at。
                    _col = meta.get('collision')
                    if isinstance(_col, dict) and _col.get('has_collision'):
                        _col = dict(_col)
                        _col['url'] = ("/static-models/"
                                       + urllib.parse.quote('converted/' + stem + '/scene.voxel.json'))
                        _col['probed_at'] = datetime.utcnow().isoformat()
                        meta['collision'] = _col
                        # ★ JSON 列没有变更跟踪：原地改完后必须重新赋值才会发 UPDATE
                        row.metadata_json = meta
                        logger.info(f"[auto-lod] 碰撞体地址已随迁移回填: {_col['url']}")
            except Exception as _ce:  # noqa: BLE001
                logger.warning(f"[auto-lod] 碰撞体迁移跳过（忽略）: {_ce}")
            logger.info(
                f"[auto-lod] ✅ {row.name}: {src_name}({os.path.getsize(abs_path)//1048576}MB) "
                f"→ 官方分级 LOD（{lod_size//1048576}MB），原地升级完成，原始文件保留"
            )

        await _update_model_row(model_id, apply)
        # ★★ 2026-11-04（用户诉求「上传时就该做好判定，没必要手动点分析」）：
        #   LOD 一发布，模型目录就从「共用目录/上传目录」变成 converted/<name>/ 独立目录，
        #   上传时的碰撞探针**必然过期**（冰河期实测：上传时 shared_dir，LOD 完成后实际
        #   ready_to_generate 43.7×43.9m，但列表标签一直显示不可生成、一键生成还会被旧缓存跳过）。
        #   这里自动重探一次并落库，列表/编辑弹窗的「可生成」判定即刻正确，用户无需点「仅分析」。
        #   auto_build=False：只分析不生成 —— 碰撞仍按用户口径「LOD 后再手动触发」。
        try:
            from app.services.collision_convert import probe_and_store
            _p = await probe_and_store(model_id, lod_meta_url, auto_build=False)
            logger.info(f"[auto-lod] 碰撞体判定已刷新: {model_id} → {_p.get('reason')} "
                        f"eligible={_p.get('eligible')}")
        except Exception as _pe:  # noqa: BLE001 —— 只刷新判定，绝不影响 LOD 主流程
            logger.warning(f"[auto-lod] 碰撞体判定刷新跳过（忽略）: {_pe}")
        # ★ 2026-10-30 接力：共用目录的模型先前被判"无法写碰撞体" ⇒ 已排队转流式（metadata.collision.pending）。
        #   现在有独立目录了，自动接着生成碰撞体，用户只点过一次「生成碰撞体」。
        try:
            _st = {"pending": False}

            def _take_pending(row) -> None:
                # ★ 与 _mark_collision_pending 同一口径：**深拷贝**后再改。
                #   顶层浅拷贝时 collision 仍是同一对象，就地写回会让 SQLAlchemy
                #   认为属性未变 ⇒ pending=False 落不了库（标记清不掉，后续 LOD 会重复接力）。
                import copy
                meta = copy.deepcopy(row.metadata_json) if isinstance(row.metadata_json, dict) else {}
                col = meta.get("collision") if isinstance(meta.get("collision"), dict) else {}
                _st["pending"] = bool(col.get("pending"))
                if _st["pending"]:
                    col["pending"] = False
                    meta["collision"] = col
                    row.metadata_json = meta

            await _update_model_row(model_id, _take_pending)
            if _st["pending"]:
                # ★ 2026-11-03（#62 用户诉求）：空间紧张时碰撞可以**等 LOD 完成后再做**。
                #   LOD 刚结束往往还留着 _lod_tmp 大文件（实测单模型 10~17GB）；
                #   这里加磁盘余量闸门：不足则跳过本次接力（留待空间释放后由人工/后续触发），
                #   绝不让碰撞把磁盘彻底写满、进而连累 LOD 产物。
                _free_gb = None
                try:
                    import shutil as _sh
                    _free_gb = _sh.disk_usage(str(_project_models_dir())).free / 2**30
                except Exception:  # noqa: BLE001
                    _free_gb = None
                if _free_gb is not None and _free_gb < 10.0:
                    logger.warning(
                        f"[collision] 磁盘仅剩 {_free_gb:.1f}GB（<10GB）⇒ 暂缓碰撞接力，"
                        f"待清理 LOD 中间产物（_lod_tmp）后再触发: {model_id}")
                else:
                    from app.services.collision_convert import submit_collision_batch
                    _spawn(submit_collision_batch([model_id], force=False))
                    _suffix = (f"（磁盘余量 {_free_gb:.1f}GB）" if _free_gb is not None else "")
                    logger.info(f"[collision] LOD 完成 ⇒ 自动接力生成碰撞体: {model_id}{_suffix}")
        except Exception as _ce:  # noqa: BLE001 —— 绝不影响 LOD 主流程
            logger.warning(f"[collision] 碰撞体接力提交跳过（忽略）: {_ce}")
        # ★ 完成态落 DB（带 model_id）：模型列表「转换中」标签随即消失、刷新出 LOD 徽标
        _done_msg = f"分级 LOD 建造完成（{lod_size // 1048576}MB），已原地升级为 lod-sog 流式"
        # ★★ 2026-11-04 修（与失败分支同一条尺子）：成功路径此前**只写 DB、不写 status.json**，
        #   导致 status.json 永远停在组装前的「running 90% 开始逐档校验」——
        #   ① 转换监控页（读 status.json）显示 90% 永不结束；② 重启时 _cleanup_orphan_tasks
        #   扫到 running 且无进程 ⇒ 判孤儿并把 auto-lod 重新排队，白烧一整轮组装
        #   （冰河期 30M 点实测：产物 1.6GB 已发布、DB 已 completed，界面却卡在 90%）。
        try:
            _write_status(task_id, "completed", 100, _done_msg)
        except Exception as e:  # noqa: BLE001
            # 不写 status.json 的代价是实测过的：重启扫孤儿时把已完成任务重新排队（白烧一轮）
            logger.warning(f"[{task_id}] 写 status.json(completed) 失败，重启后可能被误判为孤儿重排: "
                           f"{type(e).__name__}: {e}")
        await _upsert_db_record(
            task_id, "completed", 100,
            _done_msg,
            file_name=src_name, source_format=_src_ext,
            target_format="lod-sog", model_id=model_id,
            output_path=str(meta_path),
        )
    except Exception as e:  # noqa: BLE001 —— 静默降级：失败绝不影响入库
        logger.warning(f"[auto-lod] LOD 建造失败（保持原始格式）: {src_name} — {e}")
        # ★ 失败也落 DB（带 model_id）：列表显示「转换失败」可重试，不再静默消失
        try:
            # ★★ 2026-11-03 修（#62）：失败**必须同时写 status.json**。
            #   原来只写 DB ⇒ status.json 停在 running；而启动期 _cleanup_orphan_tasks()
            #   是扫 status.json 判孤儿的，会把已失败的任务当"重启中断"**自动重新排队**
            #   （实测：冰河期 30M 点任务失败后 status.json 仍为 running 18%，
            #   一旦重启就会白烧一轮 30 分钟 + 17GB 磁盘）。
            try:
                _write_status(task_id, "failed", 0, f"LOD 建造失败（保持原始格式可继续用）: {str(e)[:200]}")
            except Exception as we:  # noqa: BLE001
                logger.warning(f"[{task_id}] 写 status.json(failed) 失败，重启后可能被误判为孤儿重排: "
                               f"{type(we).__name__}: {we}")
            await _upsert_db_record(
                task_id, "failed", 0,
                f"LOD 建造失败（保持原始格式可继续用）: {str(e)[:200]}",
                file_name=src_name, source_format=_src_ext,
                target_format="lod-sog", model_id=model_id,
            )
        except Exception as fe:  # noqa: BLE001
            # ★ 2026-11-06（《千年处州入画来》实锤）：这里原先是 `except: pass` —— 终态写库一旦失败，
            #   status.json 已是 failed 而 DB 仍停在重试轮写入的 running/5%，界面「转换中」挂了近 2 小时，
            #   最后还被僵尸检测用「心跳超时」把真实原因（内存闸门）覆盖掉。静默必须有代价，故留痕。
            logger.error(f"[auto-lod] 失败终态落库异常（界面会停在旧状态，需人工核对转换记录）: "
                         f"{task_id} — {type(fe).__name__}: {fe}")
