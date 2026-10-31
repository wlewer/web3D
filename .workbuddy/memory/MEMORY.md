# web3D 长期笔记（精简版：结论+识别信号+修法）
# 细节全文见 REFERENCE.md；逐日取证见 2026-*.md

## 0. 红线（动手前先看）
- ★★★★★ viewer26 的 H5 链（小程序 web-view / iframe）URL **必带 `wb=1`**（index.html:46 默认 false ⇒ 四层全失效）。不带＝只换壳。
- 终态全量原画质，禁降像素降步数；库机位原样；观感近景截图验收（机制生效≠体验达标）。
- 字段契约：响应 camel / 请求 snake（`pageSize`→`page_size`）；禁同物异名；动笔先盘点（`find docs` + `ls mods/`，已有 8 份并行文档 5 套命名）。
- 四层名用代码口径；裁决序 代码＞实现层＞体验层；**层≠步骤**。
- ★★★★ 判据必带**阴性对照**（改回旧写法⇒必红）+ **真调函数体**；锚「行为」不锚「名词」（CSS 同名选择器永远在⇒假绿）；`export { main }` 压成 `export{main}` ⇒ 一律正则。
- ★★★★★ shader 补丁**只认编译产物**（钩 `shaderSource` 真实 GLSL）；日志/标志/getParameter 读回全是假象。工具 `scripts/lib/shader-guard.mjs`。注入守卫须同时断言 chunk 真被 `#include`。
- ★★★★★ 渲染真源 = WebGL：WebGL2→QuadRenderer→GLSL（m13~m18 生效）／WebGPU→WGSL（**零接管**）。有 `navigator.gpu` 就静默失效。取证 `window.__wbDiag`。
- ★★★★★ 格式按**容器真身**判，禁按扩展名：.splat=32B／.ply=文本头／.sog=ZIP／.rad=PagedSplats／.spz=gzip+NGSP／.ksplat=JSON 头。
- ★★★★★ shader 声明⇔绑定⇔时序成对：`textureSize` 是数字；uniform 类型须匹配（uint 写 int⇒全黑，走 console.error 非 pageerror）；sampler 全程同类型；绑定早于编译。
- ★★★★★ 索引纹理/查表锁 `splatId`，**禁 `source.order`**（draw slot 每帧重排）；位置唯一来源 `resource.centers`（logit 空间，`deLogit(v)=sign(v)*(e^{|v|}-1)`）。
- ★★★★★ **方案驱动开发迭代纪律**：每步开始前先回审上一步——① 重读落地代码核验逻辑无新 bug；② 重跑验证手段；③ 复核结论仍成立。该步闭环后才推下一步，绝不允许"不回审就接着写"。

## 1-5. 小程序 / 手机H5 / 四层 / CDN / 后端工具链（结论）
- 小程序：引擎开关唯一真源＝小程序；web-view 必带 `wb=1` + 30s 看门狗；跨刷新 `refreshToken()`；`src` 须 https+已登记域名。
- 手机 H5：半分辨率出厂→终态升 1080；上下文丢失必 preventDefault；后台 rAF 节流⇒FPS≈0 采样须中止；`#poster 透明墙` 用 `elementsFromPoint` 看命中栈。
- 四层：四层→ramp(k^0.9)→骨架退场；single-file=空间维度／SOG=属性不可重排／流式 WGSL 零接管（曾侯乙实测 __wbDiag=webgl2/GLSL，LOD 流式也走 GLSL 四层，勿凭 STREAM 徽章断 WGSL）。微尘 `mix(vec3(0.45),real,uWbColorMix)`+α地板 0.60+**点径 DUST_K_BASE=0.0027（#195 GPU 实测定案，0.0009 会亚像素丢失；m15 老注释「0.0009」已废弃）**。
- ★★★★★ #200 教训：SKEL_MAX 曾是死接线——m15 driver 五处显形边界读 `skelRatio`(0.35 比例) 而 `skelK` 只进 state/日志/色调通道；修复=显形边界统一用 `skelFrac=skelK/count`，SKEL_MAX=5e4（demo 校准规模，百万点 L1 从 67 万颗→5 万颗稀疏颗粒剪影，L4 逐位不变）。**审计必查「状态变量被计算但未进消费方」**。
- ★★★★★ 相位状态变量全绿 ≠ 画面正确：必须行为学对照（`__wbReveal.setProgress(0/1)` 截图）+ GPU program 级 uniform 回读（钩 useProgram 遍历**所有**活跃 program）+ 编译产物三方闭环。工具 `tests/_diag_gate.mjs`/`_diag_uni.mjs`/`_diag_dust.mjs`。
- CDN：模型版本非常量（v2=`/v2/lod-meta.json`，v1=`/v1/meta.json`，默认 v1 会 403）；`_pick_cdn` 自动回退 2→1→3；LOD 瓦片须按名补抓；OSS `auth_key` 绑定 URI⇒403 暂不可用。
- 后端：TS 6.0.x 改完必重启 Vite；Playwright 禁 file://；截图 D:/ 路径。
  - ★★★★★ **改后端代码后 curl 验证前，必先核对 8000 端口监听进程命令行+启动时间**（`Get-CimInstance Win32_Process`）；无 `--reload` 旧进程吃掉新代码。重启式：`.venv312/Scripts/python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload`。
  - ★★★★ admin 排序：`modelApi.getList` pick(camel,snake) 双向兼容；白名单 name/category/status/file_size/polygon_count/created_at；`has_streaming` 动态列不可排序。
