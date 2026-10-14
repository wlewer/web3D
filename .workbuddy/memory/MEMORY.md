# web3D 长期笔记（精简版；逐日取证细节见 memory/2026-*.md）
# 纪律：只留「结论 + 识别信号 + 修法」。

## 0. 红线（动手前先看）
0. ★★★★★ **任何走服务端 `supersplat-viewer26/index.html` 的 H5 链（小程序 web-view、iframe），URL 必须带 `wb=1`**。该页 `window.__wbM14` **默认 false**（index.html:46），false ⇒ m14 三件套全 `installed=false`，四层观感＝旧引擎。App 壳 viewer.html:715 是写死开启的，所以「App 有、H5 链没有」。**不带 wb=1 的"引擎升级"＝只换壳。**
1. 终态必须全量原画质，禁以"平滑/提速"降像素降步数。
2. 库机位原样采用，禁重拟合。
3. 观感必须近景截图验收——「机制生效 ≠ 体验达标」。
4. 字段契约：响应 camel / 请求 snake（`pageSize` 须 `page_size`）；禁同物异名。
5. 动笔前先盘点：`find docs -iname "*关键词*"` + `ls mods/`（已有 8 份并行管线文档 + 5 套命名）。
6. 四层名用**代码口径**（L1 骨架容器/L2 微尘剪影/L3 写实加密/L4 色彩填充）；裁决序**代码＞实现层＞体验层文档**；**层 ≠ 步骤**。
7. ★★★★ **判据/断言必须自带阴性对照**（改回旧写法⇒必红）+ **真调函数体**（隔离 eval）。缺一即假绿。
8. ★★★★★ **shader 补丁只认编译产物**（钩 `shaderSource` 的真实 GLSL）；注入日志/标志/`getParameter` 读回全是假象。工具 `scripts/lib/shader-guard.mjs`。
9. ★★★★★ **渲染路径真源 = WebGL**：WebGL2→QuadRenderer→GLSL（m13~m18 生效）／WebGPU→HybridRenderer→WGSL（**零接管**）。有 `navigator.gpu` 就掉 WGSL ⇒ 整链静默失效、画面"加载了但观感不对"。取证 `window.__wbDiag`。
10. ★★★★ 注入守卫须**同时断言目标 chunk 真被 `#include`**（活入口 `chunks.set('gsplatReadVS', format.getReadCode())`）。曾打在孤儿 chunk、0 include 而守卫全绿。
11. ★★★★★ 格式能力按**容器真身**判，禁按扩展名：`.splat`=32B／`.ply`=文本头／`.sog`=ZIP／`.rad`=PagedSplats／`.spz`=gzip+NGSP（≠32B）／`.ksplat`=JSON 头。按固定字节切块须**魔数暗号+白名单**双把关，拒绝时留痕。
12. ★★★★★ shader「声明⇔绑定⇔时序」成对：① `textureSize` 是数字非 Vec2；② uniform 类型须匹配（uint 写成 int ⇒ 编译失败全黑，走 **console.error 非 pageerror**）；③ sampler 须全程绑同类型纹理，否则每次 draw `GL_INVALID_OPERATION`；④ **绑定必须早于 shader 编译**（占位钩 `configureMaterial`）。隔离 eval 须带上函数体外常量。
13. ★★★★★ **按下标索引的纹理/查表（uWbOrder、权重图）索引空间必须锁 `splatId`，禁用 `source.order`（draw slot，每帧随相机重排）**。位置唯一干净来源 `resource.centers`，且是 **logit 空间**，须 `deLogit(v)=sign(v)*(e^{|v|}-1)`。
14. ★★ `__wbPhase.revealK` 是**归一化 0→1**，shader 内 `uRevealK` 是 **0→count 数量**，同名不同义；且 `__wbPhase` 一存在就带 `revealK:1, phase:'off'` 初值 ⇒ 判"四层在跑"**必须 `phase!=='off'`**。
15. ★★ 判据阈值先用跑间 dispersion 定，不凭手感（曾取 0.75 正落 ±8~16% 抖动带⇒必 flaky）；也不能拿"渲染效应"当"策略语义"。
16. ★★★ **判据不能依赖会被优化掉的东西**（module 名写在注释里做命中校验⇒一压缩全误报；改运行时锚点 `window.__wbBundleMods.push("x.js")`）。`export { main }` 会被压成 `export{main}` ⇒ **一律正则**。

