"""
SuperSplat 模型下载/转换服务（优化版）

优化点：
- 动态文件列表：从 meta.json 结构推导，不硬编码 REQUIRED_FILES
- 下载重试：3次指数退避重试
- 前置检查：启动时验证 splat-transform 可用性
- CDN 多源：尝试多个已知 CDN 基础路径
- 错误容错：文件缺失不中断，记录警告后继续
"""
import asyncio
import json
import os
import re
import shutil
import subprocess
import time
import urllib.request
import urllib.error
import requests
from pathlib import Path
from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession
from loguru import logger

from app.models.supersplat_task import SuperSplatTask

# ====== 配置 ======

# SuperSplat CDN 基础 URL（按优先级排列，多源容错）
CDN_MIRRORS = [
    "https://d28zzqy0iyovbz.cloudfront.net",   # 主 CDN (CloudFront)
    "https://supersplat-cdn.b-cdn.net",          # 备用 (BunnyCDN)
]

# CDN 请求 Headers（模拟官方站点访问，部分 CDN 需要 Referer）
CDN_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Referer": "https://superspl.at/",
    "Accept": "*/*",
    "Origin": "https://superspl.at",
}

# ====== 知天下 (explorerglobal) 平台（2026-10-12 多平台下载）======
#   数据来自 model-api.explorerglobal.cn（公开详情接口免登录），文件托管在阿里云 OSS
#   modelres.explorerglobal.cn，每个文件是带 auth_key 的签名 URL（会过期，故下载时再取）。
#   知天下用 SuperSplat 生态：模型提供 .sog（单文件流式，本引擎原生支持）与
#   playcanvas_lod（LOD 八叉树，瓦片为逐对象签名、公开 API 不下发逐瓦片签名 ⇒ 暂不可用）。
#   主路径 = 下载 .sog 单文件，无需 splat-transform 转换，落盘即入库 format='sog'。
EG_API_BASE = "https://model-api.explorerglobal.cn"      # 公开详情 API
EG_FILE_HOST = "https://modelres.explorerglobal.cn"      # .sog / LOD 文件 OSS 域名
EG_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept": "application/json, */*",
}

# 下载重试配置
MAX_RETRIES = 3
RETRY_BACKOFF_BASE = 2  # 秒
# ★ 分片并行下载并发度（2026-10-12）：逐个串行 ~4s/片 × 72 片 ≈ 5 分钟太慢；
#   有界并发 6 既大幅提速又不打爆 CDN（默认线程池 min(32, cpu+4) ≥ 20，多任务并行也够）。
DOWNLOAD_CONCURRENCY = 6

# ★ Keep-Alive 连接池（2026-10-12 下载提速）：urllib 每个文件都要新建 TCP+TLS 握手
#  （约 1-2s/文件的纯开销，56 个分片就白耗 1-2 分钟）；换 requests.Session 连接复用，
#  同一 CDN 主机的连接跨文件复用；配合分片 4 路并发，整体速度提升 4~8 倍。
#  requests 与 urllib 一样遵循环境代理设置（http_proxy/https_proxy）。
_http_session = requests.Session()
from requests.adapters import HTTPAdapter as _HTTPAdapter

_adapter = _HTTPAdapter(pool_connections=8, pool_maxsize=8)
_http_session.mount("https://", _adapter)
_http_session.mount("http://", _adapter)
_http_session.headers.update(CDN_HEADERS)

# 模型输出根目录 -> 项目根/models/supersplat
# 统一走 model_path.get_project_root()（禁止再手写层数）。
# 容器内项目根为 /app（compose 设 PROJECT_ROOT=/app），故实际为 /app/models/supersplat，
# 对应离线包 ./models:/app/models 挂载卷；开发侧沿用 4 层逻辑（=web3D/models/supersplat）。
from app.utils.model_path import get_project_root

OUTPUT_ROOT = get_project_root() / "models" / "supersplat"
OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)

# ====== 工具函数 ======


# ★ 2026-10-14: SuperSplat 模型托管在 /vN/ 路径（v1 旧、v2 主流，未来 v3+）。
#   探测顺序：优先调用方传入 version；失败再按此序列回退。
#   新版本优先排列（v2 是当前主流；未来 v3/v4 出现时无需改代码即可被自动探测到）。
#   新增版本只需改这一处元组。
SUPERSPLAT_PROBE_VERSIONS = (3, 2, 1, 4, 5, 6, 7, 8)


def _pick_cdn(model_id: str, version: int = 0) -> tuple[str, int]:
    """探测可用的 CDN 与版本，返回 (cdn_base_url, actual_version)。
    ★ 2026-10-12: 探测对象兼容 meta.json（标准流式）与 lod-meta.json（LOD 八叉树流式），
      否则 LOD 模型会被误判为"所有 CDN 不可用"。
    ★ 2026-10-14: 版本回退改为"版本外循环、CDN 内循环"，无论模型挂在哪个 CDN、
       哪个版本，都能在最小请求数内命中（不再硬编码 2→1→3）。
       version<=0 表示"自动"：跳过优先版本，直接走探测序列。"""
    # version 优先：调用方指定有效版本时排在最前；否则直接走探测序列
    if version and version >= 1:
        versions_to_try = [version] + [v for v in SUPERSPLAT_PROBE_VERSIONS if v != version]
    else:
        versions_to_try = list(SUPERSPLAT_PROBE_VERSIONS)

    for ver in versions_to_try:
        for cdn in CDN_MIRRORS:
            for fname in ("meta.json", "lod-meta.json"):
                url = f"{cdn}/{model_id}/v{ver}/{fname}"
                try:
                    req = urllib.request.Request(url, headers=CDN_HEADERS)
                    # 检查实际 HTTP 状态码（非 2xx 视为不可用）
                    with urllib.request.urlopen(req, timeout=8) as resp:
                        if resp.status == 200:
                            return cdn, ver
                except urllib.error.HTTPError:
                    continue
                except Exception:
                    continue
    logger.warning(f"所有版本/ CDN 均不可用，返回默认 {CDN_MIRRORS[0]}（下载将失败）")
    return CDN_MIRRORS[0], version or 1


def _read_json_url(url: str, timeout: int = 60) -> tuple[Optional[dict], Optional[int], str]:
    """拉取 URL 内容并解析 JSON。
    ★ CDN 对 .json 可能带 Content-Encoding: gzip 存储（实测 lod-meta.json 如此），
    urllib 不会自动解压 → 必须按魔数 1f8b 识别后自行 gunzip。
    返回 (data, http_code, err)：成功时 data=dict、http_code=None。"""
    import gzip as _gzip
    try:
        req = urllib.request.Request(url, headers=CDN_HEADERS)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
        if data[:2] == b"\x1f\x8b":
            data = _gzip.decompress(data)
        return json.loads(data.decode("utf-8")), None, ""
    except urllib.error.HTTPError as e:
        return None, e.code, f"HTTP {e.code}"
    except Exception as e:
        return None, None, str(e)[:120]


def _fetch_root_meta(model_id: str, version: int, cdn: str) -> tuple[Optional[dict], Optional[str]]:
    """下载根元数据，双格式回退：先 meta.json（标准流式），失败再试 lod-meta.json（LOD 八叉树流式）。
    返回 (meta, kind)，kind ∈ 'standard' | 'lod'；两者皆不可得返回 (None, None)。
    注意：CloudFront/S3 禁 list 时对不存在的对象返回 403（≠404），故 403 ≈ 对象不存在。"""
    for fname, kind in (("meta.json", "standard"), ("lod-meta.json", "lod")):
        url = build_url(model_id, version, fname, cdn)
        meta, code, err = _read_json_url(url)
        if meta is not None:
            return meta, kind
        logger.info(f"{model_id}: {fname} 不可得 ({err})，尝试下一种格式...")
    return None, None


def build_url(model_id: str, version: int, filename: str, cdn: Optional[str] = None) -> str:
    base = cdn or CDN_MIRRORS[0]
    return f"{base}/{model_id}/v{version}/{filename}"


def _extract_version_from_page(raw_url: str, model_id: str) -> Optional[int]:
    """从 SuperSplat 场景页 HTML 提取真实版本号（最可靠来源）。
    优先读 og:image 里的 /vN/ 路径（服务端按模型真实版本渲染）；兜底读页面
    dehydrated JSON 中的 version 字段。失败返回 None（交由 _pick_cdn 探测）。"""
    import re as _re
    try:
        req = urllib.request.Request(
            raw_url,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                "Accept": "text/html,*/*",
            },
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            html = resp.read().decode("utf-8", errors="replace")
        # 1) og:image 里的 /vN/ 路径（最准）
        m = _re.search(rf"images\.playcanvas\.com/splat/{_re.escape(model_id)}/v(\d+)/", html)
        if m:
            return int(m.group(1))
        # 2) 页面 dehydrated JSON 中的 "version",N（位于 splat/experience 数据块）
        m = _re.search(
            rf'"hash"\s*,\s*"{_re.escape(model_id)}"\s*,\s*"splat"\s*,\s*{{[^}}]*?"version"\s*,\s*(\d+)',
            html,
        )
        if m:
            return int(m.group(1))
    except Exception as e:
        logger.warning(f"提取页面版本失败({e})，回退 CDN 探测")
    return None


