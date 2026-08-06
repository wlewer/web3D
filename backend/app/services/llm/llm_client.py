"""
LLM 统一客户端（OpenAI 兼容协议）
==================================
支持阿里百炼（DashScope 专属空间）与 DeepSeek，两者均兼容 OpenAI Chat Completions 协议。

能力：
- chat()：普通对话
- chat_json()：JSON mode（response_format=json_object），用于参数顾问等结构化决策
- 主备切换：主供应商失败自动降级到备用
- 超时保护、异常容错

复用模式参考：app/services/generation/tongyi3d_cloud_service.py（aiohttp + Bearer Token）
"""
from __future__ import annotations

import json
import logging
from typing import Optional, Any

import aiohttp

from app.config import settings

logger = logging.getLogger(__name__)


class LLMClient:
    """统一 LLM 客户端（OpenAI 兼容协议，可切换阿里/DeepSeek）。"""

    def __init__(self, api_key: str, base_url: str, model: str,
                 provider: str = "custom", timeout: int = 30):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.provider = provider
        self.timeout = timeout
        self._session: Optional[aiohttp.ClientSession] = None

    def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession()
        return self._session

    async def close(self):
        if self._session and not self._session.closed:
            await self._session.close()

    async def chat(self, messages: list, *, temperature: float = 0.2,
                   max_tokens: int = 1024, json_mode: bool = False,
                   timeout: Optional[int] = None) -> Optional[str]:
        """调用 LLM 对话，返回 assistant 文本内容。失败返回 None。"""
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        url = f"{self.base_url}/chat/completions"
        timeout_sec = timeout or self.timeout
        try:
            session = self._get_session()
            async with session.post(
                url, headers=headers, json=payload,
                timeout=aiohttp.ClientTimeout(total=timeout_sec)
            ) as resp:
                if resp.status != 200:
                    body = await resp.text()
                    logger.warning(f"[LLM:{self.provider}] HTTP {resp.status}: {body[:300]}")
                    return None
                data = await resp.json()
                content = data["choices"][0]["message"].get("content")
                return content if content else None
        except Exception as e:
            logger.warning(f"[LLM:{self.provider}] 调用失败: {e}")
            return None

    async def chat_json(self, messages: list, *, temperature: float = 0.2,
                        max_tokens: int = 1024, timeout: Optional[int] = None) -> Optional[dict]:
        """JSON mode：返回解析后的 dict，失败/解析失败返回 None。"""
        content = await self.chat(messages, temperature=temperature,
                                  max_tokens=max_tokens, json_mode=True, timeout=timeout)
        if not content:
            return None
        try:
            return json.loads(content)
        except json.JSONDecodeError as e:
            logger.warning(f"[LLM:{self.provider}] JSON 解析失败: {e}, raw={content[:200]}")
            # 尝试提取 JSON 片段
            try:
                start = content.find('{')
                end = content.rfind('}') + 1
                if start >= 0 and end > start:
                    return json.loads(content[start:end])
            except Exception:
                pass
            return None


# ==================== 单例工厂（读配置，支持主备切换）====================

def _build_providers_from_config(cfg) -> list[LLMClient]:
    """根据 LLMConfig（DB 动态 + .env 兜底）构建供应商列表（主 + 备）。"""
    providers: list[LLMClient] = []

    def _add(provider: str, api_key: str, base_url: str, model: str):
        if api_key and base_url and model:
            providers.append(LLMClient(api_key, base_url, model, provider=provider))

    if not getattr(cfg, 'enabled', False):
        return providers

    # 阿里百炼
    _add("aliyun", cfg.aliyun_api_key, cfg.aliyun_base_url, cfg.aliyun_model)
    # DeepSeek
    _add("deepseek", cfg.deepseek_api_key, cfg.deepseek_base_url, cfg.deepseek_model)

    # 按默认供应商排序（主在前）
    preferred = getattr(cfg, 'provider', 'aliyun') or 'aliyun'
    providers.sort(key=lambda p: 0 if p.provider == preferred else 1)
    return providers