## 1. 手机端（Capacitor：`www/viewer.html` + 打包 `www/index.js`）
链路：`index.html`(卡片) → `viewer.html?content=&poster=&camera=` → `import {main} from './index.js'`。
- ★ **同步双坑（已修）**：sync-viewer.mjs 清单曾写死 m15（缺 9 模块）+ mtime 只查清单内 ⇒ 新模块改动永不触发重同步。已改**从源端 index.html 解析**（唯一真源）+扫全目录+产物缺模块 exit 1；checkViewerHtmlDrift 防 viewer.html 漂移。
- ★ **海报 L0 层**：退场不挂 `viewer:first-frame`（那刻画面才 L1 起点、极稀疏⇒一刀切断崖），改 `__wbPhase.revealK≥0.30` + 900ms 平滑（fastForward 压到 260ms）+ 15s 兜底。重入守卫：`_posterHidden||_posterDissolving` 拒绝再次显示（否则封面复辟且无人揭）。验证 `_verify-poster-l0.mjs`。
- ★ 看门狗判据曾 `canvas.width>1`（只证明画布创建）⇒ 形同虚设。已改派发 `web3d:model-rendered`，且**仅显式 ?webgpu 时启用**。
- ★★★★★ **手机端出厂即半分辨率**：m12-entry.js:357 performanceMode 默认=platform.mobile ⇒ canvas 540（满吃 1080）。修：点 #performanceModeRow（视觉隐藏但 click 生效）⇒ 540→1080 4×。已落地自适应：终态+静置 1.2s 才升，连两次 FPS<24 才回落。开关 ?wbguard=0|?wbperf=full|fast。
- ★★★★ **WebGL 上下文丢失**（移动端高频，原零处理＝永久黑屏）：`webglcontextlost` **必 preventDefault**（否则不发 restored）；restored 后 reload（补丁是 init 期一次性钩挂），sessionStorage **≥3 次停重载防死循环**。
- ★★★ **可见性坑**：后台 rAF 节流⇒FPS 近 0，拿去判"卡"会**把切后台误判成设备跑不动而永久降画质**；须在 `document.hidden` 时中止采样。
- ★★★★ **bundle 压缩红线**：m14-wb-reveal:473 依赖 constructor.name==="ShaderChunkMap" ⇒ mangle 后四层静默失效（A/B/A 实证）。只许 minifyWhitespace+charset utf8，禁 identifiers/syntax；sync-viewer.mjs 已加类名守卫。
- ★ 清 `www/index.js.map`（6.12MB，行号错位＝指错行的误导且进 APK/IPA）。
- 相机/海报优先级：URL > 后端 snapshot > SQLite > localStorage。`#loadPoster` 是自研封面（引擎原生 `#poster` 被 !important 隐藏）。runtime：`__wbPerfQ`、`__wbBundleMods`、`__wbDiag`。
- 取证脚本（**一律 managed node**，Playwright 起 http server，**禁 file://**）：`_check-viewer-syntax.mjs`（内联 JS 语法兜底）/ `_verify-poster-l0.mjs` / `_verify-mobile-path.mjs` / `_verify-mobile-guard.mjs`（**含阴性对照**，A 关模块维持 540，D 组真实 `loseContext()`）/ `_probe-perfmode.mjs` / `_bench-mobile.mjs`（分全画质1080/半档540/非预期）/ **`_verify-fx-mobile.mjs`**（fx 面板与 19 模板全链路：渲染路径/形态/触控/像素/终态/`?wbperf=full` 1080）。
- ★★★★ **手机 UI 浮层按 coarse pointer 分叉，pop 必须 append 到 body**（带 transform 父节点里 position:fixed 退化）；触摸目标 ≥44；长列表横向滑；换父节点后 querySelectorAll 判据要含 pop。
- ★★★★ **判据必须锚"行为"不能锚"名词"**：sync 守卫曾写 `re: /wb-fx-pop-mob/`，而 CSS 里同名选择器**永远在** ⇒ 阴性对照（删掉 `classList.add`）照样绿。改锚运行时 `classList.add\(\s*['"]wb-fx-pop-mob['"]\s*\)` 后 A/B/A 才红→绿。
- ★★★★ **判「有演出」别踩 m15 hold**：L1 骨架期 revealK 恒=skelK(35%) 本就不涨；replay() 同帧采样必然旧相位 ⇒ 判据只认起点+数秒后真涨；画质断言等 reachedTerminal。

