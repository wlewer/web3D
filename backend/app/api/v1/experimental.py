"""
实验性AI 3D生成功能 - 后台管理专用
TODO: 需要实施完整的TripoSR和HuggingFace服务
"""
from fastapi import APIRouter, UploadFile, File, BackgroundTasks, HTTPException, Form, Depends, Request
from fastapi.responses import JSONResponse, FileResponse
import uuid
import asyncio
from pathlib import Path
import logging
import base64
from typing import Optional, Dict
from dotenv import load_dotenv
import os
import json
import shutil
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.services.model_versions import model_versions
from app.core.task_store import get_task_store

logger = logging.getLogger(__name__)

# 加载.env文件（优先使用项目根目录的.env）
project_root = Path(__file__).parent.parent.parent.parent
env_path = project_root / '.env'
if not env_path.exists():
    env_path = Path(__file__).parent.parent.parent / '.env'  # 备用：backend/.env

load_dotenv(env_path, override=True)
logger.info(f"[EXPERIMENTAL] Loaded .env from: {env_path}")
logger.info(f"[EXPERIMENTAL] HUNYUAN3D_MODE={os.getenv('HUNYUAN3D_MODE', 'NOT SET')}")

router = APIRouter(prefix="/experimental", tags=["experimental"])

@router.post("/image-to-stl/upload")
async def upload_image_to_stl(
    file: UploadFile = File(...),
    background_tasks: BackgroundTasks = None
):
    """
    ImageToSTL 图像浮雕转换（模块2：真实可用）
    
    技术原理：图片亮度 -> 高度图 -> 3D浮雕网格
    生成效果：真实的3D浮雕模型（从左侧打光可以看到原始图片）
    """
    task_id = f"imagetostl_{uuid.uuid4().hex[:8]}"
    
    # 保存上传文件
    upload_dir = Path('uploads/experimental')
    upload_dir.mkdir(parents=True, exist_ok=True)
    
    image_path = upload_dir / f"{task_id}_input.png"
    with open(image_path, 'wb') as f:
        f.write(await file.read())
    
    logger.info(f"[EXPERIMENTAL] Received image for ImageToSTL: {image_path}")
    
    # 初始化任务状态
    store = get_task_store()
    await store.set_task(task_id, {
        'status': 'processing',
        'progress': 0,
        'message': '正在启动生成...'
    })
    
    async def imagetostl_process():
        try:
            from app.services.generation.image_to_stl_service import ImageToSTLService
            store = get_task_store()
            
            await store.update_task(task_id, {
                'progress': 10,
                'message': '正在加载图片...'
            })
            
            # 创建服务实例
            service = ImageToSTLService(
                base_height=5.0,
                max_depth=2.0,
                resolution=256
            )
            
            await store.update_task(task_id, {
                'progress': 30,
                'message': '正在生成高度图...'
            })
            
            # 生成3D浮雕模型
            output_path = upload_dir / f"{task_id}_model.glb"
            result = await service.convert(
                image_path=str(image_path),
                output_path=str(output_path),
                output_format='glb'
            )
            
            await store.update_task(task_id, {
                'progress': 90,
                'message': '正在优化模型...'
            })
            
            if result['status'] == 'completed':
                await store.update_task(task_id, {
                    'progress': 100,
                    'status': 'completed',
                    'message': '生成完成！',
                    'glb_path': result['file_path'],
                    'generation_time': result['elapsed_time'],
                    'vertices': result['vertices'],
                    'faces': result['faces'],
                    'file_size': result['file_size']
                })
                logger.info(
                    f"[ImageToSTL] 生成成功: {result['file_path']}, "
                    f"vertices={result['vertices']}, faces={result['faces']}, "
                    f"time={result['elapsed_time']}"
                )
            else:
                await store.update_task(task_id, {
                    'status': 'failed',
                    'message': '生成失败'
                })
                logger.error(f"[ImageToSTL] 生成失败")
                
        except Exception as e:
            logger.error(f"[ImageToSTL] 处理异常: {e}", exc_info=True)
            store = get_task_store()
            await store.update_task(task_id, {
                'status': 'failed',
                'message': f"异常: {str(e)}"
            })
    
    if background_tasks:
        background_tasks.add_task(imagetostl_process)
    else:
        await imagetostl_process()
    
    return JSONResponse({
        'success': True,
        'task_id': task_id,
        'message': '任务已创建，正在生成中...'
    })