- ★ showcase 渲染/加载/机位/缓存问题**第一步跑 `tests/probe.mjs`**（全局唯一标准探针，已合并旧 probe-closed-loop/timeline/verify-fix，旧探针在 `tests/_archive/` 勿再用）：`node tests/probe.mjs 模型名1 模型名2` / `--all` / `--cache2`（二次打开缓存）/ `--list`（列模型）；前置前端 5173+后端 8000 在线。判读 G1/G2 + C1~C6（r=1.2~4 健康，r>8 萎缩，r<0.35 碎片；C4 撤海报时 count=0⇒黑屏）；截图 `tests/data/closed-loop/<模型>`。改 `static/supersplat-viewer26/` 下 mods/vendor/index.html 后必 bump `_cb=YYYYMMDDx` 缓存串再复跑；m19 boot「⛔ unknown(no-patch)」为假红；禁另写 ad-hoc 探针、禁放宽阈值造假绿（见 `.codebuddy/rules/230-probe-closed-loop.mdc`）。

## 6. 场景编辑器（2026-10-17 全量审计，结论）
- ★★★★★ 安全域死的：写入在 `deps=[url]` effect 内，`key={url}` 重挂后 `getModel()` 空 ⇒ 5 读点恒 null，恒回退 ±2000。**改安全域前先确认此层已修。**
- ★★★★★ 拖拽提交范式（silent+commit+rAF+window mouseup+纯点击守卫）：面板/实例已做对，子标注全缺（每帧 updateNote⇒commit 冲光撤销栈）。
- ★★★★★ `flush()` 只保证发起不保证落地 ⇒ publish 可能发旧快照。
- ★★★★★ 切画板静默丢尾随编辑：flush 立即返回 + hydrate cleanup 清 A 定时器 ⇒ A 的 v2 未落库（非串档）。
- ★★★★★ 禁用 `instanceof SplatMesh` 判高斯：自解码返回 `THREE.Points` ⇒ 恒 false；建 `isGaussianObject()` 单一判据。
- ★★★★★ 高斯包围盒必须走 `isUsableBox`/centers 分位数盒：`Box3.setFromObject` 给离谱值。
- ★★★★★ 商品加载被底模串行阻塞：67.5s→3.5s（S1-1 已修，hostReady + `useViewerHostReady`）。最终上屏还受 SOG 解包（~110s）制约。
- ★ 审计红线：不要只看错误日志，时序本身就是证据，必须看 screenshot。

## 7. 展厅语音导览（P0/P1/P2 已交付，代码级完成）
- 三段式铁律：**发布路径绝不 await 合成**；warm 后台预热 → publish 只做缓存命中检查，未命中不出 `audioUrl` 键（前台降级）。
- 内容寻址 hash 必含 **规则版本|音色|语速|文本|backend**：任一项变都自动重合成。
- 场景级开关 = `scenes.data` JSON 列（零迁移）；缺省不下发键，仅显式 false 下发。
- 触发唯一真源 `_iter_speech_targets()` 须与前端渲染条件同口径（实测 15→5）。
- 共享防护集中：`audio_guide._persist` + `_lock_for`（原子写+并发锁+命中），两后端共用；**原子写 tmp 名必带 pid+uuid**（否则 WinError32 / Linux 截断交错）。
- 默认音色＝晓晓 `zh-CN-XiaoxiaoNeural`。
- P2：`tts_backends/`（TTSBackend + EdgeTtsBackend + CosyVoiceBackend），`ensure_audio_async` 委托 `get_active_backend()`，接口不变；`AUDIO_GUIDE_BACKEND=edge-tts|cosyvoice` / `AUDIO_GUIDE_DEVICE=auto|cpu|cuda`；cosyvoice 产 wav 免 ffmpeg；torch/cosyvoice/模型缺失/推理异常 ⇒ synth 返回 None ⇒ 静默降级。**仅差权重+GPU 真跑即上线。**
- 取证红线：替身只替最外层外部依赖（如 `edge_tts` 模块），被测模块落盘/改名/并发必须真跑；游离 `new Audio()` 不在 DOM 须包一层抓住；短音频分帧轮询看 ended。
- 回归：`scripts/_verify_audio_publish.py`（16 项，自带还原）；`git archive HEAD | tar -x` 干净检出验证仓库完整性（已由 `test_import_smoke` 兜住）。
