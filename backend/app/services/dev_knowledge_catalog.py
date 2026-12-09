"""内置功能清单：页面、数据、API、测试、文档与官方技术资产的单一真源。"""
from app.services.dev_knowledge_features import FeatureAsset, FeatureManifest

ORBIT = "src/web-frontend/src/admin/modules/hongyang/orbit-capture"
OPENSPLAT = "src/web-frontend/src/admin/modules/opensplat"
GAUSSIAN_SPEC = "docs/04-开发文档/官方规范/生成高斯界面与OpenSplat引擎升级规范-v1.0.md"

FEATURE_MANIFESTS: dict[str, FeatureManifest] = {
    "orbit-capture": FeatureManifest(
        key="orbit-capture",
        title="3D/4D 环绕录制棚",
        summary="从模型加载、轨迹规划、3D/4D 抽帧、素材评级到跨设备档案保存的完整采集闭环。",
        project_key="orbit-gaussian",
        project_name="录制与生成高斯系列",
        route="/admin/media/orbit-capture",
        manifest_version="2026-11-25.1",
        tags=("环绕录制", "4DGS 训练", "功能闭环"),
        required_assets=("frontend", "backend_api", "data_model", "test", "doc", "repo"),
        assets=(
            FeatureAsset("frontend", "录制棚主页面", "frontend", "code", path=f"{ORBIT}/OrbitCapturePage.tsx", symbol="OrbitCapturePage"),
            FeatureAsset("trajectory", "轨迹与层数计算真源", "frontend", "code", path=f"{ORBIT}/core/trajectory.ts", symbol="effectiveTiers"),
            FeatureAsset("orbit-api", "录制档案与用户状态 API", "backend_api", "code", path="backend/app/api/v1/orbit_capture.py", symbol="list_profiles/upsert_profile/get_state/save_state"),
            FeatureAsset("orbit-models", "录制档案与用户状态数据表", "data_model", "code", path="backend/app/models/orbit_capture.py", symbol="OrbitCaptureProfile/OrbitCaptureUserState"),
            FeatureAsset("orbit-api-test", "录制持久化接口测试", "test", "test", path="backend/tests/test_orbit_capture.py", relation_type="verified_by"),
            FeatureAsset("trajectory-test", "轨迹与训练等级前端测试", "test", "test", path=f"{ORBIT}/core/trajectory.test.ts", relation_type="verified_by"),
            FeatureAsset("training-grade-test", "ZIP 训练等级往返测试", "test", "test", path=f"{ORBIT}/core/trainingGradeZip.test.ts", relation_type="verified_by"),
            FeatureAsset("integration-doc", "录制棚官方集成说明", "doc", "doc", path=f"{ORBIT}/INTEGRATION.md"),
            FeatureAsset("db-doc", "录制棚数据表变更说明", "doc", "doc", path=f"{ORBIT}/DB-CHANGES.md"),
            FeatureAsset("spark", "Spark 高斯渲染官方仓库", "repo", "repo", url="https://github.com/sparkjsdev/spark", relation_type="uses_plugin"),
            FeatureAsset("4dgs", "4DGaussians 官方仓库", "repo", "repo", url="https://github.com/hustvl/4DGaussians", relation_type="uses_plugin"),
            FeatureAsset("4d-prepare-script", "4D 训练数据准备脚本（统一入口：逐帧交付预处理）", "script", "script", path="scripts/prepare_4d_training.py"),
            FeatureAsset("4d-bundle-script", "4D 交付打包脚本（统一入口：官方交付命名打包）", "script", "script", path="scripts/bundle_4d_training.py"),
        ),
        acceptance=(
            "录制路由可访问，页面显示功能闭环徽章并可深链回对应经验项。",
            "轨迹、层数、帧数、导出 metadata 使用同一计算真源，3D/4D 正负例回归通过。",
            "orbit_capture_profiles 与 orbit_capture_user_state 的 API、用户隔离和乐观锁契约有测试证据。",
            "前端、API、数据表、测试、文档和官方仓库关联全部由功能清单自动 provision。",
        ),
        verification=(
            "运行 backend/tests/test_orbit_capture.py 与 dev-knowledge 隔离数据库测试。",
            "运行 trajectory、trainingGradeZip 等前端聚焦测试、TypeScript 检查和生产构建。",
            "真实浏览器验证录制页徽章、经验库深链、四列看板和详情抽屉。",
            "连续两次执行功能清单同步，第二次必须 created=0、relations_added=0。",
        ),
        prevention_rule="新增录制能力必须同时更新功能清单、轨迹真源、导出 metadata 和回归测试；禁止只改页面文案或另写一套层数/取景公式。",
        prevention_check="合并前核对 required_assets 全部 linked，并确认有效运动、完整覆盖、用户隔离和 ZIP 往返门禁。",
    ),
    "gaussian-generation": FeatureManifest(
        key="gaussian-generation",
        title="高斯生成与 OpenSplat 训练",
        summary="图片/视频/录制包导入、COLMAP 或 known_poses 初始化、OpenSplat 初训与精修、任务状态和模型产物的完整生成闭环。",
        project_key="orbit-gaussian",
        project_name="录制与生成高斯系列",
        route="/admin/opensplat/generation",
        manifest_version="2026-11-25.1",
        tags=("3DGS 生成", "OpenSplat", "功能闭环"),
        required_assets=("frontend", "backend_api", "data_model", "test", "doc", "repo"),
        assets=(
            FeatureAsset("frontend", "高斯生成主页面", "frontend", "code", path=f"{OPENSPLAT}/OpenSplatPage.tsx", symbol="OpenSplatGeneration"),
            FeatureAsset("generation-tabs", "生成、模型列表与日志页签", "frontend", "code", path=f"{OPENSPLAT}/OpenSplatTabs.tsx", symbol="OpenSplatTabs"),
            FeatureAsset("generation-api", "上传、训练、精修与录制包导入 API", "backend_api", "code", path="backend/app/api/v1/generation.py", symbol="opensplat_generate/opensplat_refine/opensplat_import_frames"),
            FeatureAsset("task-api", "训练任务状态、列表、日志与取消 API", "backend_api", "code", path="backend/app/api/v1/experimental.py", symbol="get_task_status/list_tasks/get_task_log/cancel_task"),
            FeatureAsset("task-model", "OpenSplat 训练任务数据表", "data_model", "code", path="backend/app/models/opensplat_task.py", symbol="OpenSplatTask"),
            FeatureAsset("known-poses-test", "known_poses COLMAP 字节契约测试", "test", "test", path="backend/tests/test_known_poses.py", relation_type="verified_by"),
            FeatureAsset("generation-spec", "生成高斯界面与引擎升级规范", "doc", "doc", path=GAUSSIAN_SPEC),
            FeatureAsset("training-loop-doc", "录制到训练闭环说明", "doc", "doc", path="docs/04-开发文档/录制到训练闭环-openSplat-CPU.md"),
            FeatureAsset("opensplat", "OpenSplat 官方仓库", "repo", "repo", url="https://github.com/pierotofy/OpenSplat", relation_type="uses_plugin"),
            FeatureAsset("colmap", "COLMAP 官方仓库", "repo", "repo", url="https://github.com/colmap/colmap", relation_type="uses_plugin"),
            FeatureAsset("4dgs", "4DGaussians 官方仓库", "repo", "repo", url="https://github.com/hustvl/4DGaussians", relation_type="uses_plugin"),
            FeatureAsset("train-driver-script", "训练总驱动脚本（统一入口：CPU/WSL 训练全流程，录制训练闭环 R1~R7 溯源配方）", "script", "script", path="scripts/train_cpu_from_import.py"),
            FeatureAsset("train-enqueue-script", "训练批量入队脚本（统一入口：A-B 实验多包串行队列）", "script", "script", path="scripts/enqueue_5packs.py"),
        ),
        acceptance=(
            "生成路由可访问，页面显示功能闭环徽章并可深链回对应经验项。",
            "上传、录制包导入、初训、精修、任务状态和产物边界在页面与 API 契约中一致。",
            "OpenSplatTask 是任务进度权威真源；known_poses 坐标与 COLMAP 字节契约有独立测试。",
            "前端、API、数据表、测试、文档和官方仓库关联全部由功能清单自动 provision。",
        ),
        verification=(
            "运行 dev-knowledge 隔离数据库测试与 known_poses 契约测试；缺依赖时标 inconclusive，不伪记 passed。",
            "运行前端聚焦测试、TypeScript 检查和生产构建。",
            "真实浏览器验证生成页徽章、经验库深链和功能清单同步弹窗。",
            "连续两次执行功能清单同步，第二次必须 created=0、relations_added=0。",
        ),
        prevention_rule="训练入口必须区分素材可导出、任务已启动和模型已验证；known_poses 只解决初始化，长训练必须先提交分阶段预算，禁止用配置时长冒充有效运动。",
        prevention_check="合并前核对 required_assets 全部 linked、任务真源、坐标 roundtrip、停止条件和真实产物证据。",
    ),
}