@router.post("/triposr/cpu/upload")
async def upload_triposr_cpu(
    file: UploadFile = File(...),
    background_tasks: BackgroundTasks = None
):
    """
    TripoSR CPU版本生成（需要登录）
    
    支持两种模式：
    1. CPU模式 - 使用本地CPU运行TripoSR模型（当前）
    2. Mock模式 - 用于UI测试
    """
    import os
    mode = os.getenv('GENERATION_MODE', 'mock')
    logger.info(f"[EXPERIMENTAL] TripoSR CPU mode: {mode} (from .env)")
    
    task_id = f"triposr_cpu_{uuid.uuid4().hex[:8]}"
    
    # 保存上传文件
    upload_dir = Path('uploads/experimental')
    upload_dir.mkdir(parents=True, exist_ok=True)
    
    image_path = upload_dir / f"{task_id}_input.png"
    with open(image_path, 'wb') as f:
        f.write(await file.read())
    
    logger.info(f"[EXPERIMENTAL] Received image for TripoSR CPU: {image_path}, mode={mode}")
    
    # 初始化任务状态
    store = get_task_store()
    await store.set_task(task_id, {
        'status': 'processing',
        'progress': 0,
        'message': '正在启动生成...'
    })
    
    if mode == 'cpu':
        # CPU模式：使用真实TripoSR模型
        async def cpu_process():
            try:
                from app.services.generation.triposr_cpu_service import get_triposr_cpu
                store = get_task_store()
                
                await store.update_task(task_id, {
                    'progress': 10,
                    'message': '正在加载模型...'
                })
                
                # 获取CPU引擎
                engine = get_triposr_cpu()
                
                await store.update_task(task_id, {
                    'progress': 30,
                    'message': '正在预处理图片...'
                })
                
                # 生成3D模型
                output_path = upload_dir / f"{task_id}_model.glb"
                result = await engine.generate(
                    image_path=str(image_path),
                    output_path=str(output_path)
                )
                
                await store.update_task(task_id, {
                    'progress': 90,
                    'message': '正在优化模型...'
                })
                
                if result['success']:
                    await store.update_task(task_id, {
                        'progress': 100,
                        'status': 'completed',
                        'message': '生成完成！',
                        'glb_path': result['output_path'],
                        'generation_time': result['generation_time']
                    })
                    logger.info(f"[CPU] TripoSR生成成功: {result['output_path']}, 耗时: {result['generation_time']:.2f}秒")
                else:
                    await store.update_task(task_id, {
                        'status': 'failed',
                        'message': f"生成失败: {result.get('error', '未知错误')}"
                    })
                    logger.error(f"[CPU] TripoSR生成失败: {result.get('error')}")
                    
            except Exception as e:
                logger.error(f"[CPU] TripoSR处理异常: {e}")
                store = get_task_store()
                await store.update_task(task_id, {
                    'status': 'failed',
                    'message': f"异常: {str(e)}"
                })
        
        if background_tasks:
            background_tasks.add_task(cpu_process)
        else:
            await cpu_process()
    else:
        # Mock模式：模拟进度（保持原有逻辑）
        async def mock_process():
            import time
            store = get_task_store()
            await asyncio.sleep(1)
            await store.update_task(task_id, {
                'progress': 20,
                'message': '正在预处理图片...'
            })
            
            await asyncio.sleep(1)
            await store.update_task(task_id, {
                'progress': 40,
                'message': '正在进行3D重建...'
            })
            
            await asyncio.sleep(1)
            await store.update_task(task_id, {
                'progress': 70,
                'message': '正在生成网格...'
            })
            
            await asyncio.sleep(1)
            await store.update_task(task_id, {
                'progress': 90,
                'message': '正在优化模型...'
            })
            
            await asyncio.sleep(1)
            await store.update_task(task_id, {
                'progress': 100,
                'status': 'completed',
                'message': '生成完成！'
            })
            
            # 复制示例GLB文件
            possible_paths = [
                Path(__file__).parent.parent.parent.parent.parent / 'src' / 'hunyuan3d' / 'assets' / '1.glb',
                Path('backend/assets/example.glb'),
                Path('assets/example.glb'),
                Path(__file__).parent.parent.parent.parent / 'assets' / 'example.glb',
                Path('backend/uploads/generation/mock_1776604333/white_mesh.glb'),
            ]
            
            example_glb = None
            for path in possible_paths:
                if path.exists():
                    example_glb = path
                    logger.info(f"[EXPERIMENTAL] Found example GLB at: {path} (size: {path.stat().st_size} bytes)")
                    break
            
            if example_glb:
                output_glb = upload_dir / f"{task_id}_model.glb"
                import shutil
                shutil.copy2(example_glb, output_glb)
                await store.update_task(task_id, {'glb_path': str(output_glb)})
                logger.info(f"[EXPERIMENTAL] Copied example GLB to: {output_glb}")
            else:
                logger.warning("[EXPERIMENTAL] No example GLB found, creating valid minimal GLB")
                import struct
                import json
                output_glb = upload_dir / f"{task_id}_model.glb"
                        
                # 创建有效的最小GLB（包含一个简单的立方体几何）
                vertices = [
                    -0.5, -0.5, -0.5,   0.5, -0.5, -0.5,   0.5,  0.5, -0.5,  -0.5,  0.5, -0.5,
                    -0.5, -0.5,  0.5,   0.5, -0.5,  0.5,   0.5,  0.5,  0.5,  -0.5,  0.5,  0.5,
                ]
                normals = [0.0, 0.0, 1.0] * 8
                indices = [
                    0, 1, 2,  0, 2, 3,  4, 6, 5,  4, 7, 6,
                    3, 2, 6,  3, 6, 7,  0, 5, 1,  0, 4, 5,
                    1, 5, 6,  1, 6, 2,  0, 3, 7,  0, 7, 4,
                ]
                        
                indices_bytes = struct.pack('<' + 'I' * len(indices), *indices)
                vertices_bytes = struct.pack('<' + 'f' * len(vertices), *vertices)
                normals_bytes = struct.pack('<' + 'f' * len(normals), *normals)
                        
                bin_padding = (4 - (len(indices_bytes) + len(vertices_bytes) + len(normals_bytes)) % 4) % 4
                        
                gltf_json = {
                    "asset": {"version": "2.0"},
                    "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
                    "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "mode": 4}]}],
                    "accessors": [
                        {"bufferView": 0, "componentType": 5126, "count": 8, "type": "VEC3", "max": [0.5, 0.5, 0.5], "min": [-0.5, -0.5, -0.5]},
                        {"bufferView": 1, "componentType": 5126, "count": 8, "type": "VEC3"},
                        {"bufferView": 2, "componentType": 5123, "count": 36, "type": "SCALAR"}
                    ],
                    "bufferViews": [
                        {"buffer": 0, "byteOffset": 0, "byteLength": len(vertices_bytes)},
                        {"buffer": 0, "byteOffset": len(vertices_bytes), "byteLength": len(normals_bytes)},
                        {"buffer": 0, "byteOffset": len(vertices_bytes) + len(normals_bytes), "byteLength": len(indices_bytes)},
                    ],
                    "buffers": [{"byteLength": len(vertices_bytes) + len(normals_bytes) + len(indices_bytes) + bin_padding}]
                }
                        
                json_bytes = json.dumps(gltf_json, separators=(',', ':')).encode('utf-8')
                json_padding = (4 - len(json_bytes) % 4) % 4
                json_bytes_padded = json_bytes + b' ' * json_padding
                bin_data = vertices_bytes + normals_bytes + indices_bytes + b'\x00' * bin_padding
                total_length = 12 + (8 + len(json_bytes_padded)) + (8 + len(bin_data))
                        
                minimal_glb = bytearray()
                minimal_glb.extend(b'glTF')
                minimal_glb.extend(struct.pack('<I', 2))
                minimal_glb.extend(struct.pack('<I', total_length))
                minimal_glb.extend(struct.pack('<I', len(json_bytes_padded)))
                minimal_glb.extend(b'JSON')
                minimal_glb.extend(json_bytes_padded)
                minimal_glb.extend(struct.pack('<I', len(bin_data)))
                minimal_glb.extend(b'BIN\x00')
                minimal_glb.extend(bin_data)
                        
                output_glb.write_bytes(bytes(minimal_glb))
                await store.update_task(task_id, {'glb_path': str(output_glb)})
                logger.info(f"[EXPERIMENTAL] Created valid minimal GLB at: {output_glb} ({len(minimal_glb)} bytes)")
        
        if background_tasks:
            background_tasks.add_task(mock_process)
        else:
            await mock_process()
    
    return {
        'task_id': task_id,
        'status': 'processing',
        'message': '生成任务已提交，请在后台查看进度'
    }


