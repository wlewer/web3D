"""
Web3D Backend - 任务状态存储抽象层
Task Store abstraction layer for 3D generation task state persistence

支持两种后端：
- RedisTaskStore: 生产环境，持久化 + TTL
- MemoryTaskStore: 开发/降级环境，内存字典回退
"""
from abc import ABC, abstractmethod
import json
import asyncio
from pathlib import Path
from typing import Optional, Dict, Any, List
from loguru import logger


# ============== 历史任务持久化（tasks_meta.json） ==============
# 位置：<project_root>/models/opensplat/_logs/tasks_meta.json
# 实时任务存在内存/Redis，重启即丢；历史持久化保证重启后日志/列表不丢失。
_HISTORY_META_PATH = None


def _resolve_history_meta_path() -> Path:
    """解析 tasks_meta.json 路径（project_root/models/opensplat/_logs/tasks_meta.json）。"""
    global _HISTORY_META_PATH
    if _HISTORY_META_PATH is None:
        root = Path(__file__).resolve().parents[3]  # backend/app/core -> backend/app -> backend -> project_root
        _HISTORY_META_PATH = root / 'models' / 'opensplat' / '_logs' / 'tasks_meta.json'
    return _HISTORY_META_PATH


def load_history_tasks() -> List[dict]:
    """从 tasks_meta.json 加载历史任务列表（持久化，重启不丢）。"""
    meta_file = _resolve_history_meta_path()
    if not meta_file.exists():
        return []
    try:
        data = json.loads(meta_file.read_text(encoding='utf-8', errors='replace'))
        if isinstance(data, dict):
            return [v for v in data.values() if isinstance(v, dict)]
        if isinstance(data, list):
            return [v for v in data if isinstance(v, dict)]
    except Exception as e:
        logger.warning(f"[TaskStore] 读取历史任务元数据失败: {e}")
    return []


def save_history_task(task: dict) -> None:
    """将单个任务持久化到 tasks_meta.json（按 task_id/uid 合并去重）。

    用于 opensplat 任务在 完成/失败 时自动落盘，重启后日志列表与模型列表
    仍可通过历史元数据查到任务（根因修复：原仅存内存/Redis，重启即丢）。
    """
    if not isinstance(task, dict):
        return
    tid = task.get('task_id') or task.get('uid')
    if not tid:
        return
    meta_file = _resolve_history_meta_path()
    try:
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        data: Dict[str, dict] = {}
        if meta_file.exists():
            try:
                raw = json.loads(meta_file.read_text(encoding='utf-8', errors='replace'))
                if isinstance(raw, dict):
                    data = raw
            except Exception:
                data = {}
        # 合并：保留历史中本次未提供的字段（如日志文件名），仅覆盖新字段
        existing = data.get(tid, {})
        merged = dict(existing)
        merged.update(task)
        merged['task_id'] = tid
        merged.setdefault('uid', tid)
        data[tid] = merged
        meta_file.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )
        logger.info(f"[TaskStore] 历史任务已持久化: {tid} ({merged.get('status')})")
    except Exception as e:
        logger.warning(f"[TaskStore] 持久化历史任务失败 {tid}: {e}")


# ============== 全局实例管理 ==============
_task_store_instance: Optional["TaskStore"] = None


def get_task_store() -> "TaskStore":
    """获取当前全局TaskStore实例
    
    Raises:
        RuntimeError: 如果TaskStore尚未初始化
    """
    if _task_store_instance is None:
        raise RuntimeError(
            "TaskStore not initialized. "
            "Please ensure app startup event has run."
        )
    return _task_store_instance


def set_task_store(store: "TaskStore") -> None:
    """设置全局TaskStore实例（由main.py startup调用）"""
    global _task_store_instance
    _task_store_instance = store
    logger.info(f"[TaskStore] Global instance set: {store.__class__.__name__}")


# ============== 抽象基类 ==============
class TaskStore(ABC):
    """任务状态存储抽象基类
    
    所有3D生成任务的状态读写都通过此接口，
    底层可以是Redis或内存字典。
    """

    @abstractmethod
    async def set_task(self, task_id: str, data: dict, ttl: int = 86400) -> None:
        """创建或覆盖任务状态
        
        Args:
            task_id: 任务唯一标识
            data: 任务数据字典（会被JSON序列化）
            ttl: 过期时间（秒），默认24小时
        """
        ...

    @abstractmethod
    async def get_task(self, task_id: str) -> Optional[dict]:
        """获取任务状态
        
        Args:
            task_id: 任务唯一标识
            
        Returns:
            任务数据字典，如果不存在返回None
        """
        ...

    @abstractmethod
    async def delete_task(self, task_id: str) -> None:
        """删除任务状态
        
        Args:
            task_id: 任务唯一标识
        """
        ...

    @abstractmethod
    async def update_task(self, task_id: str, updates: dict) -> None:
        """增量更新任务状态
        
        Args:
            task_id: 任务唯一标识
            updates: 需要更新的字段字典（会合并到现有数据中）
        """
        ...

    @abstractmethod
    async def list_tasks(self, limit: int = 100, offset: int = 0) -> list:
        """列出所有任务（按创建时间倒序）
        
        Args:
            limit: 返回数量上限
            offset: 偏移量（分页）
            
        Returns:
            任务字典列表（含 task_id 字段）
        """
        ...