def download_file(url: str, dest: Path, retries: int = MAX_RETRIES) -> tuple[bool, str]:
    """下载单个文件（带重试、Keep-Alive 连接复用），返回 (成功, 大小/错误信息)"""
    last_error = ""
    for attempt in range(1, retries + 1):
        try:
            resp = _http_session.get(url, timeout=(10, 300))
            if resp.status_code in (403, 404):
                last_error = (
                    "HTTP 403 — 模型不存在或CDN禁止访问，请确认模型ID正确且公开"
                    if resp.status_code == 403
                    else "HTTP 404 — 模型文件不存在"
                )
                break  # 404/403 不重试
            if resp.status_code >= 400:
                last_error = f"HTTP {resp.status_code}"
            else:
                data = resp.content
                # ★ .json 可能以 gzip Content-Encoding 传输（requests 通常已自动解压，此处按魔数兜底）
                if url.endswith(".json") and data[:2] == b"\x1f\x8b":
                    import gzip as _gzip
                    try:
                        data = _gzip.decompress(data)
                    except OSError:
                        pass  # 解压失败按原始字节落盘，由下游报错
                dest.parent.mkdir(parents=True, exist_ok=True)
                # ★ 原子写：先写 .part 再 rename，进程中断也不会留下"半截文件"被断点续传误判为已完成
                part = dest.with_suffix(dest.suffix + ".part")
                part.write_bytes(data)
                part.replace(dest)
                size_mb = len(data) / (1024 * 1024)
                if attempt > 1:
                    logger.info(f"{dest.name} 第 {attempt} 次重试成功")
                return True, f"{size_mb:.2f}MB"
        except requests.exceptions.RequestException as e:
            last_error = str(e)[:100]

        if attempt < retries:
            delay = RETRY_BACKOFF_BASE ** attempt
            logger.warning(f"{dest.name} 下载失败 ({last_error})，{delay}s 后重试 ({attempt}/{retries})")
            time.sleep(delay)

    return False, last_error


