---
name: web3d-fastapi-arch
description: Web3D FastAPI 后端架构约定 — 路由/Service/Model 分层、SQLAlchemy Async、Pydantic v2、Settings 动态配置、API 设计规范
---

# Web3D FastAPI 架构 Skill

## 何时加载

当用户讨论以下话题时自动加载：
- FastAPI 路由设计、API 接口
- SQLAlchemy Async 模型、数据库迁移
- Pydantic v2 schemas
- 后端项目结构（api/services/models）
- JWT 认证、RBAC 权限
- 文件上传、对象存储

## 项目分层（必须遵守）

```
backend/app/
├── api/v1/        # 路由层（HTTP 接口）
│   ├── settings.py       # 系统设置
│   ├── models.py         # 模型 CRUD
│   ├── generation.py     # AI 生成
│   └── experimental.py   # 实验性功能（OpenSplat）
├── core/          # 核心
│   ├── config.py         # pydantic-settings（_PROJECT_ROOT 顶部）
│   ├── database.py       # AsyncSession 工厂
│   └── dependencies.py   # 认证/权限依赖
├── models/        # SQLAlchemy ORM
│   ├── model.py / user.py / settings.py
├── schemas/       # Pydantic v2
├── services/      # 业务逻辑
│   └── llm/llm_client.py
└── main.py        # FastAPI 入口 + 路由注册 + 静态挂载
```

## 关键技术约束

1. **API 前缀铁律**：所有路由必须 `/api/v1/...`，禁止漏写
2. **配置读取**：
   - 用 `from app.config import settings as app_settings`
   - 内部地址（TRELLIS2_DOCKER_URL / NODE_SERVICE_URL / MINIO_ENDPOINT）必须是 pydantic 字段，从 env 覆盖
3. **真实数据库**：唯一活跃库 = `backend/web3d.db`（SQLite）；PostgreSQL 是生产备选
4. **静态挂载**：见 `web3d-3d-models` Skill
5. **配置项声明**：新增 API 密钥配置项必须先在 `models/settings.py` 的 `API_KEY_DEFINITIONS` 声明

## 编码规范

### Pydantic v2（不是 v1）

```python
# ✅ v2
from pydantic import BaseModel, Field

class UserOut(BaseModel):
    model_config = {"from_attributes": True}  # 替代 v1 的 class Config
    id: str
    name: str = Field(..., min_length=1, max_length=50)

# ❌ v1（已废弃）
class UserOut(BaseModel):
    class Config:
        orm_mode = True
```

### SQLAlchemy 2.0 异步

```python
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

async def get_user(db: AsyncSession, user_id: str) -> User | None:
    result = await db.execute(select(User).where(User.id == user_id))
    return result.scalar_one_or_none()
```

### FastAPI 路由

```python
from fastapi import APIRouter, Depends, HTTPException
from app.dependencies import require_role

router = APIRouter()

@router.get("/users/{user_id}")
async def get_user(
    user_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    user = await get_user(db, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user
```

## API 设计规范

- 列表接口返回 `{items: [...], total: int, page: int, page_size: int}`
- 更新用 `PUT` + 完整对象
- 部分更新用 `PATCH`
- 错误响应统一 `{"detail": "..."}`
- 大响应（>10MB）用流式响应

## JWT 认证

- `require_role("admin")` — 仅管理员
- `require_role("user")` — 登录用户
- Token 来自 `Authorization: Bearer <token>`

## 启动命令

```bash
# 开发模式
d:\HBuilderProjects\web3D\.venv312\Scripts\python.exe -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000

# 健康检查
curl http://localhost:8000/health

# 查看日志
Get-Content d:\HBuilderProjects\web3D\backend\logs\uvicorn.log -Tail 50
```

## 排障铁律

- **CORS + 500 同时出现 = 后端 500，先查后端日志**（不是 CORS）
- 端口占用：`cmd //c "taskkill /F /PID <pid>"`
- 数据库连不上：先看 `backend/web3d.db` 存在 + `sqlite+aiosqlite:///...` 配置

## 相关 Agent

- `web3d-backend-dev` — 后端开发

## 相关文档

- `docs/04-开发文档/API密钥配置-高保真重设计.html`
- `docs/04-开发文档/资源路径规范-v1.0.md`