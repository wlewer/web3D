"""
LLM 模型配置 CRUD（AI 助手多模型管理）
========================================
用户自建模型配置（OpenAI 兼容多厂商），Key 加密存储（Fernet），API 返回脱敏。

端点（均需登录鉴权 get_current_user）：
- GET    /api/v1/llm/models            当前用户模型列表（脱敏）
- POST   /api/v1/llm/models            新建
- PUT    /api/v1/llm/models/{id}       更新（api_key 空 = 保留原 Key）
- DELETE /api/v1/llm/models/{id}       删除
- POST   /api/v1/llm/models/{id}/chat  用该模型配置调用 LLM（复用 LLMClient.chat_with_tools）
- POST   /api/v1/llm/models/_admin/re-encrypt  运维：把所有 api_key 用 new_key 重加密 + 写 .env
"""
from __future__ import annotations

import base64
import json
import logging
import re
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.models.llm_model import LLMModelConfig
from app.services.llm.crypto import encrypt_plain, decrypt_enc, mask_secret
from app.services.llm import crypto as crypto_mod
# 连通测试与对话链路共用同一把「可重试」尺子，避免两处判定不一致
from app.services.llm.llm_client import _is_retryable

logger = logging.getLogger(__name__)

def merge_tool_call_delta(slots: dict, tc: dict) -> None:
    """把流式 tool_call 增量合并进 slots（key=index）。

    ★ 关键：部分网关（含自建代理）**不回 index**；若都按 0 合并，两条工具调用会串成一条，
      参数被拼成非法 JSON ⇒ 前端 safeParse 得到 {} ⇒ 模型"空参调用"（实测踩过）。
      这里优先用 index，缺失时退回 id，再不行才用"新槽位"。
    """
    idx = tc.get("index")
    if idx is None:
        if tc.get("id"):
            idx = tc["id"]
        elif len(slots) == 1:
            # 续传分片通常只带 arguments、不带 index/id：只有一个槽时必须续写它，
            # 否则每片都会新开槽位 ⇒ 参数被截断成非法 JSON（前端 safeParse → {}）
            idx = next(iter(slots))
        else:
            idx = f"n{len(slots)}"
    slot = slots.setdefault(idx, {"id": None, "type": "function",
                                  "function": {"name": "", "arguments": ""}})
    if tc.get("id"):
        slot["id"] = tc["id"]
    fn = tc.get("function") or {}
    if fn.get("name"):
        slot["function"]["name"] = fn["name"]
    args = fn.get("arguments")
    if isinstance(args, str) and args:
        slot["function"]["arguments"] += args
    elif isinstance(args, (dict, list)):
        slot["function"]["arguments"] += json.dumps(args, ensure_ascii=False)


router = APIRouter(prefix="/llm/models", tags=["LLM 模型配置"])


# ==================== 结构补齐（幂等） ====================

def ensure_schema() -> None:
    """给已存在的 llm_model_configs 补 fallback_model_id 列（create_all 不会加列）。"""
    import sqlite3
    db = Path(__file__).resolve().parents[3] / "web3d.db"
    if not db.is_file():
        return
    try:
        c = sqlite3.connect(str(db), timeout=10)
        try:
            cols = {r[1] for r in c.execute("PRAGMA table_info(llm_model_configs)")}
            if cols and "fallback_model_id" not in cols:
                c.execute("ALTER TABLE llm_model_configs ADD COLUMN fallback_model_id VARCHAR(36)")
                c.commit()
                logger.info("[llm_models] 已补列 fallback_model_id")
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[llm_models] 补列失败（忽略）：%s", e)


# ==================== 请求/响应模型 ====================

class ModelConfigIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=50, description="配置名称，如 日常对话")
    base_url: str = Field(..., min_length=1, max_length=255)
    api_key: Optional[str] = Field(None, description="API Key（创建必填或空；更新时空=保留原值）")
    model_id: str = Field(..., min_length=1, max_length=100)
    temperature: float = Field(0.7, ge=0, le=2)
    is_active: bool = True
    fallback_model_id: Optional[str] = Field(None, description="备用模型配置ID（失败时降级一次，可空）")


