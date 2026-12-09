# -*- coding: utf-8 -*-
"""三界面迭代真实经验数据扩展 seed（hongyang 本地 KB 导出，2026-12-09 会话）。

数据来源：作者本地 dev-knowledge 知识库 2026-11-25 ~ 2026-12-09 迭代产生的
52 条真实经验条目（含试错/证据/关联/标签/项目），data-as-code 导出。
幂等：全部条目/项目/标签使用确定性 UUID5（命名空间 web3d/dev-knowledge/hongyang-iteration/v1），
按 id 或 title 已存在即跳过；重复执行 created=0。
执行：python backend/database/migrations/seed_dev_knowledge_kb_extension_2026-12.py
"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
import uuid
from datetime import datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.models.dev_knowledge import (  # noqa: E402
    DevAttempt, DevEvidence, DevItem, DevProject, DevRelation, DevTag, dev_item_tags,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
log = logging.getLogger(__name__)

NS_STR = "web3d/dev-knowledge/hongyang-iteration/v1"
NS = uuid.uuid5(uuid.NAMESPACE_URL, NS_STR)

DATA = json.loads(r'''
{
 "projects": [
  {
   "id": "be8b06f5-0fda-5433-a75f-ea2452d25058",
   "key": "be8b06f5",
   "name": "录制与生成高斯系列",
   "description": "沉淀环绕录制、3DGS/4DGS 生成、转换、预览、验证与跨设备恢复的历史经验、技术决策和工程规范。",
   "status": "active",
   "stages_json": "[]",
   "created_by": "hongyang-export"
  },
  {
   "id": "33a04c4f-274e-5568-b253-98b6b87addb8",
   "key": "33a04c4f",
   "name": "开发经验闭环模块",
   "description": "记录开发经验平台自身的架构、试错、门禁、数据库交接与回滚。开发流程：任何开发先在本看板创建方案任务卡并列出清单，按清单执行；修复与优化完成后回填独立记录卡、证据与关联，保持看板为唯一台账。",
   "status": "active",
   "stages_json": "[{\"id\": \"scope\", \"name\": \"立项与范围\", \"hint\": \"目标 · 边界 · 验收口径\", \"color\": \"#4f7cff\"}, {\"id\": \"decision\", \"name\": \"试错与决策\", \"hint\": \"失败事实 · 方案 · 权衡\", \"color\": \"#8b5cf6\"}, {\"id\": \"verify\", \"name\": \"验证与回归\", \"hint\": \"正反对照 · 日志 · 门禁\", \"color\": \"#e9a23b\"}, {\"id\": \"reuse\", \"name\": \"沉淀与复用\", \"hint\": \"规范 · 关联 · 防再犯\", \"color\": \"#2fa672\"}]",
   "created_by": "hongyang-export"
  }
 ],
 "tags": [
  {
   "id": "a0f0a094-998a-58c0-963c-1de5e87e143a",
   "project": "录制与生成高斯系列",
   "name": "环绕录制",
   "color": "blue"
  },
  {
   "id": "0c53dd2d-e881-5d67-a5fa-1b480c6d4883",
   "project": "录制与生成高斯系列",
   "name": "4DGS 训练",
   "color": "purple"
  },
  {
   "id": "d26b16fd-7e3f-5620-8f50-a47f55c09ab2",
   "project": "录制与生成高斯系列",
   "name": "工程规范",
   "color": "gold"
  },
  {
   "id": "dc895208-1bc4-5cb1-b460-1f7c1be602da",
   "project": "录制与生成高斯系列",
   "name": "开源与插件",
   "color": "blue"
  },
  {
   "id": "42487b72-cf35-5643-b0b4-5ae8c81f169b",
   "project": "开发经验闭环模块",
   "name": "开源设计研究",
   "color": "blue"
  },
  {
   "id": "19781dab-2389-5c9b-8777-5ef3bc472fd2",
   "project": "开发经验闭环模块",
   "name": "数据库与交付",
   "color": "blue"
  },
  {
   "id": "ddb95ddf-97bf-56ed-817e-90a2b3d1b93e",
   "project": "开发经验闭环模块",
   "name": "架构与门禁",
   "color": "blue"
  },
  {
   "id": "845545a1-0f59-5329-82ac-b2f9026f7cbe",
   "project": "开发经验闭环模块",
   "name": "验证与回滚",
   "color": "blue"
  },
  {
   "id": "1970755a-30ed-566e-bba3-297a745bd658",
   "project": "开发经验闭环模块",
   "name": "防重复犯错",
   "color": "blue"
  },
  {
   "id": "fbc835be-479c-5582-9a9d-2ed1a67222d9",
   "project": "录制与生成高斯系列",
   "name": "OpenSplat",
   "color": "blue"
  },
  {
   "id": "e1d9a6b3-8d34-5b26-9976-e780a80a38f3",
   "project": "开发经验闭环模块",
   "name": "功能自动接入",
   "color": "blue"
  }
 ],
 "items": [
  {
   "id": "d836513c-2acf-531e-ac2a-7cd73413f57e",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：Spark",
   "summary": "前端高斯渲染；当前锁定 2.2.0。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 Spark 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/sparkjsdev/spark 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/sparkjsdev/spark"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/sparkjsdev/spark",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "Spark 官方仓库",
     "url": "https://github.com/sparkjsdev/spark",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "9aff9826-3c62-50b3-9c9d-2f9d5fceed14",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：OpenSplat",
   "summary": "3DGS 训练与 known_poses 扩展。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 OpenSplat 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/pierotofy/OpenSplat 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/pierotofy/OpenSplat"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/pierotofy/OpenSplat",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "OpenSplat 官方仓库",
     "url": "https://github.com/pierotofy/OpenSplat",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "1f19516e-8fa5-5fe5-aeb6-320faad9880a",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：3D Gaussian Splatting",
   "summary": "3DGS 原始训练参考。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 3D Gaussian Splatting 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/graphdeco-inria/gaussian-splatting 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/graphdeco-inria/gaussian-splatting"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/graphdeco-inria/gaussian-splatting",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "3D Gaussian Splatting 官方仓库",
     "url": "https://github.com/graphdeco-inria/gaussian-splatting",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "6e2cc5ef-8d71-5ee4-9cfb-ef749d299e74",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：4DGaussians",
   "summary": "4DGS 动态高斯参考；未完成端到端验收。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 4DGaussians 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/hustvl/4DGaussians 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/hustvl/4DGaussians"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/hustvl/4DGaussians",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "4DGaussians 官方仓库",
     "url": "https://github.com/hustvl/4DGaussians",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "ce8226a1-c582-5817-bf6b-697db9344f3d",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：gsplat",
   "summary": "可扩展高斯训练库；作为候选而非已采纳依赖。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 gsplat 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/nerfstudio-project/gsplat 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/nerfstudio-project/gsplat"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/nerfstudio-project/gsplat",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "gsplat 官方仓库",
     "url": "https://github.com/nerfstudio-project/gsplat",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "cd86f560-1b70-5c97-9075-8201e7756cd2",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：COLMAP",
   "summary": "位姿/稀疏重建与 bin 契约参考；known_poses 路线跳过其匹配。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 COLMAP 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/colmap/colmap 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:51",
   "updated_at": "2026-11-25 04:03:51",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/colmap/colmap"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/colmap/colmap",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "COLMAP 官方仓库",
     "url": "https://github.com/colmap/colmap",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "1b104adb-b956-5375-be6c-d98061d26d04",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：SuperSplat",
   "summary": "高斯查看/编辑参考；未宣称已集成全部能力。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 SuperSplat 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/playcanvas/supersplat 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:52",
   "updated_at": "2026-11-25 04:03:52",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/playcanvas/supersplat"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/playcanvas/supersplat",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "SuperSplat 官方仓库",
     "url": "https://github.com/playcanvas/supersplat",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "8925098b-fa02-52a9-9e91-94e8074dd1af",
   "project": "录制与生成高斯系列",
   "title": "官方开源入口：splat-transform",
   "summary": "高斯格式转换参考；许可证与产物兼容性仍需逐版本核验。",
   "kind": "plugin",
   "priority": "P2",
   "stage": "decision",
   "owner": "admin",
   "context": "评估 splat-transform 在录制、训练、转换或预览链路中的可复用能力。",
   "acceptance_criteria": "记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "登记官方仓库 https://github.com/playcanvas/splat-transform 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
   "consequences": "许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
   "verification_plan": "逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
   "prevention_rule": "只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
   "prevention_check": "reuse 前必须具备 passed 证据和防范规则。",
   "created_at": "2026-11-25 04:03:52",
   "updated_at": "2026-11-25 04:03:52",
   "tags": [
    "开源与插件",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "官方仓库能力调研",
     "outcome": "inconclusive",
     "observation": "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。",
     "evidence_uri": "https://github.com/playcanvas/splat-transform"
    }
   ],
   "evidence": [
    {
     "title": "官方入口登记",
     "kind": "document",
     "location": "https://github.com/playcanvas/splat-transform",
     "summary": "已核验 URL；技术、许可证与安全评估未完成，不记 passed。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "splat-transform 官方仓库",
     "url": "https://github.com/playcanvas/splat-transform",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "相关开发经验",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "8bede1a7-4ac7-5009-aa50-4ddd0af778b1",
   "project": "开发经验闭环模块",
   "title": "开发经验平台以阶段门禁、证据和关联形成闭环，而非普通看板",
   "summary": "项目→标签→经验项→试错/证据/关联；服务端门禁保证 scope→decision→verify→reuse 不跳步。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "需求不是普通任务板：每次功能开发都要留下错误、候选方案、最终技术决策、验证证据和可复用规范，并能关联代码、官方仓库、插件、测试和经验。",
   "acceptance_criteria": "项目/标签/任务可持久化；四阶段有真实门禁；attempt/evidence/relation/comment/activity 可追加；写操作鉴权、审计、乐观锁有效；菜单与任务管理同级；聚焦 API、种子和界面回归通过。",
   "failure_facts": "初版把页面存在当成闭环完成，且阶段、完成度和外部关联缺少服务端约束；运行进程与表单边界也曾造成假象。",
   "root_cause": "没有把验收口径、证据和阶段转换放到同一服务端契约，前后端枚举和 ORM 身份各自理解。",
   "decision": "采用九张表；DevItem 以自增 number 作主键、UUID id 作稳定外键，公开编号 KB-xxxx；服务端 stage_errors 为阶段真源；React+AntD 四列看板与列表双视图；设计合成 Plane 的流动、Backstage 的资产目录/TechDocs、ADR 的决策历史。",
   "consequences": "stage 不是自由下拉状态，未满足门禁不能推进；完成度独立计算，不信任 stage；历史导入只把有证据的项标 passed/reuse；开源候选不等于生产采纳。",
   "verification_plan": "运行 6 项 API 测试、2 项历史种子契约测试、9 项界面回归；tsc -b 与 vite build；真实浏览器保存结构化 code/implements 关联并刷新复核；最终仍需完整前后端测试和视觉验收。",
   "prevention_rule": "新增字段必须同步 ORM/API/前端/测试；阶段推进必须调用服务端门禁；代码资产关联写 metadata.path/lines/version，不能把路径塞进 url；开源设计只借鉴模式，不复制未审代码。",
   "prevention_check": "缺少决策/尝试/失败事实/通过证据/规范时分别尝试推进，必须 422；同屏表单 id 唯一；刷新后关联与活动仍存在。",
   "created_at": "2026-11-25 06:23:50",
   "updated_at": "2026-11-25 06:23:50",
   "tags": [
    "开源设计研究",
    "架构与门禁"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "只做四列任务板",
     "outcome": "abandoned",
     "observation": "无法记录失败尝试、证据和门禁，不能满足经验累积目标。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "服务端阶段门禁 + 证据/关联模型",
     "outcome": "succeeded",
     "observation": "聚焦 API、种子与界面回归通过，真实关联持久化。",
     "evidence_uri": ""
    },
    {
     "sequence": 3,
     "approach": "研究 Plane/Backstage/ADR",
     "outcome": "succeeded",
     "observation": "形成任务流、软件资产目录和不可随意改写的决策历史组合；未引入整套外部平台。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "开发经验 API 与种子聚焦回归",
     "kind": "test",
     "location": "backend/tests/test_dev_knowledge_api.py",
     "summary": "2026-11-25：test_dev_knowledge_api.py 6 passed、test_dev_knowledge_seed.py 2 passed。",
     "result": "passed"
    },
    {
     "title": "看板与详情界面回归",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx",
     "summary": "Vitest 9 passed，覆盖结构化关联、经验互链与七类空提交校验 rejection。",
     "result": "passed"
    },
    {
     "title": "类型检查与生产构建",
     "kind": "test",
     "location": "src/web-frontend/dist/index.html",
     "summary": "tsc -b 0 error；vite build 5817 modules，exit 0，built in 1m43s；仅有既有 chunk/dynamic-import 警告。",
     "result": "passed"
    },
    {
     "title": "结构化代码关联真实闭环",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-ui-code-relation-20261125.json",
     "summary": "KB-0025 version=9，activities/audits=10；刷新后 path/lines/branch_or_version 存在，重复 DOM id=0。",
     "result": "passed"
    },
    {
     "title": "完整前端测试与视觉验收",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx",
     "summary": "本轮未跑完整前端测试；内置浏览器 viewport 不可用，未完成最终截图视觉验收。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "九张持久化模型",
     "url": "",
     "metadata": "{\"path\": \"backend/app/models/dev_knowledge.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "服务端门禁与完成度",
     "url": "",
     "metadata": "{\"path\": \"backend/app/services/dev_knowledge.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "开发经验 API",
     "url": "",
     "metadata": "{\"path\": \"backend/app/api/v1/dev_knowledge.py\", \"lines\": \"221-489\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "后台看板页面",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "详情与闭环操作",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx\", \"lines\": \"\"}"
    },
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "Plane 官方仓库",
     "url": "https://github.com/makeplane/plane",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "Backstage 官方仓库",
     "url": "https://github.com/backstage/backstage",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "uses_plugin",
     "target_type": "external",
     "title": "Backstage TechDocs",
     "url": "https://backstage.io/docs/features/techdocs/",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "uses_plugin",
     "target_type": "repo",
     "title": "ADR 官方实践仓库",
     "url": "https://github.com/joelparkerhenderson/architecture-decision-record",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "6eeae0fc-458d-514f-8f71-55452c113141",
   "project": "开发经验闭环模块",
   "title": "开发经验模块的数据库、菜单、种子与回滚必须同批交接",
   "summary": "九张新表由 schema_sync 创建；菜单按 route+scope 幂等；两组历史种子使用 UUID5；回滚先备份再删表/菜单。",
   "kind": "standard",
   "priority": "P0",
   "stage": "verify",
   "owner": "admin",
   "context": "后台模块同时改变 ORM、API、动态菜单、前端注册和开发库数据；只交前端或只交模型会造成菜单不可达、表未建或重复项目。",
   "acceptance_criteria": "九张表存在且外键/索引可核对；12 个 OpenAPI 路径可读；/admin/dev-knowledge 与 /admin/tasks 同父级且可见；种子复跑不重复；数据库备份 integrity=ok；回滚步骤和未通过门禁明确。",
   "failure_facts": "全量后端测试收集被既有 known_poses 缺失与 llm_client._rank_provider 导入错误阻塞；完整前端测试尚未执行；不能把聚焦通过写成全量通过。",
   "root_cause": "仓库既有测试依赖和导出契约存在问题，与本模块聚焦回归无关；交付时若只报绿色聚焦测试会掩盖未覆盖范围。",
   "decision": "模型在 app/models/__init__.py 注册，由现有 schema_sync.create_all 建表；菜单使用 seed_ops_menus.py；历史使用 seed_dev_knowledge_gaussian.py 与本脚本；写 API 统一 admin、审计同事务、expected_version 乐观锁；先备份后回滚。",
   "consequences": "生产若禁止应用自动建表，DBA 必须按 ORM 同步 DDL；删除 dev_* 表会永久丢失经验，必须先备份；移除菜单和前端注册才算完整回滚。",
   "verification_plan": "核对 sqlite 九表、nav_menus 同级关系、运行中 OpenAPI 12 路径；两次运行 Gaussian 种子得 created=7/skipped=34 与 created=0/skipped=41；备份 integrity=ok；完整测试缺口保留。",
   "prevention_rule": "数据库变更必须同交表/字段/接口/迁移/回滚；启动后核对 schema_sync 日志和真实表；种子写入必须过 stage_errors；全量收集失败与环境阻塞不得省略。",
   "prevention_check": "部署后 GET /health、读取 /openapi.json、查询 nav_menus；空库先建项目再灌历史；回滚在副本演练并核对行数。",
   "created_at": "2026-11-25 06:23:50",
   "updated_at": "2026-11-25 06:23:50",
   "tags": [
    "数据库与交付",
    "验证与回滚"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "只改模型与页面",
     "outcome": "abandoned",
     "observation": "动态菜单可能不可达，schema_sync 也可能看不到未注册模型。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "模型/API/菜单/注册/种子同批接线",
     "outcome": "succeeded",
     "observation": "真实数据库菜单同级、41 条历史导入和幂等复跑通过。",
     "evidence_uri": ""
    },
    {
     "sequence": 3,
     "approach": "仅以聚焦测试代表全量交付",
     "outcome": "failed",
     "observation": "全量后端收集仍有2个既有错误，完整前端测试未跑，必须显式保留缺口。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "历史导入与幂等",
     "kind": "test",
     "location": "backend/database/migrations/seed_dev_knowledge_gaussian.py",
     "summary": "records=41；首轮 created=7/skipped=34，第二轮 created=0/skipped=41。",
     "result": "passed"
    },
    {
     "title": "导入前数据库备份",
     "kind": "log",
     "location": ".workbuddy/web3d-before-dev-knowledge-history-v2-20261125.db",
     "summary": "SQLite backup integrity=ok，备份时 dev_items=36，文件162,504,704字节。",
     "result": "passed"
    },
    {
     "title": "菜单同级关系",
     "kind": "reproduction",
     "location": "backend/database/migrations/seed_ops_menus.py",
     "summary": "/admin/tasks 与 /admin/dev-knowledge 同 parent_id，is_visible=1，组件分别为 TaskCenterPage/DevKnowledgePage。",
     "result": "passed"
    },
    {
     "title": "全量后端测试收集",
     "kind": "test",
     "location": "backend/tests",
     "summary": "collected 486 items / 2 errors：缺 known_poses；llm_client 缺 _rank_provider。聚焦8项仍通过。",
     "result": "failed"
    },
    {
     "title": "完整前端测试",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx",
     "summary": "本轮只跑开发经验模块9项与类型/构建，未跑完整前端测试。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "模型注册",
     "url": "",
     "metadata": "{\"path\": \"backend/app/models/__init__.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "菜单幂等种子",
     "url": "",
     "metadata": "{\"path\": \"backend/database/migrations/seed_ops_menus.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "前端动态组件注册",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/core/menu/registry.ts\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "doc",
     "title": "数据库与回滚交接",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/hongyang/orbit-capture/DB-CHANGES.md\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "doc",
     "title": "官方集成说明",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/hongyang/orbit-capture/INTEGRATION.md\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "本模块幂等留档种子",
     "url": "",
     "metadata": "{\"path\": \"backend/database/migrations/seed_dev_knowledge_module.py\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "e92220c5-6938-5f37-a0ab-06f0d2c66dbd",
   "project": "开发经验闭环模块",
   "title": "最终验收必须同时核对真实界面、持久化状态和未覆盖项",
   "summary": "聚焦回归、类型与构建通过；真实 Edge 看板/详情/列表验收通过；全量前端 1313 passed、1 个既有超时，后端仍有 2 个既有收集错误。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "模块功能与界面已经落地，但聚焦测试不能代表完整交付；导入自身试错时又出现字段契约、批量替换和文档锚点错误，必须把这些过程也沉淀为后续开发规则。",
   "acceptance_criteria": "聚焦 API+种子与界面测试通过；tsc/build 通过；真实浏览器核对四列、详情、列表、工具栏和关联持久化；数据库九表、菜单同级、12 路径和 reuse 门禁通过；全量未通过项逐项保留。",
   "failure_facts": "模块种子漏 verification_plan；allow_multiple 将 prevention_rule 误改成 prevention_prevention_rule；文档锚点与原文不符导致编辑失败；审计 SELECT 列过窄触发 IndexError；列表截图在抽屉关闭动画结束前采集。",
   "root_cause": "用相近字段名和局部字符串代替完整契约/唯一锚点；只等 DOM 状态类消失，未等视觉动画完成；把自动化中间态误认为最终验收态。",
   "decision": "保留前两条历史，新增本条作为最终验收与纠错记录，并用 supersedes 标明验证口径更新；模块聚焦回归与真实界面/数据库审计作为通过证据，全量既有失败作为 failed/inconclusive 单列，不为绿灯修改无关模块。",
   "consequences": "最终状态是带已知缺口的条件通过，不是全量全绿；后续修复 pointCloudSkeleton 超时、known_poses 依赖和 _rank_provider 导出时，应另建经验项并关联本条。",
   "verification_plan": "重跑聚焦 API+种子与界面测试、tsc/build；执行 Edge CDP 全流程并核对 API 错误与布局；运行数据库/OpenAPI 审计；记录完整前后端测试原始输出并区分既有失败。",
   "prevention_rule": "字段改名先做全树契约搜索；批量替换必须使用完整唯一块并断言命中数；文档锚点只取刚读到的整行；审计 SELECT * 或显式列齐；截图前等待元素移除和动画结束，不把 class 消失当视觉关闭。",
   "prevention_check": "种子字段集合与 ORM 构造参数一致；编辑脚本命中数必须为预期值；审计 ok 表达式覆盖本需求；列表截图无抽屉遮挡；全量红项在交接与本模块经验中同时出现。",
   "created_at": "2026-11-25 09:17:01",
   "updated_at": "2026-11-25 15:41:08",
   "tags": [
    "验证与回滚",
    "防重复犯错"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "按相近字段名维护种子",
     "outcome": "failed",
     "observation": "模块种子漏 verification_plan，门禁测试暴露契约不一致。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "用 allow_multiple 做短字符串替换",
     "outcome": "failed",
     "observation": "prevention_rule 被误改为 prevention_prevention_rule，随后用完整构造块恢复。",
     "evidence_uri": ""
    },
    {
     "sequence": 3,
     "approach": "凭印象定位多行文档锚点",
     "outcome": "failed",
     "observation": "原锚点与当前文件不匹配；改为从刚读取的整行原文定位。",
     "evidence_uri": ""
    },
    {
     "sequence": 4,
     "approach": "审计 reuse 只选 id/number/title",
     "outcome": "failed",
     "observation": "访问闭包字段触发 IndexError；改为 SELECT * 后重跑通过。",
     "evidence_uri": ""
    },
    {
     "sequence": 5,
     "approach": "内置浏览器直接截图",
     "outcome": "abandoned",
     "observation": "viewport 不可用；改用本机 Edge headless CDP，并隔离临时 profile 与令牌。",
     "evidence_uri": ""
    },
    {
     "sequence": 6,
     "approach": "单选项目后立即截图",
     "outcome": "failed",
     "observation": "下拉未关闭且旧项目卡片仍在；增加 Escape 和项目专属卡片等待条件。",
     "evidence_uri": ""
    },
    {
     "sequence": 7,
     "approach": "抽屉 open class 消失即截列表",
     "outcome": "failed",
     "observation": "关闭动画仍遮挡表格；DOM 列表核对通过但截图不算最终视觉证据。",
     "evidence_uri": ""
    },
    {
     "sequence": 8,
     "approach": "聚焦/视觉/持久化/全量分层验收",
     "outcome": "succeeded",
     "observation": "本模块聚焦与真实链路通过，完整前端/后端既有失败被明确保留。",
     "evidence_uri": ""
    },
    {
     "sequence": 9,
     "approach": "补记：用局部尾锚点插入第三条记录",
     "outcome": "failed",
     "observation": "遗漏前一条记录的右花括号，pytest 收集立即报 SyntaxError；按完整 provenance 边界修正。",
     "evidence_uri": ""
    },
    {
     "sequence": 10,
     "approach": "补记：从仓库根目录生成临时验收令牌",
     "outcome": "failed",
     "observation": "读取了另一份环境配置，页面鉴权超时；API 正对照确认令牌有效后，改为 backend 工作目录生成。",
     "evidence_uri": ""
    },
    {
     "sequence": 11,
     "approach": "补记：未读 exact 行就误判证据类型契约缺失",
     "outcome": "failed",
     "observation": "完成审计时仅凭旧印象宣称 document 前后端不一致；读取 EvidenceBody 后确认后端已支持，随后补回归测试而不是改业务代码。",
     "evidence_uri": ""
    },
    {
     "sequence": 12,
     "approach": "补记：手工抄写任务 ID 导致证据复制连续失败",
     "outcome": "failed",
     "observation": "相对目录写错且任务 ID 被反复插入空格，cp/ls 均明确失败；改用绝对目录下的唯一后缀 glob，并在同一命令核验构建与类型检查产物。",
     "evidence_uri": ""
    },
    {
     "sequence": 13,
     "approach": "补记：仅以 DOM 存在判定业务徽标可用",
     "outcome": "failed",
     "observation": "当时只确认徽标节点存在，没有用 elementFromPoint 和真实鼠标验证；该条观察成立，但后续根因判断错误。",
     "evidence_uri": ""
    },
    {
     "sequence": 14,
     "approach": "补记：纠正业务徽标遮挡根因",
     "outcome": "succeeded",
     "observation": "真实 Element 命中与截图确认拦截源是录制页默认模型上传弹窗 .ant-modal-wrap.oc-hub-wrap，不是后台顶栏命中层；关闭弹窗并等待不可见后，真实鼠标点击进入 feature/item 深链。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "开发经验聚焦后端回归",
     "kind": "test",
     "location": "backend/tests/test_dev_knowledge_api.py",
     "summary": "2026-11-25：API 与种子聚焦 9 passed。",
     "result": "passed"
    },
    {
     "title": "开发经验聚焦界面回归",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx",
     "summary": "2026-11-25：DevKnowledgePage.test.tsx 9 passed。",
     "result": "passed"
    },
    {
     "title": "完整前端测试",
     "kind": "test",
     "location": "C:/Users/admin/AppData/Local/Temp/qoder-cli-cn/D--APP-WEB-web3D/9159a5b3-bbcd-44dd-b5a1-924435432093/tasks/bcpaqj97c.output",
     "summary": "141 files passed、2 skipped、1 failed；1313 tests passed、11 skipped、1 failed。pointCloudSkeleton 双射测试 120000ms 超时，另有 2 个 Vitest worker RPC 超时；与本模块聚焦回归分开记录。",
     "result": "failed"
    },
    {
     "title": "完整后端测试收集",
     "kind": "test",
     "location": "backend/tests",
     "summary": "既有 ModuleNotFoundError: known_poses 与 ImportError: _rank_provider 阻塞全量收集。",
     "result": "failed"
    },
    {
     "title": "真实 Edge 界面与交互审计",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-visual-audit-20261125.json",
     "summary": "看板 42 卡片/四列/52px 单行工具栏/无横向溢出；详情五段与 8 条记录；列表 9 列/20 条/3 页；dev-knowledge API HTTP 错误 0。",
     "result": "passed"
    },
    {
     "title": "数据库菜单与 OpenAPI 审计",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-final-audit-20261125.json",
     "summary": "SQLite integrity=ok；九张 dev_* 表；菜单同父级；12 个路径；Gaussian 41 条与本模块种子无缺失；reuse 门禁违规 0。",
     "result": "passed"
    },
    {
     "title": "最终列表纯视觉截图",
     "kind": "screenshot",
     "location": ".workbuddy/dev-knowledge-list-final-20261125.png",
     "summary": "现有列表截图仍带关闭中的详情抽屉；表格 DOM 审计通过，但不能替代无遮挡截图。",
     "result": "inconclusive"
    },
    {
     "title": "最终列表纯视觉截图",
     "kind": "screenshot",
     "location": ".workbuddy/dev-knowledge-list-clean-20261125.png",
     "summary": "关闭动画完全结束且抽屉节点移除后重截；列表 20 行完整可见、无抽屉遮挡，截图人工复核通过。",
     "result": "passed"
    },
    {
     "title": "技术文档证据类型契约回归",
     "kind": "test",
     "location": "backend/tests/test_dev_knowledge_api.py",
     "summary": "API 聚焦回归显式提交 kind=document，断言 201 且 reuse 详情回读该证据；前端六种证据类型与后端契约一致。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "supersedes",
     "target_type": "item",
     "title": "平台架构与门禁历史",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "supersedes",
     "target_type": "item",
     "title": "数据库交付与回滚历史",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "code",
     "title": "最终数据库与 OpenAPI 审计脚本",
     "url": "",
     "metadata": "{\"path\": \".workbuddy/audit-dev-knowledge.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "code",
     "title": "真实 Edge 验收脚本",
     "url": "",
     "metadata": "{\"path\": \".workbuddy/verify-dev-knowledge-edge.mjs\", \"lines\": \"\"}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "doc",
     "title": "完整前端测试原始输出",
     "url": "",
     "metadata": "{\"path\": \"C:/Users/admin/AppData/Local/Temp/qoder-cli-cn/D--APP-WEB-web3D/9159a5b3-bbcd-44dd-b5a1-924435432093/tasks/bcpaqj97c.output\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "a2a855b5-e484-5772-9b3b-0f1611a248c3",
   "project": "开发经验闭环模块",
   "title": "内置功能通过版本化 manifest 自动接入闭环，且不得割裂人工历史",
   "summary": "FEATURE_MANIFESTS 是资产真源；feature_key 唯一绑定自动任务；幂等同步只补缺失；业务徽标、功能详情和项目历史双向直达。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "录制与生成高斯页面持续开发，经验不能依赖开发者记忆和事后补录。新功能必须自动得到项目、标签、scope 任务和六类资产，并可从业务页直达，同时保留已有试错、证据和决策。",
   "acceptance_criteria": "每个内置功能有唯一 feature_key、真实入口、六类资产和可复跑测试；自动任务不覆盖人工字段；scope 离场前资产齐全；业务徽标可真实点击；详情能打开项目全部历史；同步二次零新增；verify/reuse 决策修订保留原因。",
   "failure_facts": "自动任务最初只按 feature_key 过滤，项目历史被割裂；通用 ?item= 深链不打开详情；代码相对路径被伪装为站内链接；验收脚本把隐藏测量行当业务行、把隐藏弹窗节点当可见弹窗，并误判徽标遮挡根因。",
   "root_cause": "功能标识、项目归属和条目深链没有各自形成独立契约；可见性、文本归一化和表格业务行选择依赖了 AntD 的偶然 DOM 结构；未先用真实命中与持久化复核根因。",
   "decision": "采用版本化 FEATURE_MANIFESTS + nullable unique feature_key + 幂等 provision；六类资产作为 scope 离场门禁；功能详情保留项目历史桥接；代码关联使用 metadata.path/lines，仅 HTTP(S) 可点击；验收使用稳定类、getClientRects、tr[data-row-key]、elementFromPoint 与 CDP 真实鼠标。",
   "consequences": "新增功能必须维护 manifest 和徽标，不能只在页面写说明；GET 清单只读，POST 同步才写库；manifest 升级不能覆盖人工内容；浏览器脚本必须适应 AntD 动画和隐藏节点，不能以 DOM 存在替代可见。",
   "verification_plan": "隔离数据库验证 manifest、 provision、六类资产门禁、权限和决策修订；前端覆盖功能清单、通用/功能深链、项目历史、空提交；运行 tsc/build；Edge 真实点击两个徽标并核对 11 条资产、项目 43 卡片、幂等同步、取消决策修订不改库、API/运行时错误为零。",
   "prevention_rule": "新功能先登记 manifest 再开发徽标；路径和符号必须可定位；业务行只用 data-row-key；弹窗关闭按可见性而非节点存在；文本匹配去除空白和零宽字符；真实点击前核对 elementFromPoint；根因必须经正反对照，不把推测写入史册。",
   "prevention_check": "功能清单两条业务行且六类资产齐全；单行同步新建0/补关联0；业务徽标命中自身；项目历史卡片不少于40且四列无横向溢出；代码路径不是链接、官方仓库可点击；取消修订前后 decision/version 一致。",
   "created_at": "2026-11-25 15:41:08",
   "updated_at": "2026-11-29 05:29:24",
   "tags": [
    "功能自动接入",
    "验证与回滚",
    "防重复犯错"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "只给自动任务加 feature_key 过滤",
     "outcome": "failed",
     "observation": "功能详情能看到自动任务，却看不到同项目历史经验；新增项目深链并清除 feature/tag 过滤。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "仅在 feature 深链中设置 selectedId",
     "outcome": "failed",
     "observation": "直接打开 ?item=<uuid> 时详情不出现；增加独立 item effect 和通用深链回归。",
     "evidence_uri": ""
    },
    {
     "sequence": 3,
     "approach": "把仓库相对代码路径放入 url",
     "outcome": "failed",
     "observation": "浏览器把 src/... 解释成站内地址；改为仅 HTTP(S) 可点击，代码位置从 metadata.path/lines 展示。",
     "evidence_uri": ""
    },
    {
     "sequence": 4,
     "approach": "用 modal.confirm 承载决策修订且空原因 throw",
     "outcome": "failed",
     "observation": "产生未处理 Promise rejection；改为受控 Modal，空原因直接提示且不提交。",
     "evidence_uri": ""
    },
    {
     "sequence": 5,
     "approach": "按 ant-modal-open 类判断弹窗可见",
     "outcome": "failed",
     "observation": "真实可见弹窗没有该根类；改用稳定 className 与 getClientRects。",
     "evidence_uri": ""
    },
    {
     "sequence": 6,
     "approach": "使用 ModalClassNames.root 设置稳定类",
     "outcome": "failed",
     "observation": "当前 AntD 类型不接受 root；编译暴露后改用 Modal className。",
     "evidence_uri": ""
    },
    {
     "sequence": 7,
     "approach": "按 tr 总数和 tr:first-child 操作清单",
     "outcome": "failed",
     "observation": "隐藏测量行被计入且点击空；改为 tr[data-row-key]，最终清单恰好两条业务行。",
     "evidence_uri": ""
    },
    {
     "sequence": 8,
     "approach": "全局同步后期待自动跳转",
     "outcome": "failed",
     "observation": "产品只负责同步，不应偷偷导航；验收改为核对新建0/补关联0，再真实关闭弹窗。",
     "evidence_uri": ""
    },
    {
     "sequence": 9,
     "approach": "用 !querySelector 判断录制模型弹窗关闭",
     "outcome": "failed",
     "observation": "关闭动画后隐藏节点仍存在；改为 getClientRects().length===0。",
     "evidence_uri": ""
    },
    {
     "sequence": 10,
     "approach": "点击函数在模板字符串中写单层 \\s",
     "outcome": "failed",
     "observation": "运行时被转义为普通字母 s，无法匹配 AntD 的‘取 消’；等待与点击统一使用双层的 [\\s\\u200b] 归一化。",
     "evidence_uri": ""
    },
    {
     "sequence": 11,
     "approach": "审计 SQL 假设 public_id 是数据库列",
     "outcome": "failed",
     "observation": "SQLite 报 no such column；public_id 是 number 的计算展示，查询改用 number=44。",
     "evidence_uri": ""
    },
    {
     "sequence": 12,
     "approach": "用相对路径保存长运行日志",
     "outcome": "failed",
     "observation": "多次写错目录并污染旧记录；所有验收输出改用根目录绝对 .workbuddy 路径和唯一轮次后缀。",
     "evidence_uri": ""
    },
    {
     "sequence": 13,
     "approach": "把 DOM 存在当成业务徽标可用",
     "outcome": "failed",
     "observation": "真实鼠标被默认模型上传弹窗拦截；关闭并等待不可见后点击成功，纠正此前后台顶栏猜测。",
     "evidence_uri": ""
    },
    {
     "sequence": 14,
     "approach": "manifest 真源 + 六类资产 + 深链 + 真实浏览器正反对照",
     "outcome": "succeeded",
     "observation": "最终 Edge ok=true：两个徽标、各11条资产、43张项目历史卡片、四列、清单幂等、决策取消不改库、API/运行时错误0。",
     "evidence_uri": ""
    },
    {
     "sequence": 15,
     "approach": "按 asset_kind 实现六类门禁并逐类删除关联做负对照",
     "outcome": "succeeded",
     "observation": "frontend/backend_api/data_model/test/doc/repo 六种资产逐一缺失都被 stage_errors 拦截；组合回归 22 passed，修复前 final22 浏览器证据不能替代本轮后端修复验证。",
     "evidence_uri": ""
    },
    {
     "sequence": 16,
     "approach": "manifest 真源 + 六类资产 + 深链 + 真实浏览器正反对照",
     "outcome": "succeeded",
     "observation": "最终 Edge ok=true：两个徽标、各11条资产、43张项目历史卡片、四列、清单幂等、决策取消不改库、API/运行时错误0。",
     "evidence_uri": ""
    },
    {
     "sequence": 17,
     "approach": "manifest 真源 + 六类资产 + 深链 + 真实浏览器正反对照",
     "outcome": "succeeded",
     "observation": "门禁修复并重启后 final25 Edge ok=true：两个徽标、各11条资产、43张项目历史卡片、四列、清单幂等、决策取消不改库、API/运行时错误0。",
     "evidence_uri": ""
    },
    {
     "sequence": 18,
     "approach": "把长逐项审计脚本内联进 Bash heredoc",
     "outcome": "failed",
     "observation": "脚本在执行前触发 unmatched quote / unexpected EOF，未产生审计结果；不能把命令已发出当成检查已执行，也不能在缺少原始错误时臆断为 Windows 长度限制。",
     "evidence_uri": ".workbuddy/dev-knowledge-final-completion-audit-20261126.log"
    },
    {
     "sequence": 19,
     "approach": "将长审计落盘为独立 Python 脚本后执行并保留 JSON",
     "outcome": "succeeded",
     "observation": "2026-11-26：22项需求逐项核对 committed HEAD、FETCH_HEAD、真实库、OpenAPI、浏览器证据、测试与官方文档，全部通过；长命令不得内联，必须落盘、可复跑、保留原始输出。",
     "evidence_uri": ".workbuddy/dev-knowledge-prompt-artifact-audit-20261126.py"
    },
    {
     "sequence": 20,
     "approach": "未先确认测试解释器、工作目录与日志编码",
     "outcome": "failed",
     "observation": "根目录默认 Python 缺 pytest_asyncio、backend/venv 缺 pytest、从 backend 使用相对 .workbuddy 路径不存在；种子虽已成功追加，但默认 GBK 回读日志触发 UnicodeEncodeError。失败发生在验证器，不得误判为产品缺陷或种子未执行。",
     "evidence_uri": ".workbuddy/dev-knowledge-module-history-seed-first-20261126.log"
    },
    {
     "sequence": 21,
     "approach": "按既往日志锁定 .venv312 并用独立 UTF-8 脚本核对种子",
     "outcome": "succeeded",
     "observation": "先备份且 integrity=ok；独立脚本按 UTF-8/GBK 回退读取原始输出，首轮 synced=1、次轮 synced=0，最终 attempts/evidence 无重复、feature_key 人工历史保留、数据库 integrity=ok。验证前必须核对解释器、cwd、路径和编码。",
     "evidence_uri": ".workbuddy/verify-dev-knowledge-history-seed-20261126.py"
    },
    {
     "sequence": 22,
     "approach": "补记：仅以资产数量判断自动功能任务已闭环",
     "outcome": "failed",
     "observation": "2026-11-29 审计发现 KB-0047 已有 11 条资产却仍是 scope，且无决策、试错和证据；自动 provision 只解决关联，不自动承接历史结论。",
     "evidence_uri": ".workbuddy/dev-knowledge-final-state-audit-20261129.json"
    },
    {
     "sequence": 23,
     "approach": "补记：把真实录制历史幂等汇总到功能任务",
     "outcome": "succeeded",
     "observation": "按稳定 UUID 只追加缺失试错/证据/历史关联；仅未人工修订的 scope 任务可补决策并进入 verify，服务端 stage_errors 复核，4D 真机未验保持 inconclusive。",
     "evidence_uri": "backend/database/migrations/seed_dev_knowledge_gaussian.py"
    },
    {
     "sequence": 24,
     "approach": "补记：用 replace_all 替换通用 dispose 尾锚点",
     "outcome": "failed",
     "observation": "新增部署测试时通用锚点命中三处，拆断旧迁移测试并重复插入新测试；按交付基线恢复原测试，再只在文件末尾追加一次。批量替换必须使用唯一完整块并核对命中数。",
     "evidence_uri": "backend/tests/test_dev_knowledge_feature_delivery.py"
    },
    {
     "sequence": 25,
     "approach": "补记：补全新库部署顺序与人工字段保护回归",
     "outcome": "succeeded",
     "observation": "feature seed→gaussian history seed 后 KB-0047 进入 verify，二次 feature_closure_updated=false；人工决策/标题/owner/阶段不覆盖；组合回归 27 passed，真实库 integrity=ok。",
     "evidence_uri": ".workbuddy/dev-knowledge-orbit-closure-final-pytest-20261129.log"
    }
   ],
   "evidence": [
    {
     "title": "自动功能闭环后端回归",
     "kind": "test",
     "location": "backend/tests/test_dev_knowledge_features.py",
     "summary": "2026-11-25：manifest/幂等/门禁/权限/决策修订6项，与迁移、种子、API组合共17 passed。",
     "result": "passed"
    },
    {
     "title": "功能闭环前端回归",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx",
     "summary": "2026-11-25：DevKnowledgePage.test.tsx 16 passed，覆盖清单、徽标、项目历史、通用item深链、决策修订和空提交。",
     "result": "passed"
    },
    {
     "title": "类型检查与生产构建",
     "kind": "test",
     "location": ".workbuddy/dev-knowledge-feature-closure-build-final18-20261125.log",
     "summary": "2026-11-25：tsc -b exit 0；vite build exit 0。",
     "result": "passed"
    },
    {
     "title": "真实 Edge 完整功能闭环验收",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-feature-closure-browser-audit-20261125.json",
     "summary": "2026-11-25 final22 ok=true；录制/高斯徽标真实点击、各11条资产、项目历史43卡片/四列、清单两条业务行且六类齐全、同步新建0补关联0、取消决策修订不改库、API错误0、运行时异常0。",
     "result": "passed"
    },
    {
     "title": "多轮浏览器失败原始记录",
     "kind": "log",
     "location": ".workbuddy/dev-knowledge-feature-closure-browser-run-final22-20261125.log",
     "summary": "final16通用item深链超时；final17/final19/final21取消按钮定位失败；final18清单在并行构建期间空数据；final20隐藏弹窗节点误判。逐条修复后final22全流程通过，失败轮次保留不覆盖。",
     "result": "failed"
    },
    {
     "title": "推送后需求逐项审计",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-prompt-artifact-audit-20261126.json",
     "summary": "2026-11-26：c83ab58 已推送且 HEAD=FETCH_HEAD；22项需求逐项审计 ok=true、unmet_requirements=[]。",
     "result": "passed"
    },
    {
     "title": "推送后组合回归与构建",
     "kind": "test",
     "location": ".workbuddy/dev-knowledge-postpush-build-20261126.log",
     "summary": "2026-11-26：后端聚焦22 passed；前端16 passed；tsc -b exit 0；vite build 13.53s exit 0。",
     "result": "passed"
    },
    {
     "title": "真实库模块史册追加与幂等",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-module-history-seed-idempotency-20261126.json",
     "summary": "2026-11-26：备份 integrity=ok；首轮 synced=1、次轮 synced=0；最终试错/证据无重复，2条自动功能任务与46条人工历史保留，数据库 integrity=ok。",
     "result": "passed"
    },
    {
     "title": "自动功能任务真实库闭环",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-orbit-feature-closure-state-20261129.json",
     "summary": "2026-11-29：KB-0047=verify，5 次试错、5 条证据（4 passed/1 inconclusive）、14 条关联；除 decision/consequences/stage 外人工字段零变化，integrity=ok。",
     "result": "passed"
    },
    {
     "title": "新库部署顺序与组合回归",
     "kind": "test",
     "location": ".workbuddy/dev-knowledge-orbit-closure-final-pytest-20261129.log",
     "summary": "2026-11-29：隔离后端 27 passed，覆盖 feature seed→history seed、二次幂等、人工决策保护、六类资产门禁和阶段门禁。",
     "result": "passed"
    },
    {
     "title": "开发经验界面与录制质量最终回归",
     "kind": "test",
     "location": ".workbuddy/dev-knowledge-orbit-closure-final-vitest-20261129.log",
     "summary": "2026-11-29：DevKnowledgePage 16 passed；orbit-capture 214 passed；完整前端 1364 passed/11 skipped；tsc -b 与 Vite production build 通过。",
     "result": "passed"
    },
    {
     "title": "当前完成审计与浏览器边界",
     "kind": "reproduction",
     "location": ".workbuddy/dev-knowledge-prompt-artifact-audit-20261129.json",
     "summary": "2026-11-29：21 项需求中 20 项取得证据；最新 4D 按钮级复验因内置 Browser 无可见交互视口未执行，未使用脚本点击绕过。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "版本化功能资产真源",
     "url": "",
     "metadata": "{\"path\": \"backend/app/services/dev_knowledge_catalog.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "幂等 provision 与资产门禁",
     "url": "",
     "metadata": "{\"path\": \"backend/app/services/dev_knowledge_features.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "功能清单 API",
     "url": "",
     "metadata": "{\"path\": \"backend/app/api/v1/dev_knowledge.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "业务徽标与功能清单",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/dev-knowledge/FeatureClosure.tsx\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "项目历史与通用条目深链",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx\", \"lines\": \"\"}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "决策修订与资产结构化展示",
     "url": "",
     "metadata": "{\"path\": \"src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx\", \"lines\": \"\"}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "code",
     "title": "最终浏览器验收脚本",
     "url": "",
     "metadata": "{\"path\": \".workbuddy/verify-dev-knowledge-feature-closure-edge.mjs\", \"lines\": \"\"}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "code",
     "title": "最终数据库/浏览器/文档审计",
     "url": "",
     "metadata": "{\"path\": \".workbuddy/audit-dev-knowledge-feature-closure.py\", \"lines\": \"\"}"
    },
    {
     "relation_type": "builds_on",
     "target_type": "item",
     "title": "平台架构与门禁历史",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    },
    {
     "relation_type": "builds_on",
     "target_type": "item",
     "title": "最终验收与纠错历史",
     "url": "",
     "metadata": "{\"path\": \"\", \"lines\": \"\"}"
    }
   ]
  },
  {
   "id": "03a4a62c-5ef0-51ba-966d-bd2f64db1252",
   "project": "开发经验闭环模块",
   "title": "训练任务列表改用 DB 索引 + 按需读日志，并保持日志落盘路径统一",
   "summary": "列表 fast=1 从约 9s 降到约 0.2s；DB 保存 log_path/log_size/metrics_json，原始日志按需读取；每小时回填且幂等。后续新训练必须写入 backend/logs/opensplat，否则索引与指标断链。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "训练任务列表此前每次切换页签都要扫描 backend/logs/opensplat/*.log 并解析指标，291 条任务首屏约 9 秒；任务状态（DB）与日志（文件）分散，日志清理后指标无法留存。",
   "acceptance_criteria": "1) fast=1 列表只读 opensplat_tasks，291 条 < 500ms；2) 任务行包含 log_path/log_size/log_mtime/metrics_json；3) 每小时回填幂等（重复执行 updated 固定、inserted=0）；4) 原始日志仍可按需打开，不阻塞列表。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "采用混合存储：DB 存结构化索引与结果（状态/进度/设备/log_path/metrics_json），原始日志留在 backend/logs/opensplat；/api/v1/experimental/tasks?fast=1 只读 DB，日志抽屉按需读取；ops 任务 training_log_index 每小时回填。",
   "consequences": "收益：列表 0.12–0.19s，日志页首次约 1.6s、二次约 0.4s，指标在日志清理后仍保留。代价：多一个每小时运维任务；历史 228/291 条没有原始日志，无法补出指标。",
   "verification_plan": "1) 连续两次手动执行回填，核对 updated/inserted 幂等；2) 对比 fast=1 与全量扫描耗时；3) 核对 S07 m048 的 log_size/metrics_json 与日志一致；4) 前端日志页首次/切换加载态。",
   "prevention_rule": "训练进程必须把日志写入 backend/logs/opensplat/<task_uid>.log，并让任务行 log_path 指向它；列表默认路径禁止回退到逐文件扫描。",
   "prevention_check": "后续手动处理清单：1) 新增训练通道后，先在 /admin/tasks 跑一次「训练日志索引回填」；2) 确认任务行 log_path/log_size 非空；3) 清理日志目录前确认 metrics_json 已写入；4) 若走 .workbuddy/evidence 队列，先把日志镜像到 backend/logs/opensplat；5) 每次改日志格式后重跑回填并抽查一条任务。",
   "created_at": "2026-12-05 09:28:34",
   "updated_at": "2026-12-05 10:38:33",
   "tags": [
    "数据库与交付",
    "验证与回滚"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先给 opensplat_tasks 增加日志索引列并用脚本回填，再把列表接口切到 DB-only 快路径，最后用每小时 ops 任务维持索引。",
     "outcome": "succeeded",
     "observation": "291 条任务中 63 条有日志索引；fast=1 约 0.19s；回填连续两次 updated=63/inserted=0。",
     "evidence_uri": "backend/app/api/v1/experimental.py"
    }
   ],
   "evidence": [
    {
     "title": "列表性能对照：fast=1 约 0.19s，全量扫描约 9s",
     "kind": "metric",
     "location": "backend/app/api/v1/experimental.py list_tasks(fast=1)",
     "summary": "291 条任务；重复请求 0.12–0.19s，全量扫描约 9s；前端日志页复访约 0.4s。",
     "result": "passed"
    },
    {
     "title": "索引回填幂等与 S07 指标覆盖",
     "kind": "log",
     "location": "ops_task_runs / opensplat_tasks",
     "summary": "连续两次执行 updated=63、inserted=0；S07 m048 log_size=40264、metrics_json 非空；cron 17:00 成功。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "列表快路径 / 任务序列化",
     "url": "backend/app/api/v1/experimental.py",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "每小时日志索引回填任务",
     "url": "backend/app/services/ops_center.py",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "日志页加载与缓存",
     "url": "src/web-frontend/src/admin/modules/opensplat/OpenSplatLogs.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "开发方案任务：日志处理与经验看板（按清单执行）",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "a333602b-3d77-5164-84df-51c0033ec524",
   "project": "开发经验闭环模块",
   "title": "开发方案任务：日志处理与经验看板（按清单执行）",
   "summary": "开发任务统一入口：先建方案任务，再按清单执行，修复与优化回填同一看板。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "问题定位（2026-12-05）：训练日志索引的执行记录 KB-0053 在「沉淀与复用」，定时任务 /admin/tasks/training_log_index 正常（18:00 成功）；缺失的是「立项」里的方案任务清单，本卡补齐。\n\n用户要求：所有开发先在本看板创建方案任务，按清单执行，并在同一看板统一记录修复与优化。\n\n当前清单：\n1. [完成] 训练日志 DB 索引 + fast 列表 + 每小时回填（KB-0053）\n2. [完成] 经验看板栏目配置、拖拽排序、固定栏删除保护（KB-0055）\n3. [待办] CPU 队列日志镜像到 backend/logs/opensplat，并接入每小时回填\n4. [待办] 方案任务卡与 /admin/tasks 定时任务双向定位与状态核对",
   "acceptance_criteria": "1) 每项任务在本卡有状态、执行记录与证据；\n2) 完成的修复/优化在看板有独立记录卡并双向关联；\n3) 定时任务可在 /admin/tasks 与看板卡互相定位；\n4) 未完成项保持待办并写清下一步与验收口径。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-05 10:38:32",
   "updated_at": "2026-12-05 10:41:58",
   "tags": [
    "数据库与交付",
    "架构与门禁"
   ],
   "attempts": [],
   "evidence": [],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "训练日志索引与列表加速（已完成记录）",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "external",
     "title": "定时任务：训练日志索引回填（每小时）",
     "url": "http://localhost:5173/admin/tasks",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "记录卡：栏目配置与拖拽排序",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "5d8fb732-51a3-5fa4-922a-c31490d0a7a6",
   "project": "开发经验闭环模块",
   "title": "经验看板栏目支持项目级配置、拖拽排序与固定栏删除保护",
   "summary": "栏目按项目持久化；列头纯图标编辑/右插/删除；默认四栏不可删；拖拽排序可回写。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "看板原先固定四栏，无法按项目流程新增、改名或排序；默认四栏与新增栏目需要不同的删除权限。",
   "acceptance_criteria": "栏目配置按项目持久化；列头提供编辑与右侧新增；自定义栏目可删除；默认四栏不可删除；列可拖拽排序并持久化；前后端测试与真机验证通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "dev_projects.stages_json 存栏目顺序与名称；PUT /projects/{id}/stages 校验固定栏、空栏目与卡片归属；前端用 @dnd-kit/sortable 排序，列头纯图标操作。",
   "consequences": "自定义栏目不强制内置门禁；删除仅限空栏目；并发编辑无版本号（当前单管理员场景）。",
   "verification_plan": "后端 7/7；前端 dev-knowledge 20/20 + tsc 0；Playwright 真机新增/删除/拖拽，0 个 4xx；固定栏删除返回 409。",
   "prevention_rule": "栏目相关改动必须同时覆盖：后端固定栏保护、空栏目删除校验、列头交互、拖拽排序、单测与真机；固定栏只允许改名/排序，不允许删除。",
   "prevention_check": "改动后运行：backend pytest tests/test_dev_knowledge_api.py；frontend vitest DevKnowledgePage.test.tsx；node .workbuddy/evidence/devkb/verify_ui_playwright.mjs。",
   "created_at": "2026-12-05 10:38:32",
   "updated_at": "2026-12-05 10:39:20",
   "tags": [
    "验证与回滚",
    "架构与门禁"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先做项目级 stages_json 与接口，再接前端列头与 dnd-kit 排序，最后用 Playwright 真机验证。",
     "outcome": "succeeded",
     "observation": "真机新增插入右列、删除还原、拖拽调整顺序均成功，0 个 4xx。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "Playwright 真机：新增/删除/拖拽与固定栏保护",
     "kind": "test",
     "location": ".workbuddy/evidence/devkb/verify_ui_playwright.mjs",
     "summary": "fixedDeleteIcons=0；addedDeleteVisible=1；afterAdd 新列位于第 2 位；afterDrag 第 1 列移至第 3 位；bad=0。",
     "result": "passed"
    },
    {
     "title": "前端回归：20/20 + tsc 0",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx",
     "summary": "覆盖固定栏无删除图标、新增栏可删、栏目重排纯函数、编辑回填等。",
     "result": "passed"
    },
    {
     "title": "后端回归：7/7，固定栏删除 409",
     "kind": "test",
     "location": "backend/tests/test_dev_knowledge_api.py",
     "summary": "覆盖栏目改名/扩展、固定栏保护、非法颜色 422、未知项目 stats 兼容。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "方案任务：日志处理与经验看板",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "训练日志索引与列表加速（已完成记录）",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "看板页面：栏目工具与拖拽",
     "url": "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "栏目接口：固定栏保护与校验",
     "url": "backend/app/api/v1/dev_knowledge.py",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "重排纯函数",
     "url": "src/web-frontend/src/admin/modules/dev-knowledge/constants.ts",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "0a8c9163-e6f2-5e79-ac6f-104f566e3be9",
   "project": "录制与生成高斯系列",
   "title": "4DGS 录制→训练→交付闭环经验归档（审计清单）",
   "summary": "4DGS 全链路经验盘点：交付契约、素材门禁、逐帧训练、覆盖缺口，统一在本卡索引并关联记录卡。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "审计范围：录制参数 → 素材门禁 → 逐帧训练 → 4D 交付包 → 模型履历 → 已知坑。\n盘点基数：看板 54 卡、26 个 4D ZIP、53 条 RobotExpressive-Dance 训练、官方交付 receipts。\n\n当前清单：\n1. [完成] 交付契约：12fps 逐帧 PLY、13/25/49/97 帧、time_N ← m(2N)（KB-0057）\n2. [完成] 素材门禁：26 包仅 1 个正式评级 T0（96.6%），0 T1/T2（KB-0058）\n3. [完成] 训练与交付现状：逐帧静态 3DGS、S07 25/25、CPU≈9.4 分钟/帧（KB-0059）\n4. [完成] 覆盖审计：已入册 / 仅文档 / 缺口清单（KB-0060）\n5. [缺口] 官方 v1.3 原文未入库、8s@24 193 帧未实现、canonical 4DGS 未做、供应商不负责播放器\n\n后续规则：新增 4D 事实先更新本卡清单，再建/更新记录卡并回填证据。",
   "acceptance_criteria": "1) 生命周期每段都有记录卡或文档证据；\n2) 缺口项明确写“未完成”，不得用 13 帧样片冒充全链路完成；\n3) 本卡与四张记录卡双向关联；\n4) 新增 4D 结论必须先更新本卡再改代码/文档。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-05 11:22:22",
   "updated_at": "2026-12-05 11:25:10",
   "tags": [
    "工程规范",
    "4DGS 训练"
   ],
   "attempts": [],
   "evidence": [],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "交付契约：12fps 逐帧 PLY 与时间映射",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "素材门禁：26 包仅 1 个 T0",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "训练与交付现状：S07 25/25",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "覆盖审计与缺口清单",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "55f41a3a-e2e5-5b7d-9231-26fd8f1e8ddf",
   "project": "录制与生成高斯系列",
   "title": "4DGS 交付契约：12fps 逐帧 PLY、13/25/49/97 帧与时间映射",
   "summary": "官方只收逐帧 PLY；目录、命名、帧数、大小与时间映射固定，4s 需确认、8s 暂不接收。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "4D 交付曾按内部模型名与 25/49 帧打包；供应商要求 time_NNNNN.ply、目录 <Model>/<Model>_<Action>_12fps，且不写播放器。\nSHA 对照证明 time_00001 对应 24fps 的 m002，而不是 m001；若按 time_N←mN 导出会把动作整体错位。",
   "acceptance_criteria": "1) 目录与文件名符合官方；2) 帧数 ∈ {13,25,49,97}；3) 单帧 ≤1GB、整动作 ≤4GB；\n4) time_N ← 24fps source moment 2N；5) PLY 62 属性 / 45 f_rest 列；6) 4s 需人工确认、8s 不接收。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "导出器按 12fps 索引：1s=13、2s=25、4s=49、8s=97；官方目录只放 time_*.ply，无 meta/poster/manifest；内部 25 帧与官方 13 帧分包，内部目录不混入交付路径；4s 需人工确认，8s 不接收。",
   "consequences": "13 帧包 0.205GB、25 帧内部包 0.3998GB；点数 66–72k 低于 100–160k 建议，receipt 会带警告；4s/8s 当前不可直接交付。",
   "verification_plan": "receipt schema 校验 13/25 帧；check_exit=0；map JSON 逐帧核对 time_N↔m(2N)；官方目录无 meta/poster/内部 uid。",
   "prevention_rule": "以 receipt + map 为真源；任何 fps/帧数/命名变更必须同步导出器、验收脚本和官方说明；禁止按 time_N←mN 假设。",
   "prevention_check": "",
   "created_at": "2026-12-05 11:22:50",
   "updated_at": "2026-12-05 11:23:05",
   "tags": [
    "工程规范",
    "4DGS 训练"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先按 25 帧内部包训练，再按官方 12fps 规则筛偶数时刻生成 13 帧样片；用 SHA 对照确认时间映射。",
     "outcome": "succeeded",
     "observation": "13 帧官方样片与 25 帧内部包均生成；time_00001 的 SHA 与 m002 一致，映射修正为 2N。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "官方 13 帧样片 receipt 校验",
     "kind": "test",
     "location": "models/opensplat/4dgs-deliveries/receipts/RobotExpressive-S07_Dance_12fps.json",
     "summary": "13 帧 / 12fps / 1s / 0.205GB / 62 属性 / 45 f_rest / 全帧 SHA。",
     "result": "passed"
    },
    {
     "title": "内部 25 帧包 receipt",
     "kind": "test",
     "location": "models/opensplat/4dgs-deliveries/_internal/receipts/RobotExpressive-S07_Dance_12fps.json",
     "summary": "25 帧 / 2s / 0.3998GB / 顶点 66,470–71,902。",
     "result": "passed"
    },
    {
     "title": "时间映射 time_N ↔ m(2N)",
     "kind": "document",
     "location": "models/opensplat/4dgs-deliveries/receipts/RobotExpressive-S07_Dance_12fps-map.json",
     "summary": "time_00001 → source_moment_24fps=2 → robotexpressive_s07_m002；官方目录只用 time_NNNNN.ply。",
     "result": "passed"
    },
    {
     "title": "导出器帧数白名单 13/25/49/97",
     "kind": "test",
     "location": "backend/app/api/v1/generation.py:2839",
     "summary": "官方导出只允许 13/25/49/97 帧，目录 {model}/{model}_{action}_12fps/time_{i:05d}.ply。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 审计方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "4D 包导出实现",
     "url": "backend/app/api/v1/generation.py",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "doc",
     "title": "4D 训练素材标准",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/TRAINING-DATA-SPEC.md",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "导出包只承诺已写入的素材与元数据",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "1613f9c9-00ac-59d2-9198-aae54eed4a0b",
   "project": "录制与生成高斯系列",
   "title": "4D 素材门禁：26 个包仅 1 个 T0、取景 96.6% 未达 T1",
   "summary": "26 个 4D ZIP 中仅 1 个有正式评级（T0，96.6%）；0 个 T1/T2；10fps、有效运动和取景合格率是主因。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "4D 素材标准定义 T0/T1/T2。现有 26 个 4D 包需要判断能否进入训练。\n首帧自动取景预检只能看第一帧，不能代替全程质检；配置时长也不能代替有效运动。",
   "acceptance_criteria": "逐包评级；T1 ≥18 机位/4 层/1080p/10fps/2s/层内重叠 15%；T2 ≥24/4/1080p/15fps/5s；\n取景合格率 ≥99%；有效运动 <2s 或 static 必须降级/reject；0 个 T1/T2 必须明示，不得对外称训练级。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "审计结论：26 包中仅 1 个有正式评级清单，为 T0（BrainStem animation_0 S02，24 机位/49 时刻/1176 帧/24fps/2s/mask=true/取景 96.6%）；T1/T2 均为 0。未达 T1 的直接原因是取景 96.6%<99%，其余包多为 10fps、有效运动不足或从未评级。",
   "consequences": "当前 4D 包只能做管线烟测，不能对外称训练级；正式训练前需补采/重录并重新全量评级。",
   "verification_plan": "26 包 inventory 计数；grade manifest 复核 T0/96.6%/24fps/49 时刻；TRAINING-DATA-SPEC 门禁逐条对照；复评只认导出 metadata。",
   "prevention_rule": "训练入口必须读取导出 metadata 的有效运动与评级；不得用首帧预检或配置时长替代；T1/T2 声明必须有全量质检和 ≥99% 合格率。",
   "prevention_check": "",
   "created_at": "2026-12-05 11:23:31",
   "updated_at": "2026-12-05 11:23:32",
   "tags": [
    "环绕录制",
    "4DGS 训练"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先盘点 26 个 4D ZIP，再对唯一有正式评级清单的包复核 T0/96.6%，其余按 fps、有效运动与评级状态归类。",
     "outcome": "succeeded",
     "observation": "26 包中 25 个无正式评级；唯一评级包为 T0，取景 96.6% 未达 T1 的 99% 下限。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "26 个 4D 包清单",
     "kind": "document",
     "location": ".workbuddy/evidence/4d-capture-inventory-20261204.json",
     "summary": "26 个 ZIP；仅 BrainStem S02 20261204-021929 为 24fps，其余多为 10fps。",
     "result": "passed"
    },
    {
     "title": "唯一正式评级：T0 / 96.6%",
     "kind": "metric",
     "location": ".workbuddy/evidence/4d-bundle-grade-20261204.manifest.json",
     "summary": "24 机位 / 49 时刻 / 1176 帧 / 24fps / 2s / mask=true；training_grade=T0；quality_pass_rate_pct=96.6；警告：取景未达 T1（97%<99%）。",
     "result": "passed"
    },
    {
     "title": "素材等级与硬标准",
     "kind": "document",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/TRAINING-DATA-SPEC.md",
     "summary": "T0/T1/T2 机位、层数、分辨率、帧率、时长、重叠、取景与有效运动门禁。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 审计方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4D 训练按有效运动评级",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "轨迹与帧数估算真源",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "doc",
     "title": "4D 素材标准文档",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/TRAINING-DATA-SPEC.md",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "ce664f9f-02ea-537e-b74c-9f70dfbbc15b",
   "project": "录制与生成高斯系列",
   "title": "4D 训练与交付现状：逐帧静态 3DGS、S07 25/25、CPU≈9.4 分钟/帧",
   "summary": "canonical 4DGS 暂停；S07 25 个偶数帧全部完成（48v/960/1500，CPU≈3.93h），奇数帧为采样外；13 帧样片已交付。",
   "kind": "decision",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "供应商只交逐帧 PLY、不写播放器；本机 4GB GPU 不可用。\n需要明确当前训练路线、完成度与交付边界，避免把逐帧静态 3DGS 说成 canonical 4DGS。",
   "acceptance_criteria": "25 个训练帧全部完成并可入库；参数/耗时/产物可追溯；官方 13 帧样片可导出；\n奇数帧统一标采样外；对外明确“逐帧静态序列，不是 canonical 4DGS”。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "走逐帧静态 3DGS 序列：S07 取 24fps 偶数时刻 m000..m048 共 25 帧，统一 48v/960p/1500 步/densify800 训练（CPU 约 9.4 分钟/帧，25 帧合计 3.93h）；官方样片取其中 13 帧按 12fps 导出。canonical 4DGS 专项暂停，4GB GPU 不用于该路线。",
   "consequences": "不是同一个 canonical 4D 模型；奇数帧未训练但属于采样外，不是缺陷；4s/8s 未交付；13 帧样片通过不等于全链路 4DGS 达标。",
   "verification_plan": "dev_model_runs 核对 25/25 completed；finalize-report 25 帧 check_exit=0；receipts 核对 13/25 帧；按首末 run 时间计算总耗时。",
   "prevention_rule": "逐帧静态序列不得称 canonical 4DGS；新动作按 25 帧预算排期；奇数帧统一标采样外；GPU 能力未达标前不切换路线。",
   "prevention_check": "",
   "created_at": "2026-12-05 11:24:22",
   "updated_at": "2026-12-05 11:24:23",
   "tags": [
    "4DGS 训练",
    "OpenSplat"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "按 CPU 队列逐帧训练 25 个偶数时刻，watchdog 自动重训失败帧，最后打包 13 帧官方样片与 25 帧内部包。",
     "outcome": "succeeded",
     "observation": "25/25 完成，首末时间 14:16:19–18:11:51（3.93h）；13 帧与 25 帧 receipt 均通过。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "S07 训练 25/25 completed",
     "kind": "metric",
     "location": "dev_model_runs where uid like 'robotexpressive_s07_m%'",
     "summary": "25 条全部 completed；首末 run 2026-12-04 14:16:19 → 18:11:51，合计 3.93h，约 9.4 分钟/帧。",
     "result": "passed"
    },
    {
     "title": "S07 finalize 25 帧检查",
     "kind": "test",
     "location": ".workbuddy/evidence/s07-training/finalize-report.json",
     "summary": "frames=25，check_exit=0，ledger_exit=0。",
     "result": "passed"
    },
    {
     "title": "交付样片 13 帧 + 内部 25 帧",
     "kind": "test",
     "location": "models/opensplat/4dgs-deliveries/receipts/ 与 _internal/receipts/",
     "summary": "13 帧 1s 官方样片与 25 帧 2s 内部包均生成，SHA 与映射留档。",
     "result": "passed"
    },
    {
     "title": "统一交付档 48v/960/1500/densify800",
     "kind": "document",
     "location": "docs/04-开发文档/录制到训练统一标准-CPU预览档-2026-12-02.md",
     "summary": "RobotExpressive 交付档 48v/1500 33.28/0.9861；960p 为 CPU 稳定上限。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 审计方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 交付契约",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "高斯生成与 OpenSplat 训练闭环",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "3D/4D 环绕录制棚闭环",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 与 3DGS 能力边界",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "cf53a5a3-d665-5503-beef-ecf75b3b541d",
   "project": "录制与生成高斯系列",
   "title": "4DGS 闭环经验覆盖审计：已入册 / 仅文档 / 缺口（2026-12-05）",
   "summary": "看板原有录制/门禁/功能卡；交付契约、26 包评级、S07 训练台账此前只在文档与工件，本次补卡；仍保留 4 项缺口。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "回答“4DGS 整个录制到训练闭环经验是否都记录在册”。\n盘点：看板 54 卡 / 4 项目 / 80 条模型履历、26 个 4D ZIP、53 条 RobotExpressive-Dance 训练、官方交付 receipts 与 docs。",
   "acceptance_criteria": "生命周期六段逐项给出覆盖状态与证据；缺口明确写“未完成”，不得用 13 帧样片冒充全链路完成；\n每段能跳到记录卡或文档；后续新增 4D 事实先更新本卡。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "覆盖结论——已入册：录制轨迹/层数/帧数真源、有效运动门禁、1080p 下限、4D 全包裹预设、录制与生成功能闭环；仅文档/工件：12fps 交付契约、26 包评级、S07 训练台账，本次补为 KB-0057/0058/0059；缺口：官方 v1.3 原文未入库、8s@24=193 帧未实现、canonical 4DGS 未做、供应商不负责播放器。",
   "consequences": "看板现在能索引 4D 关键经验；4 项缺口仍未闭环，不能被“13 帧样片通过”掩盖。",
   "verification_plan": "inventory.json 核对 54 items/4 projects/80 runs；items.txt 与 key_cards.json 对照 4D 关键词；26 包 inventory 与 grade manifest；S07 run 计数 25/25。",
   "prevention_rule": "任何 4D 结论先查本卡覆盖矩阵；文档更新后同步卡片；新增缺口必须写明证据状态，禁止用首次样片代表全链路。",
   "prevention_check": "",
   "created_at": "2026-12-05 11:24:48",
   "updated_at": "2026-12-05 11:24:49",
   "tags": [
    "工程规范",
    "4DGS 训练"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先导出看板、模型履历与文档清单，再按生命周期六段对照，最后补三张记录卡并双向关联。",
     "outcome": "succeeded",
     "observation": "发现 3 类信息只存在于文档/工件，已补卡；另保留 4 项明确缺口。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "看板全量盘点 54 卡 / 4 项目 / 80 履历",
     "kind": "document",
     "location": ".workbuddy/evidence/4dgs-audit/inventory.json",
     "summary": "导出项目、54 条经验项、80 条模型履历；含阶段、类型、证据与关联计数。",
     "result": "passed"
    },
    {
     "title": "4D 关键词卡片与关键卡全文",
     "kind": "document",
     "location": ".workbuddy/evidence/4dgs-audit/items.txt; key_cards.json",
     "summary": "逐卡标出 4D/录制/训练/交付关键词；KB-0002/0003/0011/0039/0047/0048 等已入册。",
     "result": "passed"
    },
    {
     "title": "26 包与 S07 25/25 复核",
     "kind": "metric",
     "location": ".workbuddy/evidence/4d-capture-inventory-20261204.json; dev_model_runs",
     "summary": "26 个 4D ZIP；S07 25 条 run 全部 completed；唯一正式评级 T0/96.6%。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "4DGS 审计方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "交付契约记录",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "素材门禁记录",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "训练与交付现状记录",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "录制棚功能闭环",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "生成与训练功能闭环",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "doc",
     "title": "盘点清单与关键卡",
     "url": ".workbuddy/evidence/4dgs-audit/",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "7ca473b0-9a26-5a03-b970-bbd54d480dc1",
   "project": "录制与生成高斯系列",
   "title": "录制格式兼容与官方颜色面板补齐",
   "summary": "后端已收 9 种格式，录制棚只支持 6 种；先补 FBX/STL/SOG，再评估官方 7 项颜色后处理。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "当前事实：\n- 后端 models.py 允许 glb/gltf/ply/spz/obj/fbx/stl/splat/sog（9 种）。\n- 录制棚白名单只有 glb/gltf/obj/ply/spz/splat（6 种），缺 FBX、STL、SOG。\n- 骨骼动画：GLB/GLTF 已接 AnimationMixer；FBX 未接。\n- 颜色：现有画质面板是三点布光 + Filmic/Neutral + 环境反射；官方截图是 7 项颜色后处理（色调/温度/饱和度/亮度/黑点/白点/透明度 + 应用/重置），当前没有。\n\n清单：\n1. [完成] 格式白名单对齐后端：FBX / STL / SOG（KB-0062）\n2. [完成] FBX 动画 clips 接入并真实加载（2 段 clip）\n3. [完成] 官方颜色面板 7 项（KB-0064，模型级）\n4. [完成] 颜色同时作用于预览与捕获（mesh + splat）\n5. [完成] 回归与真机验证（tsc 0 / core 234 / A-B 出帧）\n\n风险：Spark 高斯走 sp.render，不经过 three 后处理链；颜色后处理必须同时覆盖 mesh 与 splat，不能只做一半。",
   "acceptance_criteria": "1) 录制棚可加载/录制 9 种后端白名单格式；\n2) FBX 骨骼动画可预览并进入抽帧动态来源；\n3) 官方颜色 7 项在预览与导出帧中一致（mesh 与 splat 都生效）；\n4) 不支持格式必须给出明确提示，不得静默空模型；\n5) 类型检查、聚焦测试与真实浏览器加载各格式通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-06 04:16:49",
   "updated_at": "2026-12-06 05:49:02",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [],
   "evidence": [],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "格式兼容记录卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "颜色后处理记录卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "模型级颜色记录（替代整屏滤镜）",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "b1a4ce54-f3a9-5543-8343-7e6b3ddb332c",
   "project": "录制与生成高斯系列",
   "title": "录制棚格式白名单对齐后端：FBX、STL、SOG 与 FBX 骨骼动画",
   "summary": "后端已允许 9 种格式，录制棚补齐 FBX/STL/SOG；FBX 骨骼动画进入动画片段，真实浏览器三种格式均加载成功。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "后端 models.py 允许 glb/gltf/ply/spz/obj/fbx/stl/splat/sog（9 种），录制棚只支持 6 种；FBX 骨骼动画原本无加载器，SOG 虽在模型库可存但录制视口不认。",
   "acceptance_criteria": "9 种后端格式均可在录制棚加载/录制；FBX clips 被识别并可做 4D 时序；未知格式明确提示；类型检查与真实浏览器加载通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "新增 core/modelFormats.ts 作为扩展名真源：网格 glb/gltf/obj/fbx/stl，高斯 spz/splat/sog，ply 保持文件头探测。CaptureViewport 接 FBXLoader/STLLoader，SOG 继续走 Spark SplatMesh；文件选择、类型纠正、本地入库、模型中心和 i18n 白名单统一补齐。",
   "consequences": "USDZ/DAE/BVH/PMX 和 canonical 4D 序列仍不支持；STL/OBJ 无动画；SOG 依赖 Spark 的 PCSOGS 解析；FBX 外部贴图缺失时仍会报资源加载错误。",
   "verification_plan": "tsc 0；modelFormats 4/4；Playwright 真实录制页分别加载 FBX/STL/SOG，资源 200 且无“加载失败/解析为空”；FBX 识别 2 段 clip。",
   "prevention_rule": "录制棚白名单必须与后端 VALID_EXTENSIONS 对齐；新增格式必须同时覆盖加载器、类型识别、文件选择、入库与 i18n，并补 modelFormats 测试。",
   "prevention_check": "",
   "created_at": "2026-12-06 04:25:54",
   "updated_at": "2026-12-06 04:25:56",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先抽出格式真源，再补 FBX/STL 加载分支与 SOG 扩展名，最后用 Playwright 在真实录制页分别加载三种格式。",
     "outcome": "succeeded",
     "observation": "FBX/STL/SOG 均加载成功且资源 200；FBX 显示“骨骼动画 · 已识别 2 段 clip”。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "真实录制页加载 FBX（Samba Dancing）",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/format-FBX.png",
     "summary": "模型已加载，资源 200；UI 显示“骨骼动画 · 已识别 2 段 clip，可做 4D 时序素材”。",
     "result": "passed"
    },
    {
     "title": "真实录制页加载 STL（tetra）",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/format-STL.png",
     "summary": "模型已加载，资源 200，无解析为空或加载失败。",
     "result": "passed"
    },
    {
     "title": "真实录制页加载 SOG（preview.sog）",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/format-SOG.png",
     "summary": "SOG 高斯加载成功，资源 200；页面无“加载失败/解析为空”。",
     "result": "passed"
    },
    {
     "title": "格式真源单测 4/4 与 tsc",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/modelFormats.test.ts",
     "summary": "覆盖 9 种白名单、ply 歧义、未知格式；tsc -b 通过。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "录制格式与颜色方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "格式真源",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/modelFormats.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "视口加载器分支",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/CaptureViewport.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "文件选择与本地入库",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/OrbitCapturePage.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "code",
     "title": "后端格式白名单",
     "url": "backend/app/api/v1/models.py",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "24d73f64-318f-5a63-87a6-ad6f755ac2a7",
   "project": "录制与生成高斯系列",
   "title": "录制棚颜色后处理：7 项可调、预览与导出帧同滤镜",
   "summary": "颜色面板按官方 7 项布局；预览用 CSS 滤镜，捕获/缩略图复用同一滤镜，A/B 出帧已验证。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "官方颜色面板是色调/温度/饱和度/亮度/黑点/白点/透明度 7 项后处理；现有画质面板只有三点布光与 Filmic/Neutral。高斯走 Spark 自有渲染，不能只给网格加后处理。",
   "acceptance_criteria": "7 项可实时调节并提供应用/重置；预览与导出帧一致；mesh 与 splat 都生效；中性参数完全不改画面；跨会话持久化。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "用单个 SVG 滤镜作为唯一颜色真源：预览给 canvas 设 CSS filter；captureFrame 与 captureThumbnail 直接读取当前 canvas 的 filter，在 2D 输出画布上重放一次。因此不依赖 Spark/three 后处理链，mesh 与高斯都一致；neutral 时不挂滤镜，保持旧行为。",
   "consequences": "颜色会烘焙进 PNG/JPEG、视频和 ZIP 帧；透明度会改 PNG alpha，JPEG 仍会压平；重置恢复原色；没有额外 WebGL 后处理开销。",
   "verification_plan": "tsc 0；orbit core 234 tests；真实页面 7 项可调且刷新后保留；同一机位 A/B 出帧：中性最亮 255，亮度 -0.3 后 178，地面高光同步压黑。",
   "prevention_rule": "任何新增捕获/导出路径都必须复用 canvas 当前 filter；禁止只给预览挂滤镜；中性参数必须保持恒等；颜色改动要做同机位 A/B 出帧。",
   "prevention_check": "",
   "created_at": "2026-12-06 05:19:57",
   "updated_at": "2026-12-06 05:19:58",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先做 7 项参数与 SVG 滤镜，再在预览 canvas 挂 CSS filter；捕获一度只吃闭包参数导致导出不变，改为直接复用 canvas 当前 filter 后 A/B 通过。",
     "outcome": "succeeded",
     "observation": "预览灰度/调暗实时生效；导出帧与预览一致；刷新后参数保留。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "预览 A/B：饱和度 0 变灰度",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/color-before.png; color-after.png",
     "summary": "同一 SOG 机位，饱和度 0 后预览变灰度；7 项控件与画布 filter=url(#oc-color-grade)。",
     "result": "passed"
    },
    {
     "title": "导出帧 A/B：中性 vs 亮度 -0.3",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/capture-neutral.png; capture-graded.png",
     "summary": "同一机位正式 captureFrame：中性最亮 255，调暗后 178；地面高光同步压黑，证明导出帧吃到滤镜。",
     "result": "passed"
    },
    {
     "title": "7 项参数与刷新持久化",
     "kind": "document",
     "location": "Playwright color panel run",
     "summary": "7 个输入全部存在；饱和度改 0 后刷新仍为 0；canvas filter 保持 url(#oc-color-grade)。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 234",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/colorGrade.test.ts",
     "summary": "颜色参数钳制/中性判断/滤镜换算单测 4/4；orbit core 33 files / 234 tests 通过。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "录制格式与颜色方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "颜色参数与滤镜换算",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/colorGrade.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "颜色面板",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/Panels.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "预览与捕获同滤镜",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/CaptureViewport.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "默认参数与持久化",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/persistValidation.ts",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "13e6fe72-fd13-583f-9436-51a72dd46e1b",
   "project": "录制与生成高斯系列",
   "title": "颜色后处理必须作用于模型：splat 改色数据、网格改材质（对齐 SuperSplat）",
   "summary": "上一版整屏 canvas 滤镜会连白背景/地面一起调色；改为模型级：高斯改 splat 颜色，网格改材质 shader，背景/灯光不变。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "参考本地 SuperSplat 编辑器：颜色是 3×3 颜色矩阵作用在 splat 颜色上（tint/temperature/saturation/brightness/black/white/transparency），不是场景滤镜。录制棚上一版用 canvas CSS/SVG 滤镜，导致白色背景和地面也变暗/变灰。",
   "acceptance_criteria": "颜色只改模型：高斯 splat 颜色/透明度变化，网格材质变化；背景、地面、网格、灯光像素保持不变；中性参数恢复原样；预览与正式出帧一致。",
   "failure_facts": "整屏滤镜版本：白背景调暗时背景一起变灰，地面高光也变黑；与 SuperSplat 模型颜色语义不符。",
   "root_cause": "把模型颜色后处理实现成画布滤镜，作用域是整帧；高斯走 Spark 独立渲染链，整屏后处理还会造成路径不一致。",
   "decision": "改为模型级颜色矩阵：高斯用 packedSplats.forEachSplat/setSplat 改写颜色与透明度；网格给模型材质注入 3×3 矩阵 + offset + alpha 的 shader uniform；背景/地面/灯光完全不参与。公式与本地 SuperSplat 一致（tint 颜色、色温 R/B 增益、饱和矩阵、黑白点斜率、亮度 offset、透明度）。",
   "consequences": "splat 每次调参需遍历点（当前预览 6 万点级，可接受；更大模型需防抖）；网格依赖 onBeforeCompile，材质被替换时需重新挂载；中性参数恢复原色。",
   "verification_plan": "白色背景下 A/B：背景角像素必须保持 255；SOG 预览与正式出帧的模型像素变化、背景不变；STL 网格模型变暗、背景不变；tsc 0 与 orbit core 234。",
   "prevention_rule": "颜色面板只允许改模型数据/材质，不得使用 canvas/CSS 整屏滤镜；每次颜色改动必须用白背景核对角像素不变，并同时验证 splat 与 mesh。",
   "prevention_check": "",
   "created_at": "2026-12-06 05:46:58",
   "updated_at": "2026-12-06 05:46:59",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先按 SuperSplat 公式实现模型级矩阵；高斯改 packed splats，网格注入 shader uniform；用白背景 A/B 验证背景不变。",
     "outcome": "succeeded",
     "observation": "SOG 预览与出帧、STL 网格均为模型变化而背景角像素保持 255。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "SuperSplat 颜色公式与作用域",
     "kind": "document",
     "location": "backend/static/supersplat/index.js (oL/lL color matrix)",
     "summary": "颜色是 3×3 矩阵 + offset + transparency，作用在 splat 颜色层；tint 是 RGB 颜色，temperature 调 R/B，black/white 控制斜率。",
     "result": "passed"
    },
    {
     "title": "SOG 预览 A/B：模型变灰/暗，白背景不变",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/model-only-before.png; model-only-after.png",
     "summary": "白背景角像素 before/after 均为 [255,255,255]；模型中心像素变化。",
     "result": "passed"
    },
    {
     "title": "SOG 正式出帧 A/B：仅模型变化",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/capture-model-neutral.png; capture-model-graded.png",
     "summary": "captureFrame 512px：角落保持 255；模型中心 [115,42,38] → [60,26,22]。",
     "result": "passed"
    },
    {
     "title": "STL 网格 A/B：模型变暗，背景不变",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/tetra-before.png; tetra-after.png",
     "summary": "模型中心 141→116，白背景角像素保持 255；证明 mesh shader 只作用于模型材质。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 234",
     "kind": "test",
     "location": "src/admin/modules/hongyang/orbit-capture/core/colorGrade.test.ts",
     "summary": "颜色矩阵单测 4/4；orbit core 33 files / 234 tests 通过。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "录制格式与颜色方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "supersedes",
     "target_type": "item",
     "title": "上一版整屏滤镜记录（已被本卡替代）",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "颜色矩阵与参数",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/colorGrade.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "高斯 splat 颜色改写 + 网格 shader",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/CaptureViewport.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "颜色面板（tint 颜色 + 6 滑杆）",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/Panels.tsx",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "1ab2dae7-cdd4-57bd-a68c-a005bc434fb9",
   "project": "录制与生成高斯系列",
   "title": "录制棚面板信息架构：场景/灯光/模型颜色去重与图标区分",
   "summary": "画质页实际是场景与灯光；与模型颜色存在色调/透明/补光命名冲突；高斯不受灯光影响。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "重复点：画质「色调(Neutral/Filmic)」vs 模型颜色「色调」；画质「透明背景」vs 模型「透明度」；画质「补光」实际就是环境光；「隐藏网格/透明背景」属于输出设置却放在画质。另有高斯模型不受灯光影响，灯光控件对其无意义。\n\n结果：场景/灯光与模型颜色已分栏；透明背景/隐藏网格移到输出；高斯隐藏灯光；图标改为太阳/调色板（KB-0066）。",
   "acceptance_criteria": "左右栏图标一眼可分；场景/灯光与模型颜色命名不冲突；输出相关开关归到输出；高斯模型隐藏灯光并提示；网格模型保留三点布光。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-06 06:43:14",
   "updated_at": "2026-12-06 06:50:44",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [],
   "evidence": [],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "面板去重记录",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "78234ea0-20bd-55c9-ba3c-2447e507c506",
   "project": "录制与生成高斯系列",
   "title": "场景/灯光与模型颜色去重：图标区分、输出项归位、高斯隐藏灯光",
   "summary": "画质页实为场景与灯光；与模型颜色存在色调/透明/补光命名冲突。已重排图标、命名与输出项，并按模型类型隐藏灯光。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "重复点：画质「色调(Neutral/Filmic)」vs 模型颜色「色调」；画质「透明背景」vs 模型「透明度」；画质「补光」实际就是环境光；「隐藏网格/透明背景」属于输出设置却放在画质。高斯模型不受灯光影响，灯光控件对其无意义。",
   "acceptance_criteria": "左右栏图标一眼可分；场景灯光与模型颜色命名不冲突；输出开关归到输出；高斯隐藏灯光并提示；网格保留三点布光；透明背景开启时背景色禁用。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "图标：场景用太阳，模型颜色用调色板。命名：画质→场景与灯光；灯光里的「色调」→影调；「补光」→环境光；颜色里的「透明度」→模型透明度。信息架构：透明背景、捕获时隐藏网格移到输出页；透明开启时背景色禁用；高斯模型隐藏全部灯光并提示改用模型颜色，网格保留三点布光。",
   "consequences": "3DGS 用户不再看到无效灯光控件；输出类开关集中在输出页；颜色与灯光的命名边界清晰。灯光参数仍保留，切回网格模型即可用。",
   "verification_plan": "真实页面：SOG 场景页只有背景+高斯提示，无主光角度；网格页有灯光；输出页有透明背景/隐藏网格；透明开启后背景色按钮 disabled；tsc 0 / core 234。",
   "prevention_rule": "场景灯光不得命名为模型颜色；模型颜色不得使用 canvas 整屏滤镜；输出类开关必须放输出页；灯光控件必须按模型类型显隐，3DGS 只提示模型颜色。",
   "prevention_check": "",
   "created_at": "2026-12-06 06:50:43",
   "updated_at": "2026-12-06 06:50:44",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先对照截图列出重复命名，再重排图标与文案，移动输出项，最后按 modelKind 做灯光显隐并用真实 SOG/GLB 页面核对。",
     "outcome": "succeeded",
     "observation": "SOG 场景页无灯光、有高斯提示；GLB 有灯光；透明/隐藏网格只在输出页；透明开启后背景按钮禁用。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "SOG 场景页：只有背景 + 高斯提示",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/panel-sog-scene.png",
     "summary": "标题「场景与灯光」；无主光角度/灯光滑杆；提示高斯改用模型颜色。",
     "result": "passed"
    },
    {
     "title": "网格场景页：保留三点布光",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/panel-mesh-scene.png",
     "summary": "GLB 模型显示训练采集灯光、主光角度、灯光预设、环境光/主光。",
     "result": "passed"
    },
    {
     "title": "输出页接管透明背景与隐藏网格",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/panel-output.png",
     "summary": "输出页在分辨率下方提供透明背景、捕获时隐藏网格；场景页不再重复。",
     "result": "passed"
    },
    {
     "title": "透明开启后背景色禁用",
     "kind": "document",
     "location": "Playwright panel IA check",
     "summary": "透明背景=true 时，三个背景色按钮 disabled 均为 true。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 234",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core",
     "summary": "TypeScript 通过；orbit core 33 files / 234 tests 通过。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "面板信息架构方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "模型颜色记录（避免再次混淆）",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "左栏图标",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/Chrome.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "场景/颜色/输出面板",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/Panels.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "文案与提示",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/i18n.ts",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "15d542aa-e176-5c6e-b640-663de8768553",
   "project": "录制与生成高斯系列",
   "title": "动态模型根位移：固定机位原地化与 FBX/glTF 动态导入",
   "summary": "前进/后退类动作会让主体走出固定环绕中心；改为原地化保留姿态，展示层围绕原地角色运动。",
   "kind": "decision",
   "priority": "P0",
   "stage": "scope",
   "owner": "admin",
   "context": "问题：Surprise Uppercut 等 FBX 有骨根前进/后退，固定环绕中心不跟随，主体偏离；4D 固定机位若跟着人走会破坏相机世界坐标。\n方向：动作原地化（去根位移 XZ，保留姿态与 Y），VR/螺旋底座等展示层围绕原地角色运动，不移动固定相机阵列。",
   "acceptance_criteria": "1) 自动识别骨根水平位移；2) 录制可选原地化/保留；3) 原地化后姿态不变、主体留在中心；4) FBX/GLB/GLTF 动态均可导入；5) 回归通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-06 07:14:14",
   "updated_at": "2026-12-06 07:14:14",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [],
   "evidence": [],
   "relations": []
  },
  {
   "id": "c4ef35c2-1723-586f-afda-9d4d9dcbfccb",
   "project": "录制与生成高斯系列",
   "title": "动态前进后退：根位移检测与原地化录制（保留姿态）",
   "summary": "检测骨根水平位移，默认原地化去 XZ、保留姿态与 Y；录制设置可切换保留。FBX/GLB/GLTF 动态已支持。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "Surprise Uppercut FBX 根位移 169.46 模型单位，固定环绕中心不跟随，主体会移出取景；4D 固定机位不能跟着人走。",
   "acceptance_criteria": "根位移自动识别；默认原地化，主体留在中心；可切换保留；姿态与 Y 跳动保留；FBX/GLB/GLTF 动态导入并进入 4D 骨骼来源。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "加载动画后扫描 position 轨道，取水平位移最大者作为根轨道；默认从各关键帧减去首帧 X/Z（保留 Y），生成原地化 clip。录制设置新增「原地化/保留」；原地化使用处理后的 clip，保留使用原始 clip。固定 4D 阵列不跟随人移动，VR/螺旋底座等展示层围绕原地角色运动。",
   "consequences": "前进/后退动作变成原地滑步但姿态不变；根位移会被移除，真实施位移信息不进入 4D 训练素材；保留模式仅建议展示，4D 可能出画。FBX 单位按模型单位显示，不强行换算米。",
   "verification_plan": "根位移单测 3/3；Surprise FBX 自动识别并显示原地化/保留；Samba 预览连续截图主体保持中心仅姿态变化；tsc 0 / orbit core 237。",
   "prevention_rule": "固定机位阵列不得跟随主体做世界位移；动态模型录制默认原地化；新增动画格式必须同时验证根轨道识别、姿态保留与原地化；BVH 等未接入格式不得宣称支持。",
   "prevention_check": "",
   "created_at": "2026-12-06 07:14:14",
   "updated_at": "2026-12-06 07:14:15",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先识别 position 根轨道并做纯函数原地化，再接录制设置开关和视口 clip 选择，最后用真实 FBX 检测与预览截图验证。",
     "outcome": "succeeded",
     "observation": "Surprise FBX 检测到 169.46 模型单位根位移；Samba 原地化后连续 2.5s 主体仍在中心。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "根位移检测/原地化单测 3/3",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rootMotion.test.ts",
     "summary": "识别最大 XZ 轨道；原地化去 XZ 保留 Y 与其它轨道；无根位移不处理。",
     "result": "passed"
    },
    {
     "title": "Surprise Uppercut 录制设置识别根位移",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/rootmotion-modal.png",
     "summary": "4D 动态来源显示「根位移」并给出原地化/保留；检测水平位移 169.46 模型单位。",
     "result": "passed"
    },
    {
     "title": "Samba 原地化预览：主体保持中心",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/samba-inplace-1.png; samba-inplace-2.png",
     "summary": "间隔 2.5s，姿态变化但主体仍在环绕中心，未被根位移带走。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 237",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core",
     "summary": "TypeScript 通过；orbit core 34 files / 237 tests。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "动态模型根位移：固定机位原地化与 FBX/glTF 动态导入",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "根位移纯函数",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rootMotion.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "视口原地化 clip 选择",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/CaptureViewport.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "录制设置根位移开关",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/RecordModal.tsx",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "6c3c86db-90f1-5a1b-a4b3-8f0cdfcb04bb",
   "project": "录制与生成高斯系列",
   "title": "导入模型持久化：录制棚本地文件自动入库与 FBX 兼容审计",
   "summary": "ztx/12-6 三个 FBX 中两个已入库、Flair 未入库；模型面板仍用旧 6 格式正则拒绝 FBX。",
   "kind": "decision",
   "priority": "P0",
   "stage": "scope",
   "owner": "admin",
   "context": "问题：模型面板 MODEL_FILE_RE 仍是 glb/gltf/obj/ply/spz/splat，FBX/STL/SOG 本地导入会被判不支持；ztx/12-6/Flair.fbx 未入库。已入库 Surprise/Northern 的静态副本与缩略图存在且哈希一致。\n\n结果：共享 MODEL_FILE_RE 后 Flair 已入库；三个 FBX DB/缩略图/URL/模型库加载全部通过（KB-0070）。",
   "acceptance_criteria": "1) 本地导入统一共享 MODEL_FILE_RE；2) Flair 入库并有缩略图/元数据；3) 模型库可随时加载三个 FBX；4) 静态副本哈希与原文件一致；5) 回归通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-06 07:18:01",
   "updated_at": "2026-12-06 07:44:59",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [],
   "evidence": [],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "持久化审计记录",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "65ef69cd-978a-5d83-8dbb-3abb81dfa128",
   "project": "录制与生成高斯系列",
   "title": "导入模型持久化：FBX 本地导入自动入库与模型库可调用",
   "summary": "模型面板旧正则只认 6 格式导致 FBX 被拒；统一共享格式真源后 Flair 已入库，ztx/12-6 三个 FBX 均可从模型库加载。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "ztx/12-6 三个 FBX：Surprise/Northern 已有静态副本和缩略图，Flair 未入库。根因是 Panels 本地导入仍用旧 MODEL_FILE_RE（无 fbx/stl/sog），文件选择器 accept 允许但代码校验拒绝。",
   "acceptance_criteria": "本地导入与页面/模型中心共用一套格式正则；FBX/STL/SOG 可入库；每个导入模型有 DB 记录、缩略图、可访问 URL；模型库可搜索并加载；回归通过。",
   "failure_facts": "模型面板 accept 已含 .fbx，但 MODEL_FILE_RE 仍是 glb/gltf/obj/ply/spz/splat，选 Flair.fbx 会被判 badFormat，只使用不入库。",
   "root_cause": "格式白名单在 Panels/OrbitCapturePage/ModelHub 多处复制，新增 FBX/STL/SOG 时只改了部分入口。",
   "decision": "本地导入统一使用 core/modelFormats.MODEL_FILE_RE；页面与面板删除各自副本。Flair 通过模型面板本地导入重新入库（201），自动生成缩略图与元数据。审计三个 FBX：DB 记录、缩略图、静态 URL、哈希均通过；模型库搜索 Flair 可加载。",
   "consequences": "Surprise/Northern 使用 models 根目录静态副本；Flair 因同文件已存在于 models/ztx/12-6，按后端「引用优先」策略指向该路径（仍在 models 静态根内）。若删除 ztx/12-6，Flair 会失效；需要完全独立副本时可再调整复制策略。",
   "verification_plan": "Flair 上传 201；DB 1 条 Flair，哈希与原文件一致，缩略图存在；API format=fbx 返回 3 条且 URL 均 200；模型库搜索 Flair 并成功加载；tsc 0 / orbit core 237。",
   "prevention_rule": "格式白名单只保留 core/modelFormats 一处；新增格式必须同时改加载器、共享正则、accept 与入库；每次导入后核对 DB、缩略图、URL、哈希和模型库可加载性。",
   "prevention_check": "",
   "created_at": "2026-12-06 07:44:58",
   "updated_at": "2026-12-06 07:44:59",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先审计 ztx/12-6 文件与 DB，定位 Panels 旧正则；统一到共享 MODEL_FILE_RE 后通过模型面板导入 Flair，再核对 DB/URL/缩略图和模型库加载。",
     "outcome": "succeeded",
     "observation": "Flair 上传 201 并入库；三个 FBX 全部在库且 URL 200；模型库搜索加载 Flair 成功。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "格式白名单统一到 modelFormats",
     "kind": "document",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/modelFormats.ts",
     "summary": "Panels/OrbitCapturePage 删除本地正则，统一 import MODEL_FILE_RE，覆盖 9 种格式。",
     "result": "passed"
    },
    {
     "title": "Flair 本地导入入库（201）",
     "kind": "document",
     "location": "models_3d: 4a471bd0-5e13-4dd3-89f0-21e594d827e7",
     "summary": "Flair.fbx 1,852,496B；缩略图 11,470B；metadata animation_clips=2；URL /static-models/ztx/12-6/Flair.fbx 200。",
     "result": "passed"
    },
    {
     "title": "三个 FBX 模型库记录齐全",
     "kind": "document",
     "location": "GET /api/v1/models?format=fbx",
     "summary": "Flair / Northern Soul Floor Spin / Surprise Uppercut 均返回，均有 thumbnail_url；三个静态 URL 200。",
     "result": "passed"
    },
    {
     "title": "模型库搜索并加载 Flair",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/flair-library-search.png; flair-from-library2.png",
     "summary": "模型中心 → 模型库 → 搜索 Flair → 加载成功，无加载失败/不支持提示。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 237",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core",
     "summary": "TypeScript 通过；orbit core 34 files / 237 tests。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "导入模型持久化方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "共享格式真源",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/modelFormats.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "模型面板本地导入",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/Panels.tsx",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "页面入库与缩略图",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/OrbitCapturePage.tsx",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "7b9bfc50-373a-530e-adb7-1ed6190f2937",
   "project": "录制与生成高斯系列",
   "title": "根位移原地化必须冻结 XZ：对标 three.js / Unity / 4D 数据集固定机位",
   "summary": "审查发现旧实现只把首帧平移当原地化，角色仍走完整段位移；改为根骨 XZ 冻结，并只认骨架根骨。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "开源做法：three.js SkeletonUtils 曾提案 extractRootMotion（计算根骨平均速度并从轨道扣除）；Unity/Unreal 用 Root Motion 提取根骨位移，可 Bake Into Pose；three.js 论坛推荐 in-place 动画 + 手动推进角色。\n4D 数据集（DNA-Rendering 60 机位 360°、N3DV 21 机位、4K4D/EasyVolcap）均为固定多机位、演员在固定拍摄体积内，不跟人移动相机。\n本仓旧实现只把每个关键帧减去首帧 XZ，角色仍会走完整段位移；且用最大位移轨道判断根骨，可能误删挥手/踢腿。",
   "acceptance_criteria": "原地化后根骨 XZ 全程固定在首帧位置，Y 与姿态保留；根骨只从骨架根节点识别；固定 4D 阵列不跟随；回归通过。",
   "failure_facts": "旧 makeInPlaceClip 只做整体平移：每个关键帧减去首帧 XZ，根骨仍从 0 走到 4/6 单位；Surprise 仍可走出取景。",
   "root_cause": "把“把起点挪到原点”误当成“原地化”；根轨道选择又取水平位移最大的任意 position 轨道，肢体动作可能被误删。",
   "decision": "原地化改为把根骨 XZ 每个关键帧都冻结在首帧值，Y 与所有骨骼姿态保留；根轨道只从骨架根骨（无 Bone 父节点）或 root/hips 等明确名字中选；每个 clip 各自处理。参考 three.js extractRootMotion 的“根运动与姿态分离”思想，但固定机位训练采用更严格的冻结 XZ，而不是保留平均速度前进。",
   "consequences": "角色真正原地滑步，固定机位不再出画；真实世界位移被丢弃，需要展示位移时用「保留」或后续展示层驱动。Surprise 自动取景偏近已由 KB-0072 修复（maxDistance 随包围盒放宽 + SkinnedMesh 当前姿态 bounds）。",
   "verification_plan": "单测断言所有关键帧 XZ 等于首帧、Y 变化保留；根骨选择测试挥手不应选 Arm；Surprise 仍识别根位移；Samba 连续帧主体在中心；tsc 0 / core 238。",
   "prevention_rule": "原地化测试必须逐关键帧断言，不能只看首帧；根轨道必须来自骨架根或明确名字；任何根运动改动要对比处理前后最大 XZ 位移（应归零）与 Y/姿态不变。",
   "prevention_check": "",
   "created_at": "2026-12-06 08:17:30",
   "updated_at": "2026-12-06 08:25:29",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先对照 three.js/Unity/4D 数据集做法，再审查本仓实现，发现首帧平移不是原地化；改为 XZ 冻结并收紧根骨识别。",
     "outcome": "succeeded",
     "observation": "单测逐帧 XZ 冻结通过；4D 固定机位语义与 DNA-Rendering/N3DV 一致。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "根位移单测 4/4（逐帧 XZ 冻结）",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rootMotion.test.ts",
     "summary": "首帧 XZ=(1,2) 后所有关键帧均保持 (1,2)，Y 0/0.5/1 保留；挥手轨道位移更大也不会被选为根。",
     "result": "passed"
    },
    {
     "title": "Surprise 根位移检测仍有效",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/audit-rootmotion-current.png",
     "summary": "检测到 169.46 模型单位，显示原地化/保留；说明收紧根骨识别后未丢失真实根轨道。",
     "result": "passed"
    },
    {
     "title": "Samba 原地化连续帧主体在中心",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/samba-inplace-1.png; samba-inplace-2.png",
     "summary": "间隔 2.5s 姿态变化、主体仍在环绕中心。",
     "result": "passed"
    },
    {
     "title": "开源方案对标",
     "kind": "document",
     "location": "three.js root motion forum / SkeletonUtils extractRootMotion PR; Unity Root Motion; DNA-Rendering; 4K4D",
     "summary": "根运动与姿态分离、in-place + 手动推进；4D 数据集固定多机位、演员在固定体积内。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + orbit core 238",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core",
     "summary": "TypeScript 通过；orbit core 34 files / 238 tests。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "动态根位移方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "supersedes",
     "target_type": "item",
     "title": "旧版首帧平移方案（已被本卡替代）",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "根运动提取与冻结",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rootMotion.ts",
     "metadata": "{}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "external",
     "title": "three.js root motion 讨论",
     "url": "https://discourse.threejs.org/t/root-motion-walk-animation-snap-back-issue/88379",
     "metadata": "{}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "external",
     "title": "Unity Root Motion",
     "url": "https://docs.unity.cn/cn/tuanjiemanual/1.9/Manual/class-TRetargeter.html",
     "metadata": "{}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "external",
     "title": "DNA-Rendering 固定多机位",
     "url": "https://arxiv.org/html/2307.10173v2",
     "metadata": "{}"
    },
    {
     "relation_type": "verified_by",
     "target_type": "external",
     "title": "4K4D / EasyVolcap 固定机位",
     "url": "https://github.com/zju3dv/4K4D",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "ca5a58eb-d878-5c11-ac76-58cd4fb15461",
   "project": "录制与生成高斯系列",
   "title": "动态模型自动取景：相机距离上限必须随包围盒放宽",
   "summary": "Surprise FBX 半径约 77、需要约 528 距离，旧 maxDistance=200 把相机强行拉近；改为 max(200, d*2) 后全身入画。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "动态 SkinnedMesh（FBX cm 单位）包围盒半径几十到上百；观察相机 maxDistance 写死 200，fitCamera 推导出的 2.9 倍轨迹距离被截断，画面只剩躯干。",
   "acceptance_criteria": "动态模型加载后全身入画；轨迹环仍可见；相机缩放下限不再被硬截断；回归通过。",
   "failure_facts": "Surprise 全身高约 155 单位、半径 77，fitCamera 需要约 528；OrbitControls.maxDistance=200 截断后只剩躯干。",
   "root_cause": "相机距离上限写死为常量，没有按模型包围盒派生；SkinnedMesh 动态包围盒此前也未按当前姿态计算。",
   "decision": "包围盒按 SkinnedMesh 当前骨架姿态计算（skeleton.update + computeBoundingBox）；fitCamera 将 maxDistance 设为 max(200, d*2)，d 为 2.9 倍轨迹安全距离；仍保留 2.9 倍以便看到完整轨迹环。",
   "consequences": "大单位 FBX 全身入画；小模型维持原距离上限；轨迹环可见但主体相对较小，用户可继续缩放。",
   "verification_plan": "Surprise 加载截图全身入画；tsc 0 / core 238；Samba 原地化连续帧仍居中。",
   "prevention_rule": "相机 near/far/距离上限必须由包围盒派生，禁止写死；动态模型必须用当前骨架姿态算 bounds；每次改取景用 cm 单位 FBX 与普通模型各验一次。",
   "prevention_check": "",
   "created_at": "2026-12-06 08:25:28",
   "updated_at": "2026-12-06 08:25:29",
   "tags": [
    "环绕录制",
    "工程规范"
   ],
   "attempts": [
    {
     "sequence": 1,
     "approach": "用 __ocBounds 对比 Surprise/Flair 半径，定位 maxDistance=200 截断，改为随包围盒放宽并复截图。",
     "outcome": "succeeded",
     "observation": "Surprise 由躯干特写变为全身入画。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "Surprise 自动取景修复后全身入画",
     "kind": "screenshot",
     "location": ".workbuddy/evidence/4dgs-audit/surprise-fit-fixed.png",
     "summary": "半径约77、距离约528；全身与地面/轨迹均在画面内。",
     "result": "passed"
    },
    {
     "title": "tsc 0 + core 238",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core",
     "summary": "TypeScript 与 orbit core 全通过。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "动态根位移方案卡",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "根位移冻结复盘",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "implements",
     "target_type": "code",
     "title": "动态取景实现",
     "url": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/CaptureViewport.tsx",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "3e4aa31c-cf1d-5c8e-9489-b98278a2c080",
   "project": "录制与生成高斯系列",
   "title": "动作罗盘底座：方位指针、刻度环与双模式联动",
   "summary": "录制棚脚下罗盘底座：圆盘 + 15° 刻度 + N/E/S/W + 机位方位指针；3D 环绕与 4D 阵列共用，录制时随 viz 组一起隐藏。",
   "kind": "decision",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户要求：动态模型原地化后，展示层要围绕角色（罗盘底座）；「动作罗盘底座必须完善且稳定好」。\n开源对照：three.js 示例常用 CircleGeometry/LineSegments 做地面方位辅助；Unity/Unreal 的 Actor 罗盘同理，均属于编辑器辅助层，不得进入采集帧。\n边界：只改录制棚 CaptureViewport 的 viz 辅助对象，不改采集相机、轨迹计算和录制产物。",
   "acceptance_criteria": "3D 环绕：模型加载后脚下出现圆盘 + 圆周刻度 + N/E/S/W 标签，指针指向首个计划机位方位。\n4D 阵列：showRigViz 同样挂底座，指针跟随当前高亮机位；录制进度推进时指针随执行机位更新。\n录制正确性：底座属于 viz 组，captureFrame 期间随 viz 隐藏，不污染采集帧。\n资源稳定：反复重建 viz 时 Sprite 贴图 / 几何 / 材质全部释放，无 GPU 泄漏与 console error。\n方位数学：atan2(dx, dz) 纯函数单测覆盖四正方向、象限、重合退化；tsc + orbit-capture 全量单测通过。",
   "failure_facts": "首版罗盘无指针联动且仅有静态环；斜向方位单测期望值手算错误（rel(4,3) 误当 45°），被单测当场拦截。",
   "root_cause": "缺少「机位→方位」的纯函数与联动调用点；Sprite 贴图未纳入 viz 释放路径。",
   "decision": "底座实现为 makeCompassBase(center, radius, idleHex)：floorY 取包围球最低点，R=1.18×radius；方位用 compassAzimuthRad(pos, center) 纯函数；Sprite 标签用 CanvasTexture，disposeVizGroup 补 Sprite map 释放；3D/4D 分别在 showTrajectoryViz/showRigViz 创建并在 moveRigTo/applyRigActive 更新。",
   "consequences": "复用底座即可覆盖 3D/4D 两种可视化；后续如需旋转底座或追加角度标注，只需扩展 makeCompassBase 与纯函数。",
   "verification_plan": "npm tsc 编译闸门 + compass/rootMotion/colorGrade 等 orbit-capture 全量单测 + Playwright 截图与 console 收集；录制隐藏逻辑沿用 vizRef.visible。",
   "prevention_rule": "编辑器辅助层（罗盘/轨迹/机位标记）必须挂 viz 组并随录制隐藏；贴图类 Sprite 必须在 disposeVizGroup 单独释放；方位/角度类判定先抽纯函数再接线并补四正方向单测。",
   "prevention_check": "",
   "created_at": "2026-12-06 08:56:59",
   "updated_at": "2026-12-06 08:57:01",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "把方位角抽成 core/compass.ts 纯函数并在 CaptureViewport 接线；用 Playwright 加载 RobotExpressive 截图核对底座位置/朝向，并检查 console。",
     "outcome": "succeeded",
     "observation": "首版斜向断言写错（把 rel(4,3) 当成 45°），测试抓出后改为 rel(4,4)；修正即全绿。",
     "evidence_uri": "tests/out/compass/01-loaded.png"
    }
   ],
   "evidence": [
    {
     "title": "tsc -b + orbit-capture vitest 36 文件 / 247 用例全绿",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture",
     "summary": "tsc 退出码 0；vitest run orbit-capture：36 files / 247 tests passed（含新增 compass.test.ts 4 例）。",
     "result": "passed"
    },
    {
     "title": "真机视觉验证：3D 环绕 / 4D 阵列底座截图",
     "kind": "screenshot",
     "location": "tests/out/compass/01-loaded.png, 02-4d-rig.png, 01-zoom.png",
     "summary": "RobotExpressive 加载后脚下圆盘+刻度环+四向标签可见，指针指向首个机位（E 方向）；4D 弹窗切换后底座随阵列重建；页面仅 antd 警告，无 pageerror。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "38666fb6-39f6-52ca-9773-5121cd4e49d2",
   "project": "录制与生成高斯系列",
   "title": "罗盘底座落地记录：方位纯函数 + Sprite 释放 + 双模式联动",
   "summary": "makeCompassBase 在 3D/4D viz 中共用；方位指针联动 moveRigTo/applyRigActive；修复 Sprite 贴图泄漏；compass.ts 单测 4 例。",
   "kind": "postmortem",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "继承方案卡：动作罗盘底座完善与稳定性验证。",
   "acceptance_criteria": "见方案卡；本卡记录执行证据与复用规范。",
   "failure_facts": "首版单测斜向期望值错误（53.13° 写成 45°）；Sprite 贴图初版未释放。",
   "root_cause": "手算角度未按 atan2 定义核对；释放函数只覆盖 Mesh/Points/Line。",
   "decision": "沿用方案卡决策：底座挂 viz、方位纯函数、Sprite 贴图显式释放。",
   "consequences": "底座可安全反复重建；后续新增贴图类辅助对象有统一释放规范。",
   "verification_plan": "tsc + vitest + Playwright 截图（复跑确认稳定）。",
   "prevention_rule": "新增 viz 图元时必须同时补 disposeVizGroup 释放路径与至少一条纯函数单测。",
   "prevention_check": "",
   "created_at": "2026-12-06 08:57:02",
   "updated_at": "2026-12-06 08:57:03",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "接入底座 → 截图核对 → 抽纯函数 → 单测抓出错误期望 → 修正 → tsc/vitest 全绿 → 复跑截图。",
     "outcome": "succeeded",
     "observation": "复跑截图与首次一致，无 pageerror；仅 antd 既有警告。",
     "evidence_uri": "tests/out/compass/"
    }
   ],
   "evidence": [
    {
     "title": "orbit-capture 36 文件 / 247 用例通过",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture",
     "summary": "compass.test.ts 覆盖 N/E/S/W、象限、重合 0°、弧度同源。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "item",
     "title": "实现方案卡",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "b37c237b-fbf7-5c24-83e1-330058fc47c3",
   "project": "录制与生成高斯系列",
   "title": "3D 采集计划按模型尺寸自动达标：横向/层间重叠 + 100 分方案评分",
   "summary": "按高斯/模型三轴尺寸自动推导 3D 环绕的采样数、层间距、俯仰范围与画幅，给出 0–100 采集方案评分，一键达标；吸收 4D 阵列的层内重叠口径。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户反馈：3D 录制经常看到「重叠 10%」，训练多次仍不完整；要求按模型宽高大小/远近自动配置完整参数，并做 100 分打分；3D 可借鉴 4D 的阵列参数。\n开源/行业口径：Nerfstudio 采集指引要求相邻视角 >60% 重叠、系统环绕（环形/网格/8 字）；摄影测量重叠率 = 1 − 相邻间距/单帧覆盖，三维建模航向 80%/旁向 70%；4D 固定阵列按层内最大角间隔判定（rigTierOverlap）。\n现状缺口：3D 面板只显示横向重叠（ringOverlap），没有层间（垂直）重叠；建议层数 5/3 时层距 30°，在 50° 垂直 FOV 下垂直重叠只有 40%；自动填充用「建议画幅」反解采样，但实际画幅不同步，历史会话/远程锁恢复后仍可能停在低采样（9:16 + 14 采样 ≈ 12%）。\n边界：只改录制棚 3D 计划参数与评分 UI，不改采集相机/出帧/训练；4D 既有参数与门禁不动。",
   "acceptance_criteria": "按模型形状自动给出：横向采样数、层间距/层数、俯仰范围、建议画幅、距离系数；形状取三轴尺寸（TALL/FLAT/CUBIC + wide）。\n方案评分 0–100：横向重叠、层间重叠、画幅匹配、俯仰覆盖、方位跨度、距离、分辨率七项加权；参数达标时可达 100 分。\nTrajectoryPanel 显示评分与两项重叠；低于 100 时提供「一键达标」，应用后评分 100、横向/层间重叠 ≥70%。\n新模型自动填充采用完整计划（层间距按垂直 FOV 推导）；历史低重叠会话不静默覆盖，但一键达标可修。\n单测覆盖：10%/12% 低重叠识别、三形状修复后 100 分、N/A 模式不误扣分；tsc + orbit-capture 全量+ Playwright 实测通过。",
   "failure_facts": "旧建议 TALL 5 层/30° 层距在 50° FOV 下垂直重叠仅 40%；历史锁/远程状态让 3D 停在 9:16+14 采样（横向约 12%）；面板只显示横向重叠，缺层间维度。",
   "root_cause": "3D 参数只按建议画幅与固定档位生成，未按实际画幅反解、也没有垂直重叠口径；恢复会话跳过自动填充且无评分反馈。",
   "decision": "新增 core/capturePlan.ts：横向按 samplesForOverlap（70% 目标，形状/画幅修正）反解；层间距 = floor(vFOV×(1−70%))（50°→15°）；俯仰范围按形状（TALL ±60 / FLAT 0~60 / CUBIC ±45）；评分 7 项加权（横 45/层 25/画幅 10/俯仰 8/跨度 8/距离 2/分辨率 2），N/A 维度不计权重。新模型自动填充走完整计划；历史锁不静默覆盖，面板提供「一键达标」清锁重算。",
   "consequences": "3D 录制可在一次配置内同时满足横向/层间 ≥70%；评分与一键达标可扩展到 4D 阵列复盘；帧数随层数增加（TALL 9 层约 293 帧），属于完整采集的预期成本。",
   "verification_plan": "单测覆盖低重叠识别与四形状修复 100 分；Playwright 真实 UI 复现 13% → 自动/一键 100 分；tsc + orbit-capture + 全量前端门禁。",
   "prevention_rule": "重叠类指标必须横向与层间同时看；层间距必须由垂直 FOV 反解，不能硬编码 30°；历史会话恢复不得静默覆盖，但必须给出可见评分与一键达标；新增评分维度须可 100 分可达并可单测证伪。",
   "prevention_check": "",
   "created_at": "2026-12-06 09:09:13",
   "updated_at": "2026-12-06 10:23:31",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "在轨迹面板先复现 13%：本地 TALL FBX + 9:16 + 每圈 14 采样（历史锁），记录评分 63；再「恢复智能自动填充」/「一键达标」按模型尺寸重算。",
     "outcome": "succeeded",
     "observation": "清锁重推后横向 70%、层间 70%、41 张/圈、9 层、293 帧、评分 100；一键达标同结果。页面仅 antd 既有警告，0 pageerror。",
     "evidence_uri": "tests/out/plan/01-before-fix.png"
    },
    {
     "sequence": 2,
     "approach": "对照开源与行业口径：Nerfstudio 官方要求「overlapping, non-blurry images」；摄影测量三维建模按航向 80%/旁向 70%；4D 现有 rigTierOverlap 用「层内最大角间隔 / 水平 FOV」。",
     "outcome": "succeeded",
     "observation": "统一把 70% 作为横向与层间目标；3D 层间距改为 ≤30%×垂直 FOV（50°→15°），不再固定 30° 层距（垂直重叠仅 40%）。",
     "evidence_uri": "https://docs.nerf.studio/quickstart/custom_dataset.html"
    }
   ],
   "evidence": [
    {
     "title": "capturePlan 单测 17 例 + orbit-capture 264 例 + 全量前端 1426 例 + tsc",
     "kind": "test",
     "location": "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/capturePlan.test.ts",
     "summary": "覆盖 10/13% 低重叠识别、TALL/FLAT/CUBIC/WIDE 修复后 100 分、平面 N/A 不计权、半圈/720p/距离扣分、异常 FOV 降级；tsc 0；全量 154 文件 / 1426 用例通过。",
     "result": "passed"
    },
    {
     "title": "真机 UI 实测：13% → 100 分（本地 TALL FBX，9:16）",
     "kind": "screenshot",
     "location": "tests/out/plan/01-before-fix.png, 02-after-fix.png, score-result.json",
     "summary": "修复前：横向 13% · 层间 70% · 100 帧 · 63/100；清锁自动填充后：横向 70% · 层间 70% · 41 张/圈 · 9 层 · 293 帧 · 100/100；0 pageerror。",
     "result": "passed"
    },
    {
     "title": "高斯 spz 实测：自动计划直接 100 分（7 层 / 41 张/圈）",
     "kind": "screenshot",
     "location": "tests/out/plan/03-gaussian.png, 04-gaussian-fixed.png, gaussian-result.json",
     "summary": "Burger spz（1.64×1.26×1.66）加载后自动填完整计划：横向 70% · 层间 70% · 7 层 · 41 张/圈 · 251 帧 · 100/100，无需手动修复；0 pageerror。",
     "result": "passed"
    },
    {
     "title": "经验校准：视角数下限 48 与低重叠封顶 50 分",
     "kind": "metric",
     "location": "tests/out/plan/eval_runs.json, tests/out/plan/audit-verdict.log",
     "summary": "归档 174 条评测：24→48 视角中位 +2.91 dB/+0.016 SSIM（3 对），1000→1500 步 +0.80 dB。评分新增视角数分量（≥48），横向重叠<30% 直接封顶 50 分；实拍复验 13%→50 分，一键达标 100 分（293 帧）。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "6281485a-dcfb-55b4-9b16-c717471d2d27",
   "project": "录制与生成高斯系列",
   "title": "3D 采集计划评分落地：层间重叠补口 + 模型尺寸反解 + 一键达标",
   "summary": "新增 capturePlan 纯函数与轨迹面板评分卡；TALL 9:16 从 13% → 70%/70% 100 分；历史锁不静默覆盖。",
   "kind": "postmortem",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "继承方案卡 KB-0075。\n开源/行业参考：Nerfstudio 官方 custom dataset 指引（overlapping, non-blurry images、环绕/网格/8 字采集）https://docs.nerf.studio/quickstart/custom_dataset.html；OpenDroneMap 开源摄影测量 https://github.com/OpenDroneMap/ODM；摄影测量重叠率公式与三维建模 80%/70% 口径（航向/旁向，重叠率 = 1 − 相邻间距/单帧覆盖）。\n内部借鉴：4D rigTierOverlap 按层内最大角间隔判定，3D 层间改用「层距 / 垂直 FOV」同一几何口径。",
   "acceptance_criteria": "横向与层间重叠 ≥70%、评分可 100、历史锁可一键达标、单测与真机截图通过。",
   "failure_facts": "10~13% 低重叠由固定层距与历史锁共同造成；首版单测期望值手算错误。",
   "root_cause": "缺层间重叠口径与实际画幅反解。",
   "decision": "采用 capturePlan 纯函数作为 3D 完整计划真源：completeTrajectory 负责反解，scoreCapturePlan 负责 7 项评分，fixCapturePlan 负责一键达标；自动填充走 completeTrajectory，显式按钮清锁。",
   "consequences": "完整计划的帧数上升（293 帧）换取一次录制即覆盖完整模型。",
   "verification_plan": "见方案卡；新增维度必须补单测与真机截图。",
   "prevention_rule": "先抽纯函数再接线；参数反解必须用真实画布比例；历史状态不得静默覆盖但必须有可见修复入口。",
   "prevention_check": "",
   "created_at": "2026-12-06 09:29:43",
   "updated_at": "2026-12-06 10:16:30",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先写纯函数与 17 例单测 → 接 UI 评分卡与一键达标 → Playwright 本地 TALL FBX 实测。",
     "outcome": "succeeded",
     "observation": "第一次单测把 rel(4,3) 当 45°、tierCount 显式覆盖 bandGap 导致期望值错误，均被测试当场拦截并修正。",
     "evidence_uri": "tests/out/plan/score-result.json"
    }
   ],
   "evidence": [
    {
     "title": "13% → 100 分真机证据",
     "kind": "screenshot",
     "location": "tests/out/plan/01-before-fix.png, 02-after-fix.png",
     "summary": "修复前 63/100（横向 13%），触发自动填充/一键达标后 100/100（横向 70%、层间 70%、293 帧）。",
     "result": "passed"
    },
    {
     "title": "tsc + 全量前端 1426 用例",
     "kind": "test",
     "location": "src/web-frontend",
     "summary": "tsc -b 退出 0；vitest 154 文件通过 / 11 用例跳过。",
     "result": "passed"
    },
    {
     "title": "高斯 spz 实测：自动计划直接 100 分（7 层 / 41 张/圈）",
     "kind": "screenshot",
     "location": "tests/out/plan/03-gaussian.png, 04-gaussian-fixed.png, gaussian-result.json",
     "summary": "Burger spz（1.64×1.26×1.66）加载后自动填完整计划：横向 70% · 层间 70% · 7 层 · 41 张/圈 · 251 帧 · 100/100，无需手动修复；0 pageerror。",
     "result": "passed"
    },
    {
     "title": "实拍口径边界：角度重叠 70/70/100 与面积覆盖 9~11% 是两套指标",
     "kind": "log",
     "location": "tests/out/plan/capture-qa.json, 05-captured-qa.png",
     "summary": "本地宽摆 FBX / 9:16 / -60° 俯仰实拍 4 帧：角度重叠 70%、层间 70%、方案评分 100；取景质检面积覆盖 9.1~11.1%（该画幅下宽摆姿势先撞水平边，autoFrame 已保证 0 触边）。面积覆盖不是“重合度”，不能据此宣称训练完整；结果侧须走 holdout 评测（KB-0077）。",
     "result": "inconclusive"
    }
   ],
   "relations": [
    {
     "relation_type": "implements",
     "target_type": "item",
     "title": "实现方案卡",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "795f397f-cc12-51ac-8455-53e6b9b1c857",
   "project": "录制与生成高斯系列",
   "title": "训练结果自评与采集评分校准：家族相对判定 + 迭代下限 + 官方 held-out 协议",
   "summary": "新增 training_verdict 纯服务：先淘汰欠训练，再按同家族、同留出视角、同指标版本比较 PSNR/SSIM；±1dB 判定 improved/regressed，噪声内归 baseline。用 174 条真实评测复核阈值。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "官方 3DGS：--eval 使用 MipNeRF360 风格 train/test split，render.py + metrics.py 计算 PSNR/SSIM/LPIPS；LLFF 协议每第 8 张作为测试视角。\nNerfBaselines：统一接口包装官方实现，用同一套指标/数据划分做可复现对比，说明“跨场景绝对分数不可直接横比”。\n自有归档：174 条含 holdout_eval 的 run；24→48 视角中位 +2.91dB/+0.016 SSIM（3 对），1000→1500 步 +0.80dB；PSNR<20 的样本全部是 ≤500 步欠训练。\n采集评分（KB-0075）只是计划侧代理指标，最终是否“训练完整”必须以留出评测与家族基线判定为准。",
   "acceptance_criteria": "欠训练（<800 步）先判 under_trained，不允许进入质量比较。\n绝对失败线 PSNR<20 或 SSIM<0.80；缺 holdout 或血缘不全判 unrated。\n仅在同家族、同留出图、同指标版本、基线≥800 步时比较；ΔPSNR≥+1 且 SSIM 不退化=improved，≤−1 且 SSIM 不提升=regressed，|Δ|<1=unchanged。\ngate_json 写入 verdict/reasons/delta；不覆盖人工已填 verdict。\n单测覆盖 12 种判定；174 条真实归档 dry-run 计数可复现。",
   "failure_facts": "历史 verdict 279 条中 268 条 unrated；低分样本被混在“completed”里；不同留出图/指标版本被直接比较会误判。",
   "root_cause": "判定条件分散在 gate 检查里且未落 verdict；未设迭代下限与可比性门；缺少家族相对基线。",
   "decision": "新增 backend/app/services/training_verdict.py 纯函数并在 quality_gate 写回 verdict：迭代<800 判 under_trained；PSNR<20/SSIM<0.80 判 failed；仅同家族/同留出图/同指标版本/基线≥800 步可比；±1dB + SSIM 方向判 improved/regressed，|Δ|<1 归 unchanged。人工 verdict 不覆盖。",
   "consequences": "后续可用同一口径判断“这次训练是否更好”，并把采集侧评分与结果侧证据串起来。",
   "verification_plan": "12 例纯单测 + quality_gate 相关回归 29 例 + 174 条真实 DB dry-run 计数。",
   "prevention_rule": "禁止用单张留出图的绝对分数跨场景/跨家族横比；禁止在欠训练结果上比较画质；采集计划评分不得替代留出评测；判定阈值调整必须先跑归档干跑并留证据。",
   "prevention_check": "",
   "created_at": "2026-12-06 10:16:01",
   "updated_at": "2026-12-06 10:24:24",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先提取 174 条 holdout 结果做配对与阈值验证（24/48、1000/1500、欠训练分布），再实现纯判定并用真实 DB 干跑复核。",
     "outcome": "succeeded",
     "observation": "真实干跑：under_trained 16、failed 1、improved 6、regressed 39、unchanged 65、mixed 15；regressed 均相对“同家族历史最佳可比结果”，非跨场景横比。",
     "evidence_uri": "tests/out/plan/audit-verdict.log"
    }
   ],
   "evidence": [
    {
     "title": "真实归档 174 条 holdout 干跑 + 12 例单测",
     "kind": "test",
     "location": "tests/out/plan/audit-verdict.log, backend/tests/test_training_verdict.py",
     "summary": "174 条可评测 run 全部判定；后端 verdict+gate 相关 29 例通过。配对实测 24→48 视角 +2.91dB，1000→1500 +0.80dB，欠训练 16 条。",
     "result": "passed"
    },
    {
     "title": "最终校验：verdict 写回 gate 的集成测试 31 例通过",
     "kind": "test",
     "location": "tests/out/plan/pytest-final.log",
     "summary": "training_verdict 12 例 + quality_gate（含 verdict 写回/欠训练拒绝）19 例，共 31 passed；干跑 174 条归档计数不变。",
     "result": "passed"
    }
   ],
   "relations": [
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "KB-0075",
     "url": "",
     "metadata": "{}"
    },
    {
     "relation_type": "relates_to",
     "target_type": "item",
     "title": "KB-0076",
     "url": "",
     "metadata": "{}"
    }
   ]
  },
  {
   "id": "c699e267-f944-5697-8729-30839ed10429",
   "project": "录制与生成高斯系列",
   "title": "3D 100 分方案端到端验收：实拍 → 导入 → CPU 训练 → holdout 判定",
   "summary": "用 capturePlan 的 100 分计划实拍 Burger 高斯（16:9/RGB/1080p），导出带位姿 ZIP，走 known_poses 导入与 cpu-native 800 步训练，读取 holdout_eval 与新 verdict，验证“一次录制可训练出完整模型”。",
   "kind": "decision",
   "priority": "P0",
   "stage": "scope",
   "owner": "admin",
   "context": "前序：KB-0075 方案评分/一键达标；KB-0077 结果自评。本卡补上唯一缺口：计划侧 100 分 → 结果侧 holdout 的真实闭环。",
   "acceptance_criteria": "实拍方案评分 100（横向/层间 70%，视角数≥48），ZIP 含全部帧与逐帧位姿。\n导入 known_poses 创建 CaptureSession，cpu-native 训练≥800 步完成并产出 PLY。\nholdout_eval.status=ok，PSNR/SSIM 可用于判定；verdict 按家族相对/欠训练规则写入。\n若模型不合格，必须能定位是采集、训练步数还是引擎问题，并留证据。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-06 10:41:26",
   "updated_at": "2026-12-06 13:04:33",
   "tags": [],
   "attempts": [],
   "evidence": [
    {
     "title": "训练→holdout→verdict 真实闭环（48v / 800 步）",
     "kind": "test",
     "location": "tests/out/plan/e2e/train-existing-result.json, train-existing-verdict.json",
     "summary": "known_poses 48v 导入 → cpu-native 800 步/960 完成（586s）：holdout PSNR 33.03 / SSIM 0.9846；质量曲线 17.99→25.70→29.50→32.06→33.03。重跑新 verdict 代码：unchanged（对家族基线 33.28 差 −0.42dB），gate warn 无 block。",
     "result": "passed"
    },
    {
     "title": "100 分计划实拍在 1080p/960p 均超时（宿主 SwiftShader 限制）",
     "kind": "log",
     "location": "tests/out/plan/e2e/, 本机 hd530 记录",
     "summary": "1080p 约百帧 30 分钟未出 ZIP；改 960×540 直渲 20 分钟仍未完成。计划几何与评分已在 UI/单测验证（100 分/≥48 视角），但“同一批 100 分帧训练”尚未完成；本次训练闭环改用现成 48v 导入包。",
     "result": "inconclusive"
    },
    {
     "title": "训练→holdout→verdict 真实闭环（48v / 800 步）",
     "kind": "test",
     "location": "tests/out/plan/e2e/train-existing-result.json, train-existing-verdict.json",
     "summary": "known_poses 48v 导入 → cpu-native 800 步/960 完成（586s）：holdout PSNR 33.03 / SSIM 0.9846；质量曲线 17.99→25.70→29.50→32.06→33.03。重跑新 verdict 代码：unchanged（对家族基线 33.28 差 −0.42dB），gate warn 无 block。",
     "result": "passed"
    },
    {
     "title": "100 分计划实拍在 1080p/960p 均超时（宿主 SwiftShader 限制）",
     "kind": "log",
     "location": "tests/out/plan/e2e/, 本机 hd530 记录",
     "summary": "1080p 约百帧 30 分钟未出 ZIP；改 960×540 直渲 20 分钟仍未完成。计划几何与评分已在 UI/单测验证（100 分/≥48 视角），但“同一批 100 分帧训练”尚未完成；本次训练闭环改用现成 48v 导入包。",
     "result": "inconclusive"
    },
    {
     "title": "阻塞：100 分同批实拍在 SwiftShader 下 10–30 分钟未完成",
     "kind": "log",
     "location": "tests/out/plan/e2e/full480.log, mesh480.log, 本机 HD530 记录",
     "summary": "1080p 录制 30min 未出 ZIP；960/480 高斯直渲、480 网格直渲均 >10min；训练半程已用 48v 导入包验证（800 步 PSNR 33.03/SSIM .9846，verdict unchanged）。结论：同批 100 分帧→训练仍属未验证，受宿主渲染性能阻塞，不是参数或训练链路错误。",
     "result": "inconclusive"
    }
   ],
   "relations": []
  },
  {
   "id": "c56244bd-ea4c-56f7-b448-1d0a0e31fb8f",
   "project": "录制与生成高斯系列",
   "title": "观察相机默认聚焦模型：Aim 切换总览轨迹",
   "summary": "旧加载取景固定 2.9× 轨迹距离，模型只占约 1/4；改为默认 focus（出帧距离×1.3），Aim 切换 overview。",
   "kind": "postmortem",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户截图：网格存在，但骨骼人体网格很小。根因在 fitCamera 为整圈轨迹入画固定退到 2.9×，不是模型缩放或网格缺失。",
   "acceptance_criteria": "默认加载模型占画面约 2/3；Aim 可切回整圈轨迹总览；网格/轨迹/罗盘仍只在预览出现；tsc+274 用例通过。",
   "failure_facts": "固定 2.9× 导致模型仅占 ~1/4，被误认为模型/网格变小。",
   "root_cause": "取景距离只有一个总览档，没有模型聚焦档。",
   "decision": "fitCamera(focus|overview)：默认 focus=1.3×、overview=2.9×；focus maxDistance 4×、overview 1.8×；删除松手自动回正监听；预览眼睛与 F 键显式回最佳正面。",
   "consequences": "默认编辑观感恢复正常，需要看全轨迹时一键切换。",
   "verification_plan": "Playwright 原生 WheelEvent 连滚 + 距离读数 + 截图。",
   "prevention_rule": "不要用松手自动回正代替用户缩放；回正必须显式触发；maxDistance 按模型缩放。",
   "prevention_check": "",
   "created_at": "2026-12-06 11:37:55",
   "updated_at": "2026-12-06 12:51:22",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "读 fitCamera 代码定位 2.9× 固定总览距离；改为 focus/overview 双模式并实测相机距离与截图。",
     "outcome": "succeeded",
     "observation": "RobotExpressive：focus 7.47 vs overview 16.58；focus 截图模型明显放大且头顶/脚部未裁切，overview 仍能看到整圈轨迹。",
     "evidence_uri": "tests/out/plan/fit-focus.png"
    }
   ],
   "evidence": [
    {
     "title": "focus/overview 实拍与测试",
     "kind": "screenshot",
     "location": "tests/out/plan/fit-focus.png, fit-overview.png, fit-toggle.json",
     "summary": "focusDist 7.47 / overviewDist 16.58；orbit 38 文件/274 用例通过，tsc 0。",
     "result": "passed"
    },
    {
     "title": "拉远自动回正面 + 眼睛/F 键快捷键",
     "kind": "test",
     "location": "tests/out/plan/view-return.json, view-after-eye.png, _probe_wheel_auto.mjs",
     "summary": "RobotExpressive：focus 连滚 30 次距离仍 7.47（>1.8× 自动回正）；overview 连滚封顶 29.81；眼睛点击回 7.47。tsc 0。",
     "result": "passed"
    },
    {
     "title": "修正：不再松手自动回正，自由缩放到 4×",
     "kind": "test",
     "location": "tests/_probe_wheel_auto.mjs",
     "summary": "RobotExpressive：focus 连滚 30 次 29.70 并保持（无自动回）；overview 封顶 29.81；眼睛回 7.47。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "771e3345-500f-5c48-87e9-2534cb4495aa",
   "project": "录制与生成高斯系列",
   "title": "动态模型库纳入 FBX；左栏按钮原生黑底修正",
   "summary": "FBX 已自动入库但动态模型列表只放行 glb/gltf；左栏末位审计按钮出现原生黑色焦点块。",
   "kind": "postmortem",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户实测：导入 Northern Soul Floor Spin.fbx 后模型已加载，但“库内”列表看不到；左栏最后一个按钮黑色不匹配。",
   "acceptance_criteria": "库内列表显示 FBX；导入白名单与列表过滤一致；左栏按钮与其他图标同色；tsc+274 用例通过。",
   "failure_facts": "FBX 自动入库但列表过滤掉；按钮原生 appearance 产生黑色焦点块。",
   "root_cause": "三处白名单不一致；原生 button 未重置 appearance/focus。",
   "decision": "ANIMATABLE={glb,gltf,fbx}；LOADABLE 增加 fbx/stl/sog；.oc-iconbtn 加 appearance:none/color:inherit，focus 透明、focus-visible 蓝环。",
   "consequences": "FBX/STL/SOG 入库即可见；左栏视觉一致。",
   "verification_plan": "API 列表 + Playwright UI 列表 + computed style + 截图。",
   "prevention_rule": "导入白名单与列表过滤必须同一集合；原生按钮样式必须统一 reset，焦点态用项目色。",
   "prevention_check": "",
   "created_at": "2026-12-06 12:29:16",
   "updated_at": "2026-12-06 12:29:18",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "对比导入 accept（glb/gltf/fbx）与 ANIMATABLE/LOADABLE 白名单；用 Playwright 读列表与按钮 computed style。",
     "outcome": "succeeded",
     "observation": "库内列表原来只放行 glb/gltf；修正后出现 Northern Soul/Flair/Surprise；按钮背景透明但原生 appearance 产生黑色焦点块。",
     "evidence_uri": "tests/out/plan/fbx-library-list.png"
    }
   ],
   "evidence": [
    {
     "title": "FBX 列表实拍 + 按钮样式",
     "kind": "screenshot",
     "location": "tests/out/plan/fbx-library-list.png, northern-focus.png",
     "summary": "库内列表出现 3 个 FBX；Northern Soul 默认聚焦填充 69% 高度；左栏审计按钮无黑块。274 用例/tsc 通过。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "032db3fd-dc28-59ef-8844-06c8c7582000",
   "project": "录制与生成高斯系列",
   "title": "训练页头部压缩：阶段/总进度进标题，去掉无效标题",
   "summary": "3D 高斯生成页去掉左卡“素材与训练”标题；右卡“模型预览”标题位替换为 TrainingPhaseBar；日志迭代列回退 total_iters/step_info。",
   "kind": "standard",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户实测：训练页顶部空位置浪费；素材与训练/模型预览文字无用；模型日志迭代列显示“—”。",
   "acceptance_criteria": "左卡无标题；右卡标题位显示训练进度/阶段条；日志 CPU-native 行显示实际迭代数；tsc 0。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "TrainingPhaseBar 放入右卡 title（空闲显示“训练进度”）；删除左卡标题；日志迭代列 iters→total_iters→step_info 回退。",
   "consequences": "",
   "verification_plan": "Playwright 布局与表格读数 + tsc。",
   "prevention_rule": "进度类信息优先占标题位，不再用“模型预览”等无信息标题占高度；表格字段必须覆盖 CPU-native 存储口径。",
   "prevention_check": "",
   "created_at": "2026-12-06 12:51:22",
   "updated_at": "2026-12-06 12:51:24",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "读 OpenSplatPage 卡片结构，把 TrainingPhaseBar 从正文移到 Card title；日志列 iters 回退 total_iters/step_info。",
     "outcome": "succeeded",
     "observation": "Playwright：右卡 head 文案“训练进度 …”，正文无重复进度条；日志首行迭代显示 800 / 1,000。",
     "evidence_uri": "tests/out/plan/gen-layout.png"
    }
   ],
   "evidence": [
    {
     "title": "训练页布局与日志迭代实拍",
     "kind": "screenshot",
     "location": "tests/out/plan/gen-layout.png, gen-logs.png",
     "summary": "空闲态标题为“训练进度”，工具按钮在 head；CPU-native 800 行与 Robot 1,000 行迭代均正常。tsc 0。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "57446a07-2e4b-5091-b0ff-45baca3cd6b3",
   "project": "录制与生成高斯系列",
   "title": "训练参数与视觉完整性审计：素材就绪评分体系",
   "summary": "280 条训练/175 holdout 审计后，把计划分+实拍质检+训练结果（含浮点噪点/尺度/覆盖）合成 0–100 就绪评分，并给 gate 加视觉绝对门。",
   "kind": "standard",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "参数审计：91/280 <800 步（PSNR 中位 13.55）；densify 仅 32/175 有记录；155 条 960×540 对 1080p GT；48v≥1000 步中位 32.19、p10 26.75、38/45≥27、43/45 SSIM≥.93。\n视觉审计：高 PSNR 仍有脏模型——39.7 dB 的 d50=2.31、38.0 dB 的 rel_outliers=17.15%；PSNR 看不出浮点噪点/不完整。\n体系：计划分（角度/层间/视角/画幅）→ 实拍质检（覆盖/触边/模糊）→ 训练结果（PSNR/SSIM + rel/d50/knn/mask），任何一项硬伤封顶，不训练不得满分。",
   "acceptance_criteria": "就绪评分可 100 需 48v/≥1000 步/PSNR≥27/SSIM≥.93/rel≤15/d50≤2.2/knn≤12/mask≥8%；未训练最高 70；触边≤80；欠训练≤50；脏几何≤70；抽帧抽屉可见；gate 有绝对警告；单测通过。",
   "failure_facts": "旧体系只看计划分/PSNR；91 条欠训练混入履历；高分模型仍有浮点噪点/大尺度离群；densify 参数 82% 缺失。",
   "root_cause": "缺少参数完整性门与视觉绝对门，评分只看计划侧。",
   "decision": "materialReadiness=计划30+实拍40+结果30；结果含几何完整性；硬上限：触边80/欠训练50/脏几何70/无holdout60/未训练70。gate 增加 rel>15、d50>2.2、knn>12、mask<8% 绝对 warn。",
   "consequences": "录制侧有了训练前就绪分，训练侧有了几何脏警告；后续可按就绪分筛选素材再训练。",
   "verification_plan": "分位数审计 + 纯函数单测 + gate 集成测试 + 抽屉实拍。",
   "prevention_rule": "训练完成≠可交付；PSNR/SSIM 必须与几何完整性一起看；未训练素材不得标 ready；高分脏模型必须被 gate 标黄。",
   "prevention_check": "",
   "created_at": "2026-12-06 13:38:28",
   "updated_at": "2026-12-06 13:38:30",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "扫 dev_model_runs/quality/holdout 做参数与视觉审计，按分位数定阈值；实现 materialReadiness 与 gate 绝对检查。",
     "outcome": "succeeded",
     "observation": "实际捕捉到高分脏模型样本；4 帧实拍抽屉显示 50/100·待训练；gate 对 rel17.15/d50 2.31/knn13.5/mask5% 四项全部 warn。",
     "evidence_uri": "tests/out/plan/training_param_audit.json"
    }
   ],
   "evidence": [
    {
     "title": "280 条参数审计 + 175 条视觉审计",
     "kind": "metric",
     "location": "tests/out/plan/training_param_audit.json, visual_quality_audit.json",
     "summary": "91 欠训练（中位 13.55dB）；48v≥1000 中位 32.19/p10 26.75；高分脏样本 d50 2.31、rel 17.15%。",
     "result": "passed"
    },
    {
     "title": "就绪评分与视觉门测试",
     "kind": "test",
     "location": "materialReadiness.test.ts(9), test_quality_gate_edges.py(20), orbit 283",
     "summary": "满分/未训练70/欠训练≤50/触边≤80/24v需修/PSNR24不满分/无holdout≤60/d50 2.31≤70/rel17.15≤70 全覆盖。",
     "result": "passed"
    },
    {
     "title": "抽帧抽屉素材就绪 chip 实拍",
     "kind": "screenshot",
     "location": "tests/out/plan/05-captured-qa.png, capture-qa.json",
     "summary": "4 帧实拍：计划 100、质检 50%、视角不足 → 素材就绪 50/100·待训练。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "274ce3c0-bbba-5f30-a4e9-0dcee55bd25f",
   "project": "录制与生成高斯系列",
   "title": "世界网格随模型尺度缩放；动态库导入后刷新",
   "summary": "固定 40 单位网格在 cm FBX 下缩成脚下小方块；导入模型后库列表不刷新导致“找不到”。",
   "kind": "postmortem",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户实测：脚下网格很小；模型提交后动态库看不到（实际已入库）。",
   "acceptance_criteria": "网格/轴按半径缩放并落在模型底部；库列表在模型加载/导入后重新拉取；FBX 可见；tsc+283 用例通过。",
   "failure_facts": "cm 单位 FBX 下网格仅脚下小方块；导入后列表仍显示旧数据。",
   "root_cause": "网格固定 40 单位；列表只在 keyword/mode 变化时请求。",
   "decision": "syncWorldGrid(b)：网格/轴 scale=b.radius*2.5/40，y=center-r；ModelLibraryPicker fetchList 依赖 activeName，导入完成即刷新。",
   "consequences": "任意单位模型网格比例正确；新导入模型立即可见。",
   "verification_plan": "大单位 FBX 截图 + 库列表 DOM 读取 + orbit 全量单测。",
   "prevention_rule": "世界辅助线尺寸必须随模型尺度标定，禁止固定绝对尺寸；列表数据源变更（导入/加载）必须触发重取。",
   "prevention_check": "",
   "created_at": "2026-12-06 13:43:00",
   "updated_at": "2026-12-06 13:43:01",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "定位 GridHelper 固定 40；fetchList 依赖只有 keyword/mode，导入后不刷新。改为 radius×2.5 缩放 + activeName 依赖。",
     "outcome": "succeeded",
     "observation": "Northern Soul 半径 85 → 网格 213 单位、底部对齐；库内列表含 Northern Soul/Flair/Surprise。",
     "evidence_uri": "tests/out/plan/northern-focus.png"
    }
   ],
   "evidence": [
    {
     "title": "网格缩放与库列表实拍",
     "kind": "screenshot",
     "location": "tests/out/plan/northern-focus.png, fbx-library-list.png",
     "summary": "网格覆盖地面、模型站立其上；库内模型列表含 3 个 FBX。283 用例/tsc 通过。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "1ba3ca79-5533-5809-afbb-90c50ea79bf6",
   "project": "录制与生成高斯系列",
   "title": "Flair.fbx 100 分实拍与训练：真实闭环记录",
   "summary": "Flair 184.75×110.26×92.15（CUBIC/cm，2 段动作）；16:9 100 分方案 113 帧，GPU 实拍 43s；ZIP SHA256 入册并导入训练。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户要求：用 Flair.fbx 实拍数据记录在册并训练，处理完整时间动作；先修网格比例。\nFlair 实测：radius 92.38 → 世界网格 230.94（k=5.77）、floorY −44.74；2 段 clip；100 分计划 113 帧（横向 76%、层间 70%）。\n3DGS 静态只能冻结一个姿态；完整时间动作属于 4D 时序（已有 24 机位配方），本次先按 100 分 3D 静态闭环。\nZIP：tests/out/plan/flair/dataset.zip，15990169 bytes，SHA256 7ec819d5530df2a6f9264923cf13d12a5f4e608e3ac89bbcfe4d3277567dd316；训练 family=flair-plan100 / 1000 步 / 960p。",
   "acceptance_criteria": "实拍 ZIP 可导入；训练≥800 步完成并产出 holdout；verdict/视觉完整性可判定；实拍参数、SHA、耗时入册。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "Flair 用 100 分 CUBIC 16:9 / 113 帧实拍并完成 1000 步/960 训练；成品 PSNR 31.3/SSIM .973 视觉合格。审计发现：固定半径对张开姿态无法兼顾覆盖与触边（1.22× 覆盖 2.9%/触边 0；0.6× 覆盖 7.5%/触边 2.9%），需按机位投影自适应距离；d50 为模型单位（cm），绝对阈值已改为无量纲 rel/knn。",
   "consequences": "",
   "verification_plan": "固定 1.22× 作为 Flair 交付配方；自适应距离仅用于宽姿态覆盖试验，后续按轮廓而非 bbox 调 fill。",
   "prevention_rule": "计划分 100 不等于像素覆盖合格；人形面积门用 3%；固定半径不能用于张开姿态；d50 判定必须带模型尺度或弃用。",
   "prevention_check": "",
   "created_at": "2026-12-06 15:12:03",
   "updated_at": "2026-12-06 16:22:11",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "有头 Chrome + d3d11 实拍（绕开 SwiftShader）；3DGS/16:9/1080/数据集；清锁重推 100 分后录制；ZIP 走 known_poses 导入 + cpu-native 1000 步。",
     "outcome": "succeeded",
     "observation": "113 帧实拍 43.5s，无 pageerror；ZIP 16MB；计划分 100（76/70）。",
     "evidence_uri": "tests/out/plan/flair/capture.json"
    }
   ],
   "evidence": [
    {
     "title": "Flair 100 分实拍参数与 ZIP 哈希",
     "kind": "metric",
     "location": "tests/out/plan/flair/capture.json, dataset.sha256, capture-done.png",
     "summary": "bounds 184.75×110.26×92.15 / radius 92.38；113 帧；43.5s；15,990,169 bytes；SHA256 7ec819d5530df2a6f9264923cf13d12a5f4e608e3ac89bbcfe4d3277567dd316。",
     "result": "passed"
    },
    {
     "title": "世界网格按 Flair 尺度标定",
     "kind": "metric",
     "location": "tests/out/plan/flair-loaded.png",
     "summary": "radius 92.38 → grid size 230.94（k 5.77）、floorY −44.74；不再缩成脚下小方块。",
     "result": "passed"
    },
    {
     "title": "Flair 113v/1000/960 训练 + holdout + PLY 审计",
     "kind": "metric",
     "location": "tests/out/plan/flair/run-report.json, train-result.json, verdict.json",
     "summary": "holdout PSNR 31.3/SSIM 0.9727（full 46.03/0.9972）；gaussians 209317；rel=14.57%、knn=14.109%；PLY 无 NaN、1.5×p99 外 0%；verdict=baseline，gate=warn。",
     "result": "passed"
    },
    {
     "title": "距离系数对照：1.22 / 0.9 / 0.6 的覆盖与触边",
     "kind": "metric",
     "location": "tests/out/plan/flair/capture-compare.json",
     "summary": "1.22×：覆盖 2.9%（1.6–4.0%）、触边 0、合格 0.9%；0.9×：覆盖 4.9%（2.8–8.0%）、触边 1.9%、合格 11%；0.6×：覆盖 7.5%（5.0–16.9%）、触边 2.9%、合格 16%。固定半径无法同时满足张开姿态的所有方位。",
     "result": "inconclusive"
    },
    {
     "title": "训练成品预览（用户确认 good）",
     "kind": "screenshot",
     "location": "tests/out/plan/flair-model-preview.png",
     "summary": "Viewer26 渲染 100%：姿态完整、无可见大块浮点/空洞；用户确认“训练模型结果很不错”。",
     "result": "passed"
    },
    {
     "title": "A/B：固定 1.22× vs 按机位自适应距离（同源 113v/1000/960）",
     "kind": "metric",
     "location": "tests/out/plan/flair5/verdict.json, tests/out/plan/flair/capture-compare.json, tests/out/plan/flair5/capture.json",
     "summary": "固定 1.22×（e9c4bcc4）：holdout PSNR 31.30/SSIM .9727，覆盖 2.9%（1.6–4.0%），触边 0，合格 0.9%，gaussians 209,317，PLY 51.9MB。自适应（3bedf5ee）：PSNR 31.14/SSIM .9713，覆盖 1.3–7.2%，触边 7 帧，合格 39%，gaussians 243,343，PLY 60.4MB，knn 16.2%。两者 PLY 均无 NaN、1.5×p99 外 0%，稳健 bbox 一致（约 174×176）。",
     "result": "inconclusive"
    },
    {
     "title": "A/B 判定：交付取固定 1.22×，自适应仅作覆盖工具",
     "kind": "metric",
     "location": "tests/out/plan/flair5/verdict.json",
     "summary": "自适应距离把合格帧 0.9%→39%，但 holdout 低 0.16dB（同留出 frame_0057、同 metric），且 knn 离群 16.2% > 12% 触发脏点告警；固定 1.22× 无触边、视觉经用户确认。结论：同机位固定倍率在稳定背景棚拍下更稳；自适应保留给张开姿态/大高差模型，需继续调 fill 才能进交付。",
     "result": "failed"
    },
    {
     "title": "完整时间动作可行性：3DGS 单模型不行，4D 时序可以",
     "kind": "document",
     "location": "models_3d.metadata_json（Flair animation_clips=2）+ src/.../orbit-capture/core/segments.ts",
     "summary": "Flair 是带 2 段骨骼动画的 FBX；本次训练的是抽帧时的单一姿态，3DGS 一个模型无法容纳动作时间轴。全动作需走已实现的 4D 时序预设：每时刻 24 机位，交付 1s=13 帧/2s=25 帧。代价：单时刻视角从 113 降到 24（归档 24→48 为 +2.91dB），单帧质量降级；本机 25 帧排队训练约 4h，一个 2s 片段可夜间完成。若要求单文件播放，则需 canonical 4DGS/播放器，超出当前逐帧静态路线。",
     "result": "inconclusive"
    }
   ],
   "relations": []
  },
  {
   "id": "747efd77-253b-5def-95a5-761c782ed249",
   "project": "录制与生成高斯系列",
   "title": "录制棚视口自适应 + 网格比例 + FBX 预览门禁，并产出 Flair 4DGS 素材",
   "summary": "修复录制棚底部操作栏在矮视口/任务栏遮挡下不可见、世界网格与模型比例失衡；打通上传列表的 FBX 预览（引擎已支持 FBX，列表仍拦截）；随后用 4D 预设产出 Flair 全动作时序素材。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户截图：最大化窗口下底栏被任务栏遮住；网格相对 Flair 模型呈密集小方块；上传列表预览提示“FBX 暂不支持在线预览”，但录制棚 FBXLoader 可正常加载。\n已知事实：Flair.fbx 1852496B，metadata animation_clips=2；4D 交付 1s=13 帧、2s=25 帧；单帧 24 机位。",
   "acceptance_criteria": "在 1440×900、1280×800、1366×768 三种视口下，底栏完整可见且不与左栏/右栏重叠；矮视口左栏不溢出。\n网格按模型尺寸取整刻度：网格范围明显大于模型（≥3 倍半径），单元格为可读整刻度，轴标尺随模型缩放。\n模型列表对 FBX 直接走预览渲染（或给出与实际能力一致的入口），不再显示“暂不支持”；录制棚/预览两端能力口径一致。\nFlair 4D 素材：至少 1 段动作的时序包，帧数/机位符合交付规格，QA 与截图留痕。\ntsc 0；orbit-capture 单测通过；headed Chrome 截图证据。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "底栏按窗口越过工作区的高度补偿并加矮视口压缩；网格改为 radius×10 覆盖采集环；模型列表 FBX 直渲绑定姿态；Flair 4D 用 24×15 录制（T0，因唯一可用 clip 仅 1s）。",
   "consequences": "",
   "verification_plan": "真实任务栏遮挡需用户侧再看一次；4D 若要 T1 需 ≥2s 动作素材（Flair 当前不具备）。",
   "prevention_rule": "底部浮动控件必须留任务栏安全区；网格范围按采集环而非模型直径；预览与录制棚格式白名单必须同源；4D 素材等级先看有效运动时长再看帧数。",
   "prevention_check": "",
   "created_at": "2026-12-06 16:25:13",
   "updated_at": "2026-12-06 17:02:20",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "FBX 预览先尝试直接播放首段动画 + 常规 append canvas",
     "outcome": "failed",
     "observation": "动画首帧带根位移，骨骼移出取景框；StrictMode 双异步实例留下空 canvas 盖住渲染层，截图只见底色。",
     "evidence_uri": "tests/out/viewport/fbx-preview.png"
    },
    {
     "sequence": 2,
     "approach": "改为绑定姿态 + canvas 绝对定位 + 宿主代号只允许最新实例绘制",
     "outcome": "succeeded",
     "observation": "绘制 49,112 triangles，canvas 4019 色，1440×900 截图模型完整可见。",
     "evidence_uri": "tests/out/viewport/fbx-anim-1s.png"
    }
   ],
   "evidence": [
    {
     "title": "底栏安全区：模拟遮挡 60px 上移 42px，三档视口可见",
     "kind": "metric",
     "location": "tests/out/viewport/verify.json, fix-1440x900.png, fix-1366x768.png, safe-sim.mjs",
     "summary": "1440×900 底栏 bottom=882<900（可见）、1366×768 bottom=750、1280×700 bottom=682；safeVar=18px。模拟 --oc-safe-bottom:60px 后底栏 y 从 698→656。真实任务栏遮挡无法在自动化环境复现，遮挡高度由纯函数 safeBottomPx 单测覆盖（正常/遮挡/全屏/上限 4 例）。",
     "result": "passed"
    },
    {
     "title": "网格比例：半径 92.4 → size 923.75、格宽 23.1",
     "kind": "metric",
     "location": "tests/out/viewport/fix-1440x900.png, tests/out/viewport/verify.json",
     "summary": "旧 size=radius×2.5=231、格宽 5.77，模型 185 宽跨 32 格；新 worldGridSize=max(80,radius×10)=923.75、格宽 23.09，模型约 8 格，网格半幅 462 覆盖机位环 336。截图确认模型与地面比例正常。",
     "result": "passed"
    },
    {
     "title": "列表 FBX 预览：直渲 Flair，不再显示“暂不支持”",
     "kind": "screenshot",
     "location": "tests/out/viewport/fbx-anim-1s.png, FbxPreview.tsx",
     "summary": "预览弹窗直接 FBXLoader 渲染绑定姿态（自动旋转/取景），实测绘制 49,112 triangles、canvas 4019 色，画面完整；modalText 不含“暂不支持”。注意：应用动画首帧会把带根位移的骨骼移出取景框，预览仅显示绑定姿态。",
     "result": "passed"
    },
    {
     "title": "Flair 4D 素材：24×15=360 帧，T0（1s clip）",
     "kind": "metric",
     "location": "tests/out/4d/Flair-4d.zip, tests/out/4d/capture.json, tests/out/4d/setup.png, tests/out/4d/done.png",
     "summary": "clip=mixamo.com 1.00s（第二个 Take 001 为 0s 不可用）；24 台 × 15 时刻 = 360 帧 @1920×1080/15fps，1s；ZIP 67,271,334B，SHA256 d50416459aac9f5a…；目录 images/cam_xx/000xx.png(360)+poses+sparse+transforms_train.json+manifest；QA 99.72%、时间维度 24/24 有变化；等级 T0：有效运动 1s < T1 的 2s，且 virtual 同步（无真实 genlock）。",
     "result": "inconclusive"
    },
    {
     "title": "底栏安全区：模拟遮挡 60px 上移 42px，三档视口可见",
     "kind": "metric",
     "location": "tests/out/viewport/verify.json, fix-1440x900.png, fix-1366x768.png, safe-sim.mjs",
     "summary": "1440×900 底栏 bottom=882<900（可见）、1366×768 bottom=750、1280×700 bottom=682；safeVar=18px。模拟 --oc-safe-bottom:60px 后底栏 y 从 698→656。真实任务栏遮挡无法在自动化环境复现，遮挡高度由纯函数 safeBottomPx 单测覆盖（正常/遮挡/全屏/上限 4 例）。",
     "result": "passed"
    },
    {
     "title": "网格比例：半径 92.4 → size 923.75、格宽 23.1",
     "kind": "metric",
     "location": "tests/out/viewport/fix-1440x900.png, tests/out/viewport/verify.json",
     "summary": "旧 size=radius×2.5=231、格宽 5.77，模型 185 宽跨 32 格；新 worldGridSize=max(80,radius×10)=923.75、格宽 23.09，模型约 8 格，网格半幅 462 覆盖机位环 336。截图确认模型与地面比例正常。",
     "result": "passed"
    },
    {
     "title": "列表 FBX 预览：直渲 Flair，不再显示“暂不支持”",
     "kind": "screenshot",
     "location": "tests/out/viewport/fbx-anim-1s.png, FbxPreview.tsx",
     "summary": "预览弹窗直接 FBXLoader 渲染绑定姿态（自动旋转/取景），实测绘制 49,112 triangles、canvas 4019 色，画面完整；modalText 不含“暂不支持”。注意：应用动画首帧会把带根位移的骨骼移出取景框，预览仅显示绑定姿态。",
     "result": "passed"
    },
    {
     "title": "Flair 4D 素材：24×15=360 帧，T0（1s clip）",
     "kind": "metric",
     "location": "tests/out/4d/Flair-4d.zip, tests/out/4d/capture.json, tests/out/4d/setup.png, tests/out/4d/done.png",
     "summary": "clip=mixamo.com 1.00s（第二个 Take 001 为 0s 不可用）；24 台 × 15 时刻 = 360 帧 @1920×1080/15fps，1s；ZIP 67,271,334B，SHA256 d50416459aac9f5a…；目录 images/cam_xx/000xx.png(360)+poses+sparse+transforms_train.json+manifest；QA 99.72%、时间维度 24/24 有变化；等级 T0：有效运动 1s < T1 的 2s，且 virtual 同步（无真实 genlock）。",
     "result": "inconclusive"
    }
   ],
   "relations": []
  },
  {
   "id": "ea485635-3b2b-52ab-840a-b8be5967b6a0",
   "project": "录制与生成高斯系列",
   "title": "3D 评分精度校准 + Flair 4D 全时刻训练闭环",
   "summary": "用 177 条 holdout 与 Flair 用户验收结果校准 3D 实拍/几何判定；把计划分与实拍合格率写入素材元数据；对比 RobotExpressive 4D 样例后训练 Flair 全部 15 个时刻模型。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户要求：3D 自动参数/打分必须精准才能训练好模型，然后按 4D 要求录素材、比对小黄人样例、训练所有时序动作。\n审计事实：3D 人形沿用了 15% 面积门导致 Flair 合格率 0.9%；kNN>12 在 139 条 PSNR≥27 中仅命中 2 条，且都是用户已确认“很不错”的 Flair（14.1/16.2）；计划分/实拍合格率未随素材落库。\nFlair 4D：24 台×15 时刻=360 帧 1080p/15fps，1s clip，QA 99.72%，T0（有效运动 1s<2s）。RobotExpressive 24 视角逐时刻模型 holdout 中位 PSNR 28.86/SSIM .972。",
   "acceptance_criteria": "3D 人形实拍阈值与抽屉/元数据/就绪评分同源，Flair 已验收配方合格率 100%、触边 0。\n默认采集距离回到已验收固定倍率；自适应仅显式开启，预览与出帧同源。\n素材 ZIP 带 plan_score / qa_pass_rate / qa_cover / qa_edge，服务端会话可见。\nkNN 阈值按好人集合校准为 17%，Flair 不再误判脏；rel>15 仍保留。\nFlair 15 个时刻全部导入并训练完成，逐时刻 holdout 与 RobotExpressive 样例对比。\ntsc 0；orbit 全量单测；后端 gate 测试通过。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "3D 评分按 177 条 holdout 与用户验收校准（人形1.5%、kNN17%、固定倍率默认）；Flair 4D 24×15 素材 T0 正确；15 个时刻全部 24v 训练并逐帧验收，m3 重训达标；产出 15 PLY 时序包。",
   "consequences": "",
   "verification_plan": "时序包已按 manifest 可追溯；若接 canonical 4DGS，需 GPU 与 ≥2s 动作；当前逐帧静态路线可直接播放 15fps。",
   "prevention_rule": "4D 时刻验收先看 holdout 与点数：点数<90k 先重训再判；源面积覆盖在窄区间不能预测模型质量；kNN 不能单独判脏；T0 由有效运动时长决定，不因帧数多而升级。",
   "prevention_check": "",
   "created_at": "2026-12-06 17:41:05",
   "updated_at": "2026-12-06 19:42:09",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "保留自适应默认，仅把距离钳制 1.6→2.5 倍",
     "outcome": "failed",
     "observation": "覆盖/触边完全不变（1.3~7.2%、7 帧），说明触边来自蒙皮姿态超出绑定包围盒，不是钳制。",
     "evidence_uri": "tests/out/score3d/capture-fit16.json"
    },
    {
     "sequence": 2,
     "approach": "自适应 fill 0.85→0.78、margin 1.05→1.10",
     "outcome": "failed",
     "observation": "触边 7→3，但 16 帧跌破 1.5% 覆盖，合格 83%，仍不如固定倍率的 0 触边/100%。",
     "evidence_uri": "tests/out/score3d/capture.json"
    },
    {
     "sequence": 3,
     "approach": "默认回固定倍率 + perPoseFit 显式开关 + 人形 1.5% 门",
     "outcome": "succeeded",
     "observation": "Flair 覆盖 1.6~4.0%、0 触边、100% 合格，与用户已验收模型配方一致。",
     "evidence_uri": "tests/out/score3d/dataset.zip"
    },
    {
     "sequence": 4,
     "approach": "按 4D 规格重录 Flair 到 T1",
     "outcome": "abandoned",
     "observation": "Flair 只有 mixamo.com 1.00s 可用 clip（Take 001 为 0s），有效运动无法达到 T1 的 2s；继续提高 fps/帧数只增加同一 1s 动作的采样密度，不改变等级。",
     "evidence_uri": "tests/out/4d/compare-robot.json"
    },
    {
     "sequence": 5,
     "approach": "m3 保持 24v/1000/800 默认配方",
     "outcome": "failed",
     "observation": "PSNR 26.69/SSIM .9024，点云 74k；脚部浮点肉眼可见。",
     "evidence_uri": "tests/out/4d/preview-opensplat_cpu_1aeee155.png"
    }
   ],
   "evidence": [
    {
     "title": "语料审计：kNN>12 在 139 条好人中仅 2 条且均已被用户验收",
     "kind": "metric",
     "location": "backend/web3d.db dev_model_runs 177 条 holdout",
     "summary": "PSNR≥27 共 139 条，knn>12 只有 Flair e9c4(14.109)/3bed(16.236)，前者成品已被用户确认“很不错”；PSNR<20 的 16 条 knn 均≤12（多为 0，欠训练）。12% 在好人集合上 100% 误报，校准到 17%；rel>15 保留（好人中 4 条 16.2~31.2）。",
     "result": "passed"
    },
    {
     "title": "3D 人形实拍门：Flair 合格率 0.9% → 100%，触边 0",
     "kind": "metric",
     "location": "tests/out/score3d/dataset.zip, tests/out/score3d/capture.json, tests/out/score3d/done.png",
     "summary": "修复前 15% 面积门：覆盖 2.9%、合格 0.9%；修复后 3D 人形 1.5%（4D 仍 3%）：覆盖 1.6~4.0%、触边 0、合格 100%、计划 100/100、就绪 70/100（未训练上限）。ZIP SHA256 d0f1f6b1c58fd148…，metadata.capture.plan_score=100、qa_pass_rate=1、qa_edge_frames=0。",
     "result": "passed"
    },
    {
     "title": "采集距离：默认固定 1.22×，自适应改为显式开关",
     "kind": "metric",
     "location": "tests/out/score3d/capture.json, trajectory.ts planCapturePoses",
     "summary": "A/B 已证固定 1.22× 无触边、PSNR 31.30；自适应 1.3~7.2%、7 触边、PSNR 31.14。本次把自适应调 fill 0.78 后仍 3 触边/16 帧低覆盖，故默认恢复固定；新增 perPoseFit 开关，预览/轨迹/出帧共用 planCapturePoses。",
     "result": "passed"
    },
    {
     "title": "4D 评分与小黄人样例对比：结构齐、时长差",
     "kind": "metric",
     "location": "tests/out/4d/compare-robot.json, tests/out/4d/Flair-4d.zip, .workbuddy/evidence/rerecord-4d/RobotExpressive-Dance-r7.2.zip",
     "summary": "Flair：24 台×15 时刻=360 帧/1080p/15fps/1s，QA 99.72%，覆盖 3.0~6.7%，T0（有效运动 1s<2s、virtual）。Robot 对照：24 台×49 时刻=1176 帧/1080p/24fps/2s，QA 100%，覆盖 8.2~13.6%，T1。两者机位/层数/分辨率/时间维度结构一致；Flair 唯一缺口是源 clip 只有 1s，不是采集参数错误。Robot 逐时刻 24v 3DGS 53 条 holdout 中位 PSNR 28.86/SSIM .972，是本次 Flair 15 时刻训练的对照基线。",
     "result": "passed"
    },
    {
     "title": "Flair 4D 首时刻训练过线：PSNR 30.37 / SSIM .9749",
     "kind": "metric",
     "location": "tests/out/4d/preview-opensplat_cpu_42d6e93c.png, models/opensplat/opensplat_cpu_42d6e93c.ply",
     "summary": "moment 7（24 机位/1000 步/960）holdout cam_12：PSNR 30.37 / SSIM .9749（全图 41.67/.9959），mask 4.52%，knn 9.11%，rel 20.47%，123,537 点，训练 7.5min。对照 RobotExpressive 24v 逐时刻 53 条中位 28.86/.972，Flair 不低于样例；预览截图姿态完整，无明显大块浮空。rel>15 会触发浮点告警，需在 15 时刻汇总时复核。",
     "result": "passed"
    },
    {
     "title": "4D 评分系统审计：26 个历史 ZIP 只有 2 个 alpha 干净，等级未虚高",
     "kind": "metric",
     "location": ".workbuddy/evidence/4d-capture-inventory-20261204.json",
     "summary": "26 个 4D ZIP：24 台 16 个、48 台 8 个、12 台 2 个；10fps 22 个、24fps 4 个；alpha 仅 2 个；24 个存在结构/空 mask 问题。T0/T1 与 QA 门槛一致，没有出现“98%+ 合格却标 T1”或“96% 仍标 T1”的虚高。Flair 的 T0 由 1s 有效运动触发，符合规范。",
     "result": "passed"
    },
    {
     "title": "m3 首训未达标（26.69/.902）→ 1500 步重训",
     "kind": "metric",
     "location": "tests/out/4d/preview-opensplat_cpu_1aeee155.png",
     "summary": "moment 3（24v/1000/960/densify800）holdout cam_12：PSNR 26.69、SSIM .9024，低于 27/.93；点云仅 74,478（同批 m2 124,332），脚部有可见散点。已用同一导入包重排 1500 步/densify1200（opensplat_cpu_580f883c）。这是首训配方在个别姿态上的密度不足，不是 4D 素材缺失。",
     "result": "failed"
    },
    {
     "title": "Flair 15 个时刻全部训练达标：中位 PSNR 30.33 / SSIM .9701",
     "kind": "metric",
     "location": "tests/out/4d/summary.json, tests/out/4d/Flair-4d-trained.zip",
     "summary": "24 机位/1000 步/960/densify800：14/15 首训 ≥27 dB；m3 首训 26.69/.9024 且仅 74k 点，1500 步/densify1200 重训后 30.27/.9637、140k 点。最终 15/15 通过 PSNR≥27 & SSIM≥0.93，min 29.2/.9555，max 30.71，中位 30.33/.9701；对照 RobotExpressive 24v 中位 28.86/.972（Flair +1.47 dB，SSIM 差 -0.002）。",
     "result": "passed"
    },
    {
     "title": "训练时序包：15 PLY + manifest，450MB，SHA 6fc1d63c…",
     "kind": "metric",
     "location": "tests/out/4d/Flair-4d-trained.zip",
     "summary": "把 15 个时刻 PLY 按 time_00000..00014 打包（STORE），manifest 带每帧 run_uid/PSNR/SSIM/knn/rel/点数与训练参数；450,510,776B，SHA256 6fc1d63c201c14fe…；这是逐帧静态 3DGS 时序包（15fps/1s），不是 canonical 4DGS。",
     "result": "passed"
    },
    {
     "title": "评分改进依据：点数与 PSNR 强相关，源覆盖在当前窄区间无预测力",
     "kind": "metric",
     "location": "tests/out/4d/summary.json",
     "summary": "15 个时刻：点数↔PSNR Pearson 0.80；源前景覆盖 4.22%~4.64% 与 PSNR 相关 -0.06（区间太窄，不具预测力）；rel↔PSNR +0.40、knn↔PSNR +0.64（密集模型反而 knn 高，不能拿 knn 单独判脏）。据此定 4D 时刻训练验收：PSNR≥27、SSIM≥0.93，点数<90k 时用 1500 步/densify1200 重训。",
     "result": "passed"
    },
    {
     "title": "m3 重训对照：74,478 → 140,439 点，26.69 → 30.27 dB",
     "kind": "metric",
     "location": "tests/out/4d/preview-opensplat_cpu_580f883c.png",
     "summary": "同一导入包（orbit_1d369e42）1000/800 vs 1500/1200：点数 74,478→140,439，PSNR 26.69→30.27、SSIM .9024→.9637，脚部散点消失；验证“低点数时刻加步数+densify”是有效修复，不是重录素材。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "73fff686-2ff4-5500-a3e3-aeee218b8d08",
   "project": "录制与生成高斯系列",
   "title": "时刻模型质检标准 + 单时刻一键重训 + 4D 包 15→13 帧导出",
   "summary": "每个训练成品给出完整/清晰度判定（PSNR/SSIM/点数/浮点），卡片可对单个时刻一键重训；修复 15 时刻档案导出 4D 包时的 400。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户截图：m14 腿部可见浮点；4D包下载 400。m14 76,232 点，m3 首训 74,478 点同样噪点，1500/densify1200 重训后 140,439 点、PSNR 26.69→30.27。导出端点只接受 13/25/49/97 帧，15 帧被拒。",
   "acceptance_criteria": "列表接口返回每时刻 qa（pass/retrain/fail）与原因；m14 判 retrain、m3 重训后 pass。\n动作卡片显示质检标签，并对已训练切片提供“重训”按钮（1500 步/densify1200）。\n4D 包对 15 帧 1s 档案按 12fps 等间隔重采样为 13 帧并成功下载；文件名仍 _12fps。\n后端单测覆盖 m14/低点/fail/good；4D 导出重采样单测。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "单时刻 QA 以 PSNR≥27/SSIM≥0.93/点数≥90k 为门；rel/kNN 与密度相关不判噪；每卡可一键 1500/1200 重训；4D 包非标准帧数按时间等间隔降到 12fps 官方帧数。",
   "consequences": "",
   "verification_plan": "后续新训练自动显示 QA；点数<90k 或 PSNR/SSIM 不达标时卡片可单点重训。",
   "prevention_rule": "噪点门不能拿与密度正相关的 rel/kNN；交付帧数必须按 12fps 重采样且不得复制帧；档案页签按用户定调固定三页。",
   "prevention_check": "",
   "created_at": "2026-12-06 23:40:28",
   "updated_at": "2026-12-07 02:12:17",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "把 rel>25% 当噪点门",
     "outcome": "failed",
     "observation": "m14 重训后 rel25.59 但肉眼干净；m4 rel24.16 也干净。rel/kNN 与点密度正相关，导致好模型误报。",
     "evidence_uri": "tests/out/qa/final.png"
    },
    {
     "sequence": 2,
     "approach": "只用点数<90k 触发重训，PSNR/SSIM 判不合格；rel/kNN 仅参考",
     "outcome": "succeeded",
     "observation": "m14 重训后 102,615 点自动转达标；m3 首训 74k 正确触发重训。",
     "evidence_uri": "tests/out/qa/final.png"
    },
    {
     "sequence": 3,
     "approach": "一键训练沿用“按照已训练步数跳过”",
     "outcome": "failed",
     "observation": "低点数但 1000 步的 m14 会被当作已训练跳过，噪点永远修不到；且全部达标时仍弹确认并可能重复排队。",
     "evidence_uri": "tests/out/qa/train-all.png"
    },
    {
     "sequence": 4,
     "approach": "按 QA verdict 选择：pass 跳过，retrain/fail 重训 1500/1200，未训练补齐",
     "outcome": "succeeded",
     "observation": "15/15 达标时 count=0；m14 此前 retrain 被正确选中并修复。",
     "evidence_uri": "tests/out/qa/final.png"
    }
   ],
   "evidence": [
    {
     "title": "m14 噪点定位与重训：76k→102k，29.2→30.40",
     "kind": "metric",
     "location": "tests/out/qa/final.png, tests/out/4d/preview-opensplat_cpu_1c5f51df.png",
     "summary": "噪点为 m14 腿部：76,232 点、PSNR29.2、SSIM.9719，rel仅10.72；1500步/densify1200 后 102,615 点、30.40/.9802，腿部浮点消失。m3 同类 74,478→140,439、26.69→30.27。结论：噪点主因是 24 视角下点数不足，不是 rel/kNN。",
     "result": "passed"
    },
    {
     "title": "单时刻 QA 与一键重训上线：m14 已转达标",
     "kind": "screenshot",
     "location": "tests/out/qa/final.png",
     "summary": "卡片显示「达标/需重训/不合格」与原因；m14 1500步/102,615点/PSNR30.40 显示「达标」并保留「重训」按钮。顶部抽屉页签已移除（topTabs=0），详情三页签「抽帧图/动作包/参数」，15/15 首帧海报加载。",
     "result": "passed"
    },
    {
     "title": "4D 包 15→13 帧重采样，下载恢复 200",
     "kind": "metric",
     "location": "tests/out/4d/official-export.zip",
     "summary": "端点原只收 13/25/49/97，15 帧直接 400。现按 1s→13 帧等间隔降采样（不复制帧），导出 13 PLY、391,002,146B、200 OK，目录 Flairfbx-V1/..._12fps/time_00000..12.ply。",
     "result": "passed"
    },
    {
     "title": "模型档案布局：去掉标题条、抽屉 560→824 可拉宽、三页签、16:9 抽帧图",
     "kind": "screenshot",
     "location": "tests/out/qa/layout-820.png, tests/out/qa/frames-grid.png",
     "summary": "顶部提示条高度 24px 仅保留关闭 X；详情页签抽帧图/动作包/参数已加大；拖拽左边缘 560→824px，动作网格从 2 列变 4 列（卡片最小 185px）；抽帧图单元统一 171×96（16:9），不再因不同高度跨行。15/15 首帧海报。",
     "result": "passed"
    },
    {
     "title": "一键训练只补缺口：15/15 达标时 0 排队",
     "kind": "metric",
     "location": "tests/out/qa/train-all.png",
     "summary": "卡片按 import 的 qa 计算未训练/需重训/达标；全部达标时直接提示“全部 15 个时刻已达标，无需重复训练”，不弹确认、不排队。后端 by-profile 同步返回 {count:0, skipped_trained:15, all_pass:true}。部分训练只排未训练；存在 retrain/fail 时只排这些并强制 1500/densify1200。",
     "result": "passed"
    },
    {
     "title": "抽帧图改为批次卡片流：单张批次不再整行空置",
     "kind": "screenshot",
     "location": "tests/out/qa/frames-560.png, tests/out/qa/frames-820.png",
     "summary": "档案标题/返回/关闭与三页签拆成两行（navY=24, tabsY=61），页签 13px 整行三等分。抽帧图按采集批次卡片流（240px 起）：560px 下 2 列、824px 下 3 列；单张批次卡片 255px 宽并显示“仅保留 1 张缩略图 · 该次共 113 帧”，不再占满整行/跨行。",
     "result": "passed"
    },
    {
     "title": "一键训练前端只补缺口，15/15 达标时 0 排队",
     "kind": "metric",
     "location": "tests/out/qa/train-all.png",
     "summary": "前端按 visibleItems 计算未训练/需重训/已达标；全部达标直接 toast “全部 15 个时刻已达标，无需重复训练”，无确认框。后端 by-profile 再按 QA 复核并返回 count=0/skipped_trained=15/all_pass=true；部分训练只排未训练，retrain/fail 只排这些并 1500/densify1200。",
     "result": "passed"
    },
    {
     "title": "动作卡去重 + 抽帧图批次选择器",
     "kind": "screenshot",
     "location": "tests/out/qa/declutter-actions.png, tests/out/qa/batch-history.png",
     "summary": "卡片只保留海报角标 m14 + 状态（达标/需重训/不合格）+ 当前；移除卡内 V1/m14/已训练/下载。标题为“1500步”，副行 24v/24帧/102,615点/PSNR30.40。抽帧图改为“采集批次 2/10”下拉，选中一个批次显示其缩略图；单张批次 240×135 并注明“该批次仅保留1张缩略图·共113帧”，不再把历史批次全铺开。",
     "result": "passed"
    },
    {
     "title": "高清海报预览：1920×1080 + 上一张/下一张",
     "kind": "metric",
     "location": "tests/out/qa/poster-hd.png",
     "summary": "动作海报改为自定义预览：img naturalWidth/Height 实测 1920×1080；底部 m14·1/15、24v/24帧/PSNR30.40，左右按钮与键盘 ←/→ 切换，m13 2/15 已验证；“原图”可新开。抽帧图缩略图组也启用 Antd PreviewGroup 左右切换；新采集缩略图 224→640px。",
     "result": "passed"
    },
    {
     "title": "清晰度与训练素材的边界：主体像素量化",
     "kind": "metric",
     "location": "tests/out/4d/Flair-4d.zip, tests/out/score3d/dataset.zip",
     "summary": "预览模糊主因是 224px 档案缩略图放大，不是训练图。训练源帧 1920×1080：4D m14 cam00 主体 bbox 751×456（4.76%，约9.9万像素），960 训练约375×228；3D 113v 窄姿态 bbox 116×596（1.54%，约3.2万像素），960 约58×298——细节上限确实低，但同一素材训练 PSNR 31.3/30.4，说明不是“图像糊导致训不了”，而是主体占画面小带来细节上限；m14 噪点主因是点数不足，已重训到 102k。",
     "result": "passed"
    },
    {
     "title": "抽帧图预览铺满：1325×774，但旧源仅 224px",
     "kind": "metric",
     "location": "tests/out/qa/frame-preview2.png, tests/out/qa/poster-hd.png",
     "summary": "预览 img 盒子从约 170px 修到 1325×774（92vw×86vh），不再“这么小”；但该旧批次 natural 224×126，放大仍糊。新采集海报/缩略图已提到 960；动作海报弹窗 natural 1920×1080，带左右切换。旧档案无原图，只能标注以录制包为准。",
     "result": "inconclusive"
    },
    {
     "title": "新采集抽帧图直接存 1920×1080 预览，检查不再靠缩略图",
     "kind": "metric",
     "location": "tests/out/qa/orig-1920.png",
     "summary": "新做一次 Flair 113 帧采集后，档案抽帧图预览 naturalWidth/Height=1920×1080，盒子 1325×774，模型边缘清晰；海报/8 张网格都按 1920 存 JPEG（黑底单张 dataURL 仍 <40k）。旧批次仍只有 224px，无法还原，已在界面注明；新批次可放心检查，不需要因缩略图糊而重录。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "63ac2e90-0897-57de-bce6-e6197f97d397",
   "project": "录制与生成高斯系列",
   "title": "采集评分置顶 + 历史校准自动系数（3D/4D 自动填参审查）",
   "summary": "把评分收进轨迹面板置顶标题；新增历史校准端点，从 193 条 holdout 与高分会话提炼 ≥48 视角、点数≥90k、距离 1.22×，并对新模型自动应用；审查 3D/4D 自动填参覆盖与顶尖差距。",
   "kind": "decision",
   "priority": "P0",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户要求评分不占正文、自动按模型宽高填 3D/4D 参数、用历史闭环减少手工参数，并判断是否达到顶尖。现状：3D 已按 bbox 形状填采样/层距/俯仰/画幅，4D 填 24 机位/4 层/时刻；缺的是历史系数自动应用。",
   "acceptance_criteria": "轨迹面板置顶标题显示评分，正文不再有独立评分卡；低于100时标题可一键达标。\n校准端点返回视角/点数/距离系数/4D 阵列统计；样本不足给 null。\n新模型自动采用历史距离系数 1.22×；用户锁定距离时不覆盖，会话恢复不覆盖。\n3D/4D 自动填参覆盖与未覆盖项写清，不把固定默认冒充学习结果。\ntsc 0；orbit 298；校准单测通过；UI 实测标题100/100、1.22×、历史校准提示。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "评分移入轨迹标题；校准端点从历史提炼 min_views=48、min_points=90k、radius=1.22×；新模型自动应用距离系数，锁定距离/会话恢复不覆盖；4D 无 T1 样本时保持 24/4 默认并如实返回 null。",
   "consequences": "",
   "verification_plan": "积累更多模型/形状与会话后重算；4D T1 采集会话接入后自动填 cams/tiers。",
   "prevention_rule": "样本不足不得输出系数；自动系数必须可被用户锁定覆盖，会话恢复不得被静默改写；4D 固定默认不能冒充历史学习。",
   "prevention_check": "",
   "created_at": "2026-12-07 02:32:05",
   "updated_at": "2026-12-07 05:36:26",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "校准只统计 created_by=当前用户 的训练记录",
     "outcome": "failed",
     "observation": "历史 274 条 run 的 created_by 为空，只剩 25 条 24v 记录，min_views 退回 24；排除旧记录会把已有经验丢掉。",
     "evidence_uri": "GET /api/v1/generation/opensplat/calibration"
    },
    {
     "sequence": 2,
     "approach": "纳入本人 + 旧库空归属记录，要求距离系数≥3 个高分会话",
     "outcome": "succeeded",
     "observation": "193 条 holdout 恢复，48-95 桶中位 32.0>29.8，推荐 48；距离 1.22× 在 UI 自动生效。",
     "evidence_uri": "tests/out/qa/calibration-ui.png"
    },
    {
     "sequence": 3,
     "approach": "4D 校准只统计 orbit_capture_sessions 的 T1/T2",
     "outcome": "failed",
     "observation": "历史 4D 采集会话在库中为 0，four_d 恒 null；但高合格率 4D 档案快照有 3 组 24/4。",
     "evidence_uri": "tests/out/qa/calibration-4d.png"
    },
    {
     "sequence": 4,
     "approach": "同时统计高合格率 4D 档案快照的 rec.rig",
     "outcome": "succeeded",
     "observation": "four_d 24×4、3 样本；UI 显示历史校准并自动给 24×4×10 时刻。",
     "evidence_uri": "tests/out/qa/calibration-4d.png"
    },
    {
     "sequence": 5,
     "approach": "用绝对点数 90k 作为低点重训门",
     "outcome": "failed",
     "observation": "历史 24v/1000 中位只有 66k 且 PSNR 29.9，绝对 90k 会把大量正常模型判成需重训；m14 76k 噪点又与家族基线相关。",
     "evidence_uri": "GET /api/v1/generation/opensplat/calibration"
    },
    {
     "sequence": 6,
     "approach": "改为同家族中位 75% + 无基线绝对 50k 底线",
     "outcome": "succeeded",
     "observation": "m14 76k<93k 仍触发重训，重训 102k 通过；Robot 66k/71k 通过。",
     "evidence_uri": "GET /api/v1/generation/opensplat/imports"
    },
    {
     "sequence": 7,
     "approach": "只存聚合 QA（coverMin/Max、passRate）",
     "outcome": "failed",
     "observation": "无法定位是哪一帧触边/低覆盖，也无法做逐视角加权或补拍建议。",
     "evidence_uri": "tests/out/score3d/dataset.zip"
    },
    {
     "sequence": 8,
     "approach": "保存逐帧 QA + bounds/shape，并给校准充分性/原始导出",
     "outcome": "succeeded",
     "observation": "113 帧 QA 与 CUBIC 形状入库；形状样本 1/3 时明确标注暂用全局中位；导出可复算。",
     "evidence_uri": "GET /opensplat/calibration/export"
    },
    {
     "sequence": 9,
     "approach": "自动重训检查取该 import 历史最佳 run",
     "outcome": "failed",
     "observation": "100 步测试 run 失败，但 helper 取到既有 1000 步成品判 pass，未自动重训。",
     "evidence_uri": "opensplat_cpu_8a865cb0"
    },
    {
     "sequence": 10,
     "approach": "改为按刚完成的任务 uid 评估，再用历史高步数做去重",
     "outcome": "succeeded",
     "observation": "100 步 run 的 PSNR18.78/SSIM.329 正确触发重训检查；已有 1500 步时不循环。",
     "evidence_uri": "opensplat_cpu_e67b9b9e + auto retry"
    },
    {
     "sequence": 11,
     "approach": "直接训练 orbit_f53282f5 以为它带 model_stats",
     "outcome": "failed",
     "observation": "该导入有模型但对应会话没有 model_stats，复杂度四桶仍 n=0；带 model_stats 的会话是 orbit_b44bc6da。",
     "evidence_uri": "opensplat_cpu_21fc868a"
    },
    {
     "sequence": 12,
     "approach": "对真正带 model_stats 的 orbit_b44bc6da 排 1000 步，再做 import_uid 联表",
     "outcome": "succeeded",
     "observation": "排队 opensplat_cpu_b0477fa6；完成后 complexity 20-60k 桶应出 n=1/PSNR/点数。",
     "evidence_uri": "opensplat_cpu_b0477fa6"
    }
   ],
   "evidence": [
    {
     "title": "评分置顶 + 历史校准自动 1.22×（UI 实测）",
     "kind": "screenshot",
     "location": "tests/out/qa/calibration-ui.png",
     "summary": "轨迹面板标题行显示「轨迹 100/100」，正文独立评分卡数量 0；智能推荐卡出现「历史校准：距离 1.22× · ≥48 视角 · 点数≥90k」。新会话加载 Flair 后相机距离系数自动为 1.22×，未手工填写；计划 19/图×7层=113帧、横向76%/层间70%。",
     "result": "passed"
    },
    {
     "title": "校准端点统计：193 条 holdout，48 视角中位 32.0dB",
     "kind": "metric",
     "location": "GET /api/v1/generation/opensplat/calibration",
     "summary": "样本 193 次 holdout；视角桶 <=24 135 条中位 29.8/.9749，48-95 56 条中位 32.0/.9768，>=96 2 条 31.22；推荐 min_views=48。高分会话距离系数样本 3 条，中位 1.22；推荐 min_points=90k。4D T1 采集会话 0 条（当前只有逐时刻训练记录，无 T1 采集会话），four_d 返回 null，不冒充学习结果。",
     "result": "passed"
    },
    {
     "title": "自动填参覆盖审查：3D 全自动、4D 默认安全、缺口明确",
     "kind": "document",
     "location": "core/framingPreset.ts, core/capturePlan.ts, core/rig.ts",
     "summary": "3D：bbox 三轴→TALL/FLAT/CUBIC+wide；自动填每圈采样/层距/层数/俯仰/画幅/距离系数；48 视角下限、70% 横向+层间、一键达标与评分。4D：按 clip 周期/帧预算自动 24 机位×4 层×时刻；距离按包围球自动。缺口：4D 阵列尚无历史 T1 样本可校准；距离 1.22× 目前来自 Flair 3 次好会话，跨形状证据不足；噪点/重训仍是一键人工触发而非全自动。",
     "result": "inconclusive"
    },
    {
     "title": "4D 校准补齐：3 组高合格率档案 → 24 机位×4 层",
     "kind": "metric",
     "location": "tests/out/qa/calibration-4d.png",
     "summary": "4D 校准从只有采集会话扩展为也统计 pass_rate≥90% 的 4D 档案快照：BrainStem 24/4、RobotExpressive.glb 24/4、另一 24/4，共 3 组；端点 four_d={cams:24,tiers:4,samples:3}。UI 4D 推荐卡实测「历史校准：24 机位 × 4 层（3 次）」，自动推荐 24 台×4 层×10 时刻=360 帧。",
     "result": "passed"
    },
    {
     "title": "CPU 多维审计：24v/1000 中位 29.9dB/9min，绝对 90k 会误杀",
     "kind": "metric",
     "location": "GET /api/v1/generation/opensplat/calibration",
     "summary": "24v/1000 122 条：中位 29.92dB/.9773、558s、点数中位仅 66,182；48v/1000 7 条：33.12/.9851、656s、75,768 点；48v/1500 25 条：32.08/.9764、1100s；48v/2000 12 条：32.45、1278s。1500/2000 样本多为难例重训，存在选择偏差，不能直接说“步数越多越好”。",
     "result": "passed"
    },
    {
     "title": "低点判定改家族相对：m14 102k/家族中位124k 通过",
     "kind": "metric",
     "location": "tests/out/qa/calibration-ui.png",
     "summary": "阈值从绝对 90k 改为同家族中位 75%（无基线<50k）。Flair 家族中位 124,332：m14 102,615→pass、m3 140,439→pass；24v Robot 66,200 vs 家族 71,000→pass。m14 首训 76k vs 124k→retrain，仍能抓住真实噪点。端点 recommended.min_points_ratio=0.75。",
     "result": "passed"
    },
    {
     "title": "多维数据真实落库：shape/bounds/113 帧逐帧 QA",
     "kind": "metric",
     "location": "tests/out/score3d/dataset.zip, orbit_capture_sessions 8d61ef6e",
     "summary": "新采集 metadata.capture：shape_kind=CUBIC、shape_wide=true、bounds={size:[184.75,110.26,92.15],radius:92.38}、plan_score=100、qa_pass_rate=1、qa_frames=113（首帧 cover1.61%/edge0/blur27.4/brightness.298/heightFill55.6%）。导入后服务端会话原样持久化 113 条逐帧 QA；校准 sufficiency.shapes 返回 CUBIC n=1/3、radius 1.22，样本不足标注。",
     "result": "passed"
    },
    {
     "title": "校准可复算：原始导出 193 runs / 193 sessions / 13 profiles",
     "kind": "metric",
     "location": "tests/out/qa/calibration-export.json, GET /opensplat/calibration/export",
     "summary": "导出接口返回逐条 run（视角/iters/res/PSNR/SSIM/点数/耗时）、session（plan_score/shape/radius/qa_frames 数量）、profile（4D cams/tiers/fps/pass_rate）。校准中位可由原始行离线复算；校准端点同时返回视图 193、半径 3、4D 3 的充分性。",
     "result": "passed"
    },
    {
     "title": "CPU 单次自动重训：QA 失败自动 1500/1200，已有高步数不循环",
     "kind": "metric",
     "location": "backend/app/services/moment_quality.py should_auto_retry; backend/app/api/v1/generation.py _auto_retry_if_needed",
     "summary": "规则：verdict∈retrain/fail、当前<1500步或<1200 densify、且无更高步数成品时才自动排队一次 1500/1200。单测 5 例通过；对已重训 m14（1500步）调用守卫后队列仍为空，验证不会循环。",
     "result": "passed"
    },
    {
     "title": "逐帧 QA 已用于补拍建议：方位扇区聚合",
     "kind": "test",
     "location": "core/viewQa.ts, core/viewQa.test.ts, FramesDrawer QA bar",
     "summary": "analyzeViewQa 按 cover<阈值或 edge>1.5% 标弱帧，按 45° 方位扇区聚合 top3；4D 覆盖门 3%、3D 人形 1.5%、静态 15% 同源。质检条显示“补拍建议：N 帧 · 方位 NE×3/S×2”，并给出覆盖中位/低覆盖/触边计数。单测 2 例、orbit 300 例通过。qa_frames 新存 azimuth/elevation，供历史分析。",
     "result": "passed"
    },
    {
     "title": "4D 交付档：24fps 来自 3 组高合格档案，一键后 600 帧",
     "kind": "metric",
     "location": "tests/out/qa/calibration-4d.png",
     "summary": "校准 four_d={cams:24,tiers:4,fps:24,samples:3}；UI 显示“历史校准：24 机位 × 4 层 · 24fps（3 次）”与“交付档 24fps”。点击后 toast“已采用历史交付档：24fps · 1.00s”，底部总帧数 600（24 机位×25 时刻），验证从历史到参数的真实应用。",
     "result": "passed"
    },
    {
     "title": "校准明细弹窗：10 行分组数据可在 UI 核对",
     "kind": "screenshot",
     "location": "tests/out/qa/calibration-modal.png",
     "summary": "UI 显示：holdout 193、半径 5、4D 3；视角 4 桶、CPU 5 组（24/48v×1000/1500/2000）、4D 24×4·24fps、形状 CUBIC 1/1.22/sufficient=false；表格行数 10，弹窗可滚动核对，并与原始导出互补。",
     "result": "passed"
    },
    {
     "title": "自动重训端到端：100 步失败 → 1 秒内自动排 1500/1200",
     "kind": "metric",
     "location": "models/opensplat/_cpu_queue.json",
     "summary": "测试 run opensplat_cpu_e67b9b9e（orbit_1f2c7d79，100 步/50 densify）12:25:56 完成，PSNR18.78/SSIM.329；同一秒自动创建重训 opensplat_cpu_ece95dc5，1500 步/1200 densify 并开始运行。无人工点击。修复点：检查必须按刚完成 uid 评估，不能取历史最佳 1000 步 run。",
     "result": "passed"
    },
    {
     "title": "自动重训结果：100步 18.78/.329 → 1500步 30.33/.9651",
     "kind": "metric",
     "location": "opensplat_cpu_ece95dc5",
     "summary": "100步测试 run e67b9b9e 完成 PSNR18.78/SSIM.329；自动重训 ece95dc5 1500步/1200 densify 完成后 PSNR30.33/SSIM.9651、157,210 点。验证“失败自动重训”不仅会排队，而且真实把模型从不可用拉到可用（+11.55dB / +0.636 SSIM）。",
     "result": "passed"
    },
    {
     "title": "复杂度分组已接：带 model_stats 会话待训练联动",
     "kind": "metric",
     "location": "GET /opensplat/calibration",
     "summary": "校准新增 complexity 四桶（<20k/20-60k/60-200k/≥200k），按 session.model_stats.triangles 联 import 的最佳 run PSNR；当前带 model_stats 的 113v 会话 orbit_f53282f5 尚无训练结果，故 n=0/sufficient=false。已排队 opensplat_cpu_21fc868a（1000步/960）补齐该链路。",
     "result": "inconclusive"
    },
    {
     "title": "复杂度→PSNR 链路打通：49,112 三角面 → 31.23dB",
     "kind": "metric",
     "location": "tests/out/qa/calibration-modal.png, opensplat_cpu_b0477fa6",
     "summary": "带 model_stats 的会话 orbit_b44bc6da（49,112 triangles / 65 bones / 2 animations）训练 1000 步后 PSNR31.23/SSIM.9723、205,532 点；校准 complexity 的 20-60k 桶由 n=0 变为 n=1、psnr_median=31.23、points_median=205,532，sufficient=false（需≥3）。证明 model_stats→run PSNR 联表真实生效。",
     "result": "passed"
    },
    {
     "title": "历史逐视角 QA 汇总：2 会话/226 帧，覆盖中位 2.89%，触边 0",
     "kind": "metric",
     "location": "GET /opensplat/calibration qa_profile",
     "summary": "qa_profile 聚合所有会话的 qa_frames：sessions=2、frames=226、cover_median=2.89%、cover_min=1.61%、edge_frames=0、weak_frames=0、sufficient=true；当前固定 1.22× 配方没有薄弱方位。自适应/差批次出现弱帧时，会按方位扇区显示补拍指向。",
     "result": "passed"
    },
    {
     "title": "MS-SSIM 进入实际 CPU holdout：同图 1.0，差模型 0.5241",
     "kind": "metric",
     "location": "vendors/openSplat/eval_holdout.py, opensplat_cpu_f0601c17",
     "summary": "在 CPU trainer 实际调用的 eval_holdout.py 中加入 numpy-only 5 尺度 MS-SSIM（uniform 7x7，WSL 无 scipy 可跑）。同图实测 1.0；100 步差模型 subject ms_ssim=0.5241、full=0.8594，与 PSNR15.91/SSIM负值方向一致。字段并行记录，不改旧 PSNR/SSIM 判定。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "a8c848a6-61ff-5eae-9904-d4085a5ebaab",
   "project": "录制与生成高斯系列",
   "title": "自动化参数/评分闭环审计：4D 样本与 QA 阈值纠偏",
   "summary": "对评分→校准→自动填充→训练→QA→重训闭环做代码级审查，修 4 处真实逻辑问题并用真实库与测试验证。",
   "kind": "decision",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "审计发现：(1) 4D 会话 training_grade 是 dict，端点用 str() 比较 \"T1\" 永远为假；(2) QA 汇总对所有会话硬编码 1.5% 覆盖率，4D 应为 3%；(3) qa_profile.sessions 对字符串 manifest 计 0；(4) 校准弹窗把 4D 阵列写死 24×4。已修并抽 four_d_sample_of 纯函数回归。",
   "acceptance_criteria": "训练/评测单测全绿；真实库校准接口返回 4D 样本 3（24×4/24fps）、QA 2 会话/226 帧、推荐 48 视角/1.22×；tsc 0；前端 1462 测试通过。",
   "failure_facts": "4D 会话样本长期为 0，校准阵列实际上只来自档案快照；混合 3D/4D QA 用同一覆盖率阈值会低估 4D 弱帧。",
   "root_cause": "manifest 字段类型未按真实 schema 解析；阈值与 UI 展示各写一份常量。",
   "decision": "training_grade 统一支持 dict/JSON 字符串并经 four_d_sample_of 提取；QA 每帧携带会话级 cover_min（3D 1.5%/4D 3%）；弹窗读接口 cams/tiers。",
   "consequences": "现有 4D 档案样本不受影响；未来 4D 会话会进入校准；4D QA 弱帧统计更严格。",
   "verification_plan": "纯函数回归 + 真实库接口回读 + 全量后端/前端/tsc。",
   "prevention_rule": "跨端统计字段先按真实 manifest schema 取样验证类型；阈值只从 qualityThresholdsFor 同源派生；UI 不得硬编码统计值。",
   "prevention_check": "",
   "created_at": "2026-12-07 06:03:21",
   "updated_at": "2026-12-07 06:30:05",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先用真实库只读查询核对 4D 档案/会话样本构成",
     "outcome": "inconclusive",
     "observation": "4D 档案 3 条均为 24×4；会话表无 dataset_type/training_grade，修复后的会话分支需纯函数回归测试覆盖。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "真实库校准接口：4D 3 样本、QA 226 帧、推荐 48/1.22×",
     "kind": "metric",
     "location": "GET /api/v1/generation/opensplat/calibration（重启后实测）",
     "summary": "four_d={cams:24,tiers:4,fps:24,samples:3}；samples.runs_with_holdout=200；qa_profile={sessions:2,frames:226,weak:0,cover_median:0.0289}；recommended={min_views:48,min_points_ratio:0.75,radius_scale:1.22}。数据库只读核对：3 条 4D 档案 pass≥0.9 均为 24×4，当前无 4D 会话 manifest，故会话分支用回归测试验证。",
     "result": "passed"
    },
    {
     "title": "回归与全量测试",
     "kind": "test",
     "location": "backend/tests/test_capture_calibration.py, frontend vitest, tsc -b",
     "summary": "新增 per-frame cover_min 与 four_d_sample_of dict/JSON 两例；后端 602 passed/1 skipped；前端 159 文件/1462 通过；tsc 0。",
     "result": "passed"
    },
    {
     "title": "证据强度量化：单家族强对照、点数负相关、半径零对比",
     "kind": "metric",
     "location": "只读 SQLite：200 条 completed/holdout runs + 6 条 radiusScale 会话",
     "summary": "48 视角：BrainStem 同家族同步数 43 对，42 对正向，中位 +2.97dB；另 5 家族 24v/1000 vs 48v/1500 全正向，中位 +2.22dB（步数不同）。点数 vs PSNR：24v ρ=-0.37、48v/1500 ρ=-0.87。半径：6 会话全 1.22，4 条关联 run 30.84–31.30dB，无 1.0× 对照。复杂度 n=1；MS-SSIM 有效样本 n=1。",
     "result": "passed"
    },
    {
     "title": "评分契约：<48 视角按 views/48 封顶",
     "kind": "test",
     "location": "core/capturePlan.ts, core/capturePlan.test.ts, Panels.tsx",
     "summary": "24→50、47→98、48→100；新增 1 例，capturePlan 19 例通过；前端全量 1463 passed、tsc 0。真实弹窗提示“历史支撑：≥48 视角（有对照）· 距离 1.22×（构图默认，无对照）· 点数只查欠密 · CUBIC 样本 2/3”，0 页面错误。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "05c2ee8c-50f1-5128-becf-60479a861b0b",
   "project": "录制与生成高斯系列",
   "title": "Surprise Uppercut 完整 3.5s 4D 序列训练",
   "summary": "按完整动作 3.5s 录制 24 机位×35 时刻=840 帧（10fps），T1/质检 99.8%；试点 30.12dB 通过，34 时刻串行训练中，最终交付 35 个 PLY 序列。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "链路：浏览器 4D 录制→ZIP→按时刻导入（known poses）→CPU 1000 步/24v 串行→QA→导出。首录自动半径 210.8（静态绑定姿态）导致中层裁头脚（T0、86.9%、231 触边）；重录半径 260 后 T1、99.8%、仅 17 触边。说明 4D 自动取景未纳入动画范围包围盒，需后续用 animBounds 修正默认值。",
   "acceptance_criteria": "1) 35 个时刻全部完成且 QA 无未处理失败；2) 试点 PSNR≥27、SSIM≥.93、点数≥50k；3) 全量 PSNR/SSIM 中位与最低值留档；4) 导出 35 帧 PLY 包并核对帧数/元数据；5) 不复制帧凑数。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-07 07:48:28",
   "updated_at": "2026-12-07 07:48:31",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "第一次按自动半径 210.8 录制 840 帧",
     "outcome": "failed",
     "observation": "T0、质检 86.9%、231/840 帧触边（中层上下沿裁头脚）。静态绑定包围盒低估了上勾拳的手臂外扩。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "半径 260（+23%）重录",
     "outcome": "succeeded",
     "observation": "T1、质检 99.8%、覆盖率中位 4.33%、仅 17 触边；35 时刻导入成功。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "试点第 0 帧：30.12dB / SSIM .9603 / 121,352 点",
     "kind": "metric",
     "location": "tests/out/4d/surprise/pilot.json, opensplat_cpu_3dd9cc0a",
     "summary": "1000 步/960p/24v，535s，PSNR 30.12、SSIM .9603、MS-SSIM .9789、点数 121,352；超 27dB/.93/50k 门限，未触发重训。",
     "result": "passed"
    },
    {
     "title": "素材：24×35=840 帧，3.5s/10fps，T1",
     "kind": "metric",
     "location": "tests/out/4d/surprise/Surprise-4d-r260.zip, capture-r260.json",
     "summary": "半径 260、1920×1080、24 机位×35 时刻；ZIP 156,408,826B；T1，qualityPassRate 99.8%，coverage 2.7–5.9%，触边 17。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "d940aa1c-bed7-59d8-a7ad-62c2b762137d",
   "project": "录制与生成高斯系列",
   "title": "模型视觉质检：留出视角证据 + 结论分栏 + 红色质检详情",
   "summary": "用成熟指标做每模型视觉质检：holdout PSNR/SSIM/MS-SSIM + 轮廓 IoU/覆盖比 + 游离块 + 尺度；不引入 VLM。红色按钮弹框显示 render|GT 对比与完整指标。",
   "kind": "decision",
   "priority": "P1",
   "stage": "reuse",
   "owner": "admin",
   "context": "用户问“不完整”是否含视觉。原 inspect 只查机位/步数/PSNR/bbox，且把尺度 105m 直接叫“不完整”。现分离视觉结论与交付档：视觉好但尺度未归一时标“尺度待归一”。指标来源：3DGS 官方 holdout PSNR/SSIM/LPIPS 口径；无 GT 3D 点云，因此 3D 几何完整度用 2D 轮廓 IoU 代理，不冒充 Chamfer/F-score；锐度只跟踪不作门槛。",
   "acceptance_criteria": "1) inspect 返回视觉指标与证据 URL；2) 前端红色按钮打开弹框显示对比图与结论；3) 无视觉证据时不伪造；4) 后端/前端/编译全绿。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "视觉质检只用成熟指标：holdout PSNR/SSIM/MS-SSIM + 轮廓 IoU/覆盖比 + 游离块；无 GT 3D 时不用 Chamfer 冒充，不引入 VLM；规模/交付档与视觉结论分开标注。",
   "consequences": "",
   "verification_plan": "真实模型 inspect + 三张证据图 200 + Playwright 打开红色按钮弹框并核对指标/0 error + 后端 4 例/全量回归。",
   "prevention_rule": "数据档不够不能写成“视觉不完整”；尺度未归一单独标注；视觉指标必须来自留出相机，禁止抽训练帧；无证据显示“无视觉证据”，不伪造。",
   "prevention_check": "",
   "created_at": "2026-12-07 09:31:21",
   "updated_at": "2026-12-07 15:26:08",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "直接把 eval PNG 放 /static-models 给前端",
     "outcome": "failed",
     "observation": "StaticModelsGuardMiddleware 只放行 3D 格式，PNG 全部 404。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "新增按 uid 推导的视觉证据接口 /experimental/opensplat/models/{uid}/visual?kind=render|gt|compare",
     "outcome": "succeeded",
     "observation": "三张图均 200；不接收任意路径，避免目录穿越。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "真实模型 7e85：视觉完整，结论改为尺度待归一",
     "kind": "metric",
     "location": "GET /api/v1/experimental/opensplat/models/opensplat_cpu_7e85ebd9/inspect",
     "summary": "轮廓 IoU 0.937、覆盖 1.07×、游离块 0、PSNR 30.90、SSIM .9740、MS-SSIM .9871；视觉等级 good。旧标签“不完整”改为“尺度待归一”，建议“视觉轮廓完整；预览需尺度归一，交付用 48v/1500”。",
     "result": "passed"
    },
    {
     "title": "红色质检按钮与弹框实测",
     "kind": "screenshot",
     "location": "tests/out/qa/inspect-layout.png, inspect-modal.png",
     "summary": "按钮背景 rgb(220,38,38)；弹框显示对比图 1924×562（render|GT）、8 项指标、检查项与原因；0 页面错误。",
     "result": "passed"
    },
    {
     "title": "回归",
     "kind": "test",
     "location": "backend/tests/test_model_visual_qa.py, vitest, tsc",
     "summary": "视觉服务 4 例；后端 606 passed/1 skipped；前端 1463 passed（训练占满 CPU 时出现 1 次 vitest-worker RPC 超时，无断言失败）；tsc 0。",
     "result": "passed"
    },
    {
     "title": "动作包显示 0：编码/解码档案键未归一",
     "kind": "metric",
     "location": "GET /generation/opensplat/imports?profile_id=b486… / 41c…",
     "summary": "旧档案 model_key 为 Surprise%20Uppercut，训练包归属解码档案；严格 profile_id 过滤导致 0。改为 URL 解码规范键匹配后，两个档案均返回 35 切片 / 25 成品；保留 created_by 隔离。详情页 15s 轮询。",
     "result": "passed"
    },
    {
     "title": "成品预览倒立：Viewer26 的 Z180 兜底",
     "kind": "screenshot",
     "location": "backend/static/supersplat-viewer26/mods/m12-entry.js:54-57, tests/out/qa/viewer-orient-zero.png",
     "summary": "Viewer26 无 modelTransform 时 setLocalEulerAngles(0,0,180)；OpenSplat CPU PLY 已是采集坐标正向，预览 URL 传 rotation [0,0,0] 后 __wbGetModelRotation=0,0,0，截图正立。原始 PLY/交付坐标不改。",
     "result": "passed"
    },
    {
     "title": "补充：两个档案键分别是编码与空格",
     "kind": "document",
     "location": "orbit_capture_profiles b486… / 41c…",
     "summary": "b486 的 model_key 是 URL 编码的 Surprise%20Uppercut.fbx；41c 是同名空格版本，35 个训练会话挂在 41c。规范键解码后两者都为 surpriseuppercutfbx，方可共享动作包。",
     "result": "passed"
    },
    {
     "title": "档案预览统一 + 换模型不再重复下载",
     "kind": "test",
     "location": "AssetLibrary.tsx, PlaycanvasViewer.tsx, CaptureViewport.tsx",
     "summary": "档案预览与训练关联预览改为应用内弹框，引擎由 useResolvedViewerBase（后台菜单/模板/stable）解析；OpenSplat PLY 传 rotation [0,0,0]。CaptureViewport 增加同 URL 早返回：重复点击同一模型不再重下 30MB。未修改 backend/static/supersplat-viewer26 任何文件。tsc 0。",
     "result": "passed"
    },
    {
     "title": "动作卡：信息压到海报透明层，只留一行按钮",
     "kind": "screenshot",
     "location": "AssetLibrary.tsx, OrbitCapturePage.css",
     "summary": "步数/机位/点数/PSNR/达标移入海报底部渐变层（pointer-events:none，tag 可悬浮），body 仅保留预览/重训/设为当前一行；未训练标题与标签去重，卡片高度统一。tsc 0。",
     "result": "passed"
    },
    {
     "title": "动作卡终版：左上状态 + 海报内按钮，卡片等高",
     "kind": "screenshot",
     "location": "tests/out/qa/card-overlay2.png",
     "summary": "真实抽屉截图：m34/m33 左上“未训练”，m30/m29 左上“达标”；1000步/24v/点数/PSNR 在海报渐变层；预览/重训/设为当前也在海报底部；卡片下无 body，全部等高。动作包 35、成品 31。",
     "result": "passed"
    },
    {
     "title": "动作包加号 + AntD 全屏预览实测",
     "kind": "screenshot",
     "location": "tests/out/qa/plus-smoke.png",
     "summary": "真实抽屉：动作包 35/35，35 个海报加号，35 张 Image 注册；点击打开 AntD 预览显示 “1 / 35”，带左右切换/旋转缩放。抽帧图同一套 PreviewGroup。tsc 0。",
     "result": "passed"
    },
    {
     "title": "海报加号改为 hover 显示",
     "kind": "test",
     "location": "OrbitCapturePage.css:2185-2196",
     "summary": "常驻加号改为 opacity:0，.oc-action-poster:hover / .oc-poster-cell:hover 才显示居中“+”；海报 cursor: zoom-in。tsc 0。训练满载时 Playwright 页面探针两次等待 bottombar 超时，hover 截图待队列空闲补。",
     "result": "inconclusive"
    },
    {
     "title": "海报 hover 加号实测：0→1，cursor zoom-in",
     "kind": "screenshot",
     "location": "tests/out/qa/hover-real.png",
     "summary": "真实模型档案抽屉：海报默认 .oc-poster-plus opacity=0；hover 后=1；poster cursor=zoom-in。动作包 35 张均适用；点击进入 AntD 1/35 预览。",
     "result": "passed"
    }
   ],
   "relations": []
  },
  {
   "id": "6f26ef43-7f73-5ff3-8142-aae8de5652a2",
   "project": "录制与生成高斯系列",
   "title": "Surprise 4D 清晰度提升：步数/分辨率/视角 A/B",
   "summary": "当前 24v/1000 步/960。真实成对数据显示 1000→1500 中位仅 +0.16dB；下一步用 3 个代表时刻做 1500 与 1440 对照，再决定是否重训全量。",
   "kind": "decision",
   "priority": "P1",
   "stage": "scope",
   "owner": "admin",
   "context": "7 对同导入包 1000→1500：PSNR 中位 +0.16dB（6/7 正向），SSIM +0.001；低点数难例 +1.2~3.6dB。24→48 视角有 43 组对照 +2.97dB。当前 Surprise 主体约占 1080p 4~5%，960 训练每视角主体约 1.2 万像素；步数补不出缺失的输入像素。",
   "acceptance_criteria": "1) 选最低/中位/最高 PSNR 三个时刻；2) 每时刻跑 1500/1200/960 与 1500/1200/1440；3) 记录 PSNR/SSIM/MS-SSIM、点数、同分辨率锐度与主体裁切图；4) 只有 ≥0.5dB 或肉眼可见提升才扩大到全量；5) 不覆盖现有成品。",
   "failure_facts": "",
   "root_cause": "",
   "decision": "",
   "consequences": "",
   "verification_plan": "",
   "prevention_rule": "",
   "prevention_check": "",
   "created_at": "2026-12-07 12:37:47",
   "updated_at": "2026-12-07 15:22:15",
   "tags": [],
   "attempts": [
    {
     "sequence": 1,
     "approach": "先统计同导入包不同步数，避免把选择偏差当因果",
     "outcome": "succeeded",
     "observation": "24v/1500 分桶中位 26.05 低于 1000 的 29.99，是难例重训选择偏差；成对比较才是 +0.16dB。",
     "evidence_uri": ""
    },
    {
     "sequence": 2,
     "approach": "对 M12 补 1500/960 与 1500/1440 对照（1440 等 1500 完成自动排队）",
     "outcome": "inconclusive",
     "observation": "1500/960 已在队列（opensplat_cpu_381ae24d）；独立调度器等待其完成后排 1440，并自动生成 PSNR/SSIM/MS-SSIM、点数、rel、手部假阳性与裁切图。",
     "evidence_uri": ""
    },
    {
     "sequence": 3,
     "approach": "下一档：用同一 FBX 在 t=1.2s 采 48 视角单时刻，训练 48v/1440/1500",
     "outcome": "inconclusive",
     "observation": "计划：48×10 帧（1s/10fps，480 帧）内取 moment0，导入独立 family，单时刻训练；与 M12 24v/960 基线对比 PSNR/SSIM/点数/手部 FP/特写。等 1500/1440 结果后执行。",
     "evidence_uri": ""
    },
    {
     "sequence": 4,
     "approach": "1500/1440 在 16GB/WSL 上完整训练",
     "outcome": "failed",
     "observation": "到 step1113/74% 时 1110→1113 用了约 10 分钟，WSL 命令超时/无响应；为避免拖死主机已终止。",
     "evidence_uri": ""
    },
    {
     "sequence": 5,
     "approach": "改为受控且可行的两组：1000/1440 与 48v/1000/960",
     "outcome": "inconclusive",
     "observation": "1000/1440 只变分辨率（faaecf24），48v/1000/960 只变视角数（b58ea737）；与 24v/1000/960 基线同一步数，避免混合对照。watcher 完成自动出数。",
     "evidence_uri": ""
    }
   ],
   "evidence": [
    {
     "title": "同导入包 1000→1500 成对数据",
     "kind": "metric",
     "location": "dev_model_runs / holdout_eval",
     "summary": "7 对：中位 +0.16dB、6/7 正向、SSIM +0.001；m14 类低点数难例 +1.2/+3.6dB；48v 对照 +2.97dB（BrainStem 43 对）。说明步数只修噪声/欠密，不补输入细节。",
     "result": "passed"
    },
    {
     "title": "M12 手部像素预算与局部浮点",
     "kind": "metric",
     "location": "opensplat_cpu_37ada061_eval/1000.png, cam_12.png",
     "summary": "GT 1080p 主体 87,316px、手部 ROI 23,349px；960 训练手部约 5,837px、1440 约 13,134px。M12 仅 91,378 点（邻帧 12-13.5 万）、rel 27.96；手部假阳性散点 1,570px（占手部 6.7%），全图 8.8%。结论：手部糊/噪主要是每视角主体像素少 + 欠密/浮点，不是步数单独造成。",
     "result": "passed"
    },
    {
     "title": "开源社区对细节/浮点的主流做法",
     "kind": "document",
     "location": "Mip-Splatting, AbsGS, Pixel-GS, Pixel-GS/MSAA",
     "summary": "Mip-Splatting 处理训练/测试分辨率不一致与 zoom-in 侵蚀；AbsGS 分裂过大的高斯恢复细节；Pixel-GS 用像素感知梯度控制密度并抑制浮点；稀疏视角会放大浮点/空洞。对应我们的顺序：更多视角 > 提高训练分辨率/抗锯齿 > 定向加密/重训。",
     "result": "passed"
    },
    {
     "title": "FBX 源模型同距离特写：干净无噪点（基准）",
     "kind": "screenshot",
     "location": "tests/out/4d/surprise/fbx_t1_2.png",
     "summary": "Surprise Uppercut mixamo 1.2s 近距截图：手指/指节/腕部干净；这是网格+贴图的源表示，不是 3DGS。与 M12 高斯手部（黑边/散点）对照，说明差距来自重建输入/表示，不是查看器。",
     "result": "passed"
    },
    {
     "title": "M12 浮点不可用简单 opacity 过滤解决",
     "kind": "metric",
     "location": "opensplat_cpu_37ada061.ply 投影 + opacity 分布",
     "summary": "手部 GT 轮廓外 2,399 点：opacity>0.05 仅 250、>0.1 127、>0.2 47、>0.5 4；scale p90 1.27。可见噪点主要是低/中 opacity 叠加与欠密，简单滤除低 opacity 无法清掉；应走 1500/1200 加密或 48 视角。",
     "result": "passed"
    },
    {
     "title": "48 视角单时刻素材已就绪",
     "kind": "metric",
     "location": "tests/out/4d/surprise/Surprise-48v.zip, orbit_232dbfaf",
     "summary": "同一 FBX t=1.2s：48 台×10 时刻=480 帧，1s/1920×1080，半径 260，QA 99.8%；仅导入 moment0（48 帧），独立 family；待 A/B 完成后自动训 48v/1440/1500。",
     "result": "passed"
    },
    {
     "title": "M4 同素材 1000→1500/1200：dB 小升，浮点可见减少",
     "kind": "screenshot",
     "location": "tests/out/4d/surprise/m4_1000_1500_gt.png, opensplat_cpu_5b9d6be7",
     "summary": "M4：PSNR 29.77→29.94（+0.17）、SSIM .9653→.9672、MS .9821→.9850；点数 74,501→154,168；FP/subj 6.6%→5.7%；锐度比 .080→.085；腕部/膝盖浮点减少、手指更完整。说明低点数时刻的 1500/1200 是有效但小幅的定向修复，不是全量普适提升。",
     "result": "passed"
    },
    {
     "title": "M12 同素材 1000→1500/1200：小幅改善，手部仍明显差于 GT",
     "kind": "screenshot",
     "location": "tests/out/4d/surprise/m12_hand_1000_1500_gt.png",
     "summary": "M12：PSNR 30.11→30.27（+0.16）、SSIM .9664→.9684、MS .9752→.9785；点数 91,378→126,210；手部浮点 375→336（6.5%→5.8%）；手部锐度比 0.121→0.118；特写仍见黑边/散点。步数只做小幅清理，不能解决细节/像素上限。",
     "result": "passed"
    },
    {
     "title": "1440 step910 中间渲染：手部已明显好于 960",
     "kind": "screenshot",
     "location": "tests/out/4d/surprise/m12_hand_960_1440step910_gt.png",
     "summary": "同一手部 ROI/同 1920 显示对比：960 模型（放大）黑边/散点多；1440 step910 手指更完整、边缘更干净，接近 GT。说明提高训练分辨率是有效路径；最终 1500 与 48v 结果待跑。",
     "result": "inconclusive"
    },
    {
     "title": "同 1920 显示：1440 手部浮点 6.5%→3.7%，锐度 0.133→0.364",
     "kind": "metric",
     "location": "tests/out/4d/surprise/m12_hand_960_1440step910_gt.png",
     "summary": "M12 手部 ROI、同 1920 显示：960 模型放大 FP 1514/23349=6.5%、锐度比 0.133；1440 step910（未完成）FP 863=3.7%、锐度比 0.364（约 2.7×）。1500/960 仅 FP 5.8%、锐度 0.118。证明手部细节主要受训练分辨率/每视角像素限制，不是步数。最终 1500 与 48v 待跑。",
     "result": "inconclusive"
    },
    {
     "title": "1440/1500 在 16GB 主机不可完成",
     "kind": "log",
     "location": "ab_scheduler.log, train.log step1113",
     "summary": "1440/1500 到 74%（1113 步）持续卡死，WSL tail 超时；终止后队列清空再重启。mid step910 的手部改善（6.5%→3.7%、锐度 2.7×）仅作趋势，不作最终结论。",
     "result": "inconclusive"
    }
   ],
   "relations": []
  }
 ]
}
''')

COUNTS = {"projects": 0, "tags": 0, "items": 0, "attempts": 0,
          "evidence": 0, "relations": 0, "links": 0,
          "skipped_projects": 0, "skipped_tags": 0, "skipped_items": 0}


async def seed() -> None:
    engine = create_async_engine(settings.DATABASE_URL, connect_args={"timeout": 30} if settings.DATABASE_URL.startswith("sqlite") else {})
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as db:
        by_title = {t: i for t, i in (await db.execute(select(DevItem.title, DevItem.id))).all()}

        # 项目
        proj_map = {}
        for p in DATA["projects"]:
            row = (await db.execute(select(DevProject).where(DevProject.name == p["name"]))).scalar_one_or_none()
            if row is None:
                row = DevProject(id=p["id"], key=p["key"], name=p["name"],
                                 description=p["description"], status=p["status"],
                                 stages_json=p["stages_json"], created_by=p["created_by"])
                db.add(row)
                COUNTS["projects"] += 1
            else:
                COUNTS["skipped_projects"] += 1
            proj_map[p["name"]] = row

        # 标签（项目内按名幂等）
        tag_map = {}
        for t in DATA["tags"]:
            proj = proj_map[t["project"]]
            row = (await db.execute(select(DevTag).where(DevTag.project_id == proj.id,
                                                          DevTag.name == t["name"]))).scalar_one_or_none()
            if row is None:
                row = DevTag(id=t["id"], project_id=proj.id, name=t["name"], color=t["color"])
                db.add(row)
                COUNTS["tags"] += 1
            else:
                COUNTS["skipped_tags"] += 1
            tag_map[(t["project"], t["name"])] = row

        # 条目
        for d in DATA["items"]:
            if d["title"] in by_title:
                COUNTS["skipped_items"] += 1
                continue
            proj = proj_map[d["project"]]
            row = DevItem(
                id=d["id"], project_id=proj.id, title=d["title"], summary=d["summary"],
                kind=d["kind"], priority=d["priority"], stage=d["stage"], owner=d["owner"],
                context=d["context"], acceptance_criteria=d["acceptance_criteria"],
                failure_facts=d["failure_facts"], root_cause=d["root_cause"],
                decision=d["decision"], consequences=d["consequences"],
                verification_plan=d["verification_plan"], prevention_rule=d["prevention_rule"],
                prevention_check=d["prevention_check"],
                created_by="hongyang-export",
                created_at=datetime.strptime(d["created_at"], "%Y-%m-%d %H:%M:%S"),
                updated_at=datetime.strptime(d["updated_at"], "%Y-%m-%d %H:%M:%S"),
            )
            db.add(row)
            COUNTS["items"] += 1
            for name in d["tags"]:
                tag = tag_map.get((d["project"], name))
                if tag is not None:
                    await db.execute(dev_item_tags.insert().values(item_id=row.id, tag_id=tag.id))
                    COUNTS["links"] += 1
            for i, a in enumerate(d["attempts"], 1):
                db.add(DevAttempt(id=str(uuid.uuid5(NS, "attempt:" + d["id"] + ":" + str(i))),
                                  item_id=row.id, sequence=a["sequence"], approach=a["approach"],
                                  outcome=a["outcome"], observation=a["observation"],
                                  evidence_uri=a["evidence_uri"], created_by="hongyang-export"))
                COUNTS["attempts"] += 1
            for ei, e in enumerate(d["evidence"], 1):
                db.add(DevEvidence(id=str(uuid.uuid5(NS, "evidence:" + d["id"] + ":" + str(ei) + ":" + e["title"][:40])),
                                   item_id=row.id, title=e["title"], kind=e["kind"],
                                   location=e["location"], summary=e["summary"],
                                   result=e["result"], created_by="hongyang-export"))
                COUNTS["evidence"] += 1
            for ri, r in enumerate(d["relations"], 1):
                db.add(DevRelation(id=str(uuid.uuid5(NS, "relation:" + d["id"] + ":" + str(ri) + ":" + r["title"][:40] + ":" + r["relation_type"])),
                                   item_id=row.id, relation_type=r["relation_type"],
                                   target_type=r["target_type"], title=r["title"],
                                   url=r["url"] or None, metadata=r["metadata"]))
                COUNTS["relations"] += 1
        await db.commit()
    await engine.dispose()
    log.info("seed done: %s", COUNTS)


if __name__ == "__main__":
    asyncio.run(seed())
