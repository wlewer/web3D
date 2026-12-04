"""模型静态资源路径工具。

问题背景：
    models/ 下模型文件可能位于子目录（如 models/ztx/香港科技大学.sog），
    但 DB 的 models_3d.model_url 可能漏写子目录（如 /static-models/香港科技大学.sog），
    导致 /static-models/ 静态服务 404（大佛寺因 URL 带 ztx/ 才正常）。

本模块提供：
    - get_models_root()          项目 models/ 绝对路径
    - resolve_static_model_url() 自愈：URL 命中不到文件时，按文件名在 models/ 递归查找并修正
    - repair_model_urls()        启动时扫描全表，把所有错位的 model_url 写回正确路径（持久自愈）
"""
import json
import os
import urllib.parse
from pathlib import Path
from typing import Optional

from sqlalchemy import select

from app.database import async_session_maker
from app.models.model import Model3D


def get_project_root() -> Path:
    """项目根目录权威入口。

    ★ 2026-08-24 统一收敛：全项目此前各模块手工数 parent/dirname 层数，
      models.py 曾因误数 5 层把文件写到 D:/HBuilderProjects/models/ 造成 404。
      今后所有模块统一 import 本函数，禁止再手写层数。

    容器/离线包适配：开发环境项目根为 backend 的上两级（web3D/），
      但离线镜像里 backend/app 被复制到 /app，少了一级 backend/，
      导致“上溯 4 层”在容器内算成 /（而实际挂载卷在 /app/models）。
      因此容器侧通过环境变量 PROJECT_ROOT 显式声明项目根（=/app），
      开发侧不设置则沿用原 4 层逻辑（=web3D/）。
    """
    env = os.environ.get("PROJECT_ROOT")
    if env:
        return Path(env)
    # 与 config.py 保持一致：Docker 容器内自动识别 /.dockerenv
    if Path("/.dockerenv").exists():
        return Path("/app")
    current_file = Path(__file__).resolve()
    # backend/app/utils/model_path.py -> 上溯 4 层到项目根
    return current_file.parent.parent.parent.parent


def get_models_root() -> Path:
    """项目 models/ 绝对路径（/static-models/ 挂载目录的权威映射）。"""
    return get_project_root() / "models"


# ★ 2026-10-29 行走模式（walk）碰撞体侦查：
#   引擎只认「碰撞体 + 场景水平 ≥5m」两个门槛，碰撞体由 splat-transform 额外产出，
#   与模型同目录。此处按优先级探测，命中的 URL 直接作为 supersplat-viewer 的 ?collision=。
COLLISION_FILENAMES = ("scene.voxel.json", "scene.collision.glb", "scene.collision.gltf")

# ★ 2026-10-30（用户定稿口径）：碰撞体产物**直接放在模型文件所在目录**，
#   与 meta.json / lod-meta.json / 分片同级，不额外建任何子目录：
#     models/converted/<模型>/scene.voxel.json + .bin
#     models/supersplat/<id>/scene.voxel.json + .bin
#   好处：① 不产生 auto-col-* / collision/ 之类独立目录；② 打开模型目录即可判断有没有碰撞体；
#        ③ 任务状态/日志不落文件（只进 DB + 服务日志），模型目录保持干净。
#   兼容：历史版本的 collision/ 子目录仍可被识别（含启动时自动上移）。
COLLISION_SUBDIR = "collision"     # 旧布局（仅用于识别与迁移）

# 「每个模型独占目录」的约定索引名（出现这些才算专用目录，碰撞体可写在其父目录）
_PER_MODEL_INDEX_NAMES = {
    "meta.json", "lod-meta.json",                       # 流式索引
    "output.ply", "output.sog", "output.spz", "output.splat",
    "output.compressed.ply", "input.ply", "model.sog",  # 单模型产物命名
}