def _build_providers() -> list[LLMClient]:
    """兼容旧调用：从 settings（.env）构建（无 DB 会话时用）。"""
    try:
        from app.services.llm.config_loader import LLMConfig
        cfg = LLMConfig()
        from app.services.llm.config_loader import _load_from_settings
        _load_from_settings(cfg)
        return _build_providers_from_config(cfg)
    except Exception:
        # 最坏回退：直接读 settings
        providers = []
        if settings.AI_LLM_ENABLED:
            if settings.AI_ALIYUN_API_KEY and settings.AI_ALIYUN_BASE_URL and settings.AI_ALIYUN_MODEL:
                providers.append(LLMClient(settings.AI_ALIYUN_API_KEY, settings.AI_ALIYUN_BASE_URL,
                                           settings.AI_ALIYUN_MODEL, provider='aliyun'))
            if settings.AI_DEEPSEEK_API_KEY and settings.AI_DEEPSEEK_BASE_URL and settings.AI_DEEPSEEK_MODEL:
                providers.append(LLMClient(settings.AI_DEEPSEEK_API_KEY, settings.AI_DEEPSEEK_BASE_URL,
                                           settings.AI_DEEPSEEK_MODEL, provider='deepseek'))
            providers.sort(key=lambda p: 0 if p.provider == settings.AI_LLM_PROVIDER else 1)
        return providers


class _LLMManager:
    """管理主备 LLM 客户端，自动降级。

    支持动态刷新配置：refresh(db) 从数据库加载最新配置（不硬编码）。
    """

    def __init__(self):
        self._clients: list[LLMClient] = []
        self._current_idx = 0
        self._reset()

    def _reset(self):
        self._clients = _build_providers()
        self._current_idx = 0

    async def refresh(self, db=None) -> None:
        """从 DB 动态刷新 LLM 配置（DB 优先，.env 兜底）。"""
        try:
            if db is not None:
                from app.services.llm.config_loader import load_llm_config
                cfg = await load_llm_config(db)
                self._clients = _build_providers_from_config(cfg)
            else:
                self._clients = _build_providers()
            self._current_idx = 0
            if not self._clients:
                logger.warning("[LLM] 刷新后无可用供应商（检查配置或额度）")
        except Exception as e:
            logger.warning(f"[LLM] 刷新配置失败，保留旧配置: {e}")

    def available(self) -> bool:
        return len(self._clients) > 0

    def active_clients(self) -> list:
        """返回当前活跃的 LLMClient 列表（供注入子进程环境变量）。"""
        return list(self._clients)

    async def chat(self, messages: list, **kwargs):
        """主备切换调用。全部失败返回 None。"""
        if not self._clients:
            return None
        errors = []
        for i in range(len(self._clients)):
            client = self._clients[(self._current_idx + i) % len(self._clients)]
            try:
                result = await client.chat(messages, **kwargs)
                if result is not None:
                    # 成功后切换主到当前成功者
                    self._current_idx = (self._current_idx + i) % len(self._clients)
                    return result
                errors.append(f"{client.provider}: 返回空")
            except Exception as e:
                errors.append(f"{client.provider}: {e}")
        logger.warning(f"[LLM] 所有供应商失败: {errors}")
        return None

    async def chat_json(self, messages: list, **kwargs):
        content = await self.chat(messages, json_mode=True, **kwargs)
        if content is None:
            return None
        try:
            return json.loads(content)
        except json.JSONDecodeError:
            # 尝试提取 JSON
            start = content.find('{')
            end = content.rfind('}') + 1
            if start >= 0 and end > start:
                try:
                    return json.loads(content[start:end])
                except Exception:
                    pass
            return None

    async def close(self):
        for c in self._clients:
            try:
                await c.close()
            except Exception:
                pass


_llm_manager: Optional[_LLMManager] = None


def get_llm_manager() -> _LLMManager:
    global _llm_manager
    if _llm_manager is None:
        _llm_manager = _LLMManager()
    return _llm_manager


# 兼容旧命名
def get_llm_client() -> _LLMManager:
    return get_llm_manager()