def _infer_files_from_meta(meta: dict) -> list[str]:
    """
    从 meta.json 结构推导需要下载的文件列表。
    兼容 SuperSplat v1/v2/v3 格式。

    v1 格式：splat.webp + colors.webp + opacities.webp
    v2 格式：means_l.webp, means_u.webp, quats.webp, scales.webp + 球谐分片
    v3 格式：与 v2 类似，但可能包含额外的属性分片

    返回文件列表（不含 meta.json）
    """
    files = set()

    # --- v2/v3 标准分片 ---
    v2_map = {
        "means":  ["means_l.webp", "means_u.webp"],
        "quats":  ["quats.webp"],
        "scales": ["scales.webp"],
    }

    for key, fnames in v2_map.items():
        if key in meta:
            for fn in fnames:
                files.add(fn)

    # 颜色分片（v1 v2 v3 都可能用）
    if "colors" in meta:
        files.add("colors.webp")

    # 透明度分片
    if "opacities" in meta:
        files.add("opacities.webp")

    # 球谐系数（v2/v3）
    sh0_needed = "sh" in meta or any(k.startswith("sh") for k in meta)
    if sh0_needed:
        files.add("sh0.webp")

    # 高阶球谐(shN)：检查顶层shN键或其内部files列表
    shn = meta.get("shN")
    if isinstance(shn, dict):
        for f in shn.get("files", []):
            if isinstance(f, str) and f.endswith(".webp"):
                files.add(f)

    # v3 扩展属性（covariances, normals等）
    extra_attrs = ["covariances", "normals", "features"]
    for attr in extra_attrs:
        if attr in meta:
            files.add(f"{attr}.webp")

    # 检查 meta 中的 "files" 显式列表（最可靠的方式）
    if "files" in meta and isinstance(meta["files"], list):
        for f in meta["files"]:
            if isinstance(f, str) and f.endswith(".webp") and f != "meta.json":
                files.add(f)

    # 如果上面都匹配不到，用通用候选模式（兜底）
    if not files:
        logger.warning(f"无法从 meta 推导文件列表，使用通用候选模式。meta keys: {list(meta.keys())}")
        all_candidates = [
            "means_l.webp", "means_u.webp",
            "quats.webp", "scales.webp",
            "sh0.webp",
            "colors.webp", "opacities.webp",
            "splat.webp", "covariances.webp", "normals.webp",
            "features.webp",
        ]
        files.update(all_candidates)

    return sorted(files)