@router.post("/huggingface/upload")
async def upload_huggingface(
    file: UploadFile = File(...),
    version: str = Form(default="hy-3d-3.0", alias="model_version"),
    # ---- 多视角图片支持（仅专业版3.1） ----
    multi_view_left: Optional[UploadFile] = File(None, alias="multi_view_images[left]"),
    multi_view_right: Optional[UploadFile] = File(None, alias="multi_view_images[right]"),
    multi_view_back: Optional[UploadFile] = File(None, alias="multi_view_images[back]"),
    multi_view_top: Optional[UploadFile] = File(None, alias="multi_view_images[top]"),
    multi_view_bottom: Optional[UploadFile] = File(None, alias="multi_view_images[bottom]"),
    multi_view_left_front: Optional[UploadFile] = File(None, alias="multi_view_images[left_front]"),
    multi_view_right_front: Optional[UploadFile] = File(None, alias="multi_view_images[right_front]"),
    enable_pbr: Optional[bool] = Form(None),
    background_tasks: BackgroundTasks = None,
    db: AsyncSession = Depends(get_db),
    current_user = Depends(get_current_user)
):
    """
    HuggingFace API生成 - 对接腾讯混元3D云端API（需要登录）
    
    技术文档：https://cloud.tencent.com.cn/document/product/1823/130082
    支持模型：
    - hy-3d-3.0: 标准版（默认）
    - hy-3d-3.1: 专业版  
    - HY-3D-Express: 极速版（即将开放）
    
    特点：云端GPU推理，无需本地GPU，按量付费
    
    多视角图片支持（hy-3d-3.1专业版）：
    - front（主图）：通过 file 参数上传
    - left/right/back/top/bottom/left_front/right_front（多视角）：通过 multi_view_images[view_key] 参数上传
    - 需设置 enable_pbr=true 开启PBR材质
    - top/bottom/left_front/right_front 仅专业版3.1支持
    """
    import os
    from app.services.generation.hunyuan3d_cloud_service import get_hunyuan3d_cloud
    from app.services.quota_service import QuotaService
    
    task_id = f"hunyuan_cloud_{uuid.uuid4().hex[:8]}"
    
    # 收集多视角图片（支持8个视角）
    multi_view_files = {}
    if multi_view_left:
        multi_view_files['left'] = multi_view_left
    if multi_view_right:
        multi_view_files['right'] = multi_view_right
    if multi_view_back:
        multi_view_files['back'] = multi_view_back
    if multi_view_top:
        multi_view_files['top'] = multi_view_top
    if multi_view_bottom:
        multi_view_files['bottom'] = multi_view_bottom
    if multi_view_left_front:
        multi_view_files['left_front'] = multi_view_left_front
    if multi_view_right_front:
        multi_view_files['right_front'] = multi_view_right_front
    
    if multi_view_files:
        logger.info(f"[EXPERIMENTAL] 检测到多视角图片: {list(multi_view_files.keys())}")
    
    # 从配置驱动模块读取版本模式（支持逐版本覆盖）
    generation_mode = model_versions.get_mode(version)
    logger.info(f"[EXPERIMENTAL] Hunyuan3D mode: {generation_mode} (version={version})")
    
    # Mock模式：直接返回示例模型，不调用腾讯API
    if generation_mode == 'mock':
        return await _handle_mock_generation(task_id, file, version, current_user, db)
    
    # Cloud模式：调用腾讯混元3D API
    return await _handle_cloud_generation(
        task_id, file, version, current_user, db, background_tasks,
        multi_view_files=multi_view_files,
        enable_pbr=enable_pbr
    )


@router.get("/task/{task_id}")
async def get_task_status(task_id: str):
    """查询任务状态"""
    store = get_task_store()
    task_data = await store.get_task(task_id)
    logger.info(f"[EXPERIMENTAL] Query task: {task_id}, exists={task_data is not None}")
    if task_data is None:
        logger.warning(f"[EXPERIMENTAL] Task not found: {task_id}")
        raise HTTPException(status_code=404, detail='Task not found')
    
    return task_data


def _load_history_tasks() -> list:
    """从 models/opensplat/_logs/tasks_meta.json 加载历史任务元数据（持久化，重启不丢）。

    委托给 app.core.task_store.load_history_tasks 统一实现。
    """
    try:
        from app.core.task_store import load_history_tasks
        return load_history_tasks()
    except Exception as e:
        logger.warning(f"[EXPERIMENTAL] 读取历史任务元数据失败: {e}")
        return []


@router.get("/tasks")
async def list_tasks(limit: int = 100, offset: int = 0, engine: str = ''):
    """列出所有任务（按创建时间倒序），可按 engine 过滤。

    合并三类来源（优先级从高到低，后者补充前者）：
      1. task_store 实时任务（内存/Redis）
      2. 历史任务元数据（models/opensplat/_logs/tasks_meta.json，持久化）
      3. 磁盘 _logs/*.log 兜底：若某日志文件无对应任务元数据，自动生成兜底任务，
         保证「日志列表」总能显示磁盘上真实存在的训练日志（根因修复：
         原仅依赖内存/历史，未持久化的任务重启后日志页查不到）。
    engine: 可选过滤，如 'opensplat' / 'hunyuan3d'；空则返回全部。
    """
    store = get_task_store()
    try:
        live_tasks = await store.list_tasks(limit=1000, offset=0)
    except Exception as e:
        logger.warning(f"[EXPERIMENTAL] list_tasks 不支持，降级返回空: {e}")
        live_tasks = []
    # 合并历史任务（避免重复：task_id 已存在的跳过）
    history = _load_history_tasks()
    seen = {t.get('task_id') or t.get('uid') for t in live_tasks}
    for h in history:
        tid = h.get('task_id') or h.get('uid')
        if tid and tid not in seen:
            live_tasks.append(h)
            seen.add(tid)
    # 兜底：扫描磁盘 _logs/*.log，生成缺失的兜底任务，保证日志列表不漏显示
    if engine in ('', 'opensplat'):
        for log_task in _scan_disk_log_tasks():
            tid = log_task.get('task_id') or log_task.get('uid')
            if tid and tid not in seen:
                live_tasks.append(log_task)
                seen.add(tid)
    if engine:
        live_tasks = [t for t in live_tasks if str(t.get('engine', '')) == engine]
    # 按创建时间倒序（无 created_at 的按日志 mtime 兜底）
    live_tasks.sort(key=lambda t: t.get('created_at') or t.get('_log_mtime', ''), reverse=True)
    total = len(live_tasks)
    return {"total": total, "tasks": live_tasks[offset: offset + limit]}


def _scan_disk_log_tasks() -> list:
    """扫描 models/opensplat/_logs/*.log，为没有任务元数据的日志生成兜底任务。

    兜底任务字段：uid/task_id、engine=opensplat、status=unknown（仅表示日志存在，
    状态未知，前端可显示日志但无进度）、created_at 用日志 mtime 兜底。
    这样即便任务从未持久化，重启后日志列表也能显示磁盘上的真实日志。
    """
    root = Path(__file__).resolve().parents[4]
    log_dir = root / 'models' / 'opensplat' / '_logs'
    if not log_dir.exists():
        return []
    import time as _time
    import re as _re
    tasks = []
    for log_file in log_dir.glob('*.log'):
        uid = log_file.stem
        if uid in ('tasks_meta',):
            continue
        mtime = log_file.stat().st_mtime
        # 尝试从日志头部解析设备与迭代数，避免兜底任务信息全空
        device = None
        iters = None
        try:
            with open(log_file, encoding='utf-8', errors='replace') as _lf:
                head = ''.join([_lf.readline() for _ in range(40)])
            _dm = _re.search(r'(CPU|GPU|CUDA|device[=:\s]+(\w+))', head, _re.IGNORECASE)
            if _dm:
                device = (_dm.group(2) or _dm.group(1)).upper()
            _im = _re.search(r'(?:iters|迭代|steps?)\D{0,10}(\d+)', head, _re.IGNORECASE)
            if _im:
                iters = int(_im.group(1))
        except Exception:
            pass
        tasks.append({
            'task_id': uid,
            'uid': uid,
            'engine': 'opensplat',
            'status': 'unknown',
            'message': '检测到磁盘日志文件（历史/未持久化任务），仅展示日志',
            'created_at': _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime(mtime)),
            '_log_mtime': _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime(mtime)),
            'has_log': True,
            'log_size': log_file.stat().st_size,
            'device': device,
            'iters': iters,
        })
    return tasks



