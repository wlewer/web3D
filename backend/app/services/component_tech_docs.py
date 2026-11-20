"""
组件/模块「技术档案」内置种子 + 幂等初始化。

背景（2026-11-19）：viewer26 / LOD 流水线上反复踩过的坑（撤海报黑屏、灰屏彩点、
单击击穿、双击丢镜头）修完就散落在 commit 与对话里，官方升级替换 mods 后无法追溯。
这里把「功能点 → 关键文件 → 不变量 → 踩坑记录 → 验收命令 → 升级恢复」固化成
RegisteredComponent.tech_doc，后台 /admin/templates「组件」页展开行可直接查看。

规则：
  · 只填空档案，**绝不覆盖**用户在后台编辑过的内容；
  · 新增记录统一 is_builtin=True，category ∈ engine / pipeline / component；
  · 与官方基线（backend/static/supersplat-viewer/index.js）的差异写进 upstream。
"""
from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from pathlib import Path

logger = logging.getLogger(__name__)

TECH_DOC_SEEDS = [
    {
        "component_type": "viewer26-upstream-sync",
        "display_name": "官方 viewer 升级与对账",
        "category": "engine",
        "description": "mods 拆分自 @playcanvas/supersplat-viewer 1.29.0；当前 npm 最新 1.43.3。升级走对账脚本，不覆盖。",
        "tech_doc": {
            "tags": ["viewer26", "官方升级", "对账", "版本"],
            "summary": "拆分不等于不能升级：按锚点对账 + 人工合并 + 回归，产品口径差异不得抹掉。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/UPSTREAM_SYNC.md", "role": "升级四步、锚点表、有意差异清单"},
                {"path": "scripts/ops/viewer26-upstream-diff.mjs", "role": "下载新版本并并排打印关键锚点"},
                {"path": "backend/static/supersplat-viewer/index.js", "role": "未拆分的官方基线（只读参照）"},
            ],
            "points": [
                "拆分来源 1.29.0；2026-11-19 核对 npm 最新 1.43.3，引擎 2.20.6 → 2.24.1。",
                "光圈尺寸/滚轮速度/缩放范围/阻尼已与官方一致（0.2 / 0.17:0.2 / 48px / 0.06 / (0.01,∞)）。",
                "有意差异：光圈 2s 收回、环绕双击不换工具、单击只对准、AABB 兜底、LOD 像素闸门——升级时保留。",
                "每次改 mod 都要同步 index.html 的 ?_cb 与 ShowcasePage 的 VIEWER_VERSION。",
            ],
            "pitfalls": [
                {
                    "symptom": "升级官方后手感/交互突然变了",
                    "cause": "直接用新 bundle 覆盖，或把产品口径差异当成旧代码删掉",
                    "fix": "先跑 viewer26-upstream-diff.mjs 对账，按 UPSTREAM_SYNC.md 第 4 节保留差异，再跑四条回归",
                    "date": "2026-11-19",
                }
            ],
            "verify": [
                "node scripts/ops/viewer26-upstream-diff.mjs",
                "node scripts/viewer26-pick-guard.mjs",
            ],
            "upstream": "官方发版即跑对账脚本；本文件与 UPSTREAM_SYNC.md 第 1 节版本表同步更新。",
            "version_stamp": "20261119h",
        },
    },
    {
        "component_type": "viewer26-camera-modes",
        "display_name": "环绕 / 飞行 / 行走三模式",
        "category": "engine",
        "description": "orbit/fly/walk 的切换、单击/双击语义、滚轮、光圈尺寸与按钮门控。",
        "tech_doc": {
            "tags": ["viewer26", "环绕", "飞行", "行走", "相机"],
            "summary": "orbit 单击只对准并以点位为枢轴；fly 单击飞过去、双击回环绕；walk 仅在 walkAllowed 时开放。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m06-camera-mgr.js", "role": "模式管理、默认模式、pick 语义、阻尼配置"},
                {"path": "backend/static/supersplat-viewer26/mods/m08-navigation.js", "role": "pointerup/dblclick 三模式分支"},
                {"path": "backend/static/supersplat-viewer26/mods/m05-camera.js", "role": "OrbitController 缩放范围与阻尼"},
                {"path": "backend/static/supersplat-viewer26/mods/m12-entry.js", "role": "wb:set-camera-mode 父页按钮通道 + walkAllowed 二次保护"},
                {"path": "src/web-frontend/src/showcase/pages/ShowcasePage.tsx", "role": "三按钮 UI，walk 按钮按 walkAllowed 过滤"},
            ],
            "points": [
                "orbit：单击 = 只改 angles/distance（相机位置不动），枢轴放到点击点；双击仍是 orbit（产品口径）。",
                "fly：单击 = navigateTo 飞过去；双击 = pick 切回 orbit 并对准；无碰撞时可能穿过模型（官方行为）。",
                "walk：引擎 isWalkAllowed（有碰撞 + 场景尺度）与父页按钮过滤双层门控；无碰撞模型不出现按钮。",
                "滚轮：orbit 是朝枢轴 dolly（实测一格 -120 约 15%）；fly/walk 是前后位移，不改 distance。",
                "光圈尺寸按 walkAllowed（世界 0.2m / 屏幕 48px），不按模式；点击后 2s 收回。",
            ],
            "pitfalls": [
                {
                    "symptom": "环绕双击后镜头跳到飞行模式、丢失原构图",
                    "cause": "照搬官方 dblclick（orbit→fly+navigateTo）",
                    "fix": "orbit 双击保持轨道，只更新枢轴；fly 双击才回 orbit",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "无碰撞模型点「行走」没反应",
                    "cause": "walkAllowed=false（缺碰撞或场景过小）",
                    "fix": "父页按 walkAllowed 隐藏 walk 按钮；m12 侧再拦一次并回 error=walk-not-allowed",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "滚轮手感突然变快/变慢",
                    "cause": "升级时覆盖 wheelSpeed 或丢掉后台 dampingFactor 覆盖",
                    "fix": "wheelSpeed=0.06、zoomDamping=0.95 与官方一致；dampingFactor 仅在 m06 覆盖，二者都要保留",
                    "date": "2026-11-19",
                },
            ],
            "verify": [
                "node scripts/_probe-modes-and-l1l4.mjs --match=文莱",
                "node scripts/_probe-orbit-dblclick.mjs",
                "node scripts/_probe-fly-dblclick.mjs",
                "node scripts/_probe-ring-hold.mjs",
            ],
            "upstream": "官方 ViewerInteractions/OrbitController；升级后核对 _onPointerUp/_onInputEvent/wheelSpeed/zoomDamping，按 UPSTREAM_SYNC.md 第 4 节保留产品口径差异。",
            "version_stamp": "20261119h",
        },
    },
    {
        "component_type": "viewer26-l1-l4-stage-spec",
        "display_name": "L1~L4 四段语义定稿（用户口径）",
        "category": "engine",
        "description": "L1 稀疏轮廓颗粒 → L2 填充 → L3 上色 → L4 写实；当前实现缺独立 L3 且「变实」过早。",
        "tech_doc": {
            "tags": ["viewer26", "L1-L4", "观赏性", "定稿", "四段"],
            "summary": "产品要的是四段可感知叙事：先形、再量、再色、再实；当前代码只有三段（L3 是 L2 后半段）。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js", "role": "quad：L1/L2 推进、SKEL_HANDOVER_P、TONE_MIN"},
                {"path": "backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js", "role": "LOD：setPhaseFromProgress、同名义常量"},
                {"path": "backend/static/supersplat-viewer26/mods/m14-wb-core.js", "role": "FILL_TONE_MIN / FILL_TONE_MS / rampMsFor"},
                {"path": "src/web-frontend/src/showcase/pages/ShowcasePage.tsx", "role": "父页 phase→chips 映射（L3 目前归入 filling）"},
            ],
            "points": [
                "现状：phase 只有 idle/L1/L2/L4；L3 只是填充期后半段的色调曲线，没有独立起点、独立参数或独立标签。",
                "现状：尘埃→写实的尺寸交接点在 p=0.60（SKEL_HANDOVER_P），意味着 L2 后 40% 就开始「变实」，挤占了 L3/L4 的观感空间。",
                "现状：tone 从 L1=1 直接掉到 L2=0.4 再升回 1，会出现一次「突然变暗」低谷；参考帧亮度是单调上升的。",
                "定稿目标 L1：0~0.35，水位钳住，点径 0.05 纯颗粒，保留 35% 底色 —— 稀疏轮廓颗粒。",
                "定稿目标 L2：0.35~0.60，密度涨到 ~0.75 仍保持颗粒（点径 0.05），颜色只微增到 ~0.45 —— 填充、仍不见「实」。",
                "定稿目标 L3：0.60~0.85，密度 0.75→0.95，颜色 0.45→1（上色），点径仍保持颗粒 —— 画面「彩色化」。",
                "定稿目标 L4：0.85~1.0，点径 0.05→1 凝结写实 + 预算抬升 —— 最终写实。",
                "两通道差异：quad 可改 JS 分段；LOD 的 L3 可能被瓦片未到拉长，需要把 L3 起点与数据完成度关联（否则大模型 L3 迟迟不开始）。",
            ],
            "ideas": [
                "【第一步 · 只调常量】SKEL_HANDOVER_P 0.60 → 0.85（两通道同改），把「变实」推到 L4 前，L2/L3 全程保持颗粒。",
                "【第二步 · 上色独立】colorMix 分段：L2 0.35→0.45，L3 0.45→1；对应新增 L3_START_P=0.60。",
                "【第三步 · 去压暗】FILL_TONE_MIN 0.4 → 0.9（或 1.0），消除 L1→L2 的突然变暗，与参考的单调上升对齐。",
                "【可选 · 轮廓优先】quad 已有 silhouetteCache，可让 L1 的显形序按剪影优先；LOD 无逐点 rank，只能用 radial 或「近→远」瓦片。",
                "【验收】同机位同模型抽 5 帧（L1/L2/L3/L4），对比饱和度与边缘密度是否呈「形→量→色→实」四段阶梯，而不是两段。",
            ],
            "pitfalls": [
                {
                    "symptom": "L2 后半段就开始变实，L3/L4 分不出来",
                    "cause": "SKEL_HANDOVER_P=0.60，尺寸凝结发生在填充后 40%",
                    "fix": "第一步把交接点推到 0.85；L2/L3 保持 0.05 颗粒",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "L1→L2 边界画面突然变暗",
                    "cause": "tone 从 1 掉到 0.4",
                    "fix": "第三步把 TONE_MIN 提到 0.9，改单调上升",
                    "date": "2026-11-19",
                },
            ],
            "verify": [
                "node scripts/_probe-quad-phases.mjs / _probe-lod-replay.mjs  # 相位与 skelScale/colorMix 曲线",
                "同机位抽 5 帧，量化饱和度/边缘密度四段阶梯",
                "node scripts/viewer26-pick-guard.mjs  # 两通道常量一致性",
            ],
            "upstream": "四段语义为本项目产品定义，官方无对应物；改常量不影响官方升级。",
            "version_stamp": "20261119j",
        },
    },
    {
        "component_type": "viewer26-l1-l4-art-direction",
        "display_name": "L1~L4 艺术方向（猫颗粒参考帧分析）",
        "category": "engine",
        "description": "以 20 帧真实参考量化出「彩色星尘密度增长」的艺术语言，给出 A/B/C 三档改法与首选。",
        "tech_doc": {
            "tags": ["viewer26", "L1-L4", "观赏性", "艺术方向", "参考帧"],
            "summary": "参考的艺术语言是「颜色恒定、密度单调增长、颗粒始终可见」；不是「灰→彩」的色调转变，也不是「明→暗→明」的低谷。",
            "files": [
                {"path": "D:/BaiduNetdiskDownload/video/猫颗粒-抽帧/raw_frames", "role": "20 帧参考（img_00001~00020）"},
                {"path": "scripts/_probe-cat-grain.mjs", "role": "参考帧量化脚本（亮度/前景/饱和/边缘密度）"},
                {"path": "backend/static/supersplat-viewer26/mods/m14-wb-core.js", "role": "FILL_TONE_MIN=0.4 / FILL_TONE_MS=5000 / DUST_K_BASE"},
                {"path": "backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js", "role": "DUST_COLOR_TINT=0.35 / SKEL_DUST_SCALE=0.05 / SKEL_MAX=5e4"},
                {"path": "backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js", "role": "LOD 侧同名义参数（需与 m15 同值同改）"},
            ],
            "points": [
                "参考量化（20 帧）：前景覆盖 0.124→0.287（2.3×）、平均亮度 18.6→36（2×）、边缘密度 17.4→47.1（2.7×），但饱和度几乎恒定 0.356→0.347。",
                "结论 1：颜色从第一帧就是彩色的，后续只增密度 —— 我们 L1 的 colorMix=0.35（灰基为主）偏灰，艺术感弱。",
                "结论 2：参考亮度单调上升，没有「先亮后暗」；我们 L1 tone=1、L2 起 tone=0.4，边界处会有一次压暗低谷。",
                "结论 3：参考颗粒边缘密度随密度上升（17→47），说明颗粒从未糊成平涂；我们要守住「点径 ≤ 2~3px + 不叠成实心」。",
                "两通道差异：quad（m14/m15）有逐点 rank 与 silhouetteCache，可做「轮廓优先」；LOD（m27）只有瓦片级 LOD，只能做「由粗到细/由远及近」。",
            ],
            "ideas": [
                "【首选 A · 低风险】L1 直接彩色：DUST_COLOR_TINT 0.35 → 0.65（两通道同改），灰基保留 35% 仅作暗部垫底。预期 L1 从「灰膜」变「彩色星尘」，最贴近参考第 1 帧。",
                "【A 配套】tone 单调化：FILL_TONE_MIN 0.4 → 0.7（或取消压暗），消除 L1→L2 的突然变暗；参考亮度是单调上升的。",
                "【B · 中风险】点径与颗粒：DUST_PX 5.4 保持（≈2-3px），SKEL_MAX 5e4 保持；只把 L2 的 alpha 0.6→0.75 起，减少叠层成膜，保住边缘密度。",
                "【C · 高风险】轮廓优先：quad 用现有 silhouetteCache 把 L1 显形序改成「边缘/剪影先出」；LOD 用节点与相机的距离做「由近及远」瓦片揭示。",
                "【C 降级】LOD 无法逐点排序时，用 radial 图案的绽放半径（0.06→1）模拟「从中心向外生长」，与参考的轮廓感最接近。",
                "【不做】Bloom/DOF：与参考的「颗粒点云」语言不符，参考没有光晕，先不引入。",
            ],
            "pitfalls": [
                {
                    "symptom": "L1 看起来像一层灰膜，不是参考里的彩色星尘",
                    "cause": "colorMix 起点 0.35 + 固定灰基 (0.45,0.455,0.46)，大面积稀点被灰基主导",
                    "fix": "方案 A：colorMix 起点提到 0.65（两通道同改），并做同机位 A/B 抽帧对比",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "L2 开头画面突然变暗一下",
                    "cause": "L1 tone=1，L2 从 FILL_TONE_MIN=0.4 起",
                    "fix": "方案 A 配套：tone 起点提到 0.7 或改单调上升",
                    "date": "2026-11-19",
                },
            ],
            "verify": [
                "node scripts/_probe-cat-grain.mjs   # 参考基线：前景 0.124→0.287 / 饱和≈0.35 / 边缘 17→47",
                "同机位对同一模型抽 5 帧，比 meanLuma / 饱和度 / 边缘密度三条曲线是否单调",
                "node scripts/_probe-quad-phases.mjs / _probe-lod-replay.mjs   # 确认四层相位未被破坏",
            ],
            "upstream": "参考帧来自外部素材，非官方代码；改动只碰 m14/m15/m27 的观感常量，升级官方 bundle 不受影响。",
            "version_stamp": "20261119j",
        },
    },
    {
        "component_type": "viewer26-l1-l4-visual",
        "display_name": "L1~L4 观赏性设计拆解",
        "category": "engine",
        "description": "四层的观感参数（水位/点径/色调/掺色/透明度/预算）与可优化角度（未实施）。",
        "tech_doc": {
            "tags": ["viewer26", "L1-L4", "观赏性", "高端渲染", "设计"],
            "summary": "观赏价值由 5 个维度叠加：稀疏颗粒剪影 → 逐渐凝结 → 冷灰转暖真实 → 密度渐进 → 终态满细节。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m14-wb-core.js", "role": "时间轴常量 FILL_TONE_MIN=0.4 / FILL_TONE_MS=5000 / rampMsFor / revealEase=k^0.9"},
                {"path": "backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js", "role": "quad 相位推进、SKEL_MAX=5e4、交接点 0.60"},
                {"path": "backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js", "role": "LOD 相位映射、尘埃点径/封顶、预算台阶"},
            ],
            "points": [
                "相位：L1 水位钳 0.35（最短 3s + 数据沉降 800ms，hold 上限 12s）→ L2 水位 0.35→1（span=clamp(9s,34s,5s+count/18)）→ L3 色调窗（填充后半段）→ L4 满量。",
                "尺寸：L1 收细到 0.05（纯尘埃颗粒），交接点 0.60 前钉住纯尘埃、后 40% 用 smoothstep(0.60,0.95) 凝结成写实（两路线必须同值）。",
                "色调：tone=0.4+0.6·p^1.5（后段发力），下发前 ^0.4545 做 gamma 换算。",
                "掺色：colorMix=0.35+0.65·toneP，灰基 rgb(0.45,0.455,0.46)；L1 已带 35% 真实色相，避免冷灰。",
                "透明度：alpha × mix(0.60,1.0,smoothstep(0.60,0.95,skelScale))，尘埃期略透，抑制叠层成膜。",
                "密度硬顶：SKEL_MAX=5e4，防止百万点模型按 35% 比例产出 30 万尘埃点叠成「实心幽灵」。",
                "终态细节：LOD 相机停稳 700ms 后抬 splatBudget（核显 2M→4M / 独显 4M→16M，20% 迟滞），决定 L4「写实」的几何细节。",
            ],
            "pitfalls": [
                {
                    "symptom": "同一模型在 LOD 与普通 SOG 下「变实」的时机不一样",
                    "cause": "两处 SKEL_HANDOVER_P 注释要求同值同改，实际 m15=0.60、m27=0.30（LOD 提前 30% 开始凝结）",
                    "fix": "m27 统一为 0.60；guard 增加两文件数值一致性断言",
                    "date": "2026-11-19",
                }
            ],
            "ideas": [
                "【高】灰基改为「模型均色」：当前固定 (0.45,0.455,0.46)，晴天/暖场景会显脏灰；从 L1 点采样中位数即可，成本低。",
                "【高】L4 预算台阶改为按「视口覆盖率」抬升：现在按相机停稳 700ms，用户一停就跳档；按视野内点数比例更平滑。",
                "【中】tone 曲线换 smoothstep：p^1.5 前段偏暗，S 曲线可让中段更早「亮起来」，需出一组对照帧标定。",
                "【中】交接窗按模型规模自适应：0.60 是 48k demo 标定值，百万点模型可试 0.70（更晚、更短的凝结）。",
                "【中】尘埃透明度加 per-dust 抖动：当前统一 0.6→1，叠层仍可能成膜；每点 ±15% 随机可打散。",
                "【中】L1 hold 放行条件改「视口覆盖率」：现在等数据沉降 800ms，可换成中心区域点覆盖率达标，大模型少等几秒。",
                "【中】L1 点径引入轻微呼吸（±10% 正弦）：增强「活的微尘」感；风险是低帧率下闪烁，需 A/B。",
                "【高成本】轻量后处理（Bloom / DOF）：最接近高端渲染观感，但要接 PlayCanvas 后处理链，需评估核显帧率。",
                "【低】radial 图案绽放半径曲线（0.06→1）可调：当前线性，改成 ease-out 更自然。",
                "【低】给 m27 补 sessionStorage 旋钮（如 __wbHandover）：m15 有、m27 没有，调参时两路线无法同口径对比。",
            ],
            "verify": [
                "node scripts/_probe-quad-phases.mjs   # 记录 L1/L2/L4 的 skelScale/colorMix 曲线",
                "node scripts/_probe-lod-replay.mjs    # LOD 切图案后的相位曲线",
                "node scripts/viewer26-pick-guard.mjs  # 含两路线 SKEL_HANDOVER_P 一致性断言",
            ],
            "upstream": "四层为本项目自有实现，官方无对应物；优化前先跑两条相位探针记录基线，改完对比同一时间点的 skelScale/colorMix/tone。",
            "version_stamp": "20261119j（m27 交接点校正）",
        },
    },
    {
        "component_type": "viewer26-l1-l4-render",
        "display_name": "L1~L4 四层渐进渲染",
        "category": "engine",
        "description": "quad（m15）与 LOD（m27）两条四层路径：相位推进、水位、安全阀、首次揭幕边界。",
        "tech_doc": {
            "tags": ["viewer26", "L1-L4", "四层", "m15", "m27", "渐进渲染"],
            "summary": "quad 走 L1→L2→L4 演出；LOD 首次揭幕满态直出（不演出），后续切图案仍走 L2→L4。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js", "role": "quad 四层状态机、相位回传、__wbSkeleton"},
                {"path": "backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js", "role": "LOD 四层 uniform、replay 演出、揭幕像素闸门"},
                {"path": "backend/static/supersplat-viewer26/mods/m14-wb-core.js", "role": "四层时间轴/水位驱动"},
                {"path": "backend/static/supersplat-viewer26/mods/m33-wb-stage-look.js", "role": "分级调色独立层（相位类→canvas filter；registerEffect 扩展点；?wblook=0 关闭）"},
                {"path": "backend/static/supersplat-viewer26/mods/m34-wb-postfx.js", "role": "L4 官方 CameraFrame 后处理调参（Bloom0.35/锐化0.5/暗角0.2；离开 L4 恢复原值；?wbpostfx=0）"},
            ],
            "points": [
                "quad 相位链 L1（微尘）→ L2（填充）→ L4（满量），skelScale/colorMix 单调推进，done=true 收尾。",
                "LOD 首次揭幕不跑 replay（用户看模型不需要演出），STATE.progress 直接 1；但切图案/手动重播仍 replay（L2→L4）。",
                "LOD 揭幕前必须过「画布中心 256×160 有非黑像素」闸门；coarseReady/父页淡出/replay 都在闸门之后。",
                "跳过 replay 时必须给 TL 中性安全阀（tone/colorMix/skelScale=1），否则灰屏+彩色硬颗粒。",
                "★ 2026-11-20 四层签名定稿（形/量/色/实）：L1 冷灰稀疏微尘（grayscale .55、不上色）；L2 中性提亮+体积填充+轻暗角（brightness 1.16）；L3 全彩颗粒+近处先显色（saturate 1.45 / brightness 1.55、点径×1.15）；L4 自然色写实+视深近亮远暗+细颗粒（skelScale 0.93）+柔光暗角+胶片噪点。同机位实测：L2 均亮7.4/饱和0.054/彩像素0.8% → L3 13.1/0.200/3.6% → L4 135.6/0.385/49.2%。",
                "★ 已知边界（2026-11-20 实测）：LOD 首次揭幕与切图案重播都从 L2 起跑，L1 只在 quad（非 LOD SOG）路线出现；要 LOD 也演 L1 需单独开 replay L1 段（成本：揭幕多等一段演出）。",
                "★ 2026-11-20 观感层独立化（m33-wb-stage-look）：相位调色从 index.css 收进独立 mod，读 body 的 wb-l1..l4 契约、写 canvas 内联 filter，官方升级覆盖 index.css 不影响；扩展点 __wbStageLook.registerEffect / setPreset，?wblook=0 关闭。L4 改为 contrast1.18/brightness0.97/saturate1.10：雕像饱和 0.136→0.172、室内 0.385→0.439；L3 室内 13.1/0.200/3.6% 与改动前逐位一致（零回归）。",
                "★ 2026-11-20 后处理定版（m34，L4）：官方 CameraFrame 上调 Bloom0.35/锐化1.0/暗角0.2 + colorEnhance（dehaze0.35、vibrance0.35、highlights-0.1）。相对 settings.json 基线：雕像饱和0.172→0.245、彩色像素21.7%→33.8%、Laplacian 379→683（+80%）、高光溢出1.0%→2.0%；室内0.439→0.526、80→133（+66%）、溢出1.6%→3.9%。关键发现：ACES 作用在已 gamma 的 splat 上会压灰，TM_NONE/LINEAR 可再+50%锐度/+39%饱和，但室内白墙爆白12.5%不能全局用；bloom blurLevel 8/16 与 2 像素级无差别（该参数当前无观察效果）；CSS 叠加档复测，维持 L4 contrast1.18/brightness0.97/saturate1.10（去掉亮度或降对比会把室内白墙溢出推到 5~7.8%）。",
                "★ 顶尖路线实测结论：L4 实渲染 248 万/269 万点（92%），糊的根因是采集密度而非 LOD 选级；TAA 开启后静帧更糊（+1.2ms/帧）否决；DOF 无 splat 深度 ⇒ 主体一起糊且 +53% 帧耗时（57.9→88.5ms）否决；NEUTRAL 色调偏暗否决；去 ACES（NONE/LINEAR）最锐最艳但室内爆白 12.5% 否决。要继续上探只能走采集端（6~10M 点/更好曝光）、hero 静帧 2× 离屏超采样、或等官方 WebGPU 后处理升级；纯前端调参已接近上限。",
            ],
            "pitfalls": [
                {
                    "symptom": "撤海报后黑 8~14s",
                    "cause": "粗层 1 瓦片即揭 + coarseReady 提前置位 + replay 归零水位",
                    "fix": "统一收敛到 revealNow，先过像素闸门再置位/淡出/replay",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "整体发灰、满屏彩色硬颗粒",
                    "cause": "跳过 replay 后 TL.tone/colorMix/skelScale 为 undefined",
                    "fix": "pushUniforms 中性安全阀 + 显式钉 L4 终态",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "改了后处理参数，截图却还是旧画面（A/B 两组数据一模一样）",
                    "cause": "L4 是 m10 的按需渲染（autoRender=false）：改 CameraFrame 字段后没有出帧，Playwright 截到的是上一帧；且参数是在下一档才被渲染出来，形成「落后一档」假象",
                    "fix": "取帧前强制 `app.renderNextFrame=true` 连出 6~10 帧再截图（_probe-cfx-tune.mjs 的 renderN；台阶探针 shot() 同改）；只认强制出帧后的数据",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "给 L2/L3 加「按包围盒压暗背景」后，室内模型整体变暗（鹅绒羽绒服 L3 均亮 13.1→7.0）",
                    "cause": "LOD 的 __wbSceneBound 常是 tree.bound 粗盒（实测半展 35×35×28m）；相机在盒内 ⇒ 投影不可用或覆盖过小，聚光把房间墙面地板一起压暗",
                    "fix": "撤销背景压暗（默认关闭并移除 DOM 覆盖层），只保留分级调色；若将来要聚光，必须先拿到紧致内容盒（__wbFitTight 仅统计值、且不保证存在）并做「相机在盒内」判据",
                    "date": "2026-11-20",
                },
            ],
            "verify": [
                "node scripts/_probe-quad-phases.mjs    # SOG：应出现 L1 → L2 → L4",
                "node scripts/_probe-lod-replay.mjs     # LOD 切图案：应出现 L2 → L4",
                "node scripts/_probe-lod-poster-pick.mjs --match=文莱",
                "node scripts/_probe-l1l4-ladder.mjs    # 逐相位取帧（LOD 从 L2 起）",
                "node scripts/_measure-ladder.mjs       # 三帧均亮/饱和/彩像素占比",
                "node scripts/_probe-stage-look.mjs     # 调色层状态 + 控制台零报错",
                "node scripts/_probe-cfx-tune.mjs       # 后处理 A/B（强制出帧；锐度/饱和/溢出/帧耗时）",
                "node scripts/_probe-lod-detail.mjs     # LOD 实渲染点数与点位（判断是否资产上限）",
                "node scripts/_probe-taa.mjs            # TAA 可用性与帧耗时（当前结论：不用）",
                "node scripts/_probe-dof.mjs            # DOF 可用性（当前结论：splat 无深度，不用）",
                "node scripts/_probe-color-matrix.mjs   # 色调/增强/锐化/CSS 叠加矩阵（含 bloom 半径）",
                "node scripts/_probe-postfx-restore.mjs # L4 进入/离开闭环（离开必须恢复 settings.json 原值）",
                "node scripts/viewer26-pick-guard.mjs",
            ],
            "upstream": "四层为 m14/m15/m27 自有实现，官方无对应物；升级只影响 renderer 钩子签名（GSplatOctreeInstance.updateLod / ShaderMaterial.setParameter），改完跑三条探针。调色层 m33 与引擎无耦合（只读相位类），官方升级替换 index.css 不会破坏本层。后处理层 m34 只改 CameraFrame 公开字段，官方升级若改字段名会 fail-soft 自动停用。",
            "version_stamp": "20261120g（m12/父页）；m33=a、m34=c",
        },
    },
    {
        "component_type": "viewer26-lod-reveal",
        "display_name": "LOD 揭幕与海报无缝交接",
        "category": "engine",
        "description": "LOD 流式模型从海报交棒到点云渲染：内容闸门、coarseReady、四层演出时序。",
        "tech_doc": {
            "tags": ["viewer26", "LOD", "海报", "黑屏", "m27"],
            "summary": "撤海报那一刻画布必须已有可见像素；coarseReady / 父页淡出 / replay 都要晚于内容闸门。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js", "role": "粗层闩锁 / 揭幕像素闸门 / replay 演出 / uniform 推送"},
                {"path": "src/web-frontend/src/showcase/pages/ShowcasePage.tsx", "role": "父页海报揭幕闸门与 LOD 兜底计时"},
            ],
            "points": [
                "『N 个瓦片完成』不等于『画面上有点』：文件解析完成时 GPU 可能还没排序/上传。",
                "像素闸门：rAF 内读回画布中心 128×64，非黑占比 <1% 就暂缓（WebGL 用 readPixels，WebGPU 用 copyTextureToBuffer+mapAsync）。",
                "不能在 app.once('frameend') 采样：swapchain 已 present，getCurrentTexture() 拿到新纹理 ⇒ 恒读回 0。",
                "STATE.coarseReady=true、父页内联淡出海报、replay() 必须全部在闸门之后；父页 startOctreeReadyPoll 读 coarseReady 会直接揭海报。",
                "showcase 首次揭幕不跑四层演出：replay() 把 progress 归零会把已出好的画面清空。",
            ],
            "pitfalls": [
                {
                    "symptom": "撤海报后全黑 8~14s，随后才渐渐回亮",
                    "cause": "粗层 1/1284 瓦片即早揭；coarseReady 提前置位让父页轮询绕过闸门；replay() 又把水位归零",
                    "fix": "早揭/闩锁/20s 兜底统一收敛到 revealNow；先过画布像素闸门，再置 coarseReady + 淡出 + replay；showcase 跳过 replay",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "画面正常但整体发灰、满屏彩色硬颗粒",
                    "cause": "跳过 replay 后 TL.tone/colorMix/skelScale 仍是 undefined，clamp01→0：wbColorMix=0 变灰，smoothstep(NaN) 让尘埃硬颗粒全开",
                    "fix": "pushUniforms 增加未起播中性安全阀（p/tone/colorMix/skelScale 一律推 1）；跳过 replay 分支显式钉 L4 终态",
                    "date": "2026-11-19",
                },
            ],
            "verify": [
                "node scripts/_probe-lod-poster-pick.mjs --match=文莱   # 看『画布采样 lit』；撤海报后 luma 不应掉回 0.1",
                "node scripts/viewer26-pick-guard.mjs",
            ],
            "upstream": "官方基线 backend/static/supersplat-viewer/index.js（SuperSplat Viewer）。升级替换 mods 后：① 重新确认 Picker/renderer 钩子签名；② 揭幕时序不得退回『瓦片完成即揭』；③ 跑 verify 两条命令。",
            "version_stamp": "index.html m27 ?_cb=20261119g + ShowcasePage VIEWER_VERSION=20261119g",
        },
    },
    {
        "component_type": "viewer26-pick-chain",
        "display_name": "单击/双击拾取与环绕枢轴",
        "category": "engine",
        "description": "点击落点链：碰撞射线 → splat 表面（GPU 深度累加）→ AABB 兜底；环绕/飞行/步行三模式语义。",
        "tech_doc": {
            "tags": ["viewer26", "拾取", "双击", "环绕", "m08", "m12"],
            "summary": "单击只对准并让点位成为环绕中心；环绕双击不换工具；飞行双击切回环绕；步行双击切 fly 走过去。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m08-navigation.js", "role": "pointerup / dblclick 交互语义"},
                {"path": "backend/static/supersplat-viewer26/mods/m12-entry.js", "role": "doPick 统一拾取链 + __wbPickAt 探针入口"},
                {"path": "backend/static/supersplat-viewer26/mods/m09-pick.js", "role": "GPU 深度累加 Picker（与官方同源）"},
                {"path": "backend/static/supersplat-viewer26/mods/m06-camera-mgr.js", "role": "pick 事件只改 angles/distance，不改相机位置"},
            ],
            "points": [
                "官方顺序：collision.queryRay → picker.pickSurface；AABB 只是最后兜底。",
                "pickSurface 是 GPU 深度累加（normalizedDepth=r/alpha），无碰撞体也能贴表面；实测表面点与最终落点 delta=0.000。",
                "单击禁止改相机位置（曾自研『点击推进 40%』，无碰撞必穿模）。",
                "AABB 兜底取『内容中心』tCenter，不是入射面（入射面会让光圈悬空）。",
            ],
            "pitfalls": [
                {
                    "symptom": "点击后镜头穿到模型底部外面",
                    "cause": "自研单击推进沿视线插值相机位置，没有碰撞/停距",
                    "fix": "回滚为官方只对准（m06 只写 angles/distance）；guard 禁止 DIST_STEP / p2x",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "环绕模式双击突然切飞行，镜头丢失",
                    "cause": "直接照搬官方 dblclick 语义（orbit → fly + navigateTo）",
                    "fix": "产品口径：orbit 双击保持环绕工具，只把枢轴放到点位；fly 双击切回环绕；walk 保留切 fly",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "光圈悬空 / 落在模型内部",
                    "cause": "fast 通道超时后落到 AABB 内容中心；或画面未出时 pickSurface 返回 null",
                    "fix": "揭幕闸门保证出画面后再交棒；normalToVec3 修 normal.clone 崩溃",
                    "date": "2026-11-19",
                },
            ],
            "verify": [
                "node scripts/_probe-pick-truth.mjs --match=文莱   # surface 与 doPick 落点 delta 应为 0",
                "node scripts/_probe-orbit-dblclick.mjs           # orbit 双击前后 mode 均 orbit、位移 0",
                "node scripts/smoke-viewer-pick.mjs",
            ],
            "upstream": "官方基线 index.js 的 ViewerInteractions（_onPointerUp / _onInputEvent / _pickSceneTarget）。升级后先核这三处，再确认 m09 Picker 仍是同一份 GPU 深度累加实现。",
            "version_stamp": "index.html m08/m12 ?_cb=20261119g + VIEWER_VERSION=20261119g",
        },
    },
    {
        "component_type": "viewer26-capture",
        "display_name": "拍照保存与机位同源",
        "category": "engine",
        "description": "capture-thumbnail / save-camera 协议：截图前等对焦落定，海报与 DB 机位严格同源。",
        "tech_doc": {
            "tags": ["viewer26", "截图", "海报", "机位", "m12"],
            "summary": "截图必须等 __wbFocusPending / __wbFocusAnimating 落定后再取，否则海报与保存机位不同源。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m12-entry.js", "role": "handleCapture 等待对焦 + post camera-saved / thumbnail-data"},
                {"path": "src/web-frontend/src/showcase/pages/ShowcasePage.tsx", "role": "saneSavedCam 机位守卫 + 保存侧同款校验"},
            ],
            "points": [
                "先 post camera-saved 再 post thumbnail-data，父页按同一帧消费。",
                "机位守卫：枢纽距离相对相机到目标距离过小即判崩坏，不写 camera_params。",
            ],
            "pitfalls": [
                {
                    "symptom": "海报正常，重进模型却萎缩一团",
                    "cause": "截图与相机快照不是同一时刻（对焦动画未落定）",
                    "fix": "handleCapture 开头轮询 __wbFocusPending / __wbFocusAnimating（上限 2.6s）",
                    "date": "2026-11-19",
                }
            ],
            "verify": ["node scripts/_probe-lod-poster-pick.mjs   # 单击后立刻保存，POSTed 与引擎位置 delta 应为 0"],
            "upstream": "官方 bundle 无 capture 协议，本项目补充；升级只影响 index.html 的 mod 加载顺序，不改协议。",
            "version_stamp": "m12 ?_cb=20261119g",
        },
    },
    {
        "component_type": "viewer26-poster-fill",
        "display_name": "网格/全屏海报填充",
        "category": "engine",
        "description": "卡片与全屏海报不裁切主体且不留黑边：图片 contain + 模糊铺底。",
        "tech_doc": {
            "tags": ["viewer26", "海报", "布局"],
            "summary": "前景图 contain 保完整，背后 .poster-blurfill 放大模糊铺满，避免黑边又不裁主体。",
            "files": [
                {"path": "src/web-frontend/src/index.css", "role": ".poster-blurfill 样式"},
                {"path": "src/web-frontend/src/pages/Gallery/GalleryPage.tsx", "role": "画廊卡片三处海报"},
                {"path": "src/web-frontend/src/showcase/pages/ShowcasePage.tsx", "role": "全屏海报三处"},
            ],
            "points": ["前景 img 必须 transparent + 高 z-index；模糊层 pointer-events:none。"],
            "pitfalls": [],
            "verify": ["目视：网格卡片与全屏海报四边无纯黑条，主体未被裁"],
            "upstream": "纯前端样式，与官方升级无关。",
            "version_stamp": "—",
        },
    },
    {
        "component_type": "viewer26-collision",
        "display_name": "碰撞体与合成房间",
        "category": "engine",
        "description": "体素/网格碰撞、合成地板、混合碰撞的取舍与安全闸门。",
        "tech_doc": {
            "tags": ["viewer26", "碰撞", "LOD"],
            "summary": "碰撞重建必须复用落库 room_floor_y；体素化 GPU-only 无 CPU 兜底；地面连续性门保证『能站、不在室内地面』。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m02-collision.js", "role": "queryRay / querySurfaceNormal / 合成房间"},
                {"path": "backend/app/api/v1/model_convert.py", "role": "碰撞重建与产物落库"},
            ],
            "points": [
                "主平面覆盖率 ≥50%，否则判定『不在室内地面』。",
                "体素预算按核显/独显分级，防止 TDR。",
                "★ 范围只覆盖主区域：clip_mode=auto 用 1m 连通簇统计（≥8% 整包且 ≥1000m² 才裁，且必须包含种子/机位）；竖直保留 seed 地面 −1.2m ~ +walk_height（默认 4m）。",
                "★ `_filter_box_world` 是唯一真源：采样后必须用它重算 --filter-box，不能按整包 bbox 再套一次（否则可走层/主区域裁剪实际不生效）。",
                "★ 墙体方案：wall_mode=simple（默认）= 合成房间，空壳+地板、展品不挡、GPU 最省；wall_mode=real = 真实几何 carve/hybrid。只有显式指定户外/单体场景才不套房间壳（自动判定会把 >60m 大车间误判户外，已禁用自动跳过）。",
                "★ 主区域/裁剪结果落 metadata.collision.auto_region / clip，界面据此显示『主区域 76×111m、占整包 18%』。",
                "★ 部分参数重建（含 TDR 自愈只带 voxel_size）：提交阶段先用上次 opts，任务内再补缺失键；显式 room_mode/wall_mode 优先。",
                "★ 房间重建主区域：现网格可能来自上一版 carve（footprint 被离群点撑大）⇒ `_grid_core_region` 按 1m 采样统计；收紧后为空会自动回退原占地。",
                "★ 任务状态迁入 _task_logs 后：启动孤儿扫描同时覆盖 _task_logs 与 OUTPUT_DIR，并把「文件终态」与「DB 活跃行」对账（防重启后永久转换中）。",
                "★ room 落库同时写 wall_h 与 room_wall_h；sanitize_opts 兼容旧 wall_h，避免墙高被重置为 3m。",
            ],
            "pitfalls": [
                {
                    "symptom": "能走但明显不在室内地板",
                    "cause": "合成地板高度用了每重建漂移值",
                    "fix": "复用落库 room_floor_y",
                    "date": "2026-11-19",
                },
                {
                    "symptom": "200m 级车间碰撞体只能放宽到 0.39m，地面/设备不贴合",
                    "cause": "整包 bbox 混入远处散点与 46m 高空线缆，核显预算被空地与高空吃光",
                    "fix": "上传向导默认『轻量房间 + 自动主区域 + 可走层 4m』；200×232m 收到 ~78×111m 后核显可到 0.20m（8M 预算内 ~3.2M 体素）；参数必须三层同源（向导/列表/后端 sanitize_opts）",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "单模型重建任务直接异常（execute exception）",
                    "cause": "沿用上次参数的判断引用了批次作用域的未定义变量",
                    "fix": "_collision_task 一次只处理一个模型，`if not opts:` 即可；改完用 py 语法检查 + 实跑重建验证",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "单模型无参重建永远不沿用上次参数（日志里只有 debug 级失败）",
                    "cause": "修 `if not opts` 时只改了条件，函数体里仍引用未定义 `uniq[0]`；NameError 被 except 吞掉",
                    "fix": "改成 `model_id`；审查用 AST 未定义名扫描（含嵌套闭包排除误报），并对 `_read_model_url_sync` 的未定义 `_db` 一并修复",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "碰撞/房间构建里同步读 model_url 恒为 None",
                    "cause": "`_read_model_url_sync` 调用模块内不存在的 `_db`，NameError 被 except 吞掉",
                    "fix": "从 app.services.models_storage 引入 `_db`（只读连接）；实跑返回 lod-meta URL",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "TDR 自愈/部分参数重建后，已调好的合成房间退回 carve",
                    "cause": "重试只传 {voxel_size}，raw opts 里没有 room_mode ⇒ 任务按默认 carve 跑；批处理兜底也误判",
                    "fix": "提交阶段把上次落库 opts 放进 item；_collision_task 对缺失键补齐（显式 room_mode/wall_mode 优先）",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "改过的房间墙高（如 5m）在无参重建后变回 3m",
                    "cause": "room 落库只写 wall_h，而 sanitize_opts 读 room_wall_h",
                    "fix": "room 落库同时写 room_wall_h；sanitize_opts 兼容读取旧 wall_h",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "任务终态后日志归到 _task_logs，但状态/日志看起来还是旧的 running",
                    "cause": "归档旧目录时 copy2 覆盖了新写的 status.json/run.log（新终态被旧文件冲掉）",
                    "fix": "只补新位置不存在的文件；新终态与本次日志优先。自测：旧 status=running → 归档后仍为 completed 且日志两段都在",
                    "date": "2026-11-20",
                },
                {
                    "symptom": "服务重启后 LOD 任务在列表永久「转换中」（DB 停 running，状态文件其实已 failed）",
                    "cause": "状态文件迁到 _task_logs 后，启动孤儿扫描仍只扫 OUTPUT_DIR ⇒ 新布局任务永远看不到；且只处理活跃态、不回写 DB 终态",
                    "fix": "孤儿扫描同时扫 _task_logs + OUTPUT_DIR；终态文件与 DB 活跃行批量对账。实测 auto-lod-55c95639：DB running → failed",
                    "date": "2026-11-20",
                },
            ],
            "verify": [
                "node scripts/_probe-coll-walls2.mjs",
                "py 单测：core_region_xz 主区域/整包比 + _filter_box_world 垂直裁剪（上界=seed+walk_height）",
                "实跑 build_room_collision：ok=true 且 walk_metrics.voxel_size ≤0.20m、floor_continuity=1.0；再跑 scripts/_probe-walk3.mjs 真机验证 walk 模式位移>0、y 稳定",
                "验收覆盖按「裁剪盒」算（_wv_size），否则主区域相对整包会被误判成孤岛",
            ],
            "upstream": "官方 collision 仍在 m02；升级后核对 queryRay 返回 {x,y,z} 形状与 querySurfaceNormal 签名。",
            "version_stamp": "—",
        },
    },
    {
        "component_type": "viewer26-orbit-bound",
        "display_name": "环绕范围与相机钳制",
        "category": "engine",
        "description": "多边形/矩形/手绘环绕范围 + 高度上下限 + 飞点剔除。",
        "tech_doc": {
            "tags": ["viewer26", "环绕", "相机"],
            "summary": "polygon 优先、长边 ≥1.35 用矩形、室内上限 ≤4.5m；钳制需覆盖主循环 + controls.change + 壳 rAF 三处。",
            "files": [
                {"path": "backend/static/supersplat-viewer26/mods/m05-camera.js", "role": "相机钳制"},
            ],
            "points": ["包围盒必须分位剔飞点，否则飞点会把范围撑爆。"],
            "pitfalls": [],
            "verify": ["反向拖拽/滚轮到边界，相机不越界且不抖动"],
            "upstream": "官方无此能力，纯本项目扩展；升级核对 m05 的 update 钩子。",
            "version_stamp": "—",
        },
    },
    {
        "component_type": "pipeline-lod-convert",
        "display_name": "LOD 转换与中间产物清理",
        "category": "pipeline",
        "description": "splat-transform 分块转换、keep_intermediates 开关、_lod_tmp 清理。",
        "tech_doc": {
            "tags": ["LOD", "转换", "运维", "磁盘"],
            "summary": "转换中间产物 _lod_tmp 默认必须清理（曾占 60GB）；配置代际迁移保证老库也切到默认 False。",
            "files": [
                {"path": "backend/app/api/v1/model_convert.py", "role": "转换任务与 keep_intermediates"},
                {"path": "backend/app/api/v1/settings.py", "role": "LOD 配置默认值与 cfg_version 迁移"},
                {"path": "scripts/ops/clean-lod-tmp.py", "role": "安全闸清理脚本（--apply 真删）"},
            ],
            "points": ["splat-transform 版本升一处不算升，需仓库 + 两处全局前缀一致。"],
            "pitfalls": [
                {
                    "symptom": "models/converted 磁盘暴涨",
                    "cause": "_lod_tmp 未清理 + keep_intermediates 历史默认 True",
                    "fix": "默认 False + cfg_version=2 迁移 + clean-lod-tmp 安全清理",
                    "date": "2026-11-19",
                }
            ],
            "verify": ["python scripts/ops/clean-lod-tmp.py --dry-run"],
            "upstream": "第三方 splat-transform；升级先核对版本真源与产物字节级一致性。",
            "version_stamp": "—",
        },
    },
    {
        "component_type": "tpl-official-home",
        "display_name": "官网套件模板（插槽→组件装配）",
        "category": "template",
        "description": "官网模板由 slot_key 映射到 component_type，再按 prop_schema 渲染；发布走 website-templates publish。",
        "tech_doc": {
            "tags": ["模板", "官网套件", "插槽"],
            "summary": "模板 = 插槽顺序 + 组件类型 + 配置；组件实现与模板数据分离，改组件不必然改模板。",
            "files": [
                {"path": "backend/app/models/website_template.py", "role": "WebsiteTemplate / TemplateSlot / RegisteredComponent"},
                {"path": "backend/app/api/v1/website.py", "role": "模板 CRUD、插槽批量更新、组件注册表"},
                {"path": "src/web-frontend/src/admin/modules/template/pages/OfficialTemplateManagement.tsx", "role": "后台模板编排"},
                {"path": "src/web-frontend/src/services/templateService.ts", "role": "前端取模板/组件的 API 封装"},
            ],
            "points": [
                "slot_key 是模板与组件的唯一桥；改 component_type 会破坏插槽引用（接口明确禁止）。",
                "组件新增后需在模板插槽里显式选用，不会自动出现在页面。",
                "发布态与草稿态分离：改草稿不影响线上。",
            ],
            "pitfalls": [
                {
                    "symptom": "新增组件后官网看不到",
                    "cause": "只注册了组件，没有在模板插槽里选用",
                    "fix": "到「模板」页签给对应 slot_key 选择该组件并保存/发布",
                    "date": "2026-11-19",
                }
            ],
            "verify": ["curl -s /api/v1/website-templates   # 确认槽位 component_type 与组件注册表一致"],
            "upstream": "模板/插槽为业务自有结构，与 supersplat 官方升级无关；升级前端组件库后核对 templateService 的字段名。",
            "version_stamp": "—",
        },
    },
    {
        "component_type": "admin-upload-wizard",
        "display_name": "后台上传向导预览",
        "category": "component",
        "description": "上传向导第 2 步的 viewer 预览、队列横排自动居中。",
        "tech_doc": {
            "tags": ["后台", "上传", "预览", "布局"],
            "summary": "第 2 步画布无边距居中；队列在 body 内、footer 在 body 外；队列切换自动滚到可视中心；预览与 showcase 共用 viewer26 内核。",
            "files": [
                {"path": "src/web-frontend/src/admin/modules/model/components/UploadWizard.tsx", "role": "向导步骤、第 2 步布局与队列滚动"},
            ],
            "points": [
                "队列容器 ref + data-queue-idx，按 offsetLeft 计算居中。",
                "第 2 步 body 高度 = max(320px, min(640px, calc(100vh - 300px)))：给 footer 与队列各留独立高度。",
                "画布容器 padding/border = 0、背景纯黑，iframe 居中铺满；右侧海报 minHeight 80，图片用 maxWidth/maxHeight 100%（不能 height:100%，否则 768² 图按宽度撑到 276 高，被容器裁成只露头）。",
                "弹框 footer 在所有步骤都渲染（此前预览步被置 null，按钮藏在右侧面板 ⇒ 720p 被挤没）。",
            ],
            "pitfalls": [
                {
                    "symptom": "1280×720 / 1366×768 下第 2 步看不到「保存并下一个」，底部模型列表像被遮住",
                    "cause": "body 用 calc(100vh - 226px) 未给 footer 留高度；预览步 footer 又被设为 null，按钮在右侧面板底部随海报溢出",
                    "fix": "按 100vh-300px 计算 body；恢复各步 footer；面板海报 minHeight 80；实测 3 种分辨率 footer/队列/画布均不重叠",
                    "date": "2026-11-20",
                },
            ],
            "verify": [
                "上传多个文件后点最右侧模型，队列自动居中",
                "node scripts/_probe-wizard-layout.mjs（1500×950/1366×768/1280×720：footerVisible=true、queueInsideModal=true、canvasPad=0px）",
            ],
            "upstream": "与官方升级无关。",
            "version_stamp": "—",
        },
    },
]