## 1.5 手机端 H5 链（/showcase → iframe viewer26，2026-10-05）
- 链路：/showcase → iframe index.html?content=&noui=true&webgl=1&wb=1。**H5 链治理独立**：m26-mobile-guard（终态升全画质/FPS 回落/上下文丢失），壳内必须让位（window.__wbPerfQ||viewer.html 判定）否则双治理互拉。
- IframeCameraProxy 手势层给 m24 面板挖洞（洞外拖相机/洞内点面板），判据须成对；读 WebGL 像素必须 page.screenshot（页内 drawImage 恒全 0）；iframe src 被父页异步重写 ⇒ 关键节点 refind 且等字段就绪而非对象存在；「按钮可见」须 rect.width>8。
## 1.6 微信小程序（2026-10-11，逐日细节见 `2026-10-11.md`；文档 `docs/04-开发文档/微信小程序引擎升级与体验修复-v1.0.md`）
- 链路：卡片/详情页 → `utils/viewer.js` 构造 URL → `<web-view>` 打开 `/app/supersplat-viewer26/index.html?content=&settings=&token=&webgl&wb=1`；失败/超时 30s → `pages/viewer-native?mode=points`（原生 canvas WebGL1 点云，数据 `GET /models/{id}/preview`）。
- ★★★★★ **旧病根**：三处业务代码 + 后端 `preview.py` 全硬编码旧引擎 `/app/supersplat-viewer/`，且**都不带 `wb=1`** ⇒ 四层从未生效（B 组阴性对照实测 `__wbM14=false`、`__wbPhase=null`）。已全部收敛到 `utils/viewer.js`；小程序对后端 URL **只取 content 再重建**，引擎版本/开关永远以小程序为准。逃生：`storage web3d_viewer_engine='legacy'`。
- ★★★ **viewer26 只有 settings.json**（旧引擎才有 settings-day.json）⇒ 浅色主题必须按引擎分别处理，否则 404。
- ★★★ `app.js` 曾**无条件清 `web3d_api_url`** ⇒ 用户填的地址每次冷启动被抹。已改只清 loopback 且非 devtools；配置按 `getAccountInfoSync().miniProgram.envVersion`（develop/trial/release）分层，`PROD_API_BASE` 仍是占位符要替换。面板：`components/connection-panel`（改地址/测 /system/ping/恢复默认/切引擎）。
- ★★★ **web-view 的 bindload 跨域被拦截时可能永远不触发** ⇒ 原实现无限转圈。加 30s 看门狗（viewer 页 + 详情页）。`viewer-native` 曾在 app.json 注册却**零入口**、且只画二十面体 ⇒ 已接成真降级（点精灵 + 居中归一化 + 颜色值域自动归一）。
- ★★ 缓存 URL 复用前必须 `refreshToken()` 换 token（跨刷新会 401）；缓存还要校验引擎一致性。调用方传的 camera/poster 片段**自带前导 `&`** ⇒ 构造器里 `seg()` 归一化，否则拼出 `&&`。
- ★★★ **取证脚本**：`scripts/_verify-miniprogram.mjs`（41 项静态+行为，真 require 模块跑契约）/ `scripts/_verify-viewer26-e2e.mjs`（8 项：本地静态服务复刻 `/app`→backend/static、`/static-models`→models + Chromium `--use-angle=swiftshader`，读 `__wbM14/__wbPhase/__wbDiag`，含去掉 wb=1 的阴性对照）。
- ★★ **Node 取证环境三坑**：① `execFileSync(node,['--check',f])` 本环境一律抛 ⇒ 用 `new vm.Script(src)` 只编译不执行；② `require(pathToFileURL(p).href)` 取不到 ⇒ 直接 `require(path)`；③ 扫描"硬编码残留"必须**先去掉跨行块注释**，否则 JSDoc 里说明旧引擎会被误判。
- ★★★ **断言别按 JSON 全文正则**：`!/webgpu/i.test(JSON.stringify(diag))` 是假断言（`isWebGPU:false` 这个 key 本身就含 webgpu）⇒ 一律按字段值判。
- 微信硬约束：web-view src 必须 https + 已登记「业务域名」；开发者工具可勾"不校验合法域名"，真机需开"开发调试"。已知瓶颈：后端未开 gzip，viewer26 是 29 个独立脚本约 3.5MB。