def _read_log_file(log_file: Path, offset_lines: int = 0, max_chars: int = 40000) -> dict:
    """读取日志文件，支持从指定行偏移开始、限制返回字符数。返回结构化结果。"""
    if not log_file.exists():
        return {'found': False}
    try:
        with open(log_file, encoding='utf-8', errors='replace') as f:
            all_lines = f.readlines()
        total_lines = len(all_lines)
        # 从 offset_lines 开始
        lines = all_lines[offset_lines:]
        content = ''.join(lines)
        # 截断到 max_chars
        truncated = len(content) > max_chars
        content = content[-max_chars:]
        # 结构化提炼关键指标（ai 模块在 vendors/openSplat/ai/，需加入 sys.path）
        try:
            import sys as _sys
            opensplat_dir = Path(__file__).resolve().parents[4] / 'vendors' / 'openSplat'
            if str(opensplat_dir) not in _sys.path:
                _sys.path.insert(0, str(opensplat_dir))
            from ai.log_parser import analyze_training_log
            metrics = analyze_training_log(content)
        except Exception as _pe:
            logger.warning(f"[EXPERIMENTAL] 日志提炼失败: {_pe}")
            metrics = {}
        return {
            'found': True,
            'log': content,
            'size': len(content),
            'total_lines': total_lines,
            'offset_lines': offset_lines,
            'truncated': truncated,
            'metrics': metrics,
        }
    except Exception as e:
        logger.error(f"[EXPERIMENTAL] 读取日志失败: {e}")
        return {'found': False, 'error': str(e)}


@router.get("/task/{task_id}/log")
async def get_task_log(task_id: str, offset: int = 0, limit: int = 2000):
    """读取指定任务的训练日志（若存在）。

    - offset: 跳过多少行（分页加载）
    - limit: 返回的最大字符数（防超长日志一次传输过大）
    返回结构化提炼指标（metrics），供前端展示关键数据。
    """
    # 日志文件约定：models/opensplat/_logs/<task_id>.log
    root = Path(__file__).resolve().parents[4]
    log_dir = root / 'models' / 'opensplat' / '_logs'
    log_file = log_dir / f"{task_id}.log"
    res = _read_log_file(log_file, offset_lines=offset, max_chars=limit)
    if res.get('found'):
        res['task_id'] = task_id
        return res
    # 也检查上传目录下的日志
    alt = root / 'models' / 'opensplat' / f"{task_id}.log"
    res2 = _read_log_file(alt, offset_lines=offset, max_chars=limit)
    if res2.get('found'):
        res2['task_id'] = task_id
        return res2
    return {"task_id": task_id, "found": False, "log": "", "size": 0,
            "total_lines": 0, "metrics": {}, "error": "no log file"}


def _enforce_log_retention(max_logs: int = 50):
    """日志保留策略：_logs/ 下日志文件超过 max_logs 时，删除最旧的。

    保留 tasks_meta.json 等非 .log 文件。
    """
    try:
        root = Path(__file__).resolve().parents[4]
        log_dir = root / 'models' / 'opensplat' / '_logs'
        if not log_dir.exists():
            return
        logs = sorted(log_dir.glob('*.log'), key=lambda f: f.stat().st_mtime)
        if len(logs) > max_logs:
            for old in logs[: len(logs) - max_logs]:
                try:
                    old.unlink()
                    logger.info(f"[EXPERIMENTAL] 日志保留策略：清理旧日志 {old.name}")
                except Exception as e:
                    logger.warning(f"[EXPERIMENTAL] 清理日志 {old.name} 失败: {e}")
    except Exception as e:
        logger.warning(f"[EXPERIMENTAL] 日志保留策略执行失败: {e}")