def _is_per_model_dir(rel_file: str) -> bool:
    """rel_file 是否位于「一个模型独占的目录」里。

    ★ 2026-10-29 审查修复（严重）：原实现一律取 model_url 的父目录。对**扁平库目录**
      （models/opensplat/*.ply、models/ztx/*.sog 等一个目录放几十个模型）来说，父目录
      是所有模型共用的 ⇒ 会把各自的 scene.voxel.json 写进同一个目录、互相覆盖，
      引擎就会把 A 的碰撞体套到 B 身上（走路穿墙/掉出场景，且极难排查）。
      判定：文件名是单模型约定名（output.* / input.ply / meta.json / lod-meta.json …）
      才算专用目录；否则（如 可爱玩偶/xxx.spz 这种扁平库目录）**没有安全落点** ⇒ 返回 None
      （由探针提示「先转 LOD/流式获得独立目录」），绝不再另建 supersplat/<id>/ 这类独立目录。
    """
    base = rel_file.rsplit("/", 1)[-1].lower()
    return (base in _PER_MODEL_INDEX_NAMES
            or base.startswith("scene.")
            or base.startswith("output."))


def resolve_collision_dir(model_id: str, model_url: str) -> Optional[str]:
    """碰撞体存放目录（/static-models/ 之后的相对目录）—— 单一真源，前后端/生成端同口径。

    ｜ model_url 形态                          ｜ 碰撞体目录                              ｜
    ｜ /static-models/supersplat/<id>/meta.json ｜ supersplat/<id>/（同目录）               ｜
    ｜ /static-models/converted/<stem>/lod-meta ｜ converted/<stem>/（同目录）              ｜
    ｜ /static-models/opensplat/xxx.ply（扁平库）｜ supersplat/<model_id>/（专用目录，自动建）｜
    ｜ /static-models/ztx/xxx.sog（扁平库）      ｜ supersplat/<model_id>/（专用目录）        ｜

    ★ 扁平库目录必须用专用子目录：① 一个目录放多个模型，共用会互相覆盖（见 _is_per_model_dir）；
      ② /static-models/ 的 .json 白名单只放行 converted/ 与 supersplat/ 两个前缀。
    ★ 兼容：非约定名但**该目录下已有** scene.voxel.json（历史产物）时继续沿用，避免产物凭空搬家。
    """
    rel = (model_url or "").strip()
    if "/static-models/" not in rel:
        return None
    rel = urllib.parse.unquote(rel.split("/static-models/", 1)[1].split("?")[0]).strip("/")
    if not rel:
        return None
    if "/" not in rel:
        # 文件直接放在 models 根目录：与其它模型共用目录，**不建子目录** ⇒ 无法安全放置碰撞体
        return None
    parent = rel.rsplit("/", 1)[0]
    if _is_per_model_dir(rel):
        return parent
    # 非约定名（扁平库目录，一个目录放多个模型）：目录里若已有历史碰撞体则沿用，否则不放
    try:
        cur = get_models_root() / parent
        if (cur / "scene.voxel.json").exists() or (cur / COLLISION_SUBDIR / "scene.voxel.json").exists():
            return parent
    except OSError:
        pass
    return None


def detect_collision_url(rel_dir: str) -> Optional[str]:
    """探测 rel_dir（/static-models/ 之后的相对目录，如 supersplat/40c67340）下的碰撞体。

    返回可直接给 supersplat-viewer `?collision=` 用的 URL；无碰撞体返回 None。
    引擎按扩展名分流：`.json` → VoxelCollision（必须配套同名 .bin），`.glb/.gltf` → MeshCollision。
    体素文件缺 .bin 时视为不完整（加载必失败）→ 跳过，宁可不出行走按钮也不报 404。
    """
    rel = (rel_dir or "").strip("/")
    if not rel:
        return None
    dir_path = get_models_root() / rel
    try:
        if not dir_path.is_dir():
            return None
    except OSError:
        return None
    # ★ 2026-10-30：URL 里做百分号编码（中文目录实测可用，但编码后与 model_url 存储形式一致，
    #   也避免空格 / # / ? 之类字符让引擎 ?collision= 取错路径）。
    quoted = urllib.parse.quote(rel, safe="/")
    # ★ 2026-10-30：主布局 = 模型目录根部（与 meta.json 同级）；旧的 collision/ 子目录兜底识别。
    for sub in ("", COLLISION_SUBDIR):
        d = dir_path / sub if sub else dir_path
        try:
            if sub and not d.is_dir():
                continue
        except OSError:
            continue
        for fname in COLLISION_FILENAMES:
            try:
                if not (d / fname).exists():
                    continue
                if fname == "scene.voxel.json" and not (d / "scene.voxel.bin").exists():
                    continue
            except OSError:
                continue
            prefix = f"/static-models/{quoted}/" + (f"{sub}/" if sub else "")
            return f"{prefix}{fname}"
    return None


