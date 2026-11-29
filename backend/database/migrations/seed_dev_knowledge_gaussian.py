"""把已核验的录制与生成高斯开发史导入经验闭环；确定性 ID，可重复执行。"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import selectinload

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.models.audit_log import AuditLog  # noqa: E402
from app.models.dev_knowledge import (  # noqa: E402
    DevActivity, DevAttempt, DevComment, DevEvidence, DevItem, DevProject,
    DevRelation, DevTag,
)
from app.services.dev_knowledge import stage_errors  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
log = logging.getLogger(__name__)
NAMESPACE = uuid.uuid5(uuid.NAMESPACE_URL, "web3d/dev-knowledge/orbit-gaussian/v1")
ACTOR = "history-seed"
FRONT = "src/web-frontend/src/admin/modules/hongyang/orbit-capture"
TRAINING_REPORT = "docs/04-开发文档/首跑训练报告-openSplat-CPU-8b1b3748.md"
REVIEW_RECEIPT = "docs/04-开发文档/官方规范/退修回执-2026-11-25.md"


def stable(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


def relation(title: str, target_type: str, *, url: str = "", path: str = "",
             lines: str = "", relation_type: str = "relates_to", item: str = "") -> dict:
    return {"title": title, "target_type": "item" if item else target_type,
            "url": url, "path": path, "lines": lines,
            "relation_type": relation_type, "item": item}


def attempt(approach: str, outcome: str, observation: str, source: str = "") -> dict:
    return {"approach": approach, "outcome": outcome,
            "observation": observation, "source": source}


def evidence(title: str, kind: str, result: str, summary: str, source: str = "") -> dict:
    return {"title": title, "kind": kind, "result": result,
            "summary": summary, "source": source}


def record(key: str, title: str, summary: str, tags: list[str], *, kind: str = "decision",
           priority: str = "P1", stage: str = "verify", owner: str = "admin",
           context: str = "", acceptance: str = "", decision: str = "",
           consequences: str = "", failure: str = "", root_cause: str = "",
           verification: str = "", prevention: str = "", check: str = "",
           attempts: list[dict] | None = None, evidence_rows: list[dict] | None = None,
           relations: list[dict] | None = None, provenance: str = "") -> dict:
    return {"key": key, "title": title, "summary": summary, "tags": tags,
            "kind": kind, "priority": priority, "stage": stage, "owner": owner,
            "context": context, "acceptance_criteria": acceptance, "decision": decision,
            "consequences": consequences, "failure_facts": failure, "root_cause": root_cause,
            "verification_plan": verification, "prevention_rule": prevention,
            "prevention_check": check, "attempts": attempts or [],
            "evidence": evidence_rows or [], "relations": relations or [],
            "provenance": provenance}


ORBIT_TEST = evidence(
    "录制棚核心回归（本次重跑）", "test", "passed",
    "2026-11-25 执行 npx vitest run core 与 StageCaptureAdapter.test.ts：28 个文件、174 项全部通过。",
    "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/*.test.ts",
)

RECORDS = [
    record(
        "trajectory-single-source", "轨迹、层数、帧数估算必须共用一套计算真源", "3D 平面/分层/全包裹与 4D ring→plane、dome→full 的拓扑和机位密度。",
        ["环绕录制", "4DGS 训练", "工程规范"], kind="standard", priority="P0", stage="reuse",
        context="页面方式、实际出帧位姿、帧数估算、画布标记和 ZIP metadata 容易各算一套，导致用户看到的机位与导出不一致。",
        acceptance="同一配置下，轨迹生成、effectiveTiers、帧数估算和导出 metadata 一致；极点不产生重合废帧；3D/4D 预设回归通过。",
        decision="保留 plane/layered/full 三态；由 effectiveTiers 作为层数唯一真源，高纬度按 cos 缩放采样，极点只取一台；4D 只做拓扑映射，不假装已有完整 4D 训练。",
        consequences="旧 fibonacci 配置归入 full；显式层数优先，层间距变为派生只读值。",
        verification="重跑 trajectory、rigTiming、rigOverlap、stagePlan、stageCoverage 等核心测试，并抽查同配置 metadata。",
        prevention="任何新增轨迹方式必须同时更新位姿生成、估算、预览和导出；禁止在组件内另写一套层数公式。",
        check="搜索 tierCount/bandGapDeg 的重复计算；核心轨迹测试不得减少。",
        attempts=[attempt("分别维护 UI 层数、估算层数和出帧层数", "abandoned", "配置变化后出现预览与导出漂移，已收敛到单一计算函数。")],
        evidence_rows=[ORBIT_TEST],
        relations=[
            relation("轨迹规划与层数真源", "code", path=f"{FRONT}/core/trajectory.ts", lines="5-19,35-125", relation_type="implements"),
            relation("轨迹回归测试", "test", path=f"{FRONT}/core/trajectory.test.ts", relation_type="verified_by"),
            relation("4DGS 官方实现", "repo", url="https://github.com/hustvl/4DGaussians", relation_type="uses_plugin"),
        ],
        provenance="依据当前源码与 2026-11-25 实测测试；不把历史记忆中的 61/61 当作证据。",
    ),
    record(
        "effective-motion-gate", "4D 训练按有效运动而非配置时长评级", "骨骼 clip 短于配置时，尾段 hold_last_pose 不能冒充有效动态。",
        ["4DGS 训练", "环绕录制", "工程规范"], kind="standard", priority="P0", stage="reuse",
        context="4DGS 需要时间维度；早期只看录制总时长，会把静止或尾段保持姿态的素材误收为 T1。",
        acceptance="有效运动 <2 秒不得判 T1；static 直接 reject；ZIP metadata 与页面评级一致；横竖屏按短边和总像素判定。",
        decision="motionSec=min(durationSec,effectiveMotionSec)；T1 至少 18 机位/4 层/1080p/10fps/2 秒/15% 重叠；T2 至少 24/4/1080p/15fps/5 秒；缺少质检最多 T0。",
        consequences="部分名义时长足够但动作片段不足的素材降级；程序化运动和虚拟同步只能烟测，不对外称真实拍摄训练质量。",
        verification="正例和负例覆盖动作不足、静止、单机位包、横竖屏；运行 trainingGrade、motion、trainingGradeZip 测试。",
        prevention="训练入口必须读取导出 metadata 的有效运动与评级；禁止用 UI 配置时长替代实际 clip 时长。",
        check="T1 断言必须包含 effectiveMotionSec；ZIP 往返后重新评级。",
        attempts=[attempt("按录制配置 durationSec 判定训练等级", "failed", "clip 较短时尾段是 hold_last_pose，配置时长高估了有效运动。")],
        evidence_rows=[ORBIT_TEST, evidence("24台/4层/1080p ZIP 元数据闭环", "test", "passed", "10fps/2s 判 T1，15fps/5s 判 T2，metadata 与 README 一致。", f"{FRONT}/core/trainingGradeZip.test.ts")],
        relations=[
            relation("训练等级纯函数", "code", path=f"{FRONT}/core/trainingGrade.ts", lines="48-52,71-151", relation_type="implements"),
            relation("有效运动测试", "test", path=f"{FRONT}/core/motion.test.ts", relation_type="verified_by"),
            relation("训练素材规范", "doc", path="docs/04-开发文档/4DGS训练素材标准与门禁.md", relation_type="implements"),
        ],
    ),
    record(
        "zip-export-boundary", "导出包只承诺已写入的素材与元数据", "ZIP 记录起止时间、有效运动、评级、COLMAP/transforms，但不包含 4DGS 训练产物和评估结果。",
        ["4DGS 训练", "环绕录制"], kind="standard", priority="P0", stage="reuse",
        context="用户容易把“素材包可导出”误解为“4DGS 已训练完成”；必须明确产物边界。",
        acceptance="ZIP 内 metadata/README 可读出评级；导出清单不出现尚不存在的模型、指标或评估结论。",
        decision="导出器只序列化已采集帧、位姿、内参、评级和说明；训练与评估由独立任务负责。",
        consequences="UI 和交付文案不得用“导出即训练完成”；完整 4DGS 能力仍需独立验收。",
        verification="生成 ZIP 后重新读取 metadata 与 README；核对文件清单和声明边界。",
        prevention="每新增导出字段都要有往返读取测试；未生成的产物不得写入完成状态。",
        check="ZIP 文件清单与 metadata 双向核对。",
        attempts=[attempt("在导出阶段提前宣称完整 4DGS 闭环", "abandoned", "当时仅有素材评级和导出证据，没有完整训练与评估证据。")],
        evidence_rows=[ORBIT_TEST, evidence("ZIP 训练等级闭环", "test", "passed", "3 项 trainingGradeZip 测试通过，覆盖 T1/T2 metadata 与 README。", f"{FRONT}/core/trainingGradeZip.test.ts")],
        relations=[
            relation("ZIP 导出实现", "code", path=f"{FRONT}/core/zip.ts", lines="697-809", relation_type="implements"),
            relation("完整 4DGS 能力边界", "item", item="4dgs-capability-boundary"),
        ],
    ),
    record(
        "known-poses-contract", "已知位姿直训跳过 COLMAP，但必须验证 COLMAP 字节契约", "录制棚提供相机位姿与种子点，直接生成 cameras/images/points3D.bin；无种子必须显式拒绝。",
        ["3DGS 生成", "环绕录制"], kind="decision", priority="P0", stage="reuse",
        context="合成/紧取景素材在 COLMAP 上出现 No good initial image pair，但相机位姿已知，继续跑 COLMAP 是无效弯路。",
        acceptance="COLMAP bin 相机中心与输入位置一致、四元数归一化、lookAt 深度符号正确；缺种子拒绝；真实训练退出码 0 并产出 PLY。",
        decision="新增 poses_json/known_poses 契约跳过 COLMAP；无点云种子时显式报错，不静默制造空训练。",
        consequences="录制棚一键训练可独立于 COLMAP；该契约只解决初始化，不自动证明重建质量。",
        verification="引擎仓 3 项字节/符号测试；400 步真实训练和 7000 步首跑报告；本机主仓复跑受缺失 vendors/openSplat 限制，单独标 inconclusive。",
        prevention="改坐标约定必须做 world→camera→COLMAP roundtrip；不能只验证文件存在。",
        check="解析 images.bin 反求相机中心并与输入逐机位比较。",
        attempts=[
            attempt("对已知位姿素材仍运行 COLMAP", "failed", "同一素材直接 No good initial image pair。", TRAINING_REPORT),
            attempt("known_poses 写 COLMAP bin 并执行 400 步", "succeeded", "退出码 0，718 秒，PLY 4,961,578 B。", REVIEW_RECEIPT),
            attempt("本主仓直接收集 known_poses 测试", "inconclusive", "vendors/openSplat/known_poses.py 不存在，ModuleNotFoundError；不能记通过。", "backend/tests/test_known_poses.py"),
        ],
        evidence_rows=[
            evidence("引擎 known_poses 字节契约测试", "test", "passed", "历史交付记录明确 3 passed：roundtrip、缺种子拒绝、lookAt 深度符号。", REVIEW_RECEIPT),
            evidence("400 步已知位姿真实训练", "log", "passed", "opensplat_poses400_031710：退出码 0，718s，PLY 4,961,578 B。", REVIEW_RECEIPT),
            evidence("本机主仓测试收集", "test", "inconclusive", "2026-11-25 本机缺 vendors/openSplat 模块，未执行到断言；引擎仓历史结果仍保留。", "backend/tests/test_known_poses.py"),
        ],
        relations=[
            relation("known_poses 字节契约测试", "test", path="backend/tests/test_known_poses.py", lines="22-62", relation_type="verified_by"),
            relation("导入与 known_poses 接线", "code", path="backend/app/api/v1/generation.py", lines="421-454,601-602,1604-1661", relation_type="implements"),
            relation("OpenSplat 官方仓库", "repo", url="https://github.com/pierotofy/OpenSplat", relation_type="uses_plugin"),
            relation("COLMAP 官方仓库", "repo", url="https://github.com/colmap/colmap", relation_type="uses_plugin"),
            relation("首跑报告", "doc", path=TRAINING_REPORT, relation_type="verified_by"),
        ],
    ),
    record(
        "cpu-first-run-cost", "7000 步 CPU 首跑耗 13h53m，密度化是主要成本拐点", "24 帧 1920×1080、4 线程、known_poses；纯优化约 1.45s/step，密度化后约 6.5，末段约 25。",
        ["3DGS 生成"], kind="postmortem", priority="P0", stage="verify",
        context="首跑直接采用 7000 步，缺少分阶段耗时与停止准则，等待成本挤占迭代时间。",
        acceptance="先用 3000 步和更低分辨率验证质量/覆盖，再决定是否加步；记录分阶段速率、内存、退出码和 PLY。",
        decision="首次验证默认走 3000 步以内；7000 步必须显式确认预算，不能作为无 GPU 环境的默认等待策略。",
        consequences="CPU 首跑不作为高吞吐生产方式；GPU 到位前优先小步烟测和参数对照。",
        failure="任务 opensplat_8b1b3748 从 2026-11-24 13:08:38 到 2026-11-25 02:59:54，49,981 秒；约 3000/6000 步后速率陡增。",
        root_cause="高密度高斯数量增长与 CPU 光栅/密度化成本叠加；初始计划没有分阶段预算闸门。",
        verification="同素材 3000 步 + 12~24 机位 + 1280~1920 分辨率做成本质量对照；记录 PSNR 后才能评价质量。",
        prevention="任何长训练先提交分阶段时间预算和停止条件；无 GPU 默认不跑 7000 步。",
        check="提交前展示预计步数/机位/分辨率/预算；每 1000 步记录速率。",
        attempts=[
            attempt("CPU 4 线程直接跑 7000 步", "failed", "任务成功但 13h53m 的等待成本不可接受，不作为默认流程。", TRAINING_REPORT),
            attempt("400 步已知位姿烟测", "succeeded", "718 秒完成并产出 PLY。", REVIEW_RECEIPT),
        ],
        evidence_rows=[evidence("CPU 首跑分阶段报告", "document", "passed", "报告含参数、49,981 秒、阶段速率、内存、PLY 和取景不足结论；证明成本事实，不证明画质达标。", TRAINING_REPORT)],
        relations=[
            relation("首跑训练日志", "code", path="backend/logs/opensplat/opensplat_8b1b3748.log", lines="2,7092,7096", relation_type="verified_by"),
            relation("CPU 成本结论", "item", item="tight-framing-coverage", relation_type="caused_by"),
        ],
        provenance="passed 仅指成本报告完整可信；7000 步质量与 PSNR 未验证，所以阶段保持 verify。",
    ),
    record(
        "tight-framing-coverage", "紧取景提高主体占比却裁掉全身覆盖", "margin=0.35 的首跑重建 bbox 约 3.40×3.60×3.83m，小于约 5m 高场景。",
        ["3DGS 生成", "环绕录制"], kind="postmortem", priority="P0", stage="verify",
        context="为提高主体像素占比采用紧取景，忽略训练需要完整表面覆盖。",
        acceptance="同素材对 margin 0.35 与 0.65 做覆盖对照；重建 bbox 能覆盖目标全身；结合 masks 验证背景剔除效果。",
        decision="训练取景优先完整覆盖，建议从 margin 0.6~0.8 开始；展示取景可用紧，但训练采集不得沿用紧取景。",
        consequences="主体像素占比会下降，需要靠更多有效机位或 masks 补偿，而不是继续裁切。",
        failure="首跑主体占比较高，但 bbox 仅 3.4~3.8m，部分身体/背景未覆盖，并含地面/背景浮点。",
        root_cause="把展示构图指标当成训练覆盖指标；没有全身/背景边界验收。",
        verification="同素材 margin 0.65 重采或重导出，比较 bbox、视角覆盖和主观质量；PSNR/masks 尚未完成。",
        prevention="录制预设必须区分展示取景与训练取景；训练前检查目标包围盒是否完整入画。",
        check="导出前逐机位检查触边；margin 不得默认 0.35 用于训练。",
        attempts=[attempt("margin=0.35 紧取景训练", "failed", "覆盖不足，重建不能还原完整场景。", TRAINING_REPORT)],
        evidence_rows=[evidence("首跑几何与取景报告", "metric", "passed", "报告记录 bbox 和 margin=0.35 的覆盖不足，作为失败事实证据。", TRAINING_REPORT)],
        relations=[relation("取景预设", "code", path=f"{FRONT}/core/framingPreset.ts", relation_type="implements"), relation("首跑报告", "doc", path=TRAINING_REPORT, relation_type="verified_by")],
    ),
    record(
        "spark-calibration", "Spark 2.2.0 的朝向与尺度必须按模型显式标定", "只有 SPZ 重置四元数；禁止对所有模型统一叠加 X180°。",
        ["转换与预览", "工程规范"], kind="standard", priority="P0", stage="verify",
        context="不同生成器/格式的 .sog/.spz 坐标约定不同，统一旋转会修好一个模型却弄坏另一个。",
        acceptance="每个模型记录生成器版本、格式、朝向修正和尺度；真实 Spark 页面加载并核对主体方向与尺寸。",
        decision="锁定 Spark 2.2.0；仅对 SPZ 执行既有四元数重置；朝向/尺度作为模型标定数据，不做全局旋转补丁。",
        consequences="预览结果依赖模型元数据；新格式必须单独做标定样本。",
        verification="用 Robot/BrainStem 等真实样本逐模型核对；当前仅核到代码、锁文件和历史标定记录，未在本轮重新做视觉标定。",
        prevention="禁止用统一 X180° 掩盖坐标问题；模型转换必须带标定结果。",
        check="预览验收记录格式、Spark 版本、旋转和尺度；没有记录不得批量套用。",
        attempts=[attempt("全局统一旋转模型", "abandoned", "会破坏本来正确的模型；改为按格式/生成器标定。")],
        evidence_rows=[evidence("Spark 版本与旋转分支", "document", "inconclusive", "package-lock 锁定 2.2.0，代码仅 SPZ 重置四元数；本轮未重跑视觉验收。", "src/web-frontend/package-lock.json")],
        relations=[
            relation("Spark 2.2.0 锁文件", "code", path="src/web-frontend/package-lock.json", lines="3037-3038", relation_type="implements"),
            relation("SPZ 四元数重置", "code", path=f"{FRONT}/CaptureViewport.tsx", lines="1279-1284", relation_type="implements"),
            relation("禁止全局 X180°", "code", path=f"{FRONT}/ModelList.tsx", lines="107-114,1627-1630", relation_type="implements"),
            relation("Spark 官方仓库", "repo", url="https://github.com/sparkjsdev/spark", relation_type="uses_plugin"),
            relation("splat-transform 官方仓库", "repo", url="https://github.com/playcanvas/splat-transform", relation_type="uses_plugin"),
        ],
    ),
    record(
        "hd530-render-budget", "HD530 可跑 4D 管线，但不能承担高分辨率实时预览", "真实 24 台/4 层/1080p/480 帧跑通；HD530 两种分辨率超 10 分钟后被停止。",
        ["4DGS 训练", "环绕录制"], kind="postmortem", priority="P1", stage="verify",
        context="需要区分“能生成素材”和“能实时预览”；核显能力曾被高估。",
        acceptance="在目标硬件上记录帧率、单帧耗时和总时长；超时必须停止并保留部分结果，不得标成功。",
        decision="HD530 仅用于离线/受限管线验证；高质量实时预览需要独显或云端渲染。",
        consequences="默认预设要按宿主能力降级，但不能把降级伪装成高质量通过。",
        failure="HD530 在两种分辨率下超过 10 分钟被人工停止，未完成实时验收。",
        root_cause="核显的纹理带宽/填充能力不足；以“进程未崩溃”代替性能验收。",
        verification="在目标 GPU 重跑相同 24/4/1080p/480 帧，记录稳定帧率与掉帧。",
        prevention="硬件能力验收必须设置时间闸门；没打开或超时停止都是 inconclusive/failed，不是阴性通过。",
        check="记录 GPU 型号、分辨率、SSAA、帧数和实际耗时。",
        attempts=[attempt("HD530 高分辨率实时 4D 预览", "failed", "超 10 分钟被停止，未通过性能门槛。", f"{FRONT}/CHANGELOG.md")],
        evidence_rows=[evidence("HD530 性能记录", "document", "failed", "CHANGELOG 记录 24/4/1080p/480 帧跑通，同时记录两种分辨率超 10 分钟停止；不宣称实时达标。", f"{FRONT}/CHANGELOG.md")],
        relations=[relation("录制棚变更记录", "doc", path=f"{FRONT}/CHANGELOG.md", lines="62-100", relation_type="verified_by")],
    ),
    record(
        "swiftshader-budget", "SwiftShader 只能做功能兜底，不能代表 GPU 性能", "社区对标记录约 1fps，1920×1080 SSAA 单帧 6422ms。",
        ["环绕录制", "4DGS 训练"], kind="postmortem", priority="P1", stage="verify",
        context="无 GPU 环境用 SwiftShader 验证功能，但容易把软件渲染读数当成真实设备性能。",
        acceptance="明确标注渲染后端；GPU 未打开时性能结论必须为 INVALID/inconclusive；功能测试与性能测试分开。",
        decision="SwiftShader 仅用于 DOM/交互和受限功能验证；实时性能指标必须在 headful D3D11 或目标 GPU 上采集。",
        consequences="无法据此承诺用户设备帧率；后台录制不能依赖软件渲染完成大批量帧。",
        failure="约 1fps，1080p SSAA 单帧 6422ms，无法满足实时预览。",
        root_cause="软件光栅化与高 SSAA 放大成本；测试环境与目标硬件不等价。",
        verification="目标 GPU 上做同场景 A/B；当前未重跑完整 4D 240 帧 SwiftShader，不补写结论。",
        prevention="所有性能报告必须带 renderer/GPU/分辨率/SSAA；未检测到硬件加速时禁用性能通过结论。",
        check="报告中同时出现渲染器与正/负对照。",
        attempts=[attempt("SwiftShader 1080p SSAA", "failed", "单帧 6422ms，约 1fps。", ".workbuddy/docs/orbit-capture-自动参数填充-社区对标与落地设计-2026-11-18.md")],
        evidence_rows=[evidence("SwiftShader 历史性能记录", "metric", "failed", "历史文档记录约 1fps 与 6422ms/帧；本轮未重新打开 GPU，不能作当前设备结论。", ".workbuddy/docs/orbit-capture-自动参数填充-社区对标与落地设计-2026-11-18.md")],
    ),
    record(
        "4dgs-capability-boundary", "后台与知天下当前只承诺 3DGS，4DGS 仍按独立能力验收", "现有 4D 证据主要是素材评级/预设/导出，不等于完整 4DGS 训练与评估。",
        ["4DGS 训练", "3DGS 生成"], kind="standard", priority="P0", stage="verify",
        context="3DGS 链路已真实产出 PLY，4DGS 容易借用了同一完成口径，造成能力边界混淆。",
        acceptance="分别列出 3DGS 与 4DGS 的训练、转换、预览、评估证据；完整 4D 训练完成前 UI 不得显示同等等级完成。",
        decision="后台/知天下继续只标 3DGS；4DGS 作为独立闸门，保留素材 T0/T1/T2 但不冒充模型质量等级。",
        consequences="用户能清楚知道当前可交付范围；4DGS 需要独立模型、指标和签核。",
        verification="完整 4D 240 帧训练、转换、预览和质量评估；目前未完成。",
        prevention="能力矩阵按端到端产物而非代码入口计数；3DGS 的通过证据不得复用到 4DGS。",
        check="验收报告逐项列模型、日志、指标和预览截图。",
        attempts=[attempt("将素材 T1 直接视为完整 4DGS 完成", "abandoned", "T1 只代表素材门槛，不能证明模型训练质量。")],
        evidence_rows=[evidence("4DGS 完整链路", "document", "inconclusive", "未完成端到端训练和评估；当前仅有预设、评级、导出和受限渲染证据。", "docs/04-开发文档/4DGS训练素材标准与门禁.md")],
        relations=[
            relation("3DGS 官方实现", "repo", url="https://github.com/graphdeco-inria/gaussian-splatting", relation_type="uses_plugin"),
            relation("4DGS 官方实现", "repo", url="https://github.com/hustvl/4DGaussians", relation_type="uses_plugin"),
            relation("gsplat 官方实现", "repo", url="https://github.com/nerfstudio-project/gsplat", relation_type="uses_plugin"),
            relation("有效运动门禁", "item", item="effective-motion-gate"),
        ],
    ),
    record(
        "plugin-registration", "插件必须同时完成文件入库、菜单/路由注册和运行期加载", "曾出现 11 个内置插件文件漏入库，以及 schema 建了菜单但运行进程未加载新路由。",
        ["工程规范"], kind="standard", priority="P0", stage="reuse",
        context="功能文件存在不等于用户可达；漏入库、漏 registry 或旧进程会导致页面空白/入口消失。",
        acceptance="tracked-deps 全部引用目标在库；registry 测试覆盖入口；运行期路由真实返回；用户从菜单可打开。",
        decision="把注册清单当契约：文件、前端 registry、后端 include_router、菜单 component_key、seed 五处一起核对。",
        consequences="新增插件必须做真实路由和用户可达性验收，不能只看编译。",
        failure="11 个插件文件漏入库；新 API 一度 0 路由，根因是运行进程早于代码修改。",
        root_cause="只检查源码存在，没有建立注册表和运行期可达性门禁。",
        verification="check-tracked-deps、pluginRegistry/registry 测试、OpenAPI 路径、后台菜单真实打开。",
        prevention="新增页面/插件提交前逐项核对五处注册；重启后先查健康与路由，再判断产品失败。",
        check="从用户菜单进入， Network 确认 API 200，而不是直接手敲 URL。",
        attempts=[attempt("仅确认插件源文件存在", "failed", "11 个文件未入库，用户侧缺失。", REVIEW_RECEIPT), attempt("未重启即查新 API 路由", "inconclusive", "旧进程未加载代码；重启后恢复 12 个唯一路径。", REVIEW_RECEIPT)],
        evidence_rows=[evidence(" tracked-deps 守卫", "test", "passed", "6468 个文件引用目标全部在库。", REVIEW_RECEIPT), evidence("开发经验页 registry 测试", "test", "passed", "本次 9 项模块测试包含路由注册并通过。", "src/web-frontend/src/admin/modules/dev-knowledge/registry.test.ts")],
        relations=[relation("前端注册表", "code", path="src/web-frontend/src/admin/core/menu/registry.ts", relation_type="implements"), relation("后端路由接线", "code", path="backend/app/main.py", lines="526-527", relation_type="implements"), relation("菜单种子", "code", path="backend/database/migrations/seed_ops_menus.py", relation_type="implements")],
    ),
    record(
        "windows-encoding", "Windows 启动脚本统一 ASCII，但历史特例必须显式列出", "verify-all 注入 UTF-8，start-backend.bat 为 ASCII；部分 ps1 仍有 GBK/936 特例。",
        ["工程规范"], kind="standard", priority="P1", stage="verify",
        context="中文 Windows 环境下 .bat/.ps1 编码和 Git Bash 路径转换曾造成脚本静默失败。",
        acceptance="所有新增 .bat/.ps1 纯 ASCII；旧特例有清单和回归；长任务产物落盘并核验确实生成。",
        decision="新脚本纯 ASCII；命令链每一步检查退出码和产物；Git Bash 涉及 /PID、GUID、docker -v 时使用 MSYS_NO_PATHCONV=1。",
        consequences="不能宣称全项目已无编码例外；历史 GBK 特例需逐文件治理。",
        verification="扫描脚本非 ASCII 字符并分类；干跑启动/提权链；核对真实产物。",
        prevention="新脚本先做 ASCII 检查；重定向目录不存在时立即失败，不得静默跳过。",
        check="CI/本地扫描 .bat/.ps1；启动后查 listener 和健康端点。",
        attempts=[attempt("把个别 ASCII 脚本通过当作全项目统一", "abandoned", "fix-bat-enc.ps1 与 clean-port.ps1 仍有 GBK/936 特例。")],
        evidence_rows=[evidence("Windows 脚本编码抽查", "document", "inconclusive", "确认新增规范与两处历史例外；尚未完成全树分类审计。", "scripts/verify-all.mjs")],
        relations=[relation("UTF-8 注入", "code", path="scripts/verify-all.mjs", lines="58-70", relation_type="implements"), relation("ASCII 启动脚本", "code", path="scripts/start-backend.bat", lines="1-22", relation_type="implements")],
    ),
    record(
        "async-orm-greenlet", "异步 ORM 子集合与过期字段必须显式加载", "同会话追加 attempt/evidence 后门禁读旧集合，flush 后读 updated_at 触发 MissingGreenlet。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="开发经验 API 首次联调出现 PATCH NoneType；真实根因是 async lazy load，而非前端字段错误。",
        acceptance="新增子记录后同请求立即可读；flush 后刷新时间字段；新建对象也能安全写活动。",
        decision="查询使用 selectinload 一次加载 tags/attempts/evidence/relations/comments/activities；同步父集合；仅刷新 updated_at；未加载 activities 时不 append。",
        consequences="列表 N+1 风险降低；服务端门禁能立即看到新尝试和证据。",
        failure="前端看到 PATCH NoneType；后端日志为 MissingGreenlet，时间早于修复重启。",
        root_cause="AsyncSession 中隐式 lazy load；新增子对象只 db.add 没有同步已加载父集合。",
        verification="后端完整流程测试：创建、尝试、证据、关联、reuse、回退、权限、重复约束。",
        prevention="异步 ORM 任何跨关系读取都显式预加载；任何flush后序列化前检查过期属性。",
        check="grep MissingGreenlet；新增子记录测试必须在同一事务内触发门禁。",
        attempts=[attempt("依赖 relationship 隐式加载", "failed", "触发 MissingGreenlet；改为 selectinload 和显式刷新。")],
        evidence_rows=[evidence("开发经验 API 回归", "test", "passed", "5 项覆盖未认证、角色、完整闭环、门禁回退和唯一约束；2026-11-25 历史运行 5 passed。", "backend/tests/test_dev_knowledge_api.py")],
        relations=[relation("预加载与活动同步", "code", path="backend/app/api/v1/dev_knowledge.py", lines="27-35,119-127", relation_type="implements"), relation("API 回归测试", "test", path="backend/tests/test_dev_knowledge_api.py", relation_type="verified_by")],
    ),
    record(
        "admin-fetch-api-base", "后台共享请求必须动态规范化 /api/v1", "环境变量是后端根地址时，旧 adminFetch 漏拼 /api/v1，全部新接口 404。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="开发环境 VITE_API_BASE_URL=http://localhost:8000，而路由前缀是 /api/v1；旧封装直接拼接业务路径。",
        acceptance="根地址自动补 /api/v1；已含 /api/v1 不重复；运行时 localStorage 配置优先；refresh 使用同一规范化地址。",
        decision="每次请求通过 getApiBase() 动态读取并规范化，不把 import.meta.env 固化在模块级常量。",
        consequences="所有后台 API 共同受益；结构化门禁错误仍展示具体 errors。",
        failure="项目/标签请求 404，Network 目标为 http://localhost:8000/dev-knowledge/projects。",
        root_cause="把后端 origin 当成 API 根路径，且忽略后台运行时 API 配置。",
        verification="正例：根地址补前缀；正例：已有前缀不重复；401 refresh 与结构化错误测试。",
        prevention="共享请求封装只能保留一处 API 基址解析；新模块不得自行硬编码 host。",
        check="测试 fetchMock 的完整 URL；真实 Network 确认 /api/v1/dev-knowledge。",
        attempts=[attempt("模块级常量直接拼接业务路径", "failed", "开发环境所有请求漏 /api/v1。")],
        evidence_rows=[evidence("adminFetch 地址与错误回归", "test", "passed", "本次 4/4：根地址补前缀、已有前缀不重复及错误解析。", "src/web-frontend/src/admin/modules/dev-knowledge/adminFetch.errors.test.ts")],
        relations=[relation("API 基址规范化", "code", path="src/web-frontend/src/admin/core/utils/adminFetch.ts", relation_type="implements"), relation("地址回归测试", "test", path="src/web-frontend/src/admin/modules/dev-knowledge/adminFetch.errors.test.ts", relation_type="verified_by")],
    ),
    record(
        "seed-field-contract", "种子记录生产字段与消费字段必须同名", "record() 返回 verification_plan/prevention_rule，消费端曾按 verification/prevention 读取。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="历史种子首次执行连续在字段读取处失败，尚未写入任何记录。",
        acceptance="所有 record 键都有对应消费者；空项目时不隐式创建重复项目；完整导入后逐条复核阶段门禁。",
        decision="生产端和消费端统一使用 verification_plan、prevention_rule、acceptance_criteria 等模型字段名。",
        consequences="字段契约错误在导入执行阶段立即暴露，不会产生半套数据。",
        failure="第一次 KeyError: verification；修正后第二次 KeyError: prevention。",
        root_cause="辅助函数参数使用短名，返回字典却使用模型名，消费端沿用了短名。",
        verification="运行种子两次：第一次创建全部记录，第二次新增 0、全部跳过；导入后逐条 stage_errors 校验。",
        prevention="新增种子字段时同时更新生产、消费和门禁校验；禁止凭印象写字典键。",
        check="对 RECORDS 做必需键断言；在临时库验证重复执行不增加条数。",
        attempts=[attempt("消费端读取 verification", "failed", "record 实际返回 verification_plan。"), attempt("消费端读取 prevention", "failed", "record 实际返回 prevention_rule。")],
        evidence_rows=[evidence("历史种子连续执行", "log", "passed", "2026-11-25 首次创建 23 条，随后两次均 created=0/skipped=23。", "backend/database/migrations/seed_dev_knowledge_gaussian.py")],
        relations=[relation("历史种子字段契约", "code", path="backend/database/migrations/seed_dev_knowledge_gaussian.py", lines="59-73,410-466", relation_type="implements")],
    ),
    record(
        "orm-new-collections", "新建异步 ORM 对象必须显式初始化子集合", "只传 attempts 而遗漏 evidence/relations 等关系时，门禁读取触发 MissingGreenlet。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="历史种子创建 DevItem 后立即执行 stage_errors，关系集合尚未加载。",
        acceptance="新对象的 tags/attempts/evidence/relations/comments/activities 均可安全读取和追加。",
        decision="构造 DevItem 时显式传入所有子集合；先 flush 取公开编号，再按稳定 ID 追加子记录。",
        consequences="导入路径不依赖隐式 lazy load，门禁可在提交前执行。",
        failure="sqlalchemy.exc.MissingGreenlet，发生在读取新对象 attempts 时。",
        root_cause="误以为 relationship default 会自动初始化 Python 侧集合；异步 Session 不会隐式加载。",
        verification="种子写入 attempts/evidence/relations/comments/activities 后提交前门禁通过，重跑不重复。",
        prevention="异步 ORM 新建聚合根时显式初始化全部将访问的关系集合。",
        check="构造后立即访问每个集合；提交前调用 stage_errors。",
        attempts=[attempt("仅初始化 attempts 关系", "failed", "其余关系仍触发 MissingGreenlet。")],
        evidence_rows=[evidence("历史种子关系集合导入", "log", "passed", "显式初始化五类子集合后 23 条导入与门禁复核成功。", "backend/database/migrations/seed_dev_knowledge_gaussian.py")],
        relations=[relation("新对象关系初始化", "code", path="backend/database/migrations/seed_dev_knowledge_gaussian.py", lines="419-461", relation_type="implements")],
    ),
    record(
        "uuid-not-primary-key", "UUID 唯一列不能冒充自增主键做 get 查询", "DevItem.id 是 UUID，但主键是 number；db.get(DevItem, uuid) 导致幂等查询落空。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="历史种子第一次成功提交后，第二次运行仍尝试插入相同 UUID。",
        acceptance="重复执行按 DevItem.id 精确查询；稳定 UUID 不重复；公开 KB 编号仍由 number 生成。",
        decision="所有按 UUID 的查询显式 select(DevItem).where(DevItem.id == item_id)，禁止对 DevItem 使用 db.get(uuid)。",
        consequences="外部关联保持 UUID 稳定，公开编号保持自增可读。",
        failure="sqlite3.IntegrityError: UNIQUE constraint failed: dev_items.id。",
        root_cause="把业务 UUID 误认为 SQLAlchemy 主键，忽略 number 才是 primary_key。",
        verification="修正后连续两次执行均 created=0/skipped=23，数据库 UUID 无重复。",
        prevention="模型存在业务唯一列与代理主键分离时，查询必须明确列名。",
        check="搜索 db.get(DevItem；幂等测试必须真跑第二次。",
        attempts=[attempt("db.get(DevItem, item_id)", "failed", "按 number 主键查 UUID，永远找不到已有记录。")],
        evidence_rows=[evidence("种子幂等复跑", "log", "passed", "修复后两次复跑均 0 新增、23 跳过。", "backend/database/migrations/seed_dev_knowledge_gaussian.py")],
        relations=[relation("UUID 幂等查询", "code", path="backend/database/migrations/seed_dev_knowledge_gaussian.py", lines="410-415", relation_type="implements"), relation("双主键模型", "code", path="backend/app/models/dev_knowledge.py", lines="45-49", relation_type="implements")],
    ),
    record(
        "duplicate-project-default", "同名项目必须治理后再设默认入口", "两个同名项目并存时，列表默认选中旧项目，新导入经验全部存在但首屏看不到。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="早期手工项目与正式 orbit-gaussian 项目同名，更新时间和条目数不同。",
        acceptance="每个系列只有唯一 active 正式入口；旧数据无损迁移；旧项目归档不删除；审计可追溯。",
        decision="备份 SQLite 后事务内迁移原始经验、补标签、归档旧项目、更新正式项目时间并写审计。",
        consequences="首屏恢复显示 24 条；旧项目保留可恢复历史，不制造数据丢失。",
        failure="API 查询正式项目有 23 条，浏览器首屏仍只有旧项目 1 条。",
        root_cause="默认项目按 updated_at 排序，且历史创建未检查同系列已有项目。",
        verification="直接查询正式项目、浏览器刷新列计数、检查旧项目 archived 和迁移活动。",
        prevention="创建项目前先按稳定 key 检索；导入脚本拒绝隐式创建同系列重复项目。",
        check="项目列表按 key 唯一；默认 active 项目条目数与 API 一致。",
        attempts=[attempt("保留两个同名 active 项目", "failed", "用户入口与数据入口分裂。")],
        evidence_rows=[evidence("重复项目治理", "log", "passed", "KB-0001 迁入正式项目并绑定标签；旧项目 archived；正式项目 24 条。", ".workbuddy/web3d-before-dev-knowledge-dedup-20261125.db")],
        relations=[relation("项目默认排序", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx", lines="239-246", relation_type="implements"), relation("正式项目种子", "code", path="backend/database/migrations/seed_dev_knowledge_gaussian.py", lines="397-399", relation_type="implements")],
    ),
    record(
        "ui-probe-event-contract", "UI 探针必须模拟组件真实事件并等待渲染结果", "只 click 打不开 AntD Select；跨 realm 原生 setter 报 Illegal invocation；隐藏 DOM 不等于界面可用。",
        ["工程规范"], kind="postmortem", priority="P1", stage="reuse",
        context="内置浏览器视口不可见，指针操作失败，改用 DOM 驱动验收。",
        acceptance="输入值进入 React 状态；Select 真实展开；每步等待目标 DOM/消息出现；刷新后数据仍存在。",
        decision="使用元素自身原型 value setter；Select 派发 mousedown/mouseup/click；以 DOM 和接口结果双重确认。",
        consequences="DOM 验收可覆盖交互逻辑，但截图视觉验收仍须单独完成，不能混称通过。",
        failure="Illegal invocation；点击后 options=[]；长脚本 15 秒超时；截图 NATIVE_BROWSER_VIEWPORT_UNAVAILABLE。",
        root_cause="错误使用跨窗口原型、忽略 AntD 事件契约和动画/网络渲染时间。",
        verification="真实页面创建项目/标签/KB-0025，保存试错、证据、关联、评论，推进 reuse，刷新后全部保留。",
        prevention="UI 自动化脚本一次只做短阶段并落盘；未看到目标 DOM 就失败，不猜成功。",
        check="正负门禁、刷新持久化、数据库审计和视觉截图分别验收。",
        attempts=[attempt("跨 realm 原生 setter", "failed", "Illegal invocation。"), attempt("仅 click 打开 Select", "failed", "未渲染 dropdown。"), attempt("一次执行长链路", "abandoned", "超过工具 15 秒限制，改为分段执行。")],
        evidence_rows=[evidence("真实 UI 正负闭环与刷新", "test", "passed", "KB-0025 完成度 100%，负向缺字段被拒，空回退原因被拒，刷新后子记录保留。", ".workbuddy/dev-knowledge-ui-reload-20261125.json"), evidence("内置浏览器截图", "screenshot", "inconclusive", "视口 hidden/0x0，NATIVE_BROWSER_VIEWPORT_UNAVAILABLE；不能记视觉通过。", ".workbuddy/dev-knowledge-board-20261125.png")],
        relations=[relation("UI 验收记录", "doc", path=".workbuddy/dev-knowledge-ui-reload-20261125.json", relation_type="verified_by"), relation("详情抽屉交互", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", relation_type="implements")],
    ),
    record(
        "relation-option-contract", "前端关联类型选项必须与后端 Literal 完全一致", "详情提供 external，但 RelationBody 漏掉该值，用户选择后必然收到 422。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="核对关联表单与 API 合约时发现 UI 选项集合和后端枚举集合不一致。",
        acceptance="八种 target_type 均可提交；item 关联禁止自身；代码路径与版本在详情可见。",
        decision="后端 Literal 增加 external；前端测试覆盖 external 成功；详情渲染 metadata.path/lines。",
        consequences="外部技术资料可留档；历史代码关联不再只有空白链接。",
        failure="UI 显示“外部资源”，后端 RelationBody 不接受 external。",
        root_cause="前后端分别维护字符串枚举，缺少契约一致性测试。",
        verification="API 回归 external 201、跨项目标签 422、旧版本 409、带原因回退 200；前端类型检查。",
        prevention="新增枚举选项必须同步 API schema、前端选项和契约测试。",
        check="对比 RelationBody Literal 与 RelationModal options；运行关联回归。",
        attempts=[attempt("仅核对前端 Select options", "failed", "没有验证后端 Pydantic Literal。")],
        evidence_rows=[evidence("关联契约扩展回归", "test", "passed", "新增 external、版本冲突、项目隔离和正向回退测试。", "backend/tests/test_dev_knowledge_api.py")],
        relations=[relation("关联请求枚举", "code", path="backend/app/api/v1/dev_knowledge.py", lines="208-214", relation_type="implements"), relation("关联表单选项", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", lines="132-136", relation_type="implements"), relation("关联契约测试", "test", path="backend/tests/test_dev_knowledge_api.py", relation_type="verified_by")],
    ),
    record(
        "dense-board-layout", "看板删除重复汇总栏，阶段计数只保留在列头", "用户指出顶部占用过高、四张汇总卡与列头重复，挤压经验卡片首屏空间。",
        ["工程规范"], kind="postmortem", priority="P1", stage="reuse",
        context="初版把标题、说明、工具栏和四张阶段统计分开堆叠，信息密度低。",
        acceptance="同一阶段只显示一次计数；页面不再请求已不展示的 stats；标题/操作压缩为单行；卡片与看板列头正常。",
        decision="删除 stage-summary 与说明段，压缩 header/toolbar 间距；保留列头计数和全部筛选能力。",
        consequences="首屏更早显示卡片；统计数据 API 仍保留供其他视图使用。",
        failure="页面同时出现汇总卡和看板列头两份阶段计数，顶部占用空间。",
        root_cause="把概览统计当成必显模块，没有遵循高密度后台和单一信息源原则。",
        verification="类型检查、9 项模块测试、真实 DOM 检查 duplicateSummary=false 且列头计数存在。",
        prevention="新增看板统计前先检查列头/筛选是否已表达；同一指标不得重复占首屏。",
        check="DOM 中阶段文本只出现一次；记录首张卡片 top 与工具栏高度。",
        attempts=[attempt("顶部汇总卡 + 看板列头同时显示", "failed", "重复信息挤占卡片空间。")],
        evidence_rows=[evidence("紧凑布局 DOM 与回归", "test", "passed", "9/9 测试、tsc 0 error；真实页面 duplicateSummary=false，列头 1/0/0/0。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx")],
        relations=[relation("看板紧凑布局", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.tsx", relation_type="implements")],
    ),
    record(
        "runtime-process-contract", "源码修好不等于运行进程已加载，必须核对健康与真实 OpenAPI", "同端口残留旧进程会让新接口继续返回旧枚举；启动目录错误也会让服务根本没起来。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="后端源码和测试已更新，但 8000 端口仍返回缺 external 的旧 OpenAPI，并出现多个 LISTENING 记录。",
        acceptance="单进程启动后 /health 正常；运行中 OpenAPI 包含最新路径和枚举；真实页面请求命中新契约。",
        decision="使用绝对 Python 路径、--app-dir 指向 backend、显式 host/port 单进程启动；先验证运行态再判断产品缺陷。",
        consequences="避免 reloader 树和旧进程交叉占用；调试输出更集中，但需手动重启代码变更。",
        failure="源码已含 external，真实请求仍报旧枚举；从错误目录启动出现 ModuleNotFoundError 或相对虚拟环境路径不存在。",
        root_cause="把文件系统状态当成运行态，未核对监听进程、工作目录和实际 OpenAPI。",
        verification="核对监听进程、/health、/openapi.json 的 RelationBody.target_type 枚举，再通过真实页面保存 external/code 关联。",
        prevention="任何后端路由或 Pydantic 契约修改后必须重启并读取运行中 OpenAPI；不能只引用源码或单测。",
        check="记录 PID、启动命令、health、OpenAPI 摘要和页面请求结果。",
        attempts=[
            attempt("未重启直接请求新接口", "failed", "运行进程仍加载旧代码，OpenAPI 枚举未更新。"),
            attempt("从项目根启动但未指定 app-dir", "failed", "app.main 模块路径不可见。"),
            attempt("在 backend 目录使用 ../.venv312", "failed", "Bash 实际工作目录与假设不一致，相对路径不存在。"),
            attempt("绝对 Python + --app-dir 单进程启动", "succeeded", "health healthy，运行中 OpenAPI 包含 external。"),
        ],
        evidence_rows=[evidence("运行态健康与 OpenAPI 核验", "test", "passed", "单进程启动后 /health 正常，RelationBody.target_type 运行中枚举包含 external。", "backend/app/main.py")],
        relations=[relation("后端路由注册", "code", path="backend/app/main.py", lines="526-527", relation_type="implements"), relation("关联请求契约", "code", path="backend/app/api/v1/dev_knowledge.py", relation_type="implements")],
    ),
    record(
        "antd-form-id-contract", "多表单并存必须用 Form name 命名空间隔离字段 ID", "Form.Item id 只影响布局标注，AntD 5 实际用 Form name + 字段名生成 htmlFor；namePrefix 会落到 DOM。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="详情抽屉与关联弹窗同时打开时都出现 id=title，label 指向抽屉标题，弹窗输入值没有进入 React 表单状态。",
        acceptance="同屏所有 id 唯一；label 的 htmlFor 指向本表单控件；输入后 validateFields 能取得值；关联保存成功。",
        decision="表单分别设置 name=attempt/evidence/relation/create_item/project/tag；关键子控件显式 id 与 label 对齐；保留重复 ID 回归断言。",
        consequences="自动化与无障碍定位稳定；新增表单必须显式选择命名空间，不能依赖默认 title/kind。",
        failure="#title 长度为 2；测试修改了抽屉标题，关联标题仍为空并报请输入资产名称。",
        root_cause="误以为 Form.Item id 或 namePrefix 能改变控件 id；没有检查真实 label/htmlFor 与 input id。",
        verification="结构化代码关联测试通过；真实页面 duplicate ids=0；保存后刷新仍显示路径、行号和版本。",
        prevention="同屏表单一律使用唯一 Form name；提交前断言 label 指向正确控件；不得把代码路径写入 url 冒充链接。",
        check="querySelectorAll('[id]') 重复检查为 0；getByLabelText 必须命中预期表单。",
        attempts=[
            attempt("只在 Form.Item 设置 id", "failed", "子 Input 仍自动生成 id=title，label 指向错误控件。"),
            attempt("使用 namePrefix", "abandoned", "AntD 5 将其作为未知 DOM 属性并告警。"),
            attempt("Form name + 子控件 id + 回归断言", "succeeded", "5 项页面测试通过，真实关联保存和刷新复核通过。"),
        ],
        evidence_rows=[evidence("结构化代码关联真实闭环", "test", "passed", "KB-0025 version=9，activities/audits=10；刷新后 path/lines/version 可见；duplicate ids=0。", ".workbuddy/dev-knowledge-ui-code-relation-20261125.json")],
        relations=[relation("关联与证据表单", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", lines="63-180", relation_type="implements"), relation("重复 ID 回归", "test", path="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx", lines="94-123", relation_type="verified_by")],
    ),
    record(
        "antd-date-value-contract", "DatePicker 必须接收 dayjs 值，保存时再转回日期字符串", "API 的 due_date 是 YYYY-MM-DD 字符串，直接传给 AntD DatePicker 会触发 date.isValid is not a function。",
        ["工程规范"], kind="postmortem", priority="P1", stage="reuse",
        context="详情抽屉加载历史记录后 DatePicker 直接使用 API 字符串，导致整个详情渲染崩溃。",
        acceptance="空日期与有日期记录都能打开；编辑日期后保存为 YYYY-MM-DD；刷新后值不漂移。",
        decision="加载和 initialValues 统一 dayjs(row.due_date)，PATCH 前 format('YYYY-MM-DD')，空值写 null。",
        consequences="UI 控件契约与 API 契约明确分离；其他日期字段不能直接复制字符串初始化。",
        failure="打开 KB-0012 详情时 TypeError: date.isValid is not a function。",
        root_cause="把 API 序列化值直接当作组件内部值，缺少边界转换。",
        verification="修复后真实浏览器重新打开 KB-0012 详情正常，无该异常；类型检查通过。",
        prevention="第三方受控组件在 API 边界做双向转换；空值与格式错误分开处理。",
        check="覆盖 null 与 YYYY-MM-DD 两类输入；保存后读取 API 原值。",
        attempts=[attempt("直接使用 due_date 字符串初始化 DatePicker", "failed", "DatePicker 内部调用 dayjs 方法时崩溃。"), attempt("加载、initialValues、保存三处统一转换", "succeeded", "真实详情可打开，类型检查通过。")],
        evidence_rows=[evidence("DatePicker 真实详情复核", "test", "passed", "KB-0012 详情加载不再出现 date.isValid 异常。", "src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx")],
        relations=[relation("日期边界转换", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", relation_type="implements")],
    ),
    record(
        "orm-query-identity-contract", "UUID 唯一列、自增主键和公开 property 不能混用", "db.get 按主键 number 查询；public_id 是 Python property，不能直接进入 SQLAlchemy where。",
        ["工程规范"], kind="postmortem", priority="P0", stage="reuse",
        context="幂等导入与 KB 编号查询出现落空或 WHERE 0=1，误以为数据不存在。",
        acceptance="UUID 查询使用 DevItem.id；KB-0025 使用 DevItem.number==25；重复导入跳过已有稳定 UUID。",
        decision="API/外键继续使用 UUID id，公开编号使用 number property；所有 SQL 条件显式使用真实列。",
        consequences="稳定导入 ID 与数据库主键职责分离；查询代码必须区分 API 标识和公开编号。",
        failure="db.get(DevItem, uuid) 找不到已有记录；where(DevItem.public_id=='KB-0025') 返回空。",
        root_cause="把 unique UUID 当主键，把序列化 property 当数据库列。",
        verification="改用 id 后重复导入 0 创建/29 跳过；改用 number==25 后成功读出 version=9、两条关联、10 条活动与审计。",
        prevention="写 ORM 查询前核对 __tablename__、primary_key、unique 和 property；禁止对 property 构造 SQL 条件。",
        check="打印实际 SQL 参数；对已有 UUID 与 KB 编号做正反查询。",
        attempts=[attempt("db.get(DevItem, uuid)", "failed", "按自增主键查询，幂等判断落空并触发 UNIQUE constraint。"), attempt("where(DevItem.public_id=='KB-0025')", "failed", "property 生成 WHERE 0=1。"), attempt("显式 id/number 列查询", "succeeded", "幂等与 KB-0025 数据核对均通过。")],
        evidence_rows=[evidence("ORM 标识查询实证", "test", "passed", "稳定 UUID 复跑跳过；number==25 读出结构化关联及活动/审计计数。", "backend/app/models/dev_knowledge.py")],
        relations=[relation("DevItem 主键与公开编号", "code", path="backend/app/models/dev_knowledge.py", lines="51-72", relation_type="implements"), relation("幂等种子查询", "code", path="backend/database/migrations/seed_dev_knowledge_gaussian.py", relation_type="implements")],
    ),
    record(
        "form-validation-rejection-contract", "validateFields 的校验 rejection 必须显式消化", "空表单点击保存会产生 Unhandled Promise Rejection；校验失败不是网络异常，也不应进入 saving。",
        ["工程规范"], kind="postmortem", priority="P1", stage="reuse",
        context="关联与证据弹窗直接 await form.validateFields()，用户漏填时 rejection 逃逸。",
        acceptance="空提交只显示字段错误，不出现 unhandledrejection；合法提交才进入 saving 和 API 调用。",
        decision="validateFields 使用 try/catch 提前 return；API 调用与 finally 恢复 saving 分开处理。",
        consequences="校验失败保持弹窗可编辑；网络失败仍由 message.error 提示。",
        failure="空标题提交产生 Unhandled Rejection。",
        root_cause="把 Promise 校验失败误当成不会发生的内部异常。",
        verification="专门回归监听 unhandledrejection：新建项目/标签/任务、试错、证据、关联和抽屉保存空提交只显示字段错误且不调用 API；合法关联保存 code/path/lines/metadata。Vitest 9 passed，TypeScript 与生产构建单独门禁。",
        prevention="所有 Modal onOk 与抽屉保存函数都必须消化 validateFields rejection。",
        check="浏览器监听 unhandledrejection，空提交与合法提交各跑一次。",
        attempts=[attempt("直接 await validateFields", "failed", "校验 rejection 未捕获。"), attempt("try/catch + early return", "succeeded", "relation/evidence 两处修复；专门正反对照回归通过。"), attempt("全模块提交边界复查", "succeeded", "项目、标签、任务、试错和抽屉保存同样收口；9 项界面回归通过。")],
        evidence_rows=[evidence("校验 rejection 专门回归", "test", "passed", "七类空提交无 unhandledrejection 且不调用 API；合法结构化关联提交通过。Vitest 9 passed；类型与构建见独立门禁。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx"), evidence("全模块表单校验边界回归", "test", "passed", "项目、标签、任务、试错、证据、关联与抽屉保存空提交均不进入写 API；Vitest 9 passed。", "src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx")],
        relations=[relation("弹窗提交边界", "code", path="src/web-frontend/src/admin/modules/dev-knowledge/ItemDetailDrawer.tsx", relation_type="implements"), relation("表单校验拒绝回归", "test", path="src/web-frontend/src/admin/modules/dev-knowledge/DevKnowledgePage.test.tsx", relation_type="verified_by")],
    ),
    record(
        "orbit-user-persistence", "跨设备持久化以用户域、稳定模型键和删除墓碑为骨架", "两张 orbit_capture 表只保存参数、摘要和最新图片，不承诺模型字节、历史图片、字段级合并或断点续采。",
        ["环绕录制", "跨设备持久化", "工程规范"], kind="standard", priority="P0", stage="reuse",
        context="早期全局本地键会串号；远端 URL 漂移和本地同名文件可能生成多个档案；SQLite naive 时间也会让墓碑比较失真。",
        acceptance="用户 A/B 完全隔离；同一远端模型和多设备恢复同一档案；CAS 冲突可恢复；删除墓碑阻止旧设备复活；数据库落库可核对。",
        decision="created_by 隔离；远端模型键用 origin+pathname，本地文件用 file:sha256；版本 CAS 返回 409；deleted_at 墓碑与 UTC 时间配合；离线仍本地优先。",
        consequences="跨设备恢复参数而非全部素材；最后写入优先，不做字段级合并；历史图片和模型字节边界必须显式告知用户。",
        verification="运行接口用户隔离、CAS、墓碑和快照测试；按 PERSISTENCE.md 的跨浏览器/换账号记录复核数据库行。",
        prevention="所有持久化查询强制 created_by；模型身份不能取显示名；删除先确认服务端墓碑；不得承诺未实现的断点续采。",
        check="同浏览器换账号不继承参数；两设备删除后不复活；核对 profiles 与 user_state 实际行。",
        attempts=[attempt("使用全局显示名/URL 作为本地档案键", "failed", "同名模型串档，签名 URL 变化产生重复身份。"), attempt("用户域 + 稳定 model_key + CAS + 墓碑", "succeeded", "接口隔离与跨设备恢复闭环，文档记录 7/7 与数据库落库。")],
        evidence_rows=[
            evidence("跨设备与用户隔离验收记录", "test", "passed", "PERSISTENCE.md 记录全新浏览器 7/7、换账号 7/7、接口隔离 6/6、墓碑闭环 7/7，并核对数据库行。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/PERSISTENCE.md"),
            evidence("持久化接口回归", "test", "passed", "后端用例覆盖档案 CRUD/CAS、用户隔离、状态读写和未登录拒绝。", "backend/tests/test_orbit_capture.py"),
        ],
        relations=[relation("录制棚持久化模型", "code", path="backend/app/models/orbit_capture.py", lines="30-90", relation_type="implements"), relation("持久化边界与验收", "doc", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/PERSISTENCE.md", lines="62-82", relation_type="verified_by")],
        provenance="当前模型、测试和 PERSISTENCE.md 可核对；本轮未重新执行双设备 E2E，历史验收与当前运行态分开表述。",
    ),
    record(
        "ztx-work-binding", "知天下作品绑定是模型级快照，重采不得覆盖 work", "新快照缺少 work 时继承旧绑定；显式新值优先。绑定成功、预览成功和跨站嵌入成功必须分别验收。",
        ["知天下与预览", "环绕录制", "工程规范"], kind="decision", priority="P0", stage="verify",
        context="整包 snapshot 覆盖会丢掉已绑定作品；远端异步合并晚于输入显示时，输入框还可能短暂为空。",
        acceptance="重采后 work 保留；显式新绑定覆盖旧值；URL/ID 合法；预览与新窗口兜底可用；跨站 iframe 兼容性单独记录。",
        decision="mergeSnapshotWork 仅在新快照未提供 work 时继承 prev.snapshot.work；作品绑定随模型档案而非单次采集；预览采用 iframe 并保留新窗口入口。",
        consequences="模型换绑必须显式提交；重录不会丢作品；跨站 X-Frame-Options/CSP 和首载延迟仍可能影响嵌入。",
        verification="运行 profiles 合并纯函数正反测试；真实浏览器分别验证绑定保存、刷新恢复、预览和跨站嵌入。",
        prevention="任何整包 snapshot 保存前检查模型级字段；不得把绑定 HTTP 成功等同于 iframe 展示成功。",
        check="旧 work + 空新快照保留；旧 work + 新 work 覆盖；刷新后从服务端读回。",
        attempts=[attempt("整包新快照直接覆盖旧 snapshot", "failed", "work 丢失，知天下作品与模型关系被抹掉。"), attempt("缺省继承、显式优先的模型级合并", "succeeded", "合并纯函数测试覆盖保留与覆盖；真实 iframe 兼容性仍待专项。")],
        evidence_rows=[evidence("work 合并契约测试", "test", "passed", "profiles.test.ts 覆盖保留旧 work 与显式新值优先。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/profiles.test.ts"), evidence("知天下 iframe 全链路", "test", "inconclusive", "当前只核对代码与历史记录；本轮未重新验证跨站嵌入、首载和兜底入口。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/AssetLibrary.tsx")],
        relations=[relation("模型级 work 合并", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/profiles.ts", lines="283-287", relation_type="implements"), relation("绑定与预览交互", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/AssetLibrary.tsx", lines="112-170,231-259", relation_type="implements")],
        provenance="合并逻辑有当前测试；跨站预览证据不足，阶段保持 verify。",
    ),
    record(
        "4d-full-dome-and-fullscreen", "4D 全包裹预设与全屏各有独立原子契约", "预设是保底 24 台而非强制 24 台；全屏必须包含 .oc-root，弹层挂到当前 fullscreen 元素。",
        ["4DGS 训练", "环绕录制", "工程规范"], kind="standard", priority="P1", stage="verify",
        context="旧入口只改机位、层数和时长，残留底层俯仰与超长帧数；只全屏 canvas 会丢工具栏，portal 弹层也可能不可见。",
        acceptance="全包裹至少 24 台、4 层、-15°至60°、不超过480帧；原机位更多时保留；全屏后控件、抽屉和弹层可见可操作。",
        decision="统一调用 applyFullDomePreset，由 cameraCount=max(当前值,24) 保底；时长按 RIG_MAX_FRAMES/cameraCount 截断；全屏根节点为 .oc-root，弹层挂载跟随 fullscreenElement。",
        consequences="预设不会无谓降低用户已有更高机位；全屏视觉与 portal 行为需要单独浏览器验收。",
        verification="运行 rigOverlap 等预设测试；在真实浏览器切换全屏并操作工具栏与弹层。",
        prevention="新增预设必须同时改拓扑、机位、俯仰、层数、帧数上限和文案；全屏不能只包画布。",
        check="24 与 32 台两个输入；全屏后点击设置/导出并检查 portal 可见。",
        attempts=[attempt("入口只覆盖 24/4/60 三个字段", "failed", "底层俯仰、帧数和布局残留，配置语义不一致。"), attempt("单一 applyFullDomePreset + 根节点全屏", "succeeded", "预设测试覆盖；全屏视觉仍只具备文档证据。")],
        evidence_rows=[evidence("全包裹预设回归", "test", "passed", "rigOverlap 测试覆盖 24 台、4 层、俯仰范围和帧数上限。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rigOverlap.test.ts"), evidence("全屏真实视觉验收", "test", "inconclusive", "代码与 DESIGN 已核对，本轮未在可视浏览器重跑全屏弹层操作。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/OrbitCapturePage.tsx")],
        relations=[relation("全包裹预设纯函数", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/rig.ts", lines="412-446", relation_type="implements"), relation("全屏入口与 portal", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/OrbitCapturePage.tsx", lines="1893-1900,2080-2082", relation_type="implements")],
        provenance="预设当前测试可证；全屏证据不足，不合并成一条 passed 结论。",
    ),
    record(
        "official-review-buildable-prs", "官方退修按可构建、可回滚 PR 切分并写明运行依赖", "交错历史不能机械按路径拆；PR-C 编译期已解耦，但运行期仍依赖 PR-A 的 orbit-capture 接口。",
        ["引擎与退修", "工程规范"], kind="standard", priority="P0", stage="verify",
        context="dev-one 历史跨三组功能，直接按路径拆分会得到不可构建分支；漏写 PR 依赖会把集成问题推迟到合并后。",
        acceptance="每个 PR 从 dev 独立创建；列明文件范围、构建证据、运行依赖、数据库变更和回滚；保留原历史，不 force-push。",
        decision="从 origin/dev 切出 A 持久化、B known_poses、C 数字舞台；PR-C 明确运行期依赖 PR-A；引擎 poses-json 与1.2.2升级独立评审。",
        consequences="合并顺序与依赖必须进入评审；分支可构建不等于运行依赖已满足，更不等于已合并。",
        verification="逐 PR 核对 HEAD、目标 dev、构建/import 结果、依赖说明、数据库证明和实际合并状态。",
        prevention="拆分前先找可构建基线；PR 描述必须写运行依赖与回滚；不得用路径分组代替依赖分析。",
        check="单独 checkout 每个 PR 头执行构建；核对 PR 状态而非引用旧推送记录。",
        attempts=[attempt("按文件路径机械拆分交错历史", "abandoned", "会得到不可构建 PR；改为从 dev 按能力边界切分。")],
        evidence_rows=[evidence("官方退修回执", "document", "passed", "回执记录 PR-A/B/C HEAD、各自构建证据与 PR-C 对 PR-A 的运行依赖。", "docs/04-开发文档/官方规范/退修回执-2026-11-25.md"), evidence("PR 当前合并状态", "external", "inconclusive", "本轮未连接 Gitee 复核三个 PR 的当前状态，不能把已推送写成已合并。", "docs/04-开发文档/官方规范/退修回执-2026-11-25.md")],
        relations=[relation("退修拆分与依赖", "doc", path="docs/04-开发文档/官方规范/退修回执-2026-11-25.md", lines="33-53", relation_type="verified_by"), relation("退修清单", "doc", path="docs/04-开发文档/官方规范/dev-one退修清单-2026-11-24.md", lines="99-115,192-199", relation_type="implements")],
        provenance="有当前文档和构建记录；PR 在线状态未复核，阶段保持 verify。",
    ),
    record(
        "engine-upgrade-quality-gate", "引擎升级速度不等于画质，默认镜像必须等完整质量闸门", "1.2.2 的400步快20.3%，但7000步在4542处 exit 137；20k种子几乎不密度化，不能靠盲目加步解决糊团。",
        ["引擎与退修", "3DGS 生成", "4DGS 训练"], kind="postmortem", priority="P0", stage="verify",
        context="把400步耗时/PSNR通过外推成完整升级达标，并把T1素材等级当成模型画质等级。",
        acceptance="初训/续训/精修/恢复四链路通过；7000步退出码0并有PLY；PSNR、内存、高斯数和预览同条件对照；默认镜像切换有回滚。",
        decision="默认保留1.1.4；1.2.2仅候选。每阶段改变密度、视角或分辨率；续训/精修先修复已删参数映射；T1只表示素材级。",
        consequences="升级收益必须与质量、资源和完整链路一起验收；单看step/s会误判；150k只是顶点采样上限，不是画质保证。",
        failure="1.2.2+P0 7000步在4542/7000 SIGKILL；20k种子+7000步仅19,566高斯，预览糊；续训到5000步高斯数不增。",
        root_cause="平滑合成素材难以触发densify，初始种子太少；把速度、素材评级和完成步数误当代理质量指标。exit137根因仍未严格证明。",
        verification="固定素材/视角/分辨率，对照种子密度、有效densify、PSNR、内存、高斯数和预览；四链路逐项跑通后再切默认。",
        prevention="升级报告必须同时给质量与资源门禁；每个训练阶段都要说明新增信息量；未完成链路不得显示升级完成。",
        check="默认镜像仍为1.1.4；400步与7000步分栏；记录最终高斯数和PLY，而不只记录退出码。",
        attempts=[attempt("1.2.2 直接跑7000步", "failed", "4542步exit137，无最终PLY；原因待查。"), attempt("20k种子盲目增加迭代", "abandoned", "7000步19,566高斯，续训仍98,043级基座无明显提升。"), attempt("稠密种子与多阶段候选路线", "inconclusive", "300k/1500步277,119高斯，但仍有浮点噪声；未达完整质量门禁。")],
        evidence_rows=[evidence("400步与7000步分阶段闸门", "document", "passed", "400步718s→572s且PSNR相当；7000步失败、四链路未完、默认未切。", "docs/04-开发文档/官方规范/模型质量分析与训练配方-2026-11-25.md"), evidence("完整升级与画质验收", "test", "inconclusive", "当前报告明确未达官方完整闸禁；exit137根因和基线PSNR严格对比仍缺。", "docs/04-开发文档/官方规范/模型质量分析与训练配方-2026-11-25.md")],
        relations=[relation("质量与训练配方", "doc", path="docs/04-开发文档/官方规范/模型质量分析与训练配方-2026-11-25.md", lines="4-33,78-97", relation_type="verified_by"), relation("引擎升级交付边界", "doc", path="docs/04-开发文档/官方规范/引擎升级交付-upgrade-main-2026-11.md", lines="37-71", relation_type="implements"), relation("种子导出上限", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/StageMultiViewport.tsx", lines="297-336", relation_type="implements")],
        provenance="报告明确速度闸门与质量闸门分离；完整升级未通过，不标 reuse。",
    ),
    record(
        "stage-jobs-state-not-executor", "stage_jobs 是队列状态真源，不是 Worker 执行器", "取消接口只把数据库状态写为 cancelled，不等于已向 GPU 进程传播取消；仓库没有原子 claim、租约或重试实现。",
        ["数字舞台", "工程规范"], kind="standard", priority="P0", stage="verify",
        context="后台提供任务CRUD和状态机后，容易被理解为任务已经执行；取消按钮也可能制造已停止训练的假象。",
        acceptance="按用户隔离；状态转换合法；错误码稳定；Worker 消费、claim、租约、重试和取消传播分别有真实证据。",
        decision="保留 stage_jobs 作为外部Worker消费的状态存储；API只负责CRUD/取消意图；执行器接入前不得宣称任务已运行或取消已生效。",
        consequences="队列可以先行落地，但产品必须显示待执行/外部Worker边界；旧文档中未实施说明需随增量更新。",
        verification="运行 stage_jobs CRUD、用户隔离和状态机测试；接入Worker后补原子claim、租约、重试及进程终止验证。",
        prevention="状态字段必须注明是意图还是执行事实；没有Worker时不能写 succeeded；取消UI需说明传播边界。",
        check="创建任务后无Worker仍queued；cancelled不自动等于GPU停止；错误码在重试中保持稳定。",
        attempts=[attempt("把数据库 cancelled 当成执行器已取消", "abandoned", "API只改状态，没有进程控制证据。"), attempt("明确状态存储与外部Worker边界", "succeeded", "CRUD/状态机可独立验收，执行与取消传播仍待实现。")],
        evidence_rows=[evidence("队列API状态与隔离测试", "test", "passed", "test_stage_jobs.py 覆盖创建、列表、详情、取消和用户隔离。", "backend/tests/test_stage_jobs.py"), evidence("Worker执行与取消传播", "test", "inconclusive", "当前仓库未提供Worker、原子claim、租约和重试证据。", "backend/app/api/v1/stage_jobs.py")],
        relations=[relation("数字舞台队列API", "code", path="backend/app/api/v1/stage_jobs.py", lines="1-5,92-109", relation_type="implements"), relation("数据库变更边界", "doc", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/DB-CHANGES.md", lines="22-39", relation_type="implements")],
        provenance="API注释明确不带Worker；执行能力保持未验证。",
    ),
    record(
        "browser-video-encoding", "浏览器视频导出必须验证 MIME、非零 Blob 与可解码时长", "MediaRecorder 的零字节、透明残影和看门狗误触发都是真实发生过的失败，不能以生成按钮返回为完成。",
        ["媒体导出", "环绕录制", "工程规范"], kind="postmortem", priority="P1", stage="verify",
        context="离屏canvas可能不被采样；160ms收尾未flush产生0字节；透明帧残留上一帧；编码循环超过8s时旧看门狗提前误报。",
        acceptance="能力协商选择实际支持MIME；canvas清屏；帧数/fps一致；Blob非零且可解码；停止与异常路径都清理资源。",
        decision="抽帧后离线编码；MP4/avc1优先、WebM兜底；canvas挂DOM并清屏；start后120ms缓冲；rAF/50ms让出采样；至少500ms收尾；stop后才武装30s看门狗。",
        consequences="视频时长按帧数/fps而非编码耗时；4D按机位分别导出；无MediaRecorder环境需明确降级，不能静默成功。",
        failure="曾出现0字节MP4、透明帧残影和编码数据已产出仍报收尾超时。",
        root_cause="忽略浏览器合成器采样时机、muxer flush、透明像素覆盖和异步停止生命周期。",
        verification="跨Chromium/Edge验证正例与透明帧/后台标签页负例；读取实际MIME、blob.size并解码检查时长；无头环境结果单列。",
        prevention="视频完成条件必须包含非零且可解码，而非仅Promise resolve；看门狗从stop调用起算；每帧绘制前清屏。",
        check="监听dataavailable/onstop/onerror；验证frames/fps；检查DOM canvas和track已清理。",
        attempts=[attempt("实时抽帧同时录制且160ms收尾", "failed", "零字节，muxer未flush。"), attempt("离屏canvas + 8s构造时看门狗", "failed", "可能0字节或编码循环误触看门狗。"), attempt("DOM canvas/清屏/手动帧/stop后看门狗", "succeeded", "代码与历史探针支持修复；本轮未跨浏览器重跑。")],
        evidence_rows=[evidence("视频编码修复代码与历史探针", "document", "inconclusive", "video.ts记录零字节、残影、看门狗修复和清理逻辑；本轮没有跨浏览器解码报告。", "src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/video.ts")],
        relations=[relation("视频编码实现", "code", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/core/video.ts", lines="8-14,78-191", relation_type="implements"), relation("视频设计验收口径", "doc", path="src/web-frontend/src/admin/modules/hongyang/orbit-capture/DESIGN.md", lines="1941-1962", relation_type="verified_by")],
        provenance="当前实现可核对；跨浏览器和真实解码未重跑，阶段保持 verify。",
    ),
    record(
        "capture-preflight-1080p", "录制预检必须有性能上限，训练帧必须守住 1080p 下限", "把自动取景从全分辨率 SSAA 改为有界低分辨率预检，同时让所有出帧入口统一执行 1080p 短边硬门槛。",
        ["环绕录制", "3DGS 生成", "4DGS 训练", "工程规范"], kind="standard", priority="P0", stage="verify",
        context="3DGS 开拍后自动取景使用全分辨率 SSAA，用户看到相机十余秒不动；另一方面低分辨率旧会话和直接调用又可能绕过画质门槛。预检速度与正式训练画质被混在同一参数链路。",
        acceptance="预检长边不超过 320px、关闭 SSAA、采样数量严格受限并覆盖高低俯仰层；正式帧保持目标分辨率；横屏/方图/竖屏短边均不低于 1080px；暂停/取消在预检和正式阶段都立即生效。",
        decision="core/resolution.ts 作为分辨率唯一真源；预检与正式 shoot 分离；Fibonacci 按俯仰分位数选层并 slice 到 maxProbes；所有预检/正式帧循环共用 waitForCaptureResume。",
        consequences="预检更快且反馈可见，但预检只用于构图，不作为训练帧；4D 多机位必须取最坏机位决策，不能只相信首台相机。",
        failure="曾出现 3DGS 开拍后相机十余秒不动；Fibonacci 200 点时名义 maxProbes=12 仍可能遍历约 200 个独立俯仰层。",
        root_cause="预检错误复用正式出帧分辨率与 SSAA；采样函数在层数大于上限时没有先裁剪层集合，导致上限形同虚设。",
        verification="运行 trajectory/resolution/extractor 核心测试；真实浏览器核对 3DGS 预检反馈和 138/138 正式帧；4D 侧视触边、暂停取消和 metadata 实际半径仍需按钮级复验。",
        prevention="预检参数必须与正式出帧参数分离；任何采样函数都要对层数和总调用数做硬上限；分辨率只能在统一出口钳制，禁止各入口各写一套。",
        check="断言 probeDims、pickProbeIndices.length、正式帧尺寸、暂停后 captureFrame 不再增长；横竖屏旧会话恢复后重新读取有效值。",
        attempts=[
            attempt("自动取景直接使用全分辨率 SSAA", "failed", "预检成本高，开拍后长时间无可见推进。"),
            attempt("按实际俯仰层分组后每层取 1 个", "failed", "Fibonacci 200 点几乎每点一层，maxProbes 没有约束总层数。"),
            attempt("320px 低分辨率预检 + 分位数选层 + 1080p 统一钳制", "succeeded", "核心 201 项测试、TypeScript 与生产构建通过；3DGS 真实浏览器历史轮次完成 138/138。"),
        ],
        evidence_rows=[
            evidence("录制核心回归", "test", "passed", "2026-11-29 orbit-capture core 29 files / 201 tests passed，覆盖预检上限、1080p、4D 多机位和暂停取消。", f"{FRONT}/core/trajectory.test.ts"),
            evidence("类型、Lint 与生产构建", "test", "passed", "tsc -b 通过；本次修改文件 ESLint 0 error；Vite production build 通过。", f"{FRONT}/OrbitCapturePage.tsx"),
            evidence("3DGS 真实浏览器推进", "test", "passed", "2026-11-29 前轮实测约 1 秒显示预检、约 9 秒进入正式帧，最终 138/138。", f"{FRONT}/INTEGRATION.md"),
            evidence("本轮 4D 按钮级浏览器复验", "test", "inconclusive", "当前会话 Browser 面板不可交互视口，未执行 4D 预检/暂停取消/侧视触边按钮级复验；不得以单测替代。", f"{FRONT}/INTEGRATION.md"),
        ],
        relations=[
            relation("预检与正式出帧实现", "code", path=f"{FRONT}/core/extractor.ts", relation_type="implements"),
            relation("1080p 分辨率真源", "code", path=f"{FRONT}/core/resolution.ts", relation_type="implements"),
            relation("录制参数与档案汇合点", "code", path=f"{FRONT}/OrbitCapturePage.tsx", relation_type="implements"),
            relation("核心回归测试", "test", path=f"{FRONT}/core/trajectory.test.ts", relation_type="verified_by"),
            relation("官方录制交接", "doc", path=f"{FRONT}/INTEGRATION.md", relation_type="verified_by"),
        ],
        provenance="依据 2026-11-29 当前源码、核心测试、类型检查、Lint、生产构建及前轮 3DGS 浏览器证据；本轮 4D 浏览器证据保持 inconclusive。",
    ),
    record(
        "capture-quality-audit-five-fixes", "录制核心质量复审：五项真源与生命周期缺陷闭环", "同一轮修复 Fibonacci 预检失控、4D 继承 3D 距离、4D 只看首机位、自校绕过暂停取消、输出面板与正式参数不同源，并同步 metadata/档案实际半径。",
        ["环绕录制", "3DGS 生成", "4DGS 训练", "工程规范"], kind="postmortem", priority="P0", stage="verify",
        context="用户要求分析代码质量与逻辑并修复 bug/语法错误。审查不能只跑构建，要沿开拍、预检、正式出帧、取消、导出、档案写入核对参数真源和异步生命周期。",
        acceptance="五项问题均有失败事实、根因、最终决策、回归测试和证据；正式帧与 metadata/档案使用同一实际半径；输出面板修改进入正式开拍；未完成浏览器验证明确标 inconclusive。",
        decision="新增 rigBaseDistance 隔离 3D/4D 距离；4D 自动取景改为跨机位低分辨率预检并采用最坏触边/覆盖率；withOutputOptions 在开拍前统一输出参数；onRetarget 同步 captureConfigRef 的实际半径；所有等待点统一暂停/取消语义。",
        consequences="4D 不再继承 3D radiusScale，也不会因只看首台相机而误判构图；修复只涉及前端，无数据库/API 变更；真实浏览器复验未完成前阶段保持 verify。",
        failure="1) Fibonacci 层数大于 12 时仍遍历全部层；2) 4D 使用 orbitDistance 继承 3D 半径系数；3) 4D 自校只测 m=0/c=0；4) 自校重拍不检查 paused/cancelled；5) 输出面板 options 与 recSettingsRef 快照不同步。",
        root_cause="参数真源分散在 UI 状态、冻结快照和出帧配置；自动取景缺少总采样上限、跨机位聚合和统一取消闸门；metadata/档案仍引用旧半径变量。",
        verification="补 3 项回归测试并运行核心 201 项；TypeScript、修改文件 ESLint、生产构建通过；完整前端 1355 passed/1 timeout（并发负载），App 单独重跑通过；真实 4D 浏览器复验受视口阻塞。",
        prevention="新增开拍参数必须追到冻结快照、正式出帧、metadata、档案四处；自动取景必须覆盖最坏样本并限制总调用数；所有异步循环统一取消/暂停；改半径必须同步实际值而非配置值。",
        check="搜索 orbitDistance/traj.radiusScale 在 4D 的误用；断言 onRetarget 后 captureConfigRef 与 frames/metadata 一致；输出面板改值后正式 captureFrame 收到新尺寸。",
        attempts=[
            attempt("仅做静态审查和构建", "abandoned", "无法发现参数真源和运行时生命周期问题，必须沿调用链核对并补回归测试。"),
            attempt("4D 自校保留 3D 距离公式", "failed", "3D radiusScale 会意外改变 4D 阵列距离并关闭自校。"),
            attempt("4D 只重拍首台相机", "failed", "侧视机位触边仍可能提示成功。"),
            attempt("跨机位低分辨率预检 + 最坏样本决策", "succeeded", "新增侧视触边回归测试，正式帧使用验证后的距离。"),
            attempt("统一输出参数与实际半径写回", "succeeded", "类型检查及 201 项核心测试通过；浏览器复验尚未完成。"),
        ],
        evidence_rows=[
            evidence("五项修复核心回归", "test", "passed", "29 files / 201 tests passed；新增 Fibonacci 上限、4D 侧视触边、4D 预检暂停取消测试。", f"{FRONT}/core/trajectory.test.ts"),
            evidence("完整前端测试", "test", "inconclusive", "1355 passed、11 skipped、1 failed；唯一失败为并发负载下 App 导入超过 120s，单独重跑 44.6s 通过，不改测试阈值掩盖。", "src/web-frontend/src/__tests__/App.test.tsx"),
            evidence("全量 Lint", "test", "inconclusive", "2 个既有错误位于 _patch-scenejson.mjs 与 answerCache.ts；本次修改文件 0 error、14 条既有 Hook warning。", "src/web-frontend/_patch-scenejson.mjs"),
            evidence("真实 4D 浏览器复验", "test", "inconclusive", "当前会话 Browser 面板未提供可交互视口，未执行按钮级验证；不能标 passed。", f"{FRONT}/INTEGRATION.md"),
        ],
        relations=[
            relation("录制核心实现", "code", path=f"{FRONT}/core/extractor.ts", relation_type="implements"),
            relation("开拍与档案汇合点", "code", path=f"{FRONT}/OrbitCapturePage.tsx", relation_type="implements"),
            relation("质量回归测试", "test", path=f"{FRONT}/core/trajectory.test.ts", relation_type="verified_by"),
            relation("官方交接与验证边界", "doc", path=f"{FRONT}/INTEGRATION.md", relation_type="verified_by"),
            relation("数据库零变更说明", "doc", path=f"{FRONT}/DB-CHANGES.md", relation_type="implements"),
        ],
        provenance="依据 2026-11-29 代码审查、实际测试输出与浏览器工具返回；未把意图、代码存在或并发超时后的单测通过冒充真实 UI 验收。",
    ),
    record(
        "capture-quality-audit-lifecycle", "录制质量复审：在途取消、真实半径与并发生命周期闭环", "第一轮五项修复后继续两轮独立复审，修复高瘦资产预检信息丢失、在途帧无法取消、3D/4D 实际半径回写、输出快照与重录竞态，并堵住永不返回的 GPU/编码等待。",
        ["环绕录制", "3DGS 生成", "4DGS 训练", "工程规范"], kind="postmortem", priority="P0", stage="verify",
        context="用户要求分析代码质量逻辑并修复 bug/语法错误。首轮修复通过核心门禁后，仍须沿真实异步调用链复审，不能把静态检查和纯函数通过当作 WebGL 生命周期正确。",
        acceptance="十一类缺陷/史册增量风险均有失败事实、根因、决策和回归；取消永不返回的等待能立即释放；迟到 GPU/编码任务不能污染下一帧；极小模型实际位姿与档案半径一致；4D 不继承 3D radiusScale；输出参数和重录锁写入冻结快照；种子只追加缺失历史且不覆写人工字段；未完成的真实 4D UI 验证保持 inconclusive。",
        decision="预检保留完整质量样本并按高瘦资产选最坏样本；captureFrame 全链路接收 signal；新增 waitForCaptureTask 可取消竞速与 viewport generation token；每帧克隆出帧相机，迟到 Spark 渲染/观察重绘失效；尺寸变化的 RT 等串行队列空闲后释放；正式帧后的缩略图 toBlob 也接入同一可取消等待；retargetPoses 按真实距离缩放；rigBaseDistance 提取为共享纯函数；开拍使用 captureBusyRef 同步锁，setOptions 同步 recSettingsRef，onRetarget 同步冻结实际半径；历史种子对既有记录只按稳定 ID 追加缺失子记录并复验门禁，不覆写人工字段。",
        consequences="取消不再被无法强制中止的 Spark/canvas.toBlob 永久阻塞，但迟到任务仍占用既有 GPU/编码资源，不能假称物理中止；共享场景与 RT 仍须由串行队列和 token 共同保护；业务数据库/API 零变更，真实浏览器复验未完成前保持 verify。",
        failure="1) 3D 预检把完整质量压成 cover/edge 两个值，高瘦资产豁免失效；2) 仅在循环前检查 cancelled，无法中断在途 captureFrame；3) 3D onRetarget 未同步 captureTrajRef/config/档案半径；4) 4D 回写使用 orbitDistance 且引用旧 rig 闭包；5) setOptions 未同步 recSettingsRef；6) React state 锁与延迟重录存在竞态；7) Spark/toBlob 永不返回时布尔取消仍永久等待；8) retargetPoses 的 0.02m 下限截断极小模型；9) 4D 距离测试无法捕获旧公式和低覆盖缩放；10) 正式帧后的缩略图 toBlob 仍在不可取消等待中；11) 历史种子对既有记录直接跳过，后续试错与证据无法补入史册。",
        root_cause="状态真源分散于 UI state、ref、冻结快照和异步闭包；取消只覆盖循环边界而未覆盖不可强制中止的异步任务；WebGL 共享 RT/场景缺少代际隔离；距离配置值与实际机位值混用；测试没有覆盖永不返回 Promise、极小尺度和 4D 距离纯函数；史册种子把幂等误解为整条跳过，没有区分人工字段保护与新增历史追加。",
        verification="运行 orbit-capture 全模块测试，包含永不返回等待取消、正常 void 完成、极小半径、4D 距离真源、低覆盖平方根缩放、3D/4D 在途取消、缩略图编码永不返回取消；重跑 tsc -b、修改文件 ESLint、Vite production build；种子契约覆盖人工字段保护、稳定 ID 追加、序号和幂等；完整前端结果单独留档；真实 4D 按钮级复验因 Browser 视口不可用未执行。",
        prevention="不可强制中止的异步任务必须提供可取消等待和代际 token；取消检查要覆盖 GPU 队列、读回、编码、缩略图编码和观察重绘，不能只在循环外；配置值、实际位姿值、metadata/档案值必须同源；所有开拍入口共用同步锁；距离与缩放逻辑抽纯函数并覆盖极小值和负向路径；共享 RT 必须在队列空闲后释放；历史种子必须区分人工字段与稳定 ID 子记录，只追加缺失历史并复跑门禁。",
        check="断言 waitForCaptureTask(never, signal) 取消后返回 null 且 Promise.resolve(void) 返回 undefined；在途 captureFrame 取消后不解码不写帧；比较 frames.pose 与 captureConfigRef/metadata 半径；4D 手动半径优先且不读 3D radiusScale；改输出面板后重开录制弹框与正式出帧一致；连续双击开拍只产生一轮任务。",
        attempts=[
            attempt("首轮五项修复后直接认为生命周期已闭环", "abandoned", "独立复审仍发现六类状态真源与在途取消问题，构建通过不能证明运行时不变量。"),
            attempt("3D 预检只传 coverMin/edgeWorst", "failed", "高瘦人物 bbox 比例和 heightFill 丢失，低面积覆盖时被错误拉近。"),
            attempt("只在 captureFrame 循环外检查 cancelled", "failed", "GPU 队列或 canvas.toBlob 在途时取消仍要等待原任务结束。"),
            attempt("3D 自动取景只改 UI 轨迹", "failed", "正式出帧、captureTrajRef 与档案可能使用不同半径。"),
            attempt("4D 自动取景继续用 orbitDistance 和实时 rig 闭包", "failed", "继承 3D radiusScale，异步档案写入还可能读取用户后来修改的配置。"),
            attempt("仅同步 options state，不同步 recSettingsRef", "failed", "重开录制弹框或保存后回退旧输出参数。"),
            attempt("仅用 recording state 防重复开拍", "failed", "React 提交前连续点击与延迟重录可能并发启动两轮。"),
            attempt("仅用 cancelled boolean 等待 Spark/toBlob", "failed", "底层 Promise 永不返回时外层仍永久挂起。"),
            attempt("自动取景距离统一钳到 0.02m", "failed", "极小模型 0.01m 缩放后仍变 0.02m，位姿与档案 base×factor 不一致。"),
            attempt("可取消竞速 + generation token + 实际半径真源 + 同步锁", "succeeded", "30 files / 213 tests、TypeScript、修改文件 ESLint 0 error、生产构建通过；真实 4D UI 仍待复验。"),
            attempt("正式帧 captureFrame 已可取消便认为整帧异步链已闭环", "failed", "第三轮继续发现正式帧后的缩略图 canvas.toBlob 也可能永不返回，取消后仍卡在 shoot。"),
            attempt("缩略图编码接入 waitForCaptureTask 并在返回后复查 signal", "succeeded", "新增永不返回 toBlob 的负向回归，取消后立即返回空帧、关闭 bitmap 且不创建半成品 objectURL；focused 18 tests passed。"),
            attempt("历史种子对既有记录直接 skipped 并 continue", "failed", "后续复审新增的缩略图试错与证据无法补入已存在记录，史册会静默丢失新事实。"),
            attempt("稳定 UUID 只追加缺失子记录并复跑真实阶段门禁", "succeeded", "隔离测试证明人工字段不变、序号不冲突、重复执行 added=0；真实库增量导入与复跑幂等均通过。"),
        ],
        evidence_rows=[
            evidence("录制模块全量回归", "test", "passed", "2026-11-29 orbit-capture 30 files / 213 tests passed，覆盖预检、1080p、4D、取消竞态、真实距离和既有录制链路。", f"{FRONT}/core/trajectory.test.ts"),
            evidence("类型、Lint 与生产构建", "test", "passed", "tsc -b 通过；5 个修改文件 ESLint 0 error、15 条既有 warning；Vite production build 通过。", f"{FRONT}/CaptureViewport.tsx"),
            evidence("完整前端测试", "test", "passed", "2026-11-29 完整前端 145 files passed / 2 skipped，1363 tests passed / 11 skipped，耗时 158.16s；原始日志留存，未调整测试阈值。", "src/web-frontend/src/__tests__/App.test.tsx"),
            evidence("真实 4D 按钮级浏览器复验", "test", "inconclusive", "当前会话 Browser 面板未提供可交互视口，未执行 4D 预检/侧视触边/暂停取消/实际出帧按钮级复验。", f"{FRONT}/INTEGRATION.md"),
            evidence("数据库零变更与回滚边界", "document", "passed", "本轮仅前端与经验种子变更，无业务表、字段、接口或迁移；回滚范围和手工历史保护已记录。", f"{FRONT}/DB-CHANGES.md"),
            evidence("缩略图永不返回取消负向回归", "test", "passed", "2026-11-29 新增 toBlob 永不回调场景；取消立即释放、bitmap close 一次且 createObjectURL 未调用；focused trajectory 18 tests passed。", f"{FRONT}/core/trajectory.test.ts"),
            evidence("历史种子增量保护与真实库幂等", "test", "passed", "5 项种子测试通过，覆盖人工字段不变、缺失子记录追加、序号与重复执行；真实库首次 updated=2、复跑 updated=0/skipped=44，integrity_check=ok。", "backend/tests/test_dev_knowledge_seed.py"),
            evidence("最终前端全量复跑与构建", "test", "passed", "2026-11-29 无并发负载复跑 145 files passed / 2 skipped、1364 tests passed / 11 skipped，112.64s；tsc -b、修改文件 ESLint 0 error、Vite build 46.30s 均通过。", ".workbuddy/capture-quality-full-vitest-thumbnail-final-20261129.log"),
        ],
        relations=[
            relation("首轮五项质量修复", "item", item="capture-quality-audit-five-fixes", relation_type="related"),
            relation("预检性能与 1080p 标准", "item", item="capture-preflight-1080p", relation_type="related"),
            relation("可取消等待与采集实现", "code", path=f"{FRONT}/core/extractor.ts", relation_type="implements"),
            relation("WebGL 出帧与代际隔离", "code", path=f"{FRONT}/CaptureViewport.tsx", relation_type="implements"),
            relation("4D 距离纯函数", "code", path=f"{FRONT}/core/trajectory.ts", relation_type="implements"),
            relation("开拍快照与实际半径汇合点", "code", path=f"{FRONT}/OrbitCapturePage.tsx", relation_type="implements"),
            relation("质量回归测试", "test", path=f"{FRONT}/core/trajectory.test.ts", relation_type="verified_by"),
            relation("官方交接与验证边界", "doc", path=f"{FRONT}/INTEGRATION.md", relation_type="verified_by"),
        ],
        provenance="依据 2026-11-29 第二轮/第三轮独立复审、当前源码与实际门禁输出；保留首轮记录不覆写，未完成的浏览器验证明确记 inconclusive。",
    ),
]

ORBIT_FEATURE_CLOSURE = {
    "key": "feature:orbit-capture",
    "title": "3D/4D 环绕录制棚 · 功能开发闭环",
    "decision": (
        "录制能力采用 3D 静物环绕与 4D 固定多机位时间采样双模式：轨迹、层数与帧数共用纯函数真源；"
        "自动取景使用有界低分辨率预检并与正式出帧分离；正式帧统一执行 1080p 短边硬门槛；"
        "GPU 队列、读回、编码与缩略图等待全部接入可取消竞速和 generation token；"
        "开拍参数冻结为单一快照，实际相机半径同步写入 metadata 与档案；"
        "功能清单自动关联前端、API、数据模型、测试、文档和官方仓库，业务页徽标深链回本任务。"
    ),
    "consequences": (
        "3DGS 自动取景、1080p 正式帧、取消与真实半径已有自动化和真实浏览器证据；"
        "4D 表示固定多机位动态素材采集，不等于端到端 4DGS 训练验收；"
        "真实 4D 预检、侧视触边、暂停取消和实际出帧按钮级复验仍未完成，因此阶段保持 verify。"
    ),
    "attempts": [
        attempt("自动取景直接复用正式全分辨率 SSAA", "failed", "3DGS 开拍后相机十余秒不动，预检成本与正式训练画质被混在同一链路。"),
        attempt("仅统一页面层数与导出估算", "failed", "仍存在 4D 继承 3D 半径、自校只看首机位和异步取消不完整等真源问题。"),
        attempt("有界低分辨率预检 + 1080p 统一出口 + 跨机位最坏样本", "succeeded", "预检性能、正式帧分辨率和 4D 构图决策形成独立且可回归的边界。"),
        attempt("可取消等待 + generation token + 同步开拍锁 + 实际半径真源", "succeeded", "在途 GPU/编码/缩略图等待可释放，迟到任务不污染下一帧，metadata 与档案使用实际位姿。"),
        attempt("真实 4D 浏览器按钮级复验", "inconclusive", "当前内置浏览器缺少可交互视口，未执行 4D 预检、侧视触边、暂停取消和实际出帧复验。"),
    ],
    "evidence": [
        evidence("录制模块全量回归", "test", "passed", "2026-11-29 orbit-capture 30 files / 214 tests passed，覆盖预检上限、1080p、4D 距离、在途取消和缩略图永不返回负向回归。", ".workbuddy/capture-quality-module-thumbnail-20261129.log"),
        evidence("完整前端测试、类型检查与生产构建", "test", "passed", "2026-11-29 无并发负载复跑 145 files passed / 2 skipped、1364 tests passed / 11 skipped；tsc -b 与 Vite build 通过。", ".workbuddy/capture-quality-full-vitest-thumbnail-final-20261129.log"),
        evidence("3DGS 真实浏览器 138/138", "test", "passed", "前轮真实浏览器确认预检反馈、约 9 秒进入正式帧并完成 138/138；本轮结构快照再次确认闭环徽标与开始录制控件存在。", f"{FRONT}/INTEGRATION.md"),
        evidence("真实 4D 按钮级浏览器复验", "test", "inconclusive", "当前会话 Browser 面板未提供可交互视口，未执行按钮级验证，不能以单测替代。", f"{FRONT}/INTEGRATION.md"),
        evidence("真实库菜单、资产与完整性审计", "document", "passed", "两个菜单为同级可见项；录制/高斯功能任务和六类资产存在；SQLite integrity_check=ok。", ".workbuddy/dev-knowledge-final-state-audit-20261129.json"),
    ],
    "relations": [
        relation("预检性能与 1080p 标准", "item", item="capture-preflight-1080p", relation_type="related"),
        relation("录制核心质量复审", "item", item="capture-quality-audit-five-fixes", relation_type="related"),
        relation("录制生命周期与史册增量复审", "item", item="capture-quality-audit-lifecycle", relation_type="related"),
    ],
    "provenance": "依据 2026-11-29 当前源码、真实测试日志、3DGS 前轮浏览器证据和真实库审计；4D 真机边界保持未验证。",
}

OFFICIAL_REPOS = [
    ("spark", "Spark", "https://github.com/sparkjsdev/spark", "前端高斯渲染；当前锁定 2.2.0。", "spark-calibration"),
    ("opensplat", "OpenSplat", "https://github.com/pierotofy/OpenSplat", "3DGS 训练与 known_poses 扩展。", "known-poses-contract"),
    ("gaussian-splatting", "3D Gaussian Splatting", "https://github.com/graphdeco-inria/gaussian-splatting", "3DGS 原始训练参考。", "4dgs-capability-boundary"),
    ("4dgaussians", "4DGaussians", "https://github.com/hustvl/4DGaussians", "4DGS 动态高斯参考；未完成端到端验收。", "4dgs-capability-boundary"),
    ("gsplat", "gsplat", "https://github.com/nerfstudio-project/gsplat", "可扩展高斯训练库；作为候选而非已采纳依赖。", "cpu-first-run-cost"),
    ("colmap", "COLMAP", "https://github.com/colmap/colmap", "位姿/稀疏重建与 bin 契约参考；known_poses 路线跳过其匹配。", "known-poses-contract"),
    ("supersplat", "SuperSplat", "https://github.com/playcanvas/supersplat", "高斯查看/编辑参考；未宣称已集成全部能力。", "spark-calibration"),
    ("splat-transform", "splat-transform", "https://github.com/playcanvas/splat-transform", "高斯格式转换参考；许可证与产物兼容性仍需逐版本核验。", "spark-calibration"),
]

for repo_key, name, url, usage, linked in OFFICIAL_REPOS:
    RECORDS.append(record(
        f"official-{repo_key}", f"官方开源入口：{name}", usage,
        ["开源与插件", "工程规范"], kind="plugin", priority="P2", stage="decision",
        context=f"评估 {name} 在录制、训练、转换或预览链路中的可复用能力。",
        acceptance="记录官方入口、用途、接入状态、许可证、版本兼容、安全审查和验证证据；未完成前不得标 reuse。",
        decision=f"登记官方仓库 {url} 作为技术候选/参考；当前不把候选入口当作已通过的生产依赖。",
        consequences="许可证、版本、安全和兼容性仍需专项核验；历史使用关系见关联经验。",
        verification="逐项核对 LICENSE、release/tag、依赖许可、构建与运行验证；保留正反对照。",
        prevention="只引用核验过的官方 URL；禁止把 GitHub star 数或仓库存在当技术适配通过。",
        check="reuse 前必须具备 passed 证据和防范规则。",
        attempts=[attempt("官方仓库能力调研", "inconclusive", "仅确认官方入口和潜在用途，未完成许可/兼容/安全验收。", url)],
        evidence_rows=[evidence("官方入口登记", "document", "inconclusive", "已核验 URL；技术、许可证与安全评估未完成，不记 passed。", url)],
        relations=[relation(f"{name} 官方仓库", "repo", url=url, relation_type="uses_plugin"), relation("相关开发经验", "item", item=linked)],
        provenance="2026-11-25 历史证据整理；候选状态，非生产采纳结论。",
    ))


async def load_item(db, item_id: str) -> DevItem:
    result = await db.execute(select(DevItem).where(DevItem.id == item_id).options(
        selectinload(DevItem.attempts), selectinload(DevItem.evidence),
        selectinload(DevItem.relations), selectinload(DevItem.comments),
    ))
    return result.scalar_one()


async def append_missing_history(db, item_id: str, data: dict) -> int:
    """只追加种子新增且稳定 ID 唯一的子记录，绝不覆写人工修订字段。"""
    row = await load_item(db, item_id)
    attempt_ids = {child.id for child in row.attempts}
    evidence_ids = {child.id for child in row.evidence}
    relation_ids = {child.id for child in row.relations}
    comment_ids = {child.id for child in row.comments}
    added = 0
    next_sequence = max((child.sequence for child in row.attempts), default=0) + 1
    for index, source in enumerate(data["attempts"], 1):
        child_id = stable(f"{data['key']}:attempt:{index}")
        if child_id in attempt_ids:
            continue
        row.attempts.append(DevAttempt(
            id=child_id, item_id=item_id, sequence=next_sequence,
            approach=source["approach"], outcome=source["outcome"],
            observation=source["observation"], evidence_uri=source["source"], created_by=ACTOR,
        ))
        next_sequence += 1
        added += 1
    for index, source in enumerate(data["evidence"], 1):
        child_id = stable(f"{data['key']}:evidence:{index}")
        if child_id in evidence_ids:
            continue
        row.evidence.append(DevEvidence(
            id=child_id, item_id=item_id,
            title=source["title"], kind=source["kind"], location=source["source"],
            summary=source["summary"], result=source["result"], created_by=ACTOR,
        ))
        added += 1
    for index, source in enumerate(data["relations"], 1):
        child_id = stable(f"{data['key']}:relation:{index}")
        if child_id in relation_ids:
            continue
        target_item_id = stable(f"item:{source['item']}") if source["item"] else None
        row.relations.append(DevRelation(
            id=child_id, item_id=item_id,
            target_item_id=target_item_id, relation_type=source["relation_type"],
            target_type=source["target_type"], title=source["title"], url=source["url"],
            metadata_json={"path": source.get("path", ""), "lines": source.get("lines", "")},
        ))
        added += 1
    comment_id = stable(f"{data['key']}:provenance")
    if comment_id not in comment_ids:
        row.comments.append(DevComment(
            id=comment_id, item_id=item_id, created_by=ACTOR,
            content=f"历史导入来源：{data['provenance']}\n证据判定口径：只有明确覆盖验收项的测试/日志/报告才记 passed；未运行、环境阻塞或证据不足记 inconclusive/failed。",
        ))
        added += 1
    await db.flush()
    errors = stage_errors(row, row.stage)
    if errors:
        raise ValueError(f"增量导入后 {row.title} 阶段 {row.stage} 门禁失败: {errors}")
    if added:
        row.updated_at = datetime.now(timezone.utc)
        await db.flush()
    return added


async def seed_orbit_feature_closure(db, project: DevProject) -> bool:
    """把已核验的录制历史汇总到自动功能任务；仅对未人工修订的 scope 任务推进到 verify。"""
    row = (await db.execute(select(DevItem).where(
        DevItem.feature_key == "orbit-capture"
    ).options(
        selectinload(DevItem.attempts), selectinload(DevItem.evidence),
        selectinload(DevItem.relations), selectinload(DevItem.comments),
    ))).scalar_one_or_none()
    if row is None:
        raise RuntimeError("请先执行 seed_dev_knowledge_features.py 创建 orbit-capture 功能任务")
    if row.project_id != project.id:
        raise ValueError("orbit-capture 功能任务不属于 orbit-gaussian 项目")

    pristine_scope = row.stage == "scope" and not row.decision.strip() and not row.attempts and not row.evidence
    added = await append_missing_history(db, row.id, ORBIT_FEATURE_CLOSURE)
    changed = added > 0
    if pristine_scope:
        if not row.decision.strip():
            row.decision = ORBIT_FEATURE_CLOSURE["decision"]
            row.consequences = ORBIT_FEATURE_CLOSURE["consequences"]
            changed = True
        errors = stage_errors(row, "verify")
        if errors:
            raise ValueError(f"orbit-capture 功能闭环进入 verify 门禁失败: {errors}")
        row.stage = "verify"
        row.version += 1
        db.add(DevActivity(
            id=stable("feature:orbit-capture:activity:closure"),
            item_id=row.id, event_type="feature_closure_seeded",
            from_stage="scope", to_stage="verify", actor=ACTOR,
            detail={
                "seed_version": 2,
                "attempt_count": len(ORBIT_FEATURE_CLOSURE["attempts"]),
                "evidence_count": len(ORBIT_FEATURE_CLOSURE["evidence"]),
                "unverified": "真实 4D 浏览器按钮级复验",
            },
        ))
        changed = True
    if changed:
        row.updated_at = datetime.now(timezone.utc)
        await db.flush()
    return changed


async def seed() -> dict:
    engine = create_async_engine(settings.DATABASE_URL, echo=False)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    created = 0
    skipped = 0
    updated = 0
    feature_closure_updated = False
    try:
        async with sessions() as db:
            project = (await db.execute(select(DevProject).where(DevProject.key == "orbit-gaussian"))).scalar_one_or_none()
            if project is None:
                raise RuntimeError("请先创建 key=orbit-gaussian 的项目；种子不会隐式创建重复项目")
            tag_names = [
                "环绕录制", "3DGS 生成", "4DGS 训练", "转换与预览", "工程规范", "开源与插件",
                "跨设备持久化", "知天下与预览", "引擎与退修", "数字舞台", "媒体导出",
            ]
            tag_rows = list((await db.execute(select(DevTag).where(DevTag.project_id == project.id))).scalars())
            by_name = {row.name: row for row in tag_rows}
            for name in tag_names:
                if name not in by_name:
                    row = DevTag(id=stable(f"tag:{name}"), project_id=project.id, name=name, color="blue")
                    db.add(row)
                    by_name[name] = row
            await db.flush()

            for data in RECORDS:
                item_id = stable(f"item:{data['key']}")
                existing = (await db.execute(select(DevItem).where(DevItem.id == item_id))).scalar_one_or_none()
                if existing is not None:
                    # 历史记录只做加法：不覆写人工修订过的标题/决策/失败事实，只补种子新增且稳定 ID 唯一的试错、证据与关联。
                    added = await append_missing_history(db, item_id, data)
                    if added:
                        updated += 1
                    else:
                        skipped += 1
                    continue
                missing_tags = [name for name in data["tags"] if name not in by_name]
                if missing_tags:
                    raise ValueError(f"{data['key']} 缺少标签: {missing_tags}")
                row = DevItem(
                    id=item_id, project_id=project.id, title=data["title"], summary=data["summary"],
                    kind=data["kind"], priority=data["priority"], stage="scope", owner=data["owner"],
                    context=data["context"], acceptance_criteria=data["acceptance_criteria"],
                    failure_facts=data["failure_facts"], root_cause=data["root_cause"],
                    decision=data["decision"], consequences=data["consequences"],
                    verification_plan=data["verification_plan"], prevention_rule=data["prevention_rule"],
                    prevention_check=data["prevention_check"], created_by=ACTOR,
                    tags=[by_name[name] for name in data["tags"]],
                    attempts=[], evidence=[], relations=[], comments=[], activities=[],
                )
                db.add(row)
                await db.flush()
                await db.refresh(row, ["number"])
                for index, source in enumerate(data["attempts"], 1):
                    row.attempts.append(DevAttempt(
                        id=stable(f"{data['key']}:attempt:{index}"), item_id=item_id, sequence=index,
                        approach=source["approach"], outcome=source["outcome"],
                        observation=source["observation"], evidence_uri=source["source"], created_by=ACTOR,
                    ))
                for index, source in enumerate(data["evidence"], 1):
                    row.evidence.append(DevEvidence(
                        id=stable(f"{data['key']}:evidence:{index}"), item_id=item_id,
                        title=source["title"], kind=source["kind"], location=source["source"],
                        summary=source["summary"], result=source["result"], created_by=ACTOR,
                    ))
                for index, source in enumerate(data["relations"], 1):
                    target_item_id = stable(f"item:{source['item']}") if source["item"] else None
                    row.relations.append(DevRelation(
                        id=stable(f"{data['key']}:relation:{index}"), item_id=item_id,
                        target_item_id=target_item_id, relation_type=source["relation_type"],
                        target_type=source["target_type"], title=source["title"], url=source["url"],
                        metadata_json={"path": source.get("path", ""), "lines": source.get("lines", "")},
                    ))
                row.comments.append(DevComment(
                    id=stable(f"{data['key']}:provenance"), item_id=item_id, created_by=ACTOR,
                    content=f"历史导入来源：{data['provenance']}\n证据判定口径：只有明确覆盖验收项的测试/日志/报告才记 passed；未运行、环境阻塞或证据不足记 inconclusive/failed。",
                ))
                row.activities.append(DevActivity(
                    id=stable(f"{data['key']}:activity:seed"), item_id=item_id,
                    event_type="history_imported", from_stage="scope", to_stage=data["stage"],
                    actor=ACTOR, detail={"seed_version": 1, "evidence_count": len(data["evidence"]), "provenance": data["provenance"]},
                ))
                await db.flush()
                errors = stage_errors(row, data["stage"])
                if errors:
                    raise ValueError(f"{data['key']} 阶段 {data['stage']} 门禁失败: {errors}")
                row.stage = data["stage"]
                created += 1

            for data in RECORDS:
                row = await load_item(db, stable(f"item:{data['key']}"))
                errors = stage_errors(row, row.stage)
                if errors:
                    raise ValueError(f"导入后 {row.title} 门禁失败: {errors}")

            feature_closure_updated = await seed_orbit_feature_closure(db, project)

            if created or updated or feature_closure_updated:
                project.updated_at = datetime.now(timezone.utc)
                db.add(AuditLog(
                    user_id=None, username=ACTOR, action="history_import",
                    target_type="dev_knowledge", target_id=str(project.id), target_name=project.name,
                    status="success", detail=json.dumps({"created": created, "updated": updated, "skipped": skipped, "records": len(RECORDS), "feature_closure_updated": feature_closure_updated}, ensure_ascii=False),
                ))
            await db.commit()
            summary = {"project": project.name, "records": len(RECORDS), "created": created, "updated": updated, "skipped": skipped, "feature_closure_updated": feature_closure_updated}
            log.info("历史经验导入完成: %s", summary)
            return summary
    finally:
        await engine.dispose()


async def main() -> None:
    print(json.dumps(await seed(), ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