@router.get("/opensplat/models")
async def list_opensplat_models(limit: int = 100, offset: int = 0, show_checkpoints: bool = False):
    """列出所有已生成的 OpenSplat 模型（扫描 models/opensplat/*.ply）。

    每个模型含：文件名、大小、修改时间（视为生成完成时间）、预览 URL。
    若任务元数据存在（task_store 实时 或 tasks_meta.json 历史），会附带开始/结束时间。
    过滤规则：
      - 排除占位模型（大小接近 987088 字节 = mock 占位）
      - 默认排除精修中间检查点（文件名含步数后缀 _NNNN），需 show_checkpoints=True 才显示
    """
    root = Path(__file__).resolve().parents[4]
    opensplat_dir = root / 'models' / 'opensplat'
    import time as _time
    import re
    # 加载历史任务元数据（持久化）
    history_tasks = {t.get('uid') or t.get('task_id'): t for t in _load_history_tasks()}
    store = get_task_store()
    models = []
    if opensplat_dir.exists():
        for f in opensplat_dir.glob('*.ply'):
            # 跳过临时文件
            if f.name.startswith('_') or f.name.startswith('.'):
                continue
            try:
                mtime = f.stat().st_mtime
                size = f.stat().st_size
                uid = f.stem
                # 过滤占位模型（mock 占位大小 987088 字节 ± 5%）
                if abs(size - 987088) / 987088 < 0.05:
                    continue

                # ★ 默认过滤精修中间检查点（文件名模式：xxx_NNNN，NNNN 为纯数字步数）
                #   例如：opensplat_1ca090cd_700.ply, opensplat_1ca090cd_1400.ply 等
                #   这些是训练过程的中间产物，不应污染主列表
                is_checkpoint = bool(re.match(r'.+_\d{3,}$', f.stem))
                if is_checkpoint and not show_checkpoints:
                    continue

                item = {
                    'uid': uid,
                    'name': f.name,
                    'size': size,
                    'size_mb': round(size / 1048576, 2),
                    'modified_at': _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime(mtime)),
                    'modified_ts': int(mtime),
                    'result_url': f'/static-models/opensplat/{f.name}',
                    'is_checkpoint': is_checkpoint,  # ★ 标记是否为中间检查点
                }
                # ★ v1.3：检测该模型是否具备精修条件（meta.json 指向原图/COLMAP，且 work_dir 仍存）
                #   条件：meta.json 存在 且 meta.source_work_dir 指向的 _work_<...>/nerf_project/sparse/0/cameras.bin 存在
                meta_json_path = opensplat_dir / f'{uid}.meta.json'
                _can_refine = False
                _refine_reason = '原图/COLMAP 不可用'
                _meta = {}
                if meta_json_path.exists():
                    try:
                        with open(meta_json_path, 'r', encoding='utf-8') as _mf:
                            _meta = json.load(_mf)
                        _src_work = _meta.get('source_work_dir') or ''
                        if _src_work:
                            _cam_file = opensplat_dir / _src_work / 'nerf_project' / 'sparse' / '0' / 'cameras.bin'
                            if _cam_file.exists():
                                _can_refine = True
                                _refine_reason = '可精修（原图已保留）'
                            else:
                                _refine_reason = f'source_work_dir={_src_work} 但 cameras.bin 已丢失'
                        else:
                            _refine_reason = 'meta.json 缺少 source_work_dir'
                    except Exception as _e:
                        _refine_reason = f'meta.json 解析失败: {_e}'
                else:
                    # meta.json 缺失 → 退化日志：原 pipeline 会用 uid 匹配或 _work_* 扫描兜底
                    _refine_reason = 'meta.json 缺失（v1.3 前产物），原图/COLMAP 可能已无法定位'
                item['can_refine'] = _can_refine
                item['refine_reason'] = _refine_reason
                # v1.3：附带 meta 历程信息（来源/步数），供前端展示"模型整个历程"
                item['meta'] = {
                    'source_work_dir': _meta.get('source_work_dir') or '',
                    'refine_source_ply': _meta.get('refine_source_ply') or '',
                    'source_step': _meta.get('source_step'),
                    'refine_iters': _meta.get('refine_iters'),
                    'final_step': _meta.get('final_step'),
                    'train_iters': _meta.get('train_iters'),
                }
                # 关联任务元数据：优先历史持久化，其次 task_store 实时
                task = history_tasks.get(uid) or history_tasks.get(f"opensplat_{uid}")
                if not task:
                    try:
                        task = await store.get_task(f"opensplat_{uid}") or await store.get_task(uid)
                    except Exception:
                        task = None
                if task:
                    item['task'] = {
                        'status': task.get('status'),
                        'task_type': task.get('task_type') or ('refine' if task.get('refine') else 'train'),
                        'created_at': task.get('created_at'),
                        'started_at': task.get('started_at'),
                        'finished_at': task.get('finished_at'),
                        'message': task.get('message'),
                        'device': task.get('device'),
                        'iters': task.get('iters') or task.get('refine_iters'),
                        'ai': task.get('ai'),
                        'source_ply': task.get('source_ply'),
                        # v1.3：精修质量门禁指标（SSIM/高斯 before→after / effective），供列表/历程展示
                        'metrics': task.get('metrics'),
                    }
                else:
                    # ★ 无关联任务时，按文件名模式推断类型（精修中间产物/检查点）
                    _fname = f.stem.lower()
                    _inferred = 'train'
                    if _fname.startswith('refine') or _fname.startswith('refined'):
                        _inferred = 'refine'
                    elif '_' in _fname and any(c.isdigit() for c in _fname.rsplit('_', 1)[-1]):
                        # opensplat_xxx_7000 / opensplat_xxx_6650 等带步数后缀 → 精修检查点
                        _inferred = 'refine'
                    item['task'] = {
                        'status': None,
                        'task_type': _inferred,
                        'device': None,
                        'iters': None,
                        'ai': None,
                    }
                models.append(item)
            except Exception as e:
                logger.warning(f"[EXPERIMENTAL] 读取模型 {f.name} 失败: {e}")
    models.sort(key=lambda m: m.get('modified_ts', 0), reverse=True)
    return {"total": len(models), "models": models[offset: offset + limit]}


@router.post("/opensplat/open-dir")
async def open_opensplat_dir():
    """打开 OpenSplat 模型文件所在目录（方便用户手动删除冗余 .ply 文件）。
    
    Windows: 使用 explorer /select 打开目录并选中
    Linux/macOS: 使用 xdg-open/open 打开目录
    """
    import platform
    import subprocess
    
    root = Path(__file__).resolve().parents[4]
    opensplat_dir = root / 'models' / 'opensplat'
    
    if not opensplat_dir.exists():
        os.makedirs(opensplat_dir, exist_ok=True)
    
    system = platform.system()
    try:
        if system == 'Windows':
            # Windows: 直接打开文件夹
            subprocess.run(['explorer', str(opensplat_dir)], check=False, timeout=5)
        elif system == 'Linux':
            subprocess.run(['xdg-open', str(opensplat_dir)], check=False, timeout=5)
        elif system == 'Darwin':
            subprocess.run(['open', str(opensplat_dir)], check=False, timeout=5)
        else:
            return {"ok": False, "error": f"不支持的操作系统: {system}"}
        return {"ok": True, "path": str(opensplat_dir)}
    except Exception as e:
        return {"ok": False, "error": str(e)}


@router.post("/opensplat/models/import")
async def import_opensplat_model(
    request: Request,
):
    """将精修/生成的 PLY 模型一键导入模型库（官网绑定用）。

    接收 JSON：
      - name: 目标文件名（如 refined_1234567890.ply）
      - source_url: 源 PLY 的 URL 或相对路径
      - refine_rounds: 精修轮数（可选，用于标记）

    逻辑：从 static-models/opensplat/ 复制一份到 models/opensplat/ 作为正式入库模型，
          返回入库后的模型信息。若源文件不存在则返回 400。
    """
    try:
        data = await request.json()
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"请求体必须是 JSON: {e}")

    name = data.get('name', '')
    source_url = data.get('source_url', '')

    if not source_url:
        raise HTTPException(status_code=400, detail="缺少 source_url")

    # 解析源文件路径
    root = Path(__file__).resolve().parents[4]
    opensplat_dir = root / 'models' / 'opensplat'
    static_dir = root / 'backend' / 'static' / 'static-models' / 'opensplat'

    # source_url 可能是完整 URL 或相对路径
    src_path = None
    if source_url.startswith('/static-models/opensplat/'):
        fname = source_url.replace('/static-models/opensplat/', '')
        candidate = static_dir / fname
        if candidate.exists():
            src_path = candidate
    if not src_path and source_url.startswith('http'):
        # 从 URL 提取文件名
        fname = source_url.rsplit('/', 1)[-1]
        candidate = opensplat_dir / fname
        if candidate.exists():
            src_path = candidate
    if not src_path:
        # 直接当文件名在 opensplat_dir 中查找
        fname = source_url.rsplit('/', 1)[-1]
        for d in [static_dir, opensplat_dir]:
            c = d / fname
            if c.exists():
                src_path = c
                break

    if not src_path or not src_path.exists():
        raise HTTPException(status_code=404, detail=f"源模型文件不存在: {source_url}")

    # 确定目标名称
    target_name = name or f"library_{src_path.stem}.ply"
    target_path = opensplat_dir / target_name

    # 避免覆盖已有文件
    if target_path.exists():
        base, ext = os.path.splitext(target_name)
        counter = 1
        while target_path.exists():
            target_name = f"{base}_{counter}{ext}"
            target_path = opensplat_dir / target_name
            counter += 1

    # 复制到模型库
    shutil.copy2(src_path, target_path)
    size = target_path.stat().st_size

    logger.info(f"[EXPERIMENTAL] 模型导入: {src_path} → {target_path} ({size} bytes)")

    return {
        "success": True,
        "name": target_name,
        "uid": target_path.stem,
        "size_mb": round(size / 1048576, 2),
        "result_url": f"/static-models/opensplat/{target_name}",
        "refine_rounds": data.get('refine_rounds', 0),
        "message": "已导入模型库",
    }