def ensure_schema() -> None:
    """给既有 registered_components 补 tech_doc 列，并幂等写入技术档案种子。"""
    db = Path(__file__).resolve().parents[2] / "web3d.db"
    if not db.is_file():
        return
    try:
        conn = sqlite3.connect(str(db), timeout=10)
        try:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(registered_components)")}
            if not cols:
                return
            if "tech_doc" not in cols:
                conn.execute("ALTER TABLE registered_components ADD COLUMN tech_doc TEXT")
                conn.commit()
                logger.info("[components] 已补列 tech_doc")

            rows = conn.execute(
                "SELECT component_type, id, tech_doc FROM registered_components"
            ).fetchall()
            existing = {r[0]: (r[1], r[2]) for r in rows}
            for item in TECH_DOC_SEEDS:
                doc_json = json.dumps(item["tech_doc"], ensure_ascii=False)
                cur = existing.get(item["component_type"])
                if cur is None:
                    conn.execute(
                        "INSERT INTO registered_components "
                        "(id, component_type, display_name, description, icon, category, "
                        " prop_schema, tech_doc, is_builtin, is_active) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (
                            str(uuid.uuid4()),
                            item["component_type"],
                            item["display_name"],
                            item["description"],
                            None,
                            item["category"],
                            "{}",
                            doc_json,
                            1,
                            1,
                        ),
                    )
                else:
                    cid, raw = cur
                    if raw in (None, "", "{}", "null"):
                        conn.execute(
                            "UPDATE registered_components SET tech_doc=? WHERE id=?",
                            (doc_json, cid),
                        )
            conn.commit()
            logger.info("[components] 技术档案种子校验完成（%d 条）", len(TECH_DOC_SEEDS))
        finally:
            conn.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[components] 补列/种子失败（忽略）：%s", e)