# lod-meta.json 路径 → (索引 mtime_ns, 总字节)。列表接口每次最多 100 个模型，
# 不缓存就是每请求 100 次「解析 JSON + 数百次 stat」。
_LOD_BYTES_CACHE: dict = {}


def static_model_dir(stored_url: str) -> Optional[Path]:
    """把 model_url（百分号编码）解析成磁盘上的父目录；不是 /static-models/ 资源返回 None。

    ★ 为什么必须有它：model_url 存的是 `/static-models/<百分号编码路径>`，直接拼文件系统
      对中文/空格目录**永远不命中** ⇒ 探测产物是否存在的 has_streaming / has_lod 大面积
      假 false（实测 /public 一页 100 条里 102/266 条假 false）。同时收掉"各处手工数
      parent 层数求 project_root"的老问题（本模块 get_project_root 的注释里就记过一次
      因为数错层把文件写到项目外）。
    ★ 只用于**探盘**；对外 URL 仍用原始编码串构造，避免把已入库的 URL 形态改掉。
    """
    u = (stored_url or "").strip()
    if not u.startswith("/static-models/"):
        return None
    rel = urllib.parse.unquote(u[len("/static-models/"):]).replace("\\", "/").strip("/")
    if not rel:
        return None
    return get_models_root() / os.path.dirname(rel)


def resolve_stream_base(model_url: str, stream_url: str):
    """流式/LOD 产物的探盘基址：DB 已记录的流式入口优先，`model_url` 目录兜底。

    ★ 为什么不能只看 model_url：部分模型的 model_url 指向**共享转换目录**
      （如 converted/0fa2d803-.../meta.json），而自己的 lod-meta.json 在同名目录。
      用共享目录探盘会把别人的产物当成自己的，public 接口据此改写 stream_url
      ⇒ 打开看到的是另一个模型（实测丽水/刘祠堂/叁月陶艺/悟空 4 条黑屏）。
    ★ 只在 stream_url 指向**真实存在的 meta.json / lod-meta.json** 时采用；
      .ply 等旧值不参与，保持原"model_url 目录"语义，避免大面积改写。
    ★ 返回的相对目录统一用百分号编码（与入库 URL 形态一致）：DB 里个别 row 存的是
      未编码中文，直接拼进 URL 会被中间件/静态服务 404（实测 curl 未编码=404、编码=200）。
    返回 (fs_dir, 编码相对目录 或 None, 来源 'stream'|'model'|None)。
    """
    s = (stream_url or "").strip()
    if s.startswith("/static-models/") and s.rsplit("/", 1)[-1] in ("meta.json", "lod-meta.json"):
        rel = urllib.parse.unquote(s[len("/static-models/"):]).replace("\\", "/").strip("/")
        if rel and (get_models_root() / rel).is_file():
            d = os.path.dirname(rel)
            return get_models_root() / d, urllib.parse.quote(d, safe="/"), "stream"
    m = (model_url or "").strip()
    d = static_model_dir(m)
    if d is None:
        return None, None, None
    rel = urllib.parse.unquote(m[len("/static-models/"):]).replace("\\", "/").strip("/")
    return d, urllib.parse.quote(rel.rsplit("/", 1)[0] if "/" in rel else "", safe="/"), "model"