@router.delete("/opensplat/models/{uid}")
async def delete_opensplat_model(uid: str):
    """删除单个 OpenSplat 模型文件（.ply）。

    同时清理关联的元数据（如果存在）。
    """
    import re
    root = Path(__file__).resolve().parents[4]
    opensplat_dir = root / 'models' / 'opensplat'

    # 安全检查：防止路径穿越
    safe_uid = Path(uid).stem if uid else ''
    if not safe_uid or safe_uid != uid or '/' in uid or '\\' in uid:
        raise HTTPException(status_code=400, detail="无效的模型标识")

    # 查找匹配的 .ply 文件（精确匹配 stem 或完整文件名）
    target_file = None
    if opensplat_dir.exists():
        for f in opensplat_dir.glob('*.ply'):
            if f.stem == safe_uid or f.name == uid:
                target_file = f
                break

    if not target_file or not target_file.exists():
        raise HTTPException(status_code=404, detail=f"模型文件不存在: {uid}")

    try:
        size_mb = round(target_file.stat().st_size / 1048576, 2)
        target_file.unlink()
        logger.info(f"[EXPERIMENTAL] 删除模型: {target_file.name} ({size_mb} MB)")
        return {"success": True, "deleted": target_file.name, "size_mb": size_mb}
    except Exception as e:
        logger.error(f"[EXPERIMENTAL] 删除模型失败: {uid} - {e}")
        raise HTTPException(status_code=500, detail=f"删除失败: {e}")


@router.post("/opensplat/models/cleanup-checkpoints")
async def cleanup_old_checkpoints(
    request: Request,
    days: int = 7,
):
    """批量清理 N 天前的精修中间检查点文件。

    只删除文件名匹配 `*_NNNN.ply`（步数后缀）且修改时间超过指定天数的文件。
    默认保留 7 天内的检查点。
    """
    import re, time as _time
    try:
        data = await request.json()
        if isinstance(data, dict) and 'days' in data:
            days = int(data.get('days', 7))
    except Exception:
        pass

    if days < 1:
        days = 1

    root = Path(__file__).resolve().parents[4]
    opensplat_dir = root / 'models' / 'opensplat'
    cutoff_ts = _time.time() - (days * 86400)

    deleted = []
    preserved = []

    if opensplat_dir.exists():
        for f in opensplat_dir.glob('*.ply'):
            # 只处理检查点文件（*_NNNN.ply 模式）
            if not re.match(r'.+_\d{3,}\.ply$', f.name):
                continue
            try:
                mtime = f.stat().st_mtime
                if mtime < cutoff_ts:
                    size = f.stat().st_size
                    f.unlink()
                    deleted.append({"name": f.name, "size_mb": round(size / 1048576, 2)})
                    logger.info(f"[EXPERIMENTAL] 清理旧检查点: {f.name}")
                else:
                    preserved.append(f.name)
            except Exception as e:
                logger.warning(f"[EXPERIMENTAL] 清理检查点失败 {f.name}: {e}")

    total_freed = sum(d.get('size_mb', 0) for d in deleted)
    logger.info(f"[EXPERIMENTAL] 检查点清理完成: 删除 {len(deleted)} 个, 释放 {total_freed:.1f} MB, 保留 {len(preserved)} 个")
    return {
        "success": True,
        "deleted_count": len(deleted),
        "preserved_count": len(preserved),
        "total_freed_mb": round(total_freed, 2),
        "days_threshold": days,
        "deleted": deleted[:20],  # 最多返回前 20 条详情
    }


@router.post("/llm/test")
async def test_llm_connection(provider: str = Form('auto'), db: AsyncSession = Depends(get_db)):
    """测试 LLM 大模型连通性（阿里百炼 / DeepSeek）。

    优先使用数据库动态配置（ApiKeyConfig），未配置时回退 .env。
    返回各供应商的测试结果与可用状态。用于前端「AI 模型训练」面板验证配置。
    """
    from app.config import settings
    from app.services.llm.llm_client import LLMClient
    from app.services.llm.config_loader import load_llm_config

    # 从 DB 动态加载配置（DB 优先，.env 兜底）
    cfg = await load_llm_config(db)
    results = {}
    candidates = []

    def _add(provider_name, api_key, base_url, model):
        if api_key and base_url and model:
            candidates.append((provider_name, LLMClient(
                api_key, base_url, model, provider=provider_name)))

    if provider in ('auto', 'aliyun'):
        _add('aliyun', cfg.aliyun_api_key, cfg.aliyun_base_url, cfg.aliyun_model)
    if provider in ('auto', 'deepseek'):
        _add('deepseek', cfg.deepseek_api_key, cfg.deepseek_base_url, cfg.deepseek_model)

    if not candidates:
        return {"ok": False, "message": "未配置任何 LLM 供应商（请在系统设置-API密钥中配置）", "results": {}}

    async def _probe(name, client):
        msg = [{'role': 'user', 'content': '回复 OK 两个字'}]
        content = await client.chat(msg, max_tokens=20, timeout=15)
        return content is not None

    for name, client in candidates:
        try:
            ok = await _probe(name, client)
            results[name] = {
                'ok': ok,
                'model': client.model,
                'base_url': client.base_url,
                'message': '连通正常' if ok else '调用失败（可能配额不足或 key 无效）',
            }
        except Exception as e:
            results[name] = {'ok': False, 'model': client.model, 'message': str(e)}
        finally:
            await client.close()

    any_ok = any(r.get('ok') for r in results.values())
    return {"ok": any_ok, "message": "至少一个模型可用" if any_ok else "所有模型均不可用", "results": results}