class ModelConfigOut(BaseModel):
    id: str
    name: str
    base_url: str
    api_key_masked: str = ""   # 脱敏展示（sk-***xxxx）
    has_key: bool = False      # 是否已配置 Key
    model_id: str
    temperature: float
    is_active: bool
    fallback_model_id: Optional[str] = None
    created_at: Optional[str] = None

    @classmethod
    def from_orm_row(cls, row: LLMModelConfig) -> "ModelConfigOut":
        plain = decrypt_enc(row.api_key_enc or "")
        return cls(
            id=row.id,
            name=row.name,
            base_url=row.base_url,
            api_key_masked=mask_secret(plain),
            has_key=bool(plain),
            model_id=row.model_id,
            temperature=row.temperature,
            is_active=bool(row.is_active),
            fallback_model_id=getattr(row, "fallback_model_id", None),
            created_at=str(row.created_at) if row.created_at else None,
        )


# ==================== CRUD ====================

@router.get("", response_model=list[ModelConfigOut])
async def list_models(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """当前用户全部模型配置（脱敏）。"""
    result = await db.execute(
        select(LLMModelConfig).where(LLMModelConfig.user_id == str(current_user.id)).order_by(LLMModelConfig.created_at)
    )
    rows = result.scalars().all()
    return [ModelConfigOut.from_orm_row(r) for r in rows]


@router.post("", response_model=ModelConfigOut, status_code=201)
async def create_model(
    req: ModelConfigIn,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """新建模型配置（Key 加密存储）。"""
    row = LLMModelConfig(
        user_id=str(current_user.id),
        name=req.name,
        base_url=req.base_url.rstrip("/"),
        api_key_enc=encrypt_plain(req.api_key or ""),
        model_id=req.model_id,
        temperature=req.temperature,
        is_active=req.is_active,
        fallback_model_id=(req.fallback_model_id or None),
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return ModelConfigOut.from_orm_row(row)


@router.put("/{model_id}", response_model=ModelConfigOut)
async def update_model(
    model_id: str,
    req: ModelConfigIn,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """更新配置；api_key 为空 = 保留原 Key（前端不传即可）。"""
    result = await db.execute(
        select(LLMModelConfig).where(
            LLMModelConfig.id == model_id,
            LLMModelConfig.user_id == str(current_user.id),
        )
    )
    row = result.scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在")

    row.name = req.name
    row.base_url = req.base_url.rstrip("/")
    row.model_id = req.model_id
    row.temperature = req.temperature
    row.is_active = req.is_active
    row.fallback_model_id = (req.fallback_model_id or None)
    if req.api_key:  # 空 = 保留原 Key
        row.api_key_enc = encrypt_plain(req.api_key)
    await db.commit()
    await db.refresh(row)
    return ModelConfigOut.from_orm_row(row)


@router.delete("/{model_id}", status_code=204)
async def delete_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """删除配置（硬删；无业务级联依赖）。"""
    result = await db.execute(
        delete(LLMModelConfig).where(
            LLMModelConfig.id == model_id,
            LLMModelConfig.user_id == str(current_user.id),
        )
    )
    if result.rowcount == 0:
        raise HTTPException(status_code=404, detail="模型配置不存在")
    await db.commit()


async def _load_fallback(db: AsyncSession, user_id: str, row) -> Optional[LLMModelConfig]:
    """取备用配置（同用户、启用、且不是自己）。"""
    fid = getattr(row, "fallback_model_id", None)
    if not fid or fid == row.id:
        return None
    r = await db.execute(select(LLMModelConfig).where(
        LLMModelConfig.id == fid,
        LLMModelConfig.user_id == user_id,
        LLMModelConfig.is_active.is_(True),
    ))
    return r.scalar_one_or_none()


# ==================== 调用 ====================

class ModelChatRequest(BaseModel):
    messages: list
    tools: Optional[list] = None
    temperature: Optional[float] = None


@router.post("/{model_id}/chat")
async def chat_with_model(
    model_id: str,
    req: ModelChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """用指定自建模型配置调用 LLM（解密 Key → 复用 LLMClient）。"""
    result = await db.execute(
        select(LLMModelConfig).where(
            LLMModelConfig.id == model_id,
            LLMModelConfig.user_id == str(current_user.id),
            LLMModelConfig.is_active.is_(True),
        )
    )
    row = result.scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在或未启用")

    api_key = decrypt_enc(row.api_key_enc or "")  # 可为空（Ollama 本地等无需 Key 的场景）

    from app.services.llm.llm_client import LLMClient

    async def _try(r, key):
        cl = LLMClient(api_key=key, base_url=r.base_url, model=r.model_id, provider=r.name)
        try:
            temp = req.temperature if req.temperature is not None else r.temperature
            if req.tools:
                return await cl.chat_with_tools(req.messages, req.tools, temperature=temp), cl.last_error
            content = await cl.chat(req.messages, temperature=temp)
            out = ({"content": content, "tool_calls": [], "finish_reason": "stop"}
                   if content is not None else None)
            return out, cl.last_error
        finally:
            await cl.close()

    out, err = await _try(row, api_key)
    fb_row = await _load_fallback(db, str(current_user.id), row)
    # ★ 仅"可重试"错误才降级一次，且必须显式回传 fallback_from/to（不许静默换模型）
    if out is None and fb_row is not None and (err or {}).get("retryable"):
        fb_out, fb_err = await _try(fb_row, decrypt_enc(fb_row.api_key_enc or ""))
        if fb_out is not None:
            fb_out["fallback_from"] = row.name
            fb_out["fallback_to"] = fb_row.name
            return fb_out
        err = fb_err or err
    if out is None:
        detail = "LLM 调用失败（检查 Key / 额度 / 网络）"
        if err and err.get("message"):
            detail += f"：{_mask_text(str(err['message']), 160)}"
        raise HTTPException(status_code=502, detail=detail)
    return out


@router.post("/{model_id}/chat/stream")
async def chat_with_model_stream(
    model_id: str,
    req: ModelChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """用指定自建模型配置流式调用 LLM（SSE，逐 token 输出）。"""
    result = await db.execute(
        select(LLMModelConfig).where(
            LLMModelConfig.id == model_id,
            LLMModelConfig.user_id == str(current_user.id),
            LLMModelConfig.is_active.is_(True),
        )
    )
    row = result.scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在或未启用")

    api_key = decrypt_enc(row.api_key_enc or "")
    from app.services.llm.llm_client import LLMClient  # 局部导入（与 chat_with_model 保持一致）
    client = LLMClient(api_key=api_key, base_url=row.base_url, model=row.model_id, provider=row.name)
    temp = req.temperature if req.temperature is not None else row.temperature
    tools = req.tools
    fb_row = await _load_fallback(db, str(current_user.id), row)

    async def event_gen():
        content = []
        tool_calls: dict = {}
        try:
            async for delta in client.stream_chat(req.messages, temperature=temp, tools=tools):
                if delta.get("content"):
                    content.append(delta["content"])
                    yield f"data: {json.dumps({'content': delta['content']}, ensure_ascii=False)}\n\n"
                for tc in (delta.get("tool_calls") or []):
                    merge_tool_call_delta(tool_calls, tc)
            # ★ 单级显式降级：主模型"可重试错误"且无任何输出时才切换，并先发事件告知前端
            if not content and not tool_calls and fb_row is not None and (client.last_error or {}).get("retryable"):
                yield f"data: {json.dumps({'fallback': {'from': row.name, 'to': fb_row.name}}, ensure_ascii=False)}\n\n"
                fb_client = LLMClient(api_key=decrypt_enc(fb_row.api_key_enc or ""),
                                      base_url=fb_row.base_url, model=fb_row.model_id, provider=fb_row.name)
                try:
                    async for delta in fb_client.stream_chat(req.messages, temperature=temp, tools=tools):
                        if delta.get("content"):
                            content.append(delta["content"])
                            yield f"data: {json.dumps({'content': delta['content']}, ensure_ascii=False)}\n\n"
                        for tc in (delta.get("tool_calls") or []):
                            merge_tool_call_delta(tool_calls, tc)
                finally:
                    await fb_client.close()
            if tool_calls:
                yield f"data: {json.dumps({'tool_calls': list(tool_calls.values())}, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"
        except Exception as exc:
            logger.exception("模型流式调用异常")
            yield f"data: {json.dumps({'content': f'[流式错误] {exc}'}, ensure_ascii=False)}\n\n"
            yield "data: [DONE]\n\n"
        finally:
            await client.close()

    return StreamingResponse(event_gen(), media_type="text/event-stream")


# ==================== 运维：重加密（仅 admin）====================

def _build_fernet(key: str) -> Fernet:
    """与 crypto._get_fernet 同样的规则：44 字符 urlsafe-base64 直接用，否则派生。"""
    key = (key or "").strip()
    if len(key) == 44 and key.endswith("="):
        return Fernet(key.encode())
    return Fernet(base64.urlsafe_b64encode(key.encode()).decode())


def _persist_env_key(new_key: str) -> str:
    """把 LLM_KEY_ENCRYPTION_KEY 写进 backend/.env（覆盖或追加）。返回 .env 绝对路径。"""
    # backend/app/api/v1/llm_models.py → backend/.env
    env_path = Path(__file__).resolve().parents[3] / ".env"
    text = env_path.read_text(encoding="utf-8")
    if re.search(r"^LLM_KEY_ENCRYPTION_KEY=.*$", text, flags=re.M):
        text = re.sub(r"^LLM_KEY_ENCRYPTION_KEY=.*$", f"LLM_KEY_ENCRYPTION_KEY={new_key}", text, flags=re.M)
    else:
        # 插到 "# ==================== JWT密钥配置" 段之前
        marker = "# ==================== JWT密钥配置"
        if marker in text:
            text = text.replace(marker, f"# ---------------- LLM API Key Fernet ----------------\nLLM_KEY_ENCRYPTION_KEY={new_key}\n\n{marker}", 1)
        else:
            text += f"\n# ---------------- LLM API Key Fernet ----------------\nLLM_KEY_ENCRYPTION_KEY={new_key}\n"
    env_path.write_text(text, encoding="utf-8")
    return str(env_path)


class ReEncryptRequest(BaseModel):
    new_key: str = Field(..., min_length=16, description="新 Fernet key（44 字符 urlsafe-base64 或任意字符串自动派生）")


_MASK_RE = re.compile(r"(sk-[A-Za-z0-9_\-]{6,}|Bearer\s+[A-Za-z0-9._\-]+)")


def _mask_text(s: str, limit: int = 300) -> str:
    """错误体脱敏：厂商常把 key 回显在错误里（如 'Incorrect API key provided: sk-xxx'），必须抹掉。"""
    return _MASK_RE.sub("***", (s or "")[:limit])


def _readable_error(body: str, limit: int = 200) -> str:
    """把厂商 JSON 错误体压成一句人话（脱敏后），避免界面直接甩一坨 JSON。

    兼容 OpenAI 风格 {"error":{"message":...}}、{"message":...}、{"detail":...}
    以及 FastAPI 的 {"detail":[{"msg":...}]}；解析不了就原样脱敏截断。
    """
    raw = (body or "").strip()
    try:
        obj = json.loads(raw)
    except Exception:  # noqa: BLE001
        obj = None  # 非 JSON：走下面的原样脱敏分支
    msg = ""
    if isinstance(obj, dict):
        err = obj.get("error")
        if isinstance(err, dict):
            msg = str(err.get("message") or err.get("type") or "")
        elif isinstance(err, str):
            msg = err
        if not msg:
            msg = str(obj.get("message") or obj.get("detail") or "")
        if isinstance(obj.get("detail"), list) and obj["detail"]:
            first = obj["detail"][0]
            if isinstance(first, dict):
                msg = str(first.get("msg") or first)
    if not msg:
        msg = raw
    return _mask_text(" ".join(msg.split()), limit)


@router.post("/{model_id}/test", summary="连通性测试（/models 探针，失败再试 1-token）")
async def test_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """只读探测：优先 `GET {base_url}/models`；不支持时用 1-token chat 兜底。

    返回 {ok, latency_ms, status?, models?, error?}；**绝不返回 Key**，也绝不抛 500。
    """
    import time as _t

    import aiohttp

    result = await db.execute(
        select(LLMModelConfig).where(
            LLMModelConfig.id == model_id,
            LLMModelConfig.user_id == str(current_user.id),
        )
    )
    row = result.scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="模型配置不存在")

    api_key = decrypt_enc(row.api_key_enc or "")
    base = (row.base_url or "").rstrip("/")
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    t0 = _t.perf_counter()
    timeout = aiohttp.ClientTimeout(total=8)
    try:
        async with aiohttp.ClientSession(timeout=timeout) as s:
            async with s.get(f"{base}/models", headers=headers) as r:
                status = r.status
                body = await r.text()
        latency = int((_t.perf_counter() - t0) * 1000)
        if status == 200:
            try:
                count = len((json.loads(body) or {}).get("data") or [])
            except Exception:  # noqa: BLE001
                count = None
            return {"ok": True, "mode": "models", "status": status,
                    "latency_ms": latency, "models": count, "retryable": False}
        # 不支持 /models 的厂商：用 1-token 兜底（只花 1 个 token）
        if status in (404, 405):
            async with aiohttp.ClientSession(timeout=timeout) as s:
                async with s.post(
                    f"{base}/chat/completions",
                    headers=headers,
                    json={"model": row.model_id, "messages": [{"role": "user", "content": "ping"}],
                          "max_tokens": 1},
                ) as r2:
                    st2 = r2.status
                    b2 = await r2.text()
            latency = int((_t.perf_counter() - t0) * 1000)
            if st2 == 200:
                return {"ok": True, "mode": "chat1", "status": st2, "latency_ms": latency,
                        "retryable": False}
            return {"ok": False, "mode": "chat1", "status": st2, "latency_ms": latency,
                    "error": _readable_error(b2), "retryable": _is_retryable(st2)}
        return {"ok": False, "mode": "models", "status": status, "latency_ms": latency,
                "error": _readable_error(body), "retryable": _is_retryable(status)}
    except Exception as e:  # noqa: BLE001 —— 网络/鉴权异常都归一成可读结果
        latency = int((_t.perf_counter() - t0) * 1000)
        name = type(e).__name__
        if "Timeout" in name:
            # 超时属于可重试；无 Key 的渠道常常是服务端一直挂起直到超时，如实标注提示
            hint = "；连接超时（8s 无响应）"
            if not api_key:
                hint += "，该渠道未配置 API Key（本地免密端点可忽略）"
            return {"ok": False, "mode": "probe", "latency_ms": latency,
                    "error": f"{name}{hint}", "retryable": True}
        retryable = isinstance(e, (aiohttp.ClientConnectionError, OSError))
        return {"ok": False, "mode": "probe", "latency_ms": latency,
                "error": _mask_text(f"{name}: {str(e)}", 240), "retryable": retryable}


@router.post("/_admin/re-encrypt", tags=["LLM 运维"])
async def admin_re_encrypt(
    req: ReEncryptRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """运维端点：把当前用户所有 LLM 模型配置的 api_key_enc 用 new_key 重新加密，
    并把 new_key 持久化到 backend/.env。**热替换** 全局 Fernet，立即生效，不需重启。

    用途：进程启动时若 .env 缺 LLM_KEY_ENCRYPTION_KEY，crypto 会用随机 key，加密后的密文重启即废。
    调一次本端点即可：① 解密旧密文（用进程内随机 key） ② 用新 key 重加密 ③ 写 .env
    之后重启后端也能正常解密。
    """
    if current_user.role != "admin":
        raise HTTPException(status_code=403, detail="admin only")

    old_fernet = crypto_mod._get_fernet()
    new_fernet = _build_fernet(req.new_key)
    new_key = req.new_key.strip()

    result = await db.execute(
        select(LLMModelConfig).where(LLMModelConfig.user_id == str(current_user.id))
    )
    rows = result.scalars().all()

    re_encrypted = []
    for r in rows:
        if not r.api_key_enc:
            re_encrypted.append({"id": str(r.id), "name": r.name, "status": "skipped (empty)"})
            continue
        try:
            plain = old_fernet.decrypt(r.api_key_enc.encode()).decode()
        except Exception as e:
            re_encrypted.append({"id": str(r.id), "name": r.name, "status": f"decrypt_failed: {e}"})
            continue
        r.api_key_enc = new_fernet.encrypt(plain.encode()).decode()
        await db.flush()
        re_encrypted.append({
            "id": str(r.id),
            "name": r.name,
            "model": r.model_id,
            "key_prefix": mask_secret(plain),
            "status": "ok",
        })
    await db.commit()

    # 持久化到 .env
    env_path = _persist_env_key(new_key)

    # 热替换全局 fernet（不需重启）
    crypto_mod._fernet = new_fernet

    return {
        "re_encrypted": re_encrypted,
        "env_path": env_path,
        "env_written": True,
        "global_fernet_swapped": True,
        "new_key_fingerprint": new_key[:8] + "...",
    }