# ============== Redis实现 ==============
class RedisTaskStore(TaskStore):
    """Redis Hash存储实现
    
    Key格式: task:{task_id}
    使用Redis Hash存储字段，支持TTL自动过期。
    """

    def __init__(self, redis_client):
        """
        Args:
            redis_client: 已连接的redis.asyncio.Redis实例
        """
        self.redis = redis_client

    async def set_task(self, task_id: str, data: dict, ttl: int = 86400) -> None:
        key = f"task:{task_id}"
        # JSON序列化整个字典存储为单个hash字段
        await self.redis.hset(key, mapping={"data": json.dumps(data, ensure_ascii=False)})
        await self.redis.expire(key, ttl)
        logger.debug(f"[RedisTaskStore] SET {key} (ttl={ttl}s)")

    async def get_task(self, task_id: str) -> Optional[dict]:
        key = f"task:{task_id}"
        result = await self.redis.hget(key, "data")
        if result is None:
            return None
        # redis返回的是bytes，需要解码
        if isinstance(result, bytes):
            result = result.decode("utf-8")
        return json.loads(result)

    async def delete_task(self, task_id: str) -> None:
        key = f"task:{task_id}"
        await self.redis.delete(key)
        logger.debug(f"[RedisTaskStore] DEL {key}")

    async def update_task(self, task_id: str, updates: dict) -> None:
        key = f"task:{task_id}"
        # 先读取现有数据
        existing = await self.get_task(task_id)
        if existing is None:
            existing = {}
        # 合并更新
        existing.update(updates)
        # 写回（保留原有TTL）
        ttl = await self.redis.ttl(key)
        await self.set_task(task_id, existing, ttl=max(ttl, 60))
        logger.debug(f"[RedisTaskStore] UPDATE {key} fields={list(updates.keys())}")

    async def list_tasks(self, limit: int = 100, offset: int = 0) -> list:
        """Redis 实现：SCAN 枚举所有 task:* key 并读取数据。"""
        tasks = []
        async for key in self.redis.scan_iter(match="task:*", count=200):
            task_id = key[len("task:"):] if isinstance(key, str) else key.decode("utf-8")[len("task:"):]
            data = await self.get_task(task_id)
            if data is not None:
                item = dict(data)
                item["task_id"] = task_id
                tasks.append(item)
        # 按创建时间倒序（无 created_at 的排后面）
        tasks.sort(key=lambda t: t.get("created_at", ""), reverse=True)
        return tasks[offset: offset + limit]


# ============== 内存回退实现 ==============
class MemoryTaskStore(TaskStore):
    """内存字典实现（向后兼容 / Redis不可用时降级）
    
    与原有的 task_status = {} 行为完全一致，
    但实现了TaskStore接口，可无缝替换。
    """

    def __init__(self):
        self._store: Dict[str, dict] = {}
        self._lock = asyncio.Lock()

    async def set_task(self, task_id: str, data: dict, ttl: int = 86400) -> None:
        # 内存实现忽略TTL，但保留接口一致性
        async with self._lock:
            self._store[task_id] = data.copy()
        logger.debug(f"[MemoryTaskStore] SET task:{task_id}")

    async def get_task(self, task_id: str) -> Optional[dict]:
        async with self._lock:
            data = self._store.get(task_id)
            return data.copy() if data is not None else None

    async def delete_task(self, task_id: str) -> None:
        async with self._lock:
            self._store.pop(task_id, None)
        logger.debug(f"[MemoryTaskStore] DEL task:{task_id}")

    async def update_task(self, task_id: str, updates: dict) -> None:
        async with self._lock:
            if task_id not in self._store:
                self._store[task_id] = {}
            self._store[task_id].update(updates)
        logger.debug(f"[MemoryTaskStore] UPDATE task:{task_id} fields={list(updates.keys())}")

    async def list_tasks(self, limit: int = 100, offset: int = 0) -> list:
        async with self._lock:
            tasks = []
            for task_id, data in self._store.items():
                item = dict(data)
                item["task_id"] = task_id
                tasks.append(item)
        tasks.sort(key=lambda t: t.get("created_at", ""), reverse=True)
        return tasks[offset: offset + limit]