async def _handle_mock_generation(
    task_id: str,
    file: UploadFile,
    version: str,
    current_user,
    db: AsyncSession
):
    """Mock模式：返回示例模型，用于开发测试"""
    from app.services.quota_service import QuotaService

    upload_dir = Path('uploads/experimental')
    upload_dir.mkdir(parents=True, exist_ok=True)

    # 保存上传文件（仅用于记录）
    image_path = upload_dir / f"{task_id}_input.png"
    with open(image_path, 'wb') as f:
        f.write(await file.read())

    logger.info(f"[EXPERIMENTAL] Mock mode: received image {image_path}")

    # 初始化任务状态
    store = get_task_store()
    await store.set_task(task_id, {
        'status': 'processing',
        'progress': 0,
        'message': f'[Mock] 正在生成3D模型... [模型: {version}]',
        'user_id': str(current_user.id)
    })
    logger.info(f"[EXPERIMENTAL] Task created: {task_id}")

    async def mock_process():
        try:
            store = get_task_store()
            # 模拟进度更新
            for progress in [10, 30, 50, 70, 90, 100]:
                await asyncio.sleep(1)  # 每秒更新一次
                msg = f'[Mock] 生成中... {progress}%' if progress < 100 else '[Mock] 生成完成！'
                await store.update_task(task_id, {
                    'progress': progress,
                    'message': msg
                })

            # 使用示例GLB文件
            example_glb = Path(__file__).parent.parent.parent.parent / 'assets' / 'example.glb'

            # 如果示例文件不存在，尝试其他可能的路径
            if not example_glb.exists():
                alternative_paths = [
                    Path('backend/assets/example.glb'),
                    Path('assets/example.glb'),
                    Path(__file__).parent.parent.parent.parent / 'assets' / 'example_model.glb',
                ]
                for alt_path in alternative_paths:
                    if alt_path.exists():
                        example_glb = alt_path
                        break

            # 如果还是找不到，创建一个简单的GLB
            if not example_glb.exists():
                logger.warning(f"[EXPERIMENTAL] Example GLB not found, creating placeholder")
                # 创建一个最小的有效GLB文件（空场景）
                output_path = upload_dir / f"{task_id}_model.glb"
                # GLB文件最小结构：12字节header + 空chunk
                minimal_glb = bytes([
                    0x67, 0x6C, 0x54, 0x46,  # magic: "glTF"
                    0x02, 0x00, 0x00, 0x00,  # version: 2
                    0x0C, 0x00, 0x00, 0x00,  # length: 12 bytes
                ])
                output_path.write_bytes(minimal_glb)
                await store.update_task(task_id, {'glb_path': str(output_path)})
                logger.info(f"[EXPERIMENTAL] Created minimal GLB placeholder: {output_path}")
            else:
                # 复制示例文件
                output_path = upload_dir / f"{task_id}_model.glb"
                import shutil
                shutil.copy2(example_glb, output_path)
                await store.update_task(task_id, {'glb_path': str(output_path)})
                logger.info(f"[EXPERIMENTAL] Copied example GLB: {example_glb} -> {output_path}")

            await store.update_task(task_id, {
                'status': 'completed',
                'generation_time': 6.0
            })

            # 记录API调用成功（仅统计）
            quota_service = QuotaService(db)
            await quota_service.record_api_call(current_user.id, success=True)

            logger.info(f"[EXPERIMENTAL] Mock generation completed: {output_path}")

        except Exception as e:
            logger.error(f"[EXPERIMENTAL] Mock process failed: {e}", exc_info=True)
            store = get_task_store()
            await store.update_task(task_id, {
                'status': 'failed',
                'message': f"异常: {str(e)}"
            })

    # 启动后台任务
    asyncio.create_task(mock_process())

    return {
        'task_id': task_id,
        'status': 'processing',
        'message': 'Mock模式：生成任务已提交',
        'mode': 'mock'
    }


async def _update_task_on_error(task_id: str, store, error_code: str, error_msg: str, user_id: str, db) -> None:
    """统一的生成失败错误分类与任务更新（避免 DRY 违规）。

    根据错误码和错误消息，分类判断失败原因并更新任务状态。
    供内层结果处理和外交异常捕获复用。

    Args:
        task_id: 生成任务ID
        store: TaskStore 实例（异步）
        error_code: 腾讯云SDK错误码（如 InvalidParameterValue.InvalidImageResolution）
        error_msg: 错误详情消息
        user_id: 当前用户ID
        db: 数据库异步会话
    """
    from app.services.quota_service import QuotaService

    error_lower = error_msg.lower()
    code_lower = error_code.lower()

    if error_code in ('ResourceInsufficient', 'FailedOperation.ResourcePackExhausted') \
            or 'resourceinsufficient' in error_lower \
            or 'resourcepackexhausted' in error_lower:
        await store.update_task(task_id, {
            'status': 'failed',
            'message': '❌ 腾讯混元3D资源包已用完！请前往腾讯云控制台购买更多资源包。',
            'resource_exhausted': True
        })
        logger.error(f"[Cloud] 资源包已耗尽: code={error_code}, msg={error_msg}")

    elif 'invalidimageresolution' in code_lower or 'invalidimageresolution' in error_lower:
        # 图片分辨率不符合要求（128-5000），应已被自动缩放处理兜底
        await store.update_task(task_id, {
            'status': 'failed',
            'message': '❌ 图片分辨率不符合要求！请上传单边分辨率在 128-5000 像素之间的图片。',
        })
        logger.error(f"[Cloud] 图片分辨率超限（缩放未兜底）: code={error_code}, msg={error_msg}")

    else:
        await store.update_task(task_id, {
            'status': 'failed',
            'message': f'生成失败: {error_msg} (code: {error_code})'
        })
        logger.error(f"[Cloud] API调用失败: code={error_code}, msg={error_msg}")

    # 记录API调用失败（统计用）—— 不能因统计失败而中断主流程
    try:
        quota_service = QuotaService(db)
        await quota_service.record_api_call(user_id, success=False)
    except Exception as stat_err:
        logger.warning(f"[Cloud] 统计记录失败（不影响主流程）: {stat_err}")