## 2. 手机端（Capacitor + H5，逐日细节见 memory/2026-10-03.md）
- ★★★★ **#poster 透明墙 = 此前手机端根本无法用手指操作模型**（本轮最严重）：引擎原生 `#poster` 全屏平铺（`display:block/opacity:1/pointer-events:auto`）压在 canvas 上，触摸 `target` 全是它 ⇒ 相机控制器零事件。**取证用 `elementsFromPoint` 看命中栈，别猜**（`#loadPoster` 已 hidden 极易误认）。已修（`?wbposter=0` 可退 + MutationObserver 兜底），`__wbPerfQ.posterGuard`；阴性对照：关掉后 centerHit 立刻回 poster。
- ★★★★ **iPad/触屏 Macintosh 伪装**（已修）：iPadOS13+ WKWebView UA = `Macintosh + maxTouchPoints>0` ⇒ `platformName='osx'` ⇒ `mobile=false` ⇒ `maxPixelDim` 取 2160（手机 1080）且不砍半 ⇒ canvas **5.60M 像素**（比桌面 Mac 5.18M 还猛）跑在移动 GPU。修：仅命中触屏 Mac 时 `halved(2048→1024)`、minFps 抬 45、校轮 3 ⇒ 改后 **5.60M→1.40M**，iPhone/Mac 保持原值。
- ★★★ **触摸守卫已存在，勿重复造**：`index.css:5-9` 早有 `* { touch-action:none }`；我另写 canvas 声明＝第二份事实 ⇒ 改成监测已有守卫 `checkTouchGuard()` + `?wbtouch=0` A/B；只留 `html,body{overscroll-behavior:none}`。阴性对照：破坏后 `ok→lost(auto)`。
- ★★★★ **「模型提前预取并行」实测证伪并撤销**：原假设"contents 在 module 内 ⇒ 串行"。实测（500KB/s+CPU4×）：**关预取的对照组模型 fetch 照样 +643ms 发起**（模型 887ms 起/5.6s 完，index.js 687ms 起/8.2s 完 ⇒ 本就并行），关键路径 8229 vs 8219 ⇒ **提前 0ms**。已移除预取+复用分支+开关，判据改守「撤销等价：不预取也只下一次」（复验仍 1 次）。**教训：加开关前先证伪"原状真是坏的"；带预期方向的断言（"对照组必须串行"）本身就会造假绿或永远红**。
- ★ 自己挖的坑：`__wbPerfQ.touchGuard='pending'` 写在 `__wbPerfQ` 定义**之前** ⇒ TypeError ⇒ 整个治理模块初始化失败（语法检查看不出），赋值必须在后。
- ★★★★★ **华为黑屏双真因（10-11 已修）**：① ArkWeb UA 无 Android ⇒ platformName=null ⇒ 桌面档 2160 ⇒ canvas 4.62M（iPhone 7.3 倍）⇒ 治理 halved→1.16M（?wbhuawei=0 逃生）；② favicon 失败的 src=页面 URL（.spz 结尾）被误判成模型失败 ⇒ 假警报遮罩（排除 LINK 与页面 URL 已修）。★★★ **「URL 含模型名」判据三度踩坑——必先排除 document**。
- ★★★★ **L0 进度条原是假动画**（0→93% 蠕动=「46% 卡很久」根源）⇒ 已接 fetch 缓存层流式真实进度（__wbDlProgress），显示「已下载 x/y MB」→「正在初始化渲染…」。L0 15s 兜底早于弱网下载完成，验 IDB 要轮询等 key。
- ★★★★ **create.html 转换/抽帧曾是空壳** ⇒ 已接通后端（转换需 Admin Token、抽帧免鉴权，轮询任务制）；主题卡移除；本地预览 >150MB 提醒；pollAbort ReferenceError 已修。
## 3. 四层（真源 m14-core/order/reveal、m15-skeleton、m22-ordertex、m23-strategies）
- 管线：四层→ramp(k^0.9)→骨架退场。single-file=空间维度（字节重排+splatId 门控）；SOG=属性维度（means+sh0→quats/scales→shN，不可重排）；流式=WGSL Hybrid⇒零接管（红线 9）。支撑架始终一个 SplatMesh；SOG 两入口必改 meta.json switch 前提前 return 两处。
- 微尘定案：mix(vec3(0.45),real,uWbColorMix)+L1 TINT=0.35+α地板0.60+σ0.0009；纯乘法已否决。P3 策略=纯函数；FxContext 8 字段两栈同加；键→秩计数排序+双射校验，失败返 null 降级；m22 返 rankBySlot/m23 返 rankBySplat 而 m14 按 splatId ⇒ 口径须配套。观赏时长三件套 ?wbdur≈localStorage wb:fxdur→m15.setDuration；重播必须 m15.replay()（只 setProgress(0) 是假重播）。大 SOG 卡 92%：解码轮冗余 ⇒ 直接读常驻 centers[]（173 万点 600s→92.8s）。
## 4. 相机 / 画质 / 工具链 / 后端
→ 低频检索条目全文见 **`memory/REFERENCE.md`**。
- 相机：`DEFAULT_GAUSSIAN_FLIP=[0,0,π]`；viewer26 存的 fov 是**水平**视场；取景一律 `getDenseBBox()` 禁 `Box3().setFromObject`；★★★ **禁 orbit↔target 往返换算**。
- 画质：three 的 `toneMapping` 对 Spark **无效**⇒ACES 须走 EffectComposer+OutputPass；**跳过 UnrealBloom**（负清晰度）；上下文丢失须重建 composer。
- 工具链：TS 必须 6.0.x；改完 TS 必重启 Vite；Playwright 起 http server **禁 file://**；截图路径须 Windows 风格 `D:/path`。

## 5. SuperSplat / CDN 抓取（2026-10-14）
- **模型版本不是常量**：新模型（如 `3d37bda9`）只托管在 `/v2/lod-meta.json`，旧模型在 `/v1/meta.json`。后端默认 `version=1` 会 403。
- **修法**：`_pick_cdn` 自动回退版本 2→1→3；`resolve`/`preview`/`execute_download` 使用探测到的真实版本；下载任务 DB `version` 同步修正。
- **识别信号**：官方 viewer 的 Network 里出现 `/v2/0_0/meta.json`、`scene.voxel.json/bin`、`.webp` 属性纹理 ⇒ 该模型是 `splat-transform` SSOG 格式，必须走 LOD 路径。
- 备份脚本：`scripts/_make_code_backup.py` 可产出前后端源码 zip（排除 node_modules/venv/models/uploads/.env/db/log）。
