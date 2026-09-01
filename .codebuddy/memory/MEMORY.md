# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 每次会话先读本文件 + 最新 daily log + 总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`。
> 结束前在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」并 `git add .codebuddy/memory/ && git commit`。

## 技术栈与目录
- React18+TS5+Vite5+AntD5+Zustand + 多引擎 3D + FastAPI/SQLAlchemy2.0 async；dev=SQLite，prod=PostgreSQL。
- 渲染引擎：iframe(SuperSplat/PlayCanvas)、spark(npm,3DGS)、threepipe(npm,网格)。
- 模型库 `web3D/models/`；AI 权重 `backend/models/`。静态：`/app/**`→`backend/static/`；`/static-models/**`→`models/`。
- Node 转换 `services/splat-convert-service/`(3001)；OpenSplat 真源 `models/opensplat/`。Python `.venv312`。端口：前端5173/后端8000/Node3001。

## 铁律
- 前端：`apiConfig.ts` 动态解析地址禁硬编码 IP；改 `src/web-frontend` 后 `tsc -b` 零红线；npm 走根 `.npmrc` npmmirror。
- 后端：fs 路径走 `app/utils/model_path.get_project_root()`(受 `PROJECT_ROOT` 覆盖)禁写死绝对路径；DB 只存环境无关 URL。
- 用户偏好：蓝色调 `#3b82f6`；爱实际跑通+截图验证；数字孪生底座禁自研渲染复用开源。
- 配置 UI 偏好(08-29)：吸顶操作栏+内容可滚、两列自适应网格铺满禁留白、长说明用 Tooltip、标题短、去冗余装饰。