async def _handle_cloud_generation(
    task_id: str,
    file: UploadFile,
    version: str,
    current_user,
    db: AsyncSession,
    background_tasks: BackgroundTasks,
    multi_view_files: Optional[Dict[str, UploadFile]] = None,
    enable_pbr: Optional[bool] = None
):
    """Cloud模式：调用腾讯混元3D API（额度由腾讯云直接管理）
    
    Args:
        multi_view_files: 多视角图片文件字典，键为视角类型（left/right/back/top/bottom/left_front/right_front）
        enable_pbr: 是否开启PBR材质
    """
    from app.services.generation.hunyuan3d_cloud_service import get_hunyuan3d_cloud
    from app.services.quota_service import QuotaService

    # 从配置驱动模块读取版本映射
    # 所有版本的API参数在 .env 的 VERSION_* 中集中配置
    vc = model_versions.get(version)
    if not vc:
        logger.warning(f"[EXPERIMENTAL] 未知版本: {version}，使用默认标准版")
        vc = model_versions.get('hy-3d-3.0') or model_versions.get('rapid')
    api_version = vc.api_version if vc else 'rapid'

    # 不再本地预扣额度，额度由腾讯云API直接管理
    # 腾讯云API会在资源包耗尽时返回 ResourceInsufficient 错误

    upload_dir = Path('uploads/experimental')
    upload_dir.mkdir(parents=True, exist_ok=True)

    image_path = upload_dir / f"{task_id}_input.png"
    with open(image_path, 'wb') as f:
        f.write(await file.read())

    # 保存多视角图片
    multi_view_base64 = {}
    if multi_view_files:
        for view_type, view_file in multi_view_files.items():
            view_path = upload_dir / f"{task_id}_{view_type}.png"
            with open(view_path, 'wb') as f:
                f.write(await view_file.read())
            with open(view_path, 'rb') as f:
                multi_view_base64[view_type] = base64.b64encode(f.read()).decode('utf-8')
            logger.info(f"[EXPERIMENTAL] 保存多视角图片: {view_type} -> {view_path}")

    logger.info(f"[EXPERIMENTAL] Cloud mode: received image {image_path}")

    store = get_task_store()
    await store.set_task(task_id, {
        'status': 'processing',
        'progress': 0,
        'message': '正在上传图片到云端...',
        'user_id': str(current_user.id)
    })

    async def cloud_process():
        try:
            engine = get_hunyuan3d_cloud(version=api_version)
            store = get_task_store()

            await store.update_task(task_id, {
                'progress': 10,
                'message': '正在上传图片到云端...'
            })

            # 定义进度回调函数（从30%→90%区间更新）
            # 注意：此回调在同步上下文中被调用，需通过create_task调度异步更新
            def update_progress(progress_value: int):
                msg_map = {
                    30: '云端提交成功，正在等待GPU处理完成...',
                    50: 'GPU正在渲染3D模型纹理...',
                    70: '模型渲染中，正在生成最终网格...',
                    90: '即将完成，正在下载模型文件...',
                }
                updates = {'progress': progress_value}
                if progress_value in msg_map:
                    updates['message'] = msg_map[progress_value]
                asyncio.create_task(store.update_task(task_id, updates))

            # 从配置驱动模块读取版本信息
            display_name = vc.display if vc else '标准版'

            # 直接保存到 models/generated/{uuid}.glb（统一管理）
            gen_model_id = str(uuid.uuid4())
            static_filename = f"{gen_model_id}.glb"

            # experimental.py → api → app → backend → 项目根 → models/generated/
            current_dir = os.path.dirname(os.path.abspath(__file__))
            project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_dir))))
            static_models_dir = os.path.join(project_root, "models", "generated")
            os.makedirs(static_models_dir, exist_ok=True)

            output_path = Path(static_models_dir) / static_filename

            # 从配置驱动模块读取云端处理消息（支持逐版本配置）
            cloud_msg_template = model_versions.get_cloud_message(version)
            await store.update_task(task_id, {
                'message': cloud_msg_template.format(display=display_name)
            })

            await store.update_task(task_id, {'progress': 30})

            result = await engine.generate(
                image_path=str(image_path),
                output_path=str(output_path),
                progress_callback=update_progress,
                multi_view_images=multi_view_base64 if multi_view_base64 else None,
                enable_pbr=enable_pbr,
                face_count=model_versions.get_face_count(version),
            )

            if result['success']:
                # 检查是否有图片自动缩放，若有则生成友好提示
                success_message = '生成完成！'
                image_resize_info = result.get('image_resized')
                if image_resize_info:
                    orig = image_resize_info['original']
                    new = image_resize_info['resized']
                    success_message = (
                        f'生成完成！（检测到原图分辨率 {orig[0]}x{orig[1]} 超出上限 5000，'
                        f'已将图片等比缩放至 {new[0]}x{new[1]} 后处理，未影响生成质量）'
                    )

                await store.update_task(task_id, {
                    'progress': 100,
                    'status': 'completed',
                    'message': success_message,
                    'glb_path': str(output_path),
                    'generation_time': result['generation_time'],
                    'image_resized': image_resize_info,
                })

                # 记录API调用成功（仅统计）
                quota_service = QuotaService(db)
                await quota_service.record_api_call(current_user.id, success=True)

                # 模型已直接保存到 models/generated/
                logger.info(f"[Cloud] Model saved to: {output_path}")

                # 保存模型记录到数据库（自动保存到后台模型管理列表）
                try:
                    from app.models.model import Model3D
                    from app.database import async_session_maker

                    file_size = output_path.stat().st_size

                    # 使用统一的 /static-models/ 路径
                    model_url_path = f"/static-models/generated/{static_filename}"

                    async with async_session_maker() as db_session:
                        # 创建模型记录
                        model = Model3D(
                            name=f"混元3D生成_{display_name}_{task_id[:8]}",
                            description=f"通过腾讯混元3D云端API生成的3D模型",
                            category='other',
                            status='approved',  # 自动审核通过
                            model_url=model_url_path,
                            format='glb',
                            file_size=file_size,
                            created_by=current_user.id,
                            tags=["AI生成", "混元3D", "云端", display_name]
                        )
                        db_session.add(model)
                        await db_session.commit()
                        await db_session.refresh(model)

                        await store.update_task(task_id, {'model_id': str(model.id)})
                        logger.info(f"[Cloud] Model saved to database: {model.id} (URL: {model_url_path})")

                except Exception as db_error:
                    logger.error(f"[Cloud] 保存到数据库失败: {db_error}", exc_info=True)
                    # 不影响生成结果，仅记录错误

                logger.info(f"[Cloud] Generation success: {output_path}, time: {result['generation_time']:.2f}s")
            else:
                error_msg = result.get('error', '未知错误')
                error_code = result.get('error_code', '')
                await _update_task_on_error(task_id, store, error_code, error_msg, current_user.id, db)

        except Exception as e:
            error_str = str(e)
            error_code = getattr(e, 'code', 'Unknown')
            logger.error(f"[Cloud] Generation exception: {error_str}", exc_info=True)
            store = get_task_store()
            await _update_task_on_error(task_id, store, error_code, error_str, current_user.id, db)

    if background_tasks:
        background_tasks.add_task(cloud_process)
    else:
        await cloud_process()

    return {
        'task_id': task_id,
        'status': 'processing',
        'message': '生成任务已提交，请在后台查看进度',
        'mode': 'cloud'
    }


@router.get("/download/{task_id}")
async def download_result(task_id: str):
    """下载生成结果"""
    store = get_task_store()
    result = await store.get_task(task_id)
    if not result or result.get('status') != 'completed':
        raise HTTPException(status_code=404, detail='Result not ready')
    
    glb_path = result.get('glb_path')
    if not glb_path or not Path(glb_path).exists():
        raise HTTPException(status_code=404, detail='File not found')
    
    logger.info(f"[EXPERIMENTAL] Downloading model: {glb_path}")
    
    return FileResponse(
        path=glb_path,
        filename=f"model_{task_id}.glb",
        media_type="model/gltf-binary"
    )