def _find_splat_transform() -> str:
    """查找 splat-transform 的可执行文件路径（兼容 PATH 和 npm 全局路径）。

    ★ 2026-11-08 修复：必须**优先 .CMD/.exe**。npm 同时会生成一个无扩展名的
    POSIX 脚本（给 Git Bash 用），Windows 上 `shutil.which("splat-transform")`
    有时会返回它，subprocess 直接执行会 FileNotFoundError ⇒ 界面误报“未安装”。
    另外 npm 可能装在两个前缀（Roaming
pm 与 npm config prefix），都要覆盖。
    """
    candidates = []
    # 1. PATH 里优先可执行后缀
    for name in ("splat-transform.cmd", "splat-transform.exe", "splat-transform.bat"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    # 2. 常见 npm 全局前缀（用户级 + 本项目机器上的 npm-global）
    home = os.path.expanduser("~")
    for base in (
        os.path.join(home, "AppData", "Roaming", "npm"),
        os.path.join(home, "AppData", "Local", "npm-global"),
    ):
        for name in ("splat-transform.cmd", "splat-transform.exe"):
            p = os.path.join(base, name)
            if os.path.isfile(p):
                candidates.append(p)
    # 3. 兜底：PATH 上的无后缀/POSIX 版本（非 Windows 或用户手工安装）
    found = shutil.which("splat-transform")
    if found:
        candidates.append(found)
    for c in candidates:
        # Windows 下只接受可被 subprocess 直接执行的形态
        if os.name != "nt" or c.lower().endswith((".cmd", ".exe", ".bat")):
            return c
    return candidates[0] if candidates else "splat-transform"


def check_splat_transform() -> tuple[bool, str]:
    """检查 splat-transform 是否可用，返回 (可用, 版本/错误信息)。

    ★ 2026-11-08：返回值改为**真实版本号**（如 "v3.12.0"），并在低于 3.11 时附提示 ——
    SOG meta v3（SuperSplat 新导出格式）需要 ≥3.11；旧版只会在转换时报
    "Unsupported SOG meta version: 3"，此前被 GBK 解码错误吞成 "exit code 1"。
    """
    try:
        splat_bin = _find_splat_transform()
        result = subprocess.run(
            [splat_bin, "--version"],
            capture_output=True, text=True, timeout=15,
        )
        if result.returncode == 0:
            # 版本行既可能走 stdout 也可能走 stderr（splat-transform 不同版本不一致）
            ver = ((result.stdout or "") + (result.stderr or "")).strip()
            # 解析 "splat-transform v3.12.0 (...)" → (3,12,0)；低于 3.11 明确提示（SOG v3 需要）
            m = re.search(r"v?([0-9]+)\.([0-9]+)\.([0-9]+)", ver)
            if m:
                major, minor = int(m.group(1)), int(m.group(2))
                if (major, minor) < (3, 11):
                    return True, f"{ver} ⚠ 旧版本（<3.11 不支持 SOG v3，请升级：npm i -g @playcanvas/splat-transform@latest）"
            return True, ver
        else:
            return False, result.stderr.strip() or f"exit code {result.returncode}"
    except FileNotFoundError:
        return False, "splat-transform 未安装。请运行: npm install -g @playcanvas/splat-transform"
    except subprocess.TimeoutExpired:
        return False, "splat-transform 响应超时"
    except Exception as e:
        return False, str(e)


# ====== 数据库操作 ======


async def create_task(
    db: AsyncSession,
    model_id: str,
    version: int = 1,
    title: Optional[str] = None,
    platform: str = "supersplat",
) -> SuperSplatTask:
    task = SuperSplatTask(
        model_id=model_id,
        version=version,
        title=title,
        platform=platform,
        status="pending",
        progress=0,
        message="等待下载...",
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)
    return task


# ====== 下载流程 ======


# ★★★ 下载串行队列（2026-10-12，用户要求"排队一个个来"）：同一时间只允许一个下载任务执行，
#  后提交的任务标记 pending + 排队提示，前序完成后自动开始；避免多任务并发抢占带宽与磁盘 IO。
_download_lock = asyncio.Lock()
_queue_ahead = 0


async def execute_download(db: AsyncSession, task_id: str):
    """下载串行队列入口：排队等待 → 轮到后执行 _execute_download_impl"""
    global _queue_ahead
    from app.database import async_session_maker

    if _download_lock.locked():
        _queue_ahead += 1
        try:
            pos = _queue_ahead
            async with async_session_maker() as s:
                t = await s.get(SuperSplatTask, task_id)
                if t and t.status in ("pending", "downloading"):
                    t.status = "pending"
                    t.message = f"排队等待中（第 {pos} 位），前一任务完成后自动开始"
                    await s.commit()
        finally:
            _queue_ahead -= 1
    await _download_lock.acquire()
    try:
        await _execute_download_impl(db, task_id)
    finally:
        _download_lock.release()


async def _execute_download_impl(db: AsyncSession, task_id: str):
    """执行下载和转换流程"""
    from app.database import async_session_maker

    async with async_session_maker() as session:
        task = await session.get(SuperSplatTask, task_id)
        if not task:
            return

        # ★ 平台分流（2026-10-12 多平台下载）：知天下走独立逻辑（SOG 单文件，
        #   无需 LOD 瓦片展开、无需 splat-transform 转换）；其余（默认 supersplat）
        #   全部走下方既有逻辑，保持原行为零改动。
        if task.platform == "explorerglobal":
            await _execute_download_explorerglobal(session, task)
            return

        try:
            model_dir = OUTPUT_ROOT / task.model_id
            model_dir.mkdir(parents=True, exist_ok=True)

            # --- 阶段0: 前置检查 ---
            await _update(session, task, "downloading", 2, "环境检查...")
            tool_ok, tool_msg = await asyncio.to_thread(check_splat_transform)
            if not tool_ok:
                logger.warning(f"splat-transform 不可用: {tool_msg}")
                # 不阻断流程，继续下载（用户可以手动转换）

            # --- 阶段1: 选择CDN并下载根元数据（双格式回退：meta.json / lod-meta.json） ---
            await _update(session, task, "downloading", 5, "探测 CDN...")
            # ★ 同步网络调用全部移入线程池：urlopen 阻塞期间不能冻结事件循环（否则所有 API 一起卡死）
            # ★ 探测加 45s 硬超时：某镜像 TCP/DNS 黑洞时串行探测可能无限挂起（曾出现卡在"探测 CDN"十几分钟）
            try:
                cdn, actual_version = await asyncio.wait_for(
                    asyncio.to_thread(_pick_cdn, task.model_id, task.version), timeout=45
                )
                if actual_version != task.version:
                    logger.info(f"模型 {task.model_id} 版本自动修正: {task.version} -> {actual_version}")
                    task.version = actual_version
                    await session.commit()
            except Exception as e:
                logger.warning(f"CDN 探测超时/异常({e})，回退默认镜像 {CDN_MIRRORS[0]}")
                cdn = CDN_MIRRORS[0]

            meta, meta_kind = await asyncio.to_thread(
                _fetch_root_meta, task.model_id, task.version, cdn
            )
            if meta is None:
                await _update(session, task, "failed", 0,
                              "下载元数据失败: meta.json 与 lod-meta.json 均不可得 (HTTP 403/404) — 模型不存在、未公开或已被删除")
                return

            is_lod = meta_kind == "lod"
            meta_fname = "lod-meta.json" if is_lod else "meta.json"
            meta_path = model_dir / meta_fname
            meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")

            gaussian_count = meta.get("count", 0)
            # LOD 的 tree 结构可能很大，入库前剔除
            task.meta_json = ({k: v for k, v in meta.items() if k != "tree"} if is_lod else meta)
            task.gaussian_count = gaussian_count
            await session.commit()

            lod_tag = f" | LOD {meta.get('lodLevels', '?')} 级" if is_lod else ""
            await _update(session, task, "downloading", 10,
                          f"模型 {task.model_id}: {gaussian_count:,} 个高斯点{lod_tag}")

            # --- 阶段2: 动态下载分片文件 ---
            if is_lod:
                # ★ LOD 八叉树格式：filenames 是「瓦片目录/meta.json」列表，
                #   每个瓦片内部又是标准 webp 分片结构（means/quats/scales/sh0/...）。
                #   展开为扁平文件清单（保留 瓦片/ 前缀，splat-transform 按相对路径读取）。
                file_list: list[str] = []
                for tm in meta.get("filenames", []):
                    if not (isinstance(tm, str) and tm.endswith("meta.json")):
                        file_list.append(tm)
                        continue
                    file_list.append(tm)
                    tdir = tm.rsplit("/", 1)[0] if "/" in tm else ""
                    turl = build_url(task.model_id, task.version, tm, cdn)
                    tmeta, _, _ = await asyncio.to_thread(_read_json_url, turl)
                    if tmeta:
                        for chunk in _infer_files_from_meta(tmeta):
                            rel = f"{tdir}/{chunk}" if tdir else chunk
                            if rel not in file_list:
                                file_list.append(rel)
                    else:
                        logger.warning(f"瓦片元数据 {tm} 获取失败，仅下载该 meta 文件本身")
            else:
                file_list = _infer_files_from_meta(meta)

            # ★ 约定文件补抓（2026-10-14）：scene.voxel.json/.bin 是 splat-transform --voxel-carve
            #   产出的碰撞八叉树（viewer26 m02-collision 行走模式用），官方 viewer 按文件名约定
            #   抓取、不写进任何 meta ⇒ 按 meta 推导的清单会漏掉，导致本地碰撞静默失效。
            #   实证：3d37bda9 的 lod-meta.json filenames/tree/瓦片 meta 均无 voxel 引用，
            #   但 /v2/scene.voxel.json(653B)+scene.voxel.bin(73KB) 实际存在。
            #   探测 .json 存在 ⇒ 同时补 .bin（约定成对产出）；探测失败静默跳过（可能本来就没 carve）。
            voxel_meta, _, _ = await asyncio.to_thread(
                _read_json_url, build_url(task.model_id, task.version, "scene.voxel.json", cdn), 15
            )
            if voxel_meta is not None:
                for vf in ("scene.voxel.json", "scene.voxel.bin"):
                    if vf not in file_list:
                        file_list.append(vf)
                logger.info(f"模型 {task.model_id} 含碰撞体 scene.voxel.*，已补入下载清单")

            total_files = len(file_list)
            downloaded_ok = 0
            total_size_mb = 0.0

            # ★ 有界并行下载（2026-10-12 提速）：默认线程池 min(32, cpu+4)≈20，并发 6 安全；
            #   AsyncSession 不支持并发使用 ⇒ 计数器与 _update（含 commit）必须全部在锁内串行，
            #   锁外并发 commit 会撞 SQLAlchemy 会话并发使用错误（轻则报错、重则静默损坏事务）。
            _sem = asyncio.Semaphore(DOWNLOAD_CONCURRENCY)
            _progress_lock = asyncio.Lock()
            _done = 0

            async def _dl_one(fname: str):
                nonlocal _done, downloaded_ok, total_size_mb
                dest = model_dir / fname
                try:
                    # 断点续传：文件已存在（原子写保证完整性）⇒ 跳过，中断重下无需从头再来
                    if dest.exists() and dest.stat().st_size > 0:
                        async with _progress_lock:
                            downloaded_ok += 1
                            _done += 1
                            total_size_mb += dest.stat().st_size / (1024 * 1024)
                            progress_base = 10 + int((_done / max(total_files, 1)) * 40)
                            await _update(session, task, "downloading", progress_base,
                                          f"下载分片 {_done}/{total_files}（并发 {DOWNLOAD_CONCURRENCY}）...")
                        return
                    url = build_url(task.model_id, task.version, fname, cdn)
                    # 信号量只圈住实际网络下载；线程池跑同步 urlopen，不阻塞事件循环
                    async with _sem:
                        ok, msg = await asyncio.to_thread(download_file, url, dest)
                    async with _progress_lock:
                        _done += 1
                        if ok:
                            downloaded_ok += 1
                            try:
                                total_size_mb += float(msg.replace("MB", ""))
                            except ValueError:
                                pass
                        else:
                            logger.warning(f"分片 {fname} 下载失败: {msg}")
                        progress_base = 10 + int((_done / max(total_files, 1)) * 40)
                        await _update(session, task, "downloading", progress_base,
                                      f"下载分片 {_done}/{total_files}（并发 {DOWNLOAD_CONCURRENCY}）...")
                except Exception as e:  # 单文件异常不拖垮整体
                    async with _progress_lock:
                        _done += 1
                    logger.warning(f"分片 {fname} 下载异常: {e}")

            await asyncio.gather(*[_dl_one(f) for f in file_list])

            # 计算总大小（包括 meta.json）
            meta_size = meta_path.stat().st_size / (1024 * 1024) if meta_path.exists() else 0
            total_size_mb += meta_size

            task.compressed_size = round(total_size_mb, 2)
            task.downloaded_files = downloaded_ok
            await session.commit()

            # 必须的分片都失败 → 终止
            if downloaded_ok == 0:
                await _update(session, task, "failed", 0,
                              f"所有分片下载失败 ({total_files} 个文件)，CDN={cdn}")
                return

            # --- 转换前清理元数据：移除不存在的文件引用（shN 404 容错） ---
            try:
                meta_modified = False
                def _clean_files_ref(obj, base: Path, path=""):
                    nonlocal meta_modified
                    if isinstance(obj, dict):
                        if "files" in obj and isinstance(obj["files"], list):
                            valid = [f for f in obj["files"] if (base / f).exists()]
                            if len(valid) != len(obj["files"]):
                                removed = len(obj["files"]) - len(valid)
                                logger.warning(f"清理 {path}files: 移除 {removed} 个不存在的文件")
                                meta_modified = True
                            obj["files"] = valid
                        for k, v in obj.items():
                            _clean_files_ref(v, base, f"{path}{k}.")
                    elif isinstance(obj, list):
                        for i, v in enumerate(obj):
                            _clean_files_ref(v, base, f"{path}[{i}].")
                _clean_files_ref(meta, model_dir, "")
                if meta_modified:
                    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
                    logger.info(f"{meta_fname} 已清理不存在的文件引用")
                # ★ LOD：瓦片 meta.json 各自持有 files 引用（相对瓦片目录），逐瓦片清理
                if is_lod:
                    for tm in meta.get("filenames", []):
                        if not (isinstance(tm, str) and tm.endswith("meta.json")):
                            continue
                        tp = model_dir / tm
                        if not tp.exists():
                            continue
                        tile_modified = False
                        tmeta = json.loads(tp.read_text("utf-8"))
                        _clean_files_ref(tmeta, tp.parent, f"{tm}:")
                        if tile_modified:
                            tp.write_text(json.dumps(tmeta, indent=2), encoding="utf-8")
                            logger.info(f"瓦片 {tm} 已清理不存在的文件引用")
            except Exception as meta_e:
                logger.warning(f"清理元数据时出错（不影响流程）: {meta_e}")

            # --- 下载完成，标记为已下载（等待用户手动转换） ---
            await _update(session, task, "downloaded", 100,
                          f"下载完成: {gaussian_count:,} 高斯点 | {downloaded_ok}/{total_files} 分片 | 压缩 {total_size_mb:.1f}MB")
            task.compressed_size = round(total_size_mb, 2)
            task.downloaded_files = downloaded_ok
            task.output_dir = str(model_dir)
            task.cdn_used = cdn
            await session.commit()
            logger.info(f"下载完成: {task.model_id} [{cdn}]，等待手动转换")

        except Exception as e:
            logger.exception(f"下载异常: {task.model_id}")
            await session.refresh(task)
            task.status = "failed"
            task.progress = 0
            task.message = str(e)[:500]
            task.error_detail = str(e)
            await session.commit()


# ====== 知天下 (explorerglobal) 下载逻辑（2026-10-12 多平台下载）======
#   与 SuperSplat 路径完全隔离：仅下载 .sog 单文件（本引擎原生 SOG 格式），
#   不做 LOD 展开、不做 splat-transform 转换。复用本模块的 _update 进度上报与
#   OUTPUT_ROOT 输出约定，不动既有 SuperSplat 任何代码路径。

def eg_fetch_detail(model_id: str) -> Optional[dict]:
    """拉取知天下公开模型详情（data 段）。失败返回 None。

    返回 dict 含 name / ready_files[]（kind/status/url）/ splat_size 等。
    签名 URL 由这里实时获取，避免提交时存死导致 auth_key 过期后下载失败。"""
    import json as _json
    import urllib.request as _ur
    import urllib.error as _ue
    url = f"{EG_API_BASE}/api/public/models/{model_id}"
    try:
        req = _ur.Request(url, headers=EG_HEADERS)
        with _ur.urlopen(req, timeout=20) as resp:
            data = _json.loads(resp.read().decode("utf-8", errors="replace"))
        if data.get("succ") and data.get("data"):
            return data["data"]
        logger.warning(f"知天下详情接口返回异常: {model_id} -> {data}")
        return None
    except _ue.HTTPError as e:
        logger.warning(f"知天下详情接口 HTTP {e.code}: {model_id}")
        return None
    except Exception as e:
        logger.warning(f"知天下详情接口不可达: {model_id} -> {e}")
        return None


def eg_pick_sog(detail: dict) -> Optional[dict]:
    """从详情里挑选可下载的 SOG 文件（单文件流式，本引擎原生）。

    ready_files[] 中 kind=='sog' 且 status=='done' 且带 url 即命中；
    兜底：顶层 data.url 以 .sog 结尾也接受。"""
    ready = detail.get("ready_files") or []
    for rf in ready:
        if (
            rf.get("kind") == "sog"
            and rf.get("status") == "done"
            and rf.get("url")
        ):
            return rf
    top = detail.get("url")
    if isinstance(top, str) and top.endswith(".sog"):
        return {"url": top, "kind": "sog", "status": "done"}
    return None


def eg_build_preview(detail: dict, model_id: str, resolved_from: Optional[str] = None) -> dict:
    """把知天下详情转成与 SuperSplat preview 同构的预览字典。"""
    ready = detail.get("ready_files") or []
    kinds = sorted({rf.get("kind") for rf in ready if rf.get("kind")})
    has_sog = any(rf.get("kind") == "sog" and rf.get("status") == "done" for rf in ready)
    has_lod = any(
        (rf.get("kind") in ("playcanvas_lod", "lod")) and rf.get("status") == "done"
        for rf in ready
    )
    format_kind = "sog" if has_sog else ("lod" if has_lod else None)
    title = detail.get("name") or model_id
    # 高斯点数详情接口不直接给；以 splat_size(MB) 粗略提示，前端「预估大小」可复用
    splat_size = detail.get("splat_size") or 0
    return {
        "success": True,
        "model_id": model_id,
        "version": 1,
        "platform": "explorerglobal",
        "title": title,
        "format_kind": format_kind,
        "gaussian_count": None,
        "generator": "知天下 AI",
        "bounds": {},
        "preview_url": detail.get("cover_image") or detail.get("cover_video") or "",
        "formats": kinds,
        "splat_size_mb": splat_size,
        "resolved_from": resolved_from,
        "cdn": EG_FILE_HOST,
    }


def _eg_download_file(url: str, dest: Path, task=None) -> tuple[bool, str]:
    """下载知天下 .sog（带重试 + 原子写 + Range 断点续传）。

    与 SuperSplat download_file 区分：用 EG_HEADERS（无 superspl.at Referer），
    且支持 Range 续传（签名 URL 过期风险下，中断重下不必从头）。落盘到 .part 再 replace。"""
    import shutil as _sh
    import urllib.request as _ur
    import urllib.error as _ue
    last_error = ""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            headers = dict(EG_HEADERS)
            # 断点续传：已有 .part 则带 Range 从断点接着下（OSS 不支持 Range 时回退整文件）
            start = part.stat().st_size if part.exists() else 0
            if start > 0:
                headers["Range"] = f"bytes={start}-"
            req = _ur.Request(url, headers=headers)
            with _ur.urlopen(req, timeout=300) as resp:
                mode = "ab" if resp.status == 206 else "wb"
                with open(part, mode) as f:
                    _sh.copyfileobj(resp, f, length=1024 * 1024)
            part.replace(dest)
            size_mb = dest.stat().st_size / (1024 * 1024)
            if attempt > 1:
                logger.info(f"{dest.name} 第 {attempt} 次重试成功")
            return True, f"{size_mb:.2f}MB"
        except _ue.HTTPError as e:
            if e.code in (403, 404):
                last_error = (
                    "HTTP 403 — 签名 URL 已过期或文件不存在（请重试，将重新获取最新签名）"
                    if e.code == 403 else "HTTP 404 — 文件不存在"
                )
                break
            last_error = f"HTTP {e.code}"
        except Exception as e:
            last_error = str(e)[:100]
        if attempt < MAX_RETRIES:
            delay = RETRY_BACKOFF_BASE ** attempt
            logger.warning(f"{dest.name} 知天下下载失败 ({last_error})，{delay}s 后重试 ({attempt}/{MAX_RETRIES})")
            time.sleep(delay)
    return False, last_error


async def _execute_download_explorerglobal(db: AsyncSession, task: "SuperSplatTask"):
    """知天下平台下载：实时取签名 URL → 下载 .sog 单文件 → 完成（无 PLY 转换）。"""
    model_dir = OUTPUT_ROOT / task.model_id
    model_dir.mkdir(parents=True, exist_ok=True)
    dest = model_dir / "model.sog"

    # 幂等：已下载完成则跳过（断点续传等价）
    if dest.exists() and dest.stat().st_size > 0:
        size_mb = dest.stat().st_size / (1024 * 1024)
        task.compressed_size = round(size_mb, 2)
        task.output_dir = str(model_dir)
        task.cdn_used = EG_FILE_HOST
        task.gaussian_count = None
        await db.commit()
        await _update(db, task, "completed", 100,
                      f"已完成(知天下 SOG，跳过重复下载): {task.model_id} | {size_mb:.1f}MB")
        return

    # 阶段1：实时获取详情 + 签名 URL（auth_key 会过期，必须执行时取）
    await _update(db, task, "downloading", 5, "获取知天下模型详情...")
    detail = await asyncio.to_thread(eg_fetch_detail, task.model_id)
    if detail is None:
        await _update(db, task, "failed", 0,
                      "获取知天下模型详情失败（API 不可达 / 模型不存在或未公开）")
        return

    sog = eg_pick_sog(detail)
    if sog is None:
        # ★ 区分两种失败（2026-10-14 实证）：知天下 LOD（playcanvas_lod）瓦片文件被
        #   阿里云 CDN 逐 URI 签名挡死（实测 lod-meta.json 可签名访问 200，但其
        #   filenames 里 0_0/meta.json 等瓦片带同一 auth_key 仍 403 ⇒ 公开接口
        #   不下发逐瓦片签名），故"仅 LOD 无 SOG"≠"尚未转码"，文案必须分开。
        has_lod = any(
            (rf.get("kind") in ("playcanvas_lod", "lod")) and rf.get("status") == "done"
            for rf in (detail.get("ready_files") or [])
        )
        if has_lod:
            await _update(db, task, "failed", 0,
                          "该模型仅提供 LOD 八叉树格式，暂不支持抓取 — 知天下对瓦片文件逐个签名、"
                          "公开接口不下发逐瓦片签名（实测瓦片 HTTP 403）；提供 SOG 格式的模型可正常下载")
        else:
            await _update(db, task, "failed", 0,
                          "该知天下模型尚未生成 SOG 格式，暂不支持下载（需平台先完成 SOG 转码）")
        return

    title = detail.get("name") or task.model_id
    splat_size = detail.get("splat_size") or 0
    await _update(db, task, "downloading", 15,
                  f"下载知天下 SOG: {title}（约 {splat_size:.0f}MB）")

    # 阶段2：下载 .sog 单文件（带重试 + 原子写 + Range 续传）
    ok, msg = await asyncio.to_thread(_eg_download_file, sog["url"], dest, task)
    if not ok:
        await _update(db, task, "failed", 0, f"知天下 SOG 下载失败: {msg}")
        return

    size_mb = dest.stat().st_size / (1024 * 1024)
    task.compressed_size = round(size_mb, 2)
    task.output_dir = str(model_dir)
    task.cdn_used = EG_FILE_HOST
    task.gaussian_count = None
    await db.commit()
    await _update(db, task, "completed", 100,
                  f"下载完成(知天下 SOG): {title} | {size_mb:.1f}MB | 可直接以 SOG 格式入库")


async def execute_conversion(db: AsyncSession, task_id: str) -> dict:
    """执行 PLY 转换（用户手动触发），返回转换结果"""
    from app.database import async_session_maker
    async with async_session_maker() as session:
        task = await session.get(SuperSplatTask, task_id)
        if not task:
            return {"success": False, "message": "任务不存在"}
        # ★ 2026-11-08：允许 partial 重试转换 —— partial 的语义是「分片已下载完、仅 PLY 这一步失败」
        #   （例如旧工具不认 SOG v3）。此前只放行 downloaded ⇒ 后台没有“重新转换”入口，用户只能重下。
        if task.status not in ("downloaded", "partial"):
            return {"success": False, "message": f"任务状态为 {task.status}，无法转换（仅 downloaded/partial 可转）"}

        try:
            model_dir = Path(str(task.output_dir)) if task.output_dir else None
            if not model_dir or not model_dir.exists():
                return {"success": False, "message": "模型文件目录不存在"}

            tool_ok, tool_msg = check_splat_transform()
            if not tool_ok:
                await _update(session, task, "failed", 0, f"转换环境异常: {tool_msg}")
                return {"success": False, "message": tool_msg}

            # ★ 双格式：LOD 模型用 lod-meta.json（splat-transform ≥3.x 原生支持），标准模型用 meta.json
            lod_meta_path = model_dir / "lod-meta.json"
            meta_path = lod_meta_path if lod_meta_path.exists() else model_dir / "meta.json"
            if not meta_path.exists():
                await _update(session, task, "failed", 0, "meta.json 不存在")
                return {"success": False, "message": "meta.json 不存在"}

            await _update(session, task, "converting", 10, "正在转换为 PLY 格式...")

            ply_path = model_dir / "output.ply"
            converted, conv_err = await _run_splat_transform(meta_path, ply_path)

            # 文件记录
            file_record = [
                {"name": f.name, "size_mb": round(f.stat().st_size / (1024 * 1024), 2)}
                for f in sorted(model_dir.iterdir()) if f.is_file()
            ]

            gaussian_count = task.gaussian_count or 0
            downloaded_ok = task.downloaded_files or 0
            total_size_mb = task.compressed_size or 0

            if converted:
                ply_size_mb = ply_path.stat().st_size / (1024 * 1024)
                task.ply_size = round(ply_size_mb, 2)
                task.ply_path = str(ply_path)
                task.status = "completed"
                task.progress = 100
                task.error_detail = None      # 成功即清掉上一次失败原因（避免界面仍显示旧错误）
                task.message = (
                    f"完成: {gaussian_count:,} 高斯点 | "
                    f"分片 {downloaded_ok}/{downloaded_ok} | "
                    f"压缩 {total_size_mb:.1f}MB | "
                    f"PLY {ply_size_mb:.1f}MB"
                )
                task.file_list = file_record
                await session.commit()
                logger.info(f"PLY 转换成功: {task.model_id} ({ply_size_mb:.1f}MB)")
                return {"success": True, "message": f"PLY 转换成功 ({ply_size_mb:.1f}MB)"}
            else:
                task.status = "partial"
                task.progress = 100
                _hint = ""
                _elow = (conv_err or "").lower()
                if "unsupported sog meta version" in _elow:
                    _hint = "（当前 splat-transform 不支持该 SOG 版本，请升级工具后重试转换）"
                elif "no such file" in _elow or "404" in _elow or "enoent" in _elow:
                    _hint = "（下载的分片不完整，请先重试下载）"
                task.message = (f"完成: {gaussian_count:,} 高斯点 | PLY 转换失败{_hint or '，可重试'}")
                # ★ 如实留痕：把工具 stderr 落库，界面“查看错误详情”才能看到真因
                task.error_detail = (conv_err or "")[:2000] or None
                task.file_list = file_record
                await session.commit()
                logger.warning(f"PLY 转换失败: {task.model_id} :: {(conv_err or '')[:300]}")
                return {"success": False, "message": (conv_err or "PLY 转换失败，请检查环境或重试")[:200]}

        except Exception as e:
            logger.exception(f"转换异常: {task.model_id}")
            await session.refresh(task)
            task.status = "failed"
            task.progress = 0
            task.message = str(e)[:500]
            task.error_detail = str(e)
            await session.commit()
            return {"success": False, "message": str(e)[:200]}


async def _update(session, task, status: str, progress: int, message: str):
    task.status = status
    task.progress = progress
    task.message = message
    await session.commit()
    await asyncio.sleep(0.01)


async def _run_splat_transform(meta_path: Path, ply_path: Path) -> tuple[bool, str]:
    """运行 splat-transform 转换 meta.json → output.ply。

    返回 (成功, 错误原因)。错误原因用于落库/界面展示（此前只写日志 ⇒ 用户只能看到
    “PLY 转换失败”四个字，无法判断是工具版本旧还是上游分片缺失）。
    同步调用以避免 Windows asyncio 子进程问题。
    两个流都收（部分版本的报错走 stdout：例如 "Unsupported SOG meta version"）。
    """
    try:
        import subprocess
        splat_bin = _find_splat_transform()
        result = subprocess.run(
            # ★ 2026-12-01：必须加 --ply-logit-opacity。splat-transform 3.12 对 SOG v3
            #   （含 opacity>1）默认写 opacity_linear，viewer26 的 PlayCanvas 2.20.6
            #   只认 opacity ⇒ GSplatResource.updateColorData 读 undefined 崩掉 = 黑屏。
            #   加该参数强制写标准 logit（>1 部分钳到 1），与引擎/其它工具兼容。
            [splat_bin, str(meta_path), str(ply_path), "-w", "--ply-logit-opacity"],
            # ★ 2026-11-08：必须显式 utf-8 —— Windows 默认按 GBK 解码子进程输出，
            #   splat-transform 的进度/报错含 UTF-8 字符，会让读取线程抛 UnicodeDecodeError，
            #   结果 stdout/stderr 全空 ⇒ 界面只剩“PLY 转换失败”，真实原因（如 SOG v3 不支持）丢失。
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=600,
        )
        if result.returncode == 0 and ply_path.exists():
            size = ply_path.stat().st_size / (1024 * 1024)
            logger.info(f"PLY 转换成功: {ply_path} ({size:.1f}MB)")
            return True, ""

        out = (result.stdout or "") + chr(10) + (result.stderr or "")
        lines = [ln.strip() for ln in out.splitlines() if ln.strip()]
        # 优先挑带 Error/✗ 的行，否则给尾部几行
        picked = [ln for ln in lines if ("Error" in ln or "✗" in ln)] or lines[-4:]
        err = " | ".join(picked)[:800] or f"exit code {result.returncode}"
        logger.error(f"PLY 转换失败: {err}")
        return False, err

    except subprocess.TimeoutExpired:
        logger.error("PLY 转换超时 (>10min)")
        return False, "转换超时（>10 分钟）"
    except Exception as e:
        logger.exception(f"PLY 转换异常: {e}")
        return False, f"{type(e).__name__}: {e}"


async def delete_model_files(model_id: str, db: AsyncSession) -> bool:
    """删除模型文件和任务记录"""
    model_dir = OUTPUT_ROOT / model_id
    try:
        if model_dir.exists():
            import shutil
            shutil.rmtree(model_dir)
        from sqlalchemy import delete
        await db.execute(delete(SuperSplatTask).where(SuperSplatTask.model_id == model_id))
        await db.commit()
        return True
    except Exception as e:
        logger.error(f"删除失败: {e}")
        return False