## 开发态端口铁律(08-28)
- 跑 dev(5173) 前确认 8000=**原生后端**(`.venv312 uvicorn`)，非 `web3d-backend` Docker 容器(卷指向 `release-offline\backend\`，两套资产)。共存→404+导入异常。判据：交付包独有资源 200、源码独有 404=容器抢占。修复 `docker stop web3d-backend`。交付验证与开发态不可同时跑。

## 空间标注内核(最高优先级,08-30)
- 底座 = viewer26 原生标注内核 + React 业务层（不引第三方库）。资产：`m04-annotations.js`+`m09-pick.js`(SplatMesh 表面拾取返回世界坐标+法线)+`m12-entry.js`(消息桥)。
- `model_annotations` 表(data JSON+键列双轨)；端点 GET/PUT/POST/DELETE `/api/v1/models/{model_id}/annotations`(GET 公开,写鉴权,replace 单事务 upsert+软删)。
- 待扩展：热点图标自定义、tooltip 模板、传感器叠加、设备树联动 flyTo、外景地理配准(上+Y/北-Z/米/锚点原点)+指北 gizmo。分析 `docs/annotation-reference/ANALYSIS.md`。

## OpenSplat / 模型治理
- 进度真源=`opensplat_tasks` 表；`_pump` 每 1s upsert，口径 `int(step/total*100)`。
- 孤儿清理 `scripts/cleanup_orphan_models.py`(默认 --dry-run)；DB 中文路径是 URL 编码须 `urllib.unquote`。定时自动化「冗余文件定时清理」周日3:00 `--apply --retain-days 30`。

## 部署体系(离线闭环)
- 打包镜像(推荐)：`build-offline.bat`→`release-offline\`；`deploy.bat` 须从 `release-offline\` 顶层运行；`build-backend-only.bat` 重建后端镜像。
- 后端镜像底座 `web3d-opensplat:cpu`(Ubuntu22.04/py3.10)；ENTRYPOINT 覆盖为 uvicorn；`PROJECT_ROOT=/app`；以 root 运行。
- nginx 前缀 location 加 `^~` 优先正则；`web3D/backend/` 与 `release-offline/backend/` 双副本改一处同步另一处。

## supersplat-viewer26 二开
- `index.js`→`mods/` 13 文件；权威源 `backend/static/supersplat-viewer26/index - 副本.js`。
- ★ 铁律：定制版主入口只 `loadGsplat`，**仅渲染点云/3DGS**(PLY/SPZ/SPLAT/KSPLAT/RAD/SOG/streaming)，**不支持 GLB/GLTF/OBJ/STL**；网格必须 threepipe/spark，勿送 iframe 否则黑屏。

## img2threejs 铁律
- =LLM Agent 工作流+纯 Python stdlib(CPU)确定性脚本，非神经网络。需视觉大模型(qwen-vl-max/gpt-4o)；落 `backend/app/services/img2threejs_service.py`+`api/v1/img2threejs.py`+前端沙箱。

## 手机端拍摄指引(09-01 定案，纯 Web 路线，推翻 AR 原生路线)
- 核心诉求：普通手机用户按实时指引拍视频→素材符合后台 3DGS 训练→上传训练成功。唯一 KPI：一次拍的视频后端抽帧后凑够合格帧跑通 COLMAP。
- 技术路线=纯 Web（零原生/零 Mac）。素材标准唯一权威=后端 `backend/app/api/v1/media.py`：相邻帧 SSIM<0.92(防纯旋转)、拉普拉斯方差≥100(清晰)、angle_step=20°(≈18帧)、rotation_period=8s、min_frames=8。
- 方案文档 `docs/07-产品文档/手机端-视频拍摄指引-核心系统技术执行方案.md`(v3)。
- 核心算法(已 node 实测)：拉普拉斯0.139ms/帧、SSIM0.051ms/帧、合计0.19ms@160×120、CPU<0.2%；陀螺仪 alpha 累计绕行角；决策核心=防纯旋转(`turned&&!moved`→提示绕行)。
- 覆盖度 UI：实时 **Three.js Icosphere 覆盖球**(`www/vendor/three.module.js`，已 vendor) 已落地于 `www/video-guide.html` 引导屏——`engine.cells`(12方位×3俯仰)映射为球面绿色标记、注视方位高亮；无 WebGL/file:// CORS 拦截时工厂返回 null 降级（主流程不受影响）。采集=getUserMedia+Canvas(160×120灰度)+DeviceOrientation(iOS 需 requestPermission 用户手势)。
- 制作页 `create.html` 已含「📸 拍摄指引」入口→`video-guide.html`。实现落 `www/coverage-engine.js`(算法)+`www/video-guide.html`(采集+引导+录制+上传)。
- 安卓真机打包：`npm i`(npmmirror)→`npx cap sync android`→`cd android && ./gradlew assembleDebug`（ANDROID_HOME=C:/Android/Sdk；`~/.gradle/init.gradle` 阿里云 Maven 镜像防墙；产物 `app/build/outputs/apk/debug/app-debug.apk`）。**清单须声明 CAMERA/RECORD_AUDIO**（Capacitor 8 `BridgeWebChromeClient.onPermissionRequest` 遇 VIDEO/AUDIO_CAPTURE 自动申请并 `grant`，否则 WebView getUserMedia 被拦）。**勿用手机浏览器开 `http://IP:8080`（非安全上下文相机被拦），必须走 APK 内 WebView（源 `http://localhost`=安全上下文）**。`app-config.json` 的 `apiBase` 填电脑 LAN IP 供真机连后端（App 内「后端连接设置」可覆盖）。
- 已落地(09-01)：① coverage-engine 数值对齐后端（Laplacian 与 cv2 零误差、SSIM 用 skimage 高斯窗偏差<0.02，非全局 SSIM）② 阈值常量冻结 `Object.freeze(STD)` ③ 上传走真实 `POST /extract-frames`（multipart，字段名 `files`，强制 mode=angle）+ 轮询 `/tasks/{id}`（**非 TUS**，TUS 仅超大视频可选）④ 拍后复盘/只补这片/防停顿反向/文案库。
- 验证资产：`tests/ssim_reference.py`(cv2+skimage 基准) + `tests/coverage-engine.test.cjs`(数值对照+回归探针) + `tests/video-guide.smoke.cjs`(行为级 DOM 桩)。改引擎后必跑前两个。
- 坑：根 `package.json` 是 type:module，node 里 `require(.js)` 会当 ESM 导致 `module.exports` 失效 → 用 `new Function('module','window',code)` 沙箱加载（**别把 document 作形参**，会遮蔽全局注入）。
- 引擎内部：`prevBuf` 必须独立拷贝（`prevBuf.set(g)`），不可指向复用的 `this.gray`，否则下帧覆写 → SSIM 恒 1 → 防纯旋转失效。