def lod_bundle_bytes(model_dir) -> int:
    """分级流式（LOD）包的总字节数：lod-meta.json + 它自己声明的分块文件。

    为什么要单独一个数：DB 的 file_size 是**源包**体积（实测丽水 162.3MB = SOG 束本体），
    而 LOD 通道真正会下载的是 lod-meta.json + 按需取的分块（同目录实测 80.5MB，其中还
    留着源 SOG 的 webp）。两个口径共用一个徽标，用户就会拿源体积去预估 LOD 的加载时长。

    ★ 只统计 filenames 声明的分块（顶层名去重后整目录求和）：filenames 只列各分块的
      meta.json，真正的体量在同级 .webp 纹理里；而模型目录里还混着上一代源产物
      （丽水目录 243.5MB，其中 LOD 包 80.5MB），整目录求和会把包虚高三倍。
      返回 0 表示读不到/解析失败（调用方按"无 LOD 体积"处理，回退显示源体积）。
    """
    try:
        meta = Path(model_dir) / "lod-meta.json"
        if not meta.is_file():
            return 0
        stamp = meta.stat().st_mtime_ns
        key = str(meta)
        hit = _LOD_BYTES_CACHE.get(key)
        if hit and hit[0] == stamp:
            return hit[1]
        data = json.loads(meta.read_text(encoding="utf-8"))
        root = Path(model_dir)
        tops: set = set()
        for rel in data.get("filenames") or []:
            top = str(rel).replace("\\", "/").split("/")[0]
            if top and top not in (".", ".."):
                tops.add(top)
        total = meta.stat().st_size
        for top in sorted(tops):
            p = root / top
            try:
                if p.is_file():
                    total += p.stat().st_size
                elif p.is_dir():
                    for sub in p.rglob("*"):
                        if sub.is_file():
                            total += sub.stat().st_size
            except OSError:
                continue
        if len(_LOD_BYTES_CACHE) > 512:
            _LOD_BYTES_CACHE.clear()
        _LOD_BYTES_CACHE[key] = (stamp, total)
        return total
    except Exception:  # noqa: BLE001 —— 体积只是展示信息，读不到不该影响列表接口
        return 0


def resolve_static_model_url(stored_url: str) -> str:
    """返回能真实命中磁盘文件的 /static-models/ URL。

    - stored_url 指向的文件存在 -> 原样返回；
    - 否则在 models/ 下按文件名递归查找同名文件 -> 返回修正后的 URL（自愈）；
    - 都找不到 -> 退回原值（尽力而为）。
    """
    if not stored_url or not stored_url.startswith("/static-models/"):
        return stored_url
    root = get_models_root()
    rel = urllib.parse.unquote(stored_url[len("/static-models/"):])
    if (root / rel).exists():
        return stored_url
    base = os.path.basename(rel)
    if not base:
        return stored_url
    for dirpath, _dirs, filenames in os.walk(root):
        if base in filenames:
            found_rel = os.path.relpath(os.path.join(dirpath, base), root).replace("\\", "/")
            return f"/static-models/{urllib.parse.quote(found_rel)}"
    return stored_url


async def repair_model_urls() -> int:
    """启动时自愈：扫描 models_3d，把所有指向不存在文件的 model_url 按文件名重新定位并写回。返回修复条数。"""
    root = get_models_root()
    fixed = 0
    async with async_session_maker() as session:
        result = await session.execute(select(Model3D))
        models = result.scalars().all()
        for m in models:
            raw = m.model_url or ""
            if not raw.startswith("/static-models/"):
                continue
            # 已能命中则跳过
            rel = urllib.parse.unquote(raw[len("/static-models/"):])
            if (root / rel).exists():
                continue
            corrected = resolve_static_model_url(raw)
            if corrected != raw:
                m.model_url = corrected
                fixed += 1
        if fixed:
            await session.commit()
    return fixed
