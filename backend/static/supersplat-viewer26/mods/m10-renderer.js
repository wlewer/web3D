/* ===== M10 渲染后处理与主查看器 (含自研:相机/LOD/SplatParser ★) =====
 * 物理拆分模块 (M10)
 * 原始范围: index.js 第 88371~88919 行  (源: index - 副本.js)
 * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域
 * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md
 */
const patchChunk = (source, search, replacement, name) => {
    if (!source.includes(search)) {
        console.warn(`patchChunk: substring not found in '${name}', shader chunk patch may be out of sync with the engine.`);
    }
    return source.replace(search, replacement);
};
// ★★ 2026-10-13 修「单级 meta.json 流式模型萎缩一团」（离群 floaters 撑爆 bbox）：
//   实测壁炉客厅 output.ply：99.9% splat 在 ±(6,0.7,25) 紧凑盒内，但离群 floaters
//   （训练噪点）散布到 ±244 ⇒ meta means bbox 被撑爆 20 倍 ⇒ 引擎 auto-fit/裁剪
//   按撑爆 bbox 取景 ⇒ 真实内容只占 ~5% 画面 = 用户看到的「模型萎缩一团」。
//   四合院/绿植园/法拉利等无离群模型 bbox 本就紧凑（百分位≈极值），不受影响。
//   sog 资源加载后带 CPU centers（GSplatSogResource.generateCenters GPU 回读产物，
//   流式模型必有）⇒ 按 p0.1%/p99.9% 重算紧凑盒；仅当显著更小（<70%）时采用，
//   防止误伤「 legit 大范围稀疏场景」（如远景航拍，其内容确实铺满 bbox）。
const tightSceneBoundFromCenters = (centers, worldTransform) => {
    try {
        if (!centers || centers.length < 9000) return null;         // <3000 splat 不处理（百分位不稳）
        const n = centers.length / 3;
        if (n < 3000) return null;
        // ★ 子采样上限 120 万（m25-fit 同款 O(n) 策略）：300 万点三轴排序成本高，
        //   分位统计对 40% 子采样已足够稳。
        const stride = Math.max(1, Math.floor(n / 1200000));
        const m = Math.floor((n - 1) / stride) + 1;
        const xs = new Float32Array(m), ys = new Float32Array(m), zs = new Float32Array(m);
        for (let i = 0, j = 0; i < n; i += stride, j++) {
            xs[j] = centers[i * 3]; ys[j] = centers[i * 3 + 1]; zs[j] = centers[i * 3 + 2];
        }
        const pct = (a, p) => {
            a.sort();
            return a[Math.min(a.length - 1, Math.max(0, Math.floor(a.length * p)))];
        };
        // ★★ 2026-10-19 两级稳健化（用户实锤「青岛菩提寺雪景 渲染镜头不是保存海报时镜头」）：
        //   旧算法 p0.1%/p99.9% 分位对**飞点占比 >2%** 的模型完全失效——实测雪景 306 万点：
        //   q0.1% 盒=30400m / q0.5%=17848m / q1%=3682m / q2%=1167m / q5%=464m
        //   （内容本体 ~200-400m）⇒ sceneBound 仍 33537m = auto-fit 框到 33 公里外。
        //   【两级算法】
        //   ① 逐轴 [2%,98%] 分位求**密集中心 c0**（与 m25-fit/m23 denseBox 同一套数学）；
        //   ② 全体（子采样）点到 c0 的欧氏距离取 **p70×1.15 = 稳健半径 r**——
        //     半径不再吃轴向极值，盒内残余飞点只要 <30% 就被压掉；
        //     盒 = c0 ± r（等半径立方）。
        //   【为何安全】对均匀分布（球/立方）距离 CDF≈(d/R)³ ⇒ p70≈0.87R ⇒ ×1.15≈1.0R
        //     ⇒ 配合调用点 <70% 采纳守卫**必然不采纳** ⇒ legit 场景官方行为不变；
        //     只有飞点占比 >30% 的撑爆型（雪景实测 >15% 在 km 级）才大幅收缩。
        xs.sort(); ys.sort(); zs.sort();
        const q = (a, p) => a[Math.min(a.length - 1, Math.max(0, Math.floor(a.length * p)))];
        const c0x = (q(xs, 0.02) + q(xs, 0.98)) / 2;
        const c0y = (q(ys, 0.02) + q(ys, 0.98)) / 2;
        const c0z = (q(zs, 0.02) + q(zs, 0.98)) / 2;
        const ds = new Float32Array(m);
        for (let i = 0; i < m; i++) {
            const dx = xs[i] - c0x, dy = ys[i] - c0y, dz = zs[i] - c0z;
            ds[i] = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        ds.sort();
        const r = Math.max(q(ds, 0.70) * 1.15, 0.001);
        const local = new BoundingBox();
        local.setMinMax(
            new Vec3(c0x - r, c0y - r, c0z - r),
            new Vec3(c0x + r, c0y + r, c0z + r)
        );
        const world = new BoundingBox();
        world.setFromTransformedAabb(local, worldTransform);
        return world;
    } catch (e) {
        console.warn('[wb:fit] tightSceneBoundFromCenters 失败（沿用原 bbox）:', e?.message);
        return null;
    }
};
const gammaChunkGlsl = `
vec3 prepareOutputFromGamma(vec3 gammaColor, float depth) {
    return gammaColor;
}
`;
const gammaChunkWgsl = `
fn prepareOutputFromGamma(gammaColor: vec3f, depth: f32) -> vec3f {
    return gammaColor;
}
`;
const rendererTable = {
    'webgl': GSPLAT_RENDERER_RASTER_CPU_SORT,
    'webgpu': GSPLAT_RENDERER_RASTER_GPU_SORT
};
const tonemapTable = {
    none: TONEMAP_NONE,
    linear: TONEMAP_LINEAR,
    filmic: TONEMAP_FILMIC,
    hejl: TONEMAP_HEJL,
    aces: TONEMAP_ACES,
    aces2: TONEMAP_ACES2,
    neutral: TONEMAP_NEUTRAL
};
const applyPostEffectSettings = (cameraFrame, settings) => {
    if (settings.sharpness.enabled) {
        cameraFrame.rendering.sharpness = settings.sharpness.amount;
    }
    else {
        cameraFrame.rendering.sharpness = 0;
    }
    const { bloom } = cameraFrame;
    if (settings.bloom.enabled) {
        bloom.intensity = settings.bloom.intensity;
        bloom.blurLevel = settings.bloom.blurLevel;
    }
    else {
        bloom.intensity = 0;
    }
    const { grading } = cameraFrame;
    if (settings.grading.enabled) {
        grading.enabled = true;
        grading.brightness = settings.grading.brightness;
        grading.contrast = settings.grading.contrast;
        grading.saturation = settings.grading.saturation;
        grading.tint = new Color().fromArray(settings.grading.tint);
    }
    else {
        grading.enabled = false;
    }
    const { vignette } = cameraFrame;
    if (settings.vignette.enabled) {
        vignette.intensity = settings.vignette.intensity;
        vignette.inner = settings.vignette.inner;
        vignette.outer = settings.vignette.outer;
        vignette.curvature = settings.vignette.curvature;
    }
    else {
        vignette.intensity = 0;
    }
    const { fringing } = cameraFrame;
    if (settings.fringing.enabled) {
        fringing.intensity = settings.fringing.intensity;
    }
    else {
        fringing.intensity = 0;
    }
};
const anyPostEffectEnabled = (settings) => {
    return (settings.sharpness.enabled && settings.sharpness.amount > 0) ||
        (settings.bloom.enabled && settings.bloom.intensity > 0) ||
        (settings.grading.enabled) ||
        (settings.vignette.enabled && settings.vignette.intensity > 0) ||
        (settings.fringing.enabled && settings.fringing.intensity > 0);
};
const vec = new Vec3();
// store the original isColorBufferSrgb so the override in updatePostEffects is idempotent
const origIsColorBufferSrgb = RenderTarget.prototype.isColorBufferSrgb;
class Viewer {
    global;
    cameraFrame;
    inputController;
    cameraManager;
    collision;
    sceneBound;
    picker;
    annotations;
    voxelOverlay = null;
    meshOverlay = null;
    navCursor = null;
    debugPanel = null;
    origChunks;
    constructor(global, gsplatLoad, skyboxLoad, collisionLoad) {
        this.global = global;
        const { app, settings, config, events, state, camera, renderer } = global;
        const { graphicsDevice } = app;
        // ★★ 2026-10-15 captureFrame 早期兜底（真机实锤：LOD 模型拍照必挂）：
        //   真实实现定义在下方 Promise.all(三路 load).then 里——LOD 场景任一路 load 失败
        //   （如 skybox 404）会让 then 整体不执行 ⇒ captureFrame 永不定义 ⇒
        //   m12 的 window.captureFrame(...) 抛 undefined ⇒ 父页面回落读 canvas ⇒ 1x1 报
        //   canvas-not-sized。先挂 shim：8s 内真实实现就绪则转发；超时用 canvas drawImage
        //   直拍兜底（WebGL/WebGPU canvas 均可快照，WebGPU 在 Chrome 下保留最后呈现帧）。
        const captureShim = async (opts = {}) => {
            const deadline = Date.now() + 8000;
            while (Date.now() < deadline) {
                if (typeof window.captureFrame === 'function' && window.captureFrame !== captureShim) break;
                await new Promise((r) => setTimeout(r, 120));
            }
            if (typeof window.captureFrame === 'function' && window.captureFrame !== captureShim) {
                return window.captureFrame(opts);
            }
            const w = opts.width || 768, h = opts.height || opts.width || 768;
            const src = graphicsDevice && graphicsDevice.canvas;
            if (!src || !src.width || src.width <= 1) throw new Error('canvas-not-sized（尚未渲染）');
            app.renderNextFrame = true;
            await new Promise((r) => requestAnimationFrame(() => r()));
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            const ctx = cv.getContext('2d');
            if (!ctx) throw new Error('2d-context-missing');
            ctx.drawImage(src, 0, 0, w, h);
            const img = ctx.getImageData(0, 0, w, h);
            let bin = '';
            const bytes = img.data;
            for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
            return { width: w, height: h, data: btoa(bin) };
        };
        if (typeof window.captureFrame !== 'function') window.captureFrame = captureShim;
        // render skybox as plain equirect
        const glsl = ShaderChunks.get(graphicsDevice, 'glsl');
        glsl.set('skyboxPS', patchChunk(glsl.get('skyboxPS'), 'mapRoughnessUv(uv, mipLevel)', 'uv', 'glsl skyboxPS'));
        const wgsl = ShaderChunks.get(graphicsDevice, 'wgsl');
        wgsl.set('skyboxPS', patchChunk(wgsl.get('skyboxPS'), 'mapRoughnessUv(uv, uniform.mipLevel)', 'uv', 'wgsl skyboxPS'));
        this.origChunks = {
            glsl: {
                gsplatOutputVS: glsl.get('gsplatOutputVS'),
                skyboxPS: glsl.get('skyboxPS')
            },
            wgsl: {
                gsplatOutputVS: wgsl.get('gsplatOutputVS'),
                skyboxPS: wgsl.get('skyboxPS')
            }
        };
        // Render every frame while the scene loads, then switch to on-demand rendering once the
        // first complete frame is ready (autoRender is disabled in the frame:ready handler below).
        // Loading progress and the ready transition are both reported via frame:ready, which only
        // fires when a frame is rendered — so we must render continuously through loading. After
        // that, rendering is driven on demand by frame:request and camera-change detection. This
        // mirrors the engine's simple-on-demand gsplat example.
        app.autoRender = true;
        // configure the camera
        this.configureCamera(settings);
        // reconfigure camera when entering/exiting XR
        app.xr.on('start', () => this.configureCamera(settings));
        app.xr.on('end', () => this.configureCamera(settings));
        // construct debug ministats
        if (config.ministats) {
            const options = MiniStats.getDefaultOptions();
            options.cpu.enabled = false;
            options.stats = options.stats.filter((s) => s.name !== 'DrawCalls');
            options.stats.push({
                name: 'VRAM',
                stats: ['vram.tex'],
                decimalPlaces: 1,
                multiplier: 1 / (1024 * 1024),
                unitsName: 'MB',
                watermark: 1024
            }, {
                name: 'Splats',
                stats: ['frame.gsplats'],
                decimalPlaces: 3,
                multiplier: 1 / 1000000,
                unitsName: 'M',
                watermark: 5
            });
            // eslint-disable-next-line no-new
            new MiniStats(app, options);
        }
        const prevProj = new Mat4();
        const prevWorld = new Mat4();
        const sceneBound = new BoundingBox();
        // track the camera state and trigger a render when it changes
        app.on('framerender', () => {
            const world = camera.getWorldTransform();
            const proj = camera.camera.projectionMatrix;
            if (!app.renderNextFrame) {
                if (config.ministats ||
                    !nearlyEquals(world.data, prevWorld.data) ||
                    !nearlyEquals(proj.data, prevProj.data)) {
                    app.renderNextFrame = true;
                }
            }
            if (app.renderNextFrame) {
                prevWorld.copy(world);
                prevProj.copy(proj);
            }
        });
        const applyCamera = (camera) => {
            const cameraEntity = global.camera;
            cameraEntity.setPosition(camera.position);
            cameraEntity.setEulerAngles(camera.angles);
            cameraEntity.camera.fov = camera.fov;
            // ★ 2026-11-12「保存镜头前后端不一致」根因修复：
            //   海报是**方形**抓拍（fov 当纵向用），而宽屏预览把同一个 75° 当**横向**用
            //   ⇒ 纵向可视范围从 75° 缩到 ~40°，模型被放大近 2 倍（用户实证：后台全身、前台只剩半身）。
            //   ⇒ 只要本页带着保存镜头（URL ?camera= 或 restoreCameraState 已应用），一律按**纵向**
            //     FOV 渲染：优先用快照 vfov（新库），旧库没有 vfov 就把 fov 当纵向（= 当时方形海报口径）。
            //   自动取景（无任何保存镜头）仍保持引擎原行为，不影响其它页面。
            const _capLock = window.__wbCaptureFov || null;
            const _cfgCam = config && config.camera;
            const _pinVert = (typeof window.__wbVerticalFov === 'function' && window.__wbVerticalFov() === true) || !!_cfgCam;
            const _vfovCfg = _cfgCam
                ? (Number.isFinite(_cfgCam.vfov) ? _cfgCam.vfov : (Number.isFinite(_cfgCam.fov) ? _cfgCam.fov : null))
                : null;
            if (_capLock) {
                // 抓拍帧：按锁定的纵向 FOV 渲染（海报/缩略图），不受相机管理器逐帧覆盖
                cameraEntity.camera.fov = _capLock.fov;
                cameraEntity.camera.horizontalFov = false;
            }
            else {
                if (_pinVert && _vfovCfg != null) cameraEntity.camera.fov = _vfovCfg;
                cameraEntity.camera.horizontalFov = _pinVert ? false : (graphicsDevice.width > graphicsDevice.height);
            }
            // fit clipping planes to bounding box
            const boundRadius = sceneBound.halfExtents.length();
            // calculate the forward distance between the camera to the bound center
            vec.sub2(sceneBound.center, camera.position);
            const dist = vec.dot(cameraEntity.forward);
            const far = Math.max(dist + boundRadius, 1e-2);
            const near = Math.max(dist - boundRadius, far / (1024 * 16));
            // ★ 2026-11-12：上传向导的编辑模式（移动/旋转+世界网格）把远平面推到能容纳远景网格，
            //   否则 farClip≈dist+boundRadius（实测 19m）会把地面网格裁出一条硬边（用户"切断黑屏一片"）。
            cameraEntity.camera.farClip = window.__wbEditGridOn ? Math.max(far, 500) : far;
            cameraEntity.camera.nearClip = Math.min(1.0, near);
        };
        // handle application update
        app.on('update', (deltaTime) => {
            // in xr mode we leave the camera alone
            if (app.xr.active) {
                return;
            }
            if (this.inputController && this.cameraManager) {
                // update inputs
                this.inputController.update(deltaTime, this.cameraManager.camera.distance);
                // update cameras
                this.cameraManager.update(deltaTime, this.inputController.frame);
                // apply to the camera entity
                applyCamera(this.cameraManager.camera);
            }
        });
        // Render voxel debug overlay
        app.on('prerender', () => {
            this.voxelOverlay?.update();
        });
        // update state on first frame
        events.on('firstFrame', () => {
            state.loaded = true;
            state.animationPaused = !!config.noanim;
            window.scrubTo = (time) => {
                if (!state.hasAnimation) {
                    return Promise.reject(new Error('No animation track'));
                }
                state.animationPaused = true;
                return new Promise((resolve) => {
                    events.fire('scrubAnim', time);
                    app.renderNextFrame = true;
                    app.once('frameend', () => resolve());
                });
            };
            window.animationDuration = state.animationDuration;
            // Capture hook for the thumbnail pipeline. Renders the scene (with post
            // effects) into an offscreen supersampled target, GPU box-downsamples it to
            // the requested size and returns just that small buffer. Lazily created on
            // first use — no ?capture flag and no preserveDrawingBuffer needed, and it
            // works on both WebGL and WebGPU.
            let capture = null;
            let captureQueue = Promise.resolve();
            window.captureFrame = ({ time, width = 480, height = width, supersample } = {}) => {
                const run = () => {
                    if (!capture) {
                        capture = new Capture(app, camera.camera, () => this.cameraFrame ?? null);
                    }
                    return capture.grab({
                        time,
                        width,
                        height,
                        supersample,
                        scrub: (t) => {
                            if (state.hasAnimation) {
                                state.animationPaused = true;
                                events.fire('scrubAnim', t);
                            }
                        }
                    });
                };
                // serialize calls: they share the viewer camera, so concurrent captures
                // would interleave the redirect/restore and could leave it mis-targeted
                const result = captureQueue.then(run, run);
                captureQueue = result.then(() => { }, () => { });
                return result;
            };
        });
        // wait for the model to load
        Promise.all([gsplatLoad, skyboxLoad, collisionLoad]).then((results) => {
            const gsplatComponent = results[0].gsplat;
            const collision = results[2];
            // get scene bounding box
            const gsplatBbox = gsplatComponent.customAabb;
            if (gsplatBbox) {
                sceneBound.setFromTransformedAabb(gsplatBbox, results[0].getWorldTransform());
                // ★ 2026-10-13 离群 floaters 撑爆 bbox ⇒ 内容萎缩一团：按 CPU centers
                //   百分位重算紧凑 sceneBound（仅显著更小时采用），修复 auto-fit 取景与
                //   near/far 裁剪窗口。无 centers 或差异不大时保持官方行为。
                // ★★ 2026-10-19：把 CPU centers 暴露给 m31（微尘 POINTS 层的唯一数据源）。
                //   为什么必须在 m10 出口：**iframe 内 `getApplication()` 不可达**（[wb:path] 已实证
                //   「app 实例不可达（不在全局）」）⇒ m31 自己找 app 拿不到数据。
                //   m10 此处手里正好有 resource._centers 与模型实体，零额外开销、零重复解析。
                try {
                    const _raw = gsplatComponent.resource?._centers || gsplatComponent.resource?.centers;
                    const _cnt = gsplatComponent.numSplats || (_raw ? Math.floor(_raw.length / 3) : 0);
                    if (_raw && _cnt > 0) {
                        // ★ device 一并带上：m31 建 Buffer 需要它，且 iframe 内取 app 不可达
                        // ★ 2026-10-20 彩色颗粒：补透传 gsplatData（sh0/codebookTexture/meta 都在里面，
                        //   m31 的 shader 直采引擎 sh0 纹理复用权威解码公式，零 CPU 拷贝）
                        window.__wbCenters = {
                            raw: _raw, count: _cnt, entity: results[0], device: app.graphicsDevice,
                            gsplatData: gsplatComponent.resource?.gsplatData || null
                        };
                        console.log(`[wb:centers] 已暴露 CPU 中心点 count=${_cnt}（供 m31 微尘层使用）`);
                    }
                } catch (e) { /* fail-soft：取不到就不暴露，m31 自行停用 */ }
                const tight = tightSceneBoundFromCenters(
                    gsplatComponent.resource?._centers,
                    results[0].getWorldTransform()
                );
                if (tight && tight.halfExtents.length() < gsplatBbox.halfExtents.length() * 0.7) {
                    console.log(`[wb:fit] sceneBound 紧凑化（离群抑制）: halfLen ${gsplatBbox.halfExtents.length().toFixed(1)} → ${tight.halfExtents.length().toFixed(1)}`);
                    sceneBound.copy(tight);
                } else if (tight) {
                    // ★ 2026-10-19 留痕纪律（取证盲区教训）：跳过也必须能从日志看到数字，
                    //   否则「为什么没紧凑化」只能靠猜（青岛菩提寺雪景 排障实锤）。
                    console.log(`[wb:fit] sceneBound 紧凑化跳过（未显著更小）: halfLen ${gsplatBbox.halfExtents.length().toFixed(1)} tight=${tight.halfExtents.length().toFixed(1)}`);
                }
            } else {
                // ★ 2026-10-16 修复：分级 LOD（octree）路径无 customAabb ⇒ sceneBound 永远
                //   undefined → 连锁断三处：① doPick 降级链 AABB 命中（点击/双击零响应或
                //   白等 pickSurface 超时）；② m12 父页 fly-to 单击 focus（无模型中心不动作）；
                //   ③ 任何依赖 sceneBound 的功能。octree 的包围盒在 GSplatOctreeResource.aabb
                //   （= lod-meta tree.bound），直接取用。
                const _octAabb = gsplatComponent.resource?.aabb;
                if (_octAabb && _octAabb.halfExtents) {
                    sceneBound.setFromTransformedAabb(_octAabb, results[0].getWorldTransform());
                    // ★ 基线：octree 路径先按 tree.bound 兜底补全 sceneBound（防 undefined 连锁断链）；
                    //   真正的「离群剪除紧凑化」统一交由下方 nodeBoundsMinMax 逻辑（无论 customAabb 是否存在都执行）。
                    console.log(`[wb:fit] octree sceneBound 基线(tree.bound): halfLen ${_octAabb.halfExtents.length().toFixed(1)}`);
                } else {
                    console.log(`[wb:fit] octree sceneBound 补全跳过: aabb=${!!_octAabb} res=${gsplatComponent.resource ? Object.keys(gsplatComponent.resource).slice(0, 12).join(',') : 'null'}`);
                }
            }
            // ★★ 2026-11-05 取景紧凑化改为「点质量加权内容盒」（#93：等半径球 + <70% 闸门作废）。
            //   真源：八叉树**叶子单元盒**（= engine nodeBoundsMinMax，空间填充的 Morton 格）
            //   + 每叶 level0 点数（内容质量）。旧口径把「单元中心的欧氏距离 p85×1.15」当成
            //   半径构造**等半径球盒**：既把细长场景的薄轴灌成立方，又因 <70% 闸门而常常整体不
            //   采用 ⇒ 退化成直接用 tree.bound（根 Morton 立方，比内容大数倍）。
            //   12 个 LOD 模型离线预演（logs/_fit_tight_audit/final_rule.json，同式实现）：
            //     · 冰河期哺乳动物展厅 tree.bound 43.7×41.0×43.9（HL 37.1）而内容 5.8×3.6×25.2；
            //       旧球盒 HL 33.8 未过闸门 ⇒ 生产实际用虚胖盒 ⇒ 取景距离远 1.8 倍、
            //       **环绕轴心偏离内容重心 7.9m**（= 环绕/拖动时模型横扫出画的直接来源）。
            //       新口径 HL 20.6（0.55×）、盒心落到内容重心、点质量覆盖 99.8%。
            //     · 丽水世界摄影 101.2→50.6（0.50×，盒心移 38.5m）；刘祠 168.8→96.0；
            //       0b30/f27 48.4→36.5；叁月陶艺 170.7→158.4；真珠 2.0→2.0（覆盖 98.5%）。
            //     · 清华日晷/4aa7：提案盒不比现状小 ⇒ 不采用（与今天一致，零回归）。
            //     · 修掉旧口径两处退化：单叶模型（lodtest/7bb16…）球半径≈0 ⇒ 取景塌成点；
            //       2 叶模型（ce1b）球覆盖仅 48.8% ⇒ 一半内容被裁出画外。
            //   算法：逐轴点权 p2/p98 单元中心 + 带内单元半展补边；点质量覆盖 <95% 不采用；
            //   盒钳制在原 sceneBound 内（只准收紧不准外扩）；收缩 <2% 不采用；叶子 <8 不紧凑化。
            //   此处仍在 CameraManager 构造前执行 ⇒ 原生 auto-fit 直接对内容盒取景，无 re-fit 竞态。
            //   ?wbtight=0 ⇒ 整块关闭本口径（同构建 A/B 用）。
            try {
                const _oct = gsplatComponent.octree
                    || (gsplatComponent.resource && gsplatComponent.resource.octree)
                    || null;
                const _cells = [];
                if (_oct && Array.isArray(_oct.nodes) && _oct.nodes.length) {
                    for (const nd of _oct.nodes) {
                        const b = nd.bounds;
                        if (!b) continue;
                        const mn = b.getMin();
                        const mx = b.getMax();
                        _cells.push([mn.x, mn.y, mn.z, mx.x, mx.y, mx.z, (nd.lods && nd.lods[0] && nd.lods[0].count) || 0]);
                    }
                } else if (_oct && _oct.nodeBoundsMinMax && _oct.nodeBoundsMinMax.length >= 6) {
                    const bf = _oct.nodeBoundsMinMax;
                    for (let i = 0; i * 6 + 5 < bf.length; i++) {
                        const b = i * 6;
                        _cells.push([bf[b], bf[b + 1], bf[b + 2], bf[b + 3], bf[b + 4], bf[b + 5], 1]);
                    }
                }
                if (/[?&]wbtight=0\b/.test(location.search)) {
                    console.log(`[wb:fit] LOD 紧凑化跳过（?wbtight=0 A/B 开关）`);
                } else if (!_oct) {
                    console.log(`[wb:fit] LOD 紧凑化跳过（无 octree ⇒ 非 LOD 通道，走 centers 百分位离群抑制）`);
                } else if (_cells.length < 8) {
                    console.log(`[wb:fit] LOD 紧凑化跳过（叶子 ${_cells.length}<8，样本不足以做分位）`);
                } else {
                    const _wsum = _cells.reduce((s, c) => s + c[6], 0) || 1;
                    const wpct = (pairs, q) => {
                        let acc = 0;
                        for (const [v, w] of pairs) {
                            acc += w;
                            if (acc >= _wsum * q) return v;
                        }
                        return pairs[pairs.length - 1][0];
                    };
                    const ext = [0, 0, 0];
                    const ctr = [0, 0, 0];
                    for (let k = 0; k < 3; k++) {
                        const pairs = _cells.map(c => [(c[k] + c[k + 3]) / 2, c[6]]).sort((a, b) => a[0] - b[0]);
                        const lo = wpct(pairs, 0.02);
                        const hi = wpct(pairs, 0.98);
                        let pad = 0;
                        for (const c of _cells) {
                            const m = (c[k] + c[k + 3]) / 2;
                            if (m >= lo - 1e-9 && m <= hi + 1e-9) pad = Math.max(pad, (c[k + 3] - c[k]) / 2);
                        }
                        ext[k] = Math.max(hi - lo, 0.001) + pad * 2;
                        ctr[k] = (lo + hi) / 2;
                    }
                    // 点质量覆盖：单元中心落在盒内的叶子所承载的点数占比
                    let covW = 0;
                    for (const c of _cells) {
                        let inside = true;
                        for (let k = 0; k < 3; k++) {
                            const m = (c[k] + c[k + 3]) / 2;
                            if (m < ctr[k] - ext[k] / 2 - 1e-9 || m > ctr[k] + ext[k] / 2 + 1e-9) { inside = false; break; }
                        }
                        if (inside) covW += c[6];
                    }
                    const cov = covW / _wsum;
                    // 世界系夹取：提案盒逐轴与现 sceneBound 求交 ⇒ 只准收紧，不准外扩
                    const sbMin = sceneBound.getMin(), sbMax = sceneBound.getMax();
                    const _sbExt = [sbMax.x - sbMin.x, sbMax.y - sbMin.y, sbMax.z - sbMin.z];
                    const _lb = new BoundingBox();
                    _lb.setMinMax(new Vec3(ctr[0] - ext[0] / 2, ctr[1] - ext[1] / 2, ctr[2] - ext[2] / 2),
                        new Vec3(ctr[0] + ext[0] / 2, ctr[1] + ext[1] / 2, ctr[2] + ext[2] / 2));
                    const _tight = new BoundingBox();
                    _tight.setFromTransformedAabb(_lb, results[0].getWorldTransform());
                    const _tmn = _tight.getMin(), _tmx = _tight.getMax();
                    const loA = [Math.max(_tmn.x, sbMin.x), Math.max(_tmn.y, sbMin.y), Math.max(_tmn.z, sbMin.z)];
                    const hiA = [Math.min(_tmx.x, sbMax.x), Math.min(_tmx.y, sbMax.y), Math.min(_tmx.z, sbMax.z)];
                    if (hiA.some((v, k) => v <= loA[k])) {
                        console.log(`[wb:fit] LOD 紧凑化跳过（提案盒与 sceneBound 求交为空）`);
                    } else if (cov < 0.95) {
                        console.log(`[wb:fit] LOD 紧凑化跳过（点质量覆盖 ${(cov * 100).toFixed(1)}%<95%，可能裁掉真实内容）`);
                    } else {
                        const _t = new BoundingBox();
                        _t.setMinMax(new Vec3(loA[0], loA[1], loA[2]), new Vec3(hiA[0], hiA[1], hiA[2]));
                        const _before = sceneBound.halfExtents.length();
                        const _after = _t.halfExtents.length();
                        if (_after <= _before * 0.98) {
                            const _fmt = (a) => `${a[0].toFixed(1)}×${a[1].toFixed(1)}×${a[2].toFixed(1)}`;
                            const _tmin = _t.getMin(), _tmax = _t.getMax();
                            console.log(`[wb:fit] LOD 紧凑化（点质量加权内容盒）: halfLen ${_before.toFixed(1)} → ${_after.toFixed(1)}（${(_after / _before).toFixed(2)}×）` +
                                ` ext ${_fmt(_sbExt)} → ${_fmt([_tmax.x - _tmin.x, _tmax.y - _tmin.y, _tmax.z - _tmin.z])}` +
                                ` 中心 ${_fmt([_t.center.x, _t.center.y, _t.center.z])} 覆盖 ${(cov * 100).toFixed(1)}% 叶子 ${_cells.length}`);
                            sceneBound.copy(_t);
                            window.__wbFitTight = {
                                halfLenBefore: _before, halfLenAfter: _after, coverage: cov, leaves: _cells.length,
                                extBefore: _sbExt, extAfter: [_tmax.x - _tmin.x, _tmax.y - _tmin.y, _tmax.z - _tmin.z],
                                center: [_t.center.x, _t.center.y, _t.center.z]
                            };
                        } else {
                            console.log(`[wb:fit] LOD 紧凑化跳过（收缩不足 2%）: halfLen ${_before.toFixed(1)} tight=${_after.toFixed(1)} 覆盖 ${(cov * 100).toFixed(1)}% 叶子 ${_cells.length}`);
                        }
                    }
                }
            } catch (e) {
                console.warn('[wb:fit] LOD 统一紧凑化失败（沿用原 bound）:', e?.message);
            }
            // ★ 诊断口（永久保留，零开销）：m12 pick 降级链 / fly-to focus 依赖本字段，
            //   octree 路径历史缺失导致点击链路静默失效，此引用供探针/回归闸门取证。
            window.__wbSceneBound = sceneBound;
            // ★ 标注系统（Annotations）总是初始化：
            //   Annotations 既负责 3D 标注实体（hotspot 圆点）和可选 tooltip，
            //   hotspot 是核心 3D 可视化（与 noui 状态无关），因此不能被 noui 拦截。
            //   即使 noui=1（编辑器场景），标注的 3D 实体仍要渲染，
            //   tooltip 可在 Annotation 类内部按需隐藏。
            // ★ 暴露模型实体（gsplat entity），供 pick / annotation:sync 做世界↔局部坐标变换。
            //   ModelAnnotation.position 全链路统一为「模型局部坐标」，需依赖此节点 world transform。
            this.modelEntity = results[0];
            this.annotations = new Annotations(global, this.cameraFrame != null);
            this.picker = new Picker(app, camera);
            this.inputController = new InputController(global, this.picker);
            this.inputController.collision = collision ?? null;
            // hasCollision = collision data exists (drives fly-mode collision
            // detection and the voxel/mesh debug overlay availability).
            // walkAllowed = walk mode is offered to the user; requires both
            // collision data and a scene large enough to walk around in.
            state.hasCollision = !!collision;
            state.walkAllowed = isWalkAllowed(sceneBound, collision ?? null);
            // Create collision debug overlay (voxel uses a compute shader, mesh
            // uses standard line rendering). The voxel path requires WebGPU.
            if (collision instanceof VoxelCollision && renderer !== 'webgl') {
                this.voxelOverlay = new VoxelDebugOverlay(app, collision, camera);
                this.voxelOverlay.mode = config.heatmap ? 'heatmap' : 'overlay';
                state.hasCollisionOverlay = true;
                events.on('collisionOverlayEnabled:changed', (value) => {
                    this.voxelOverlay.enabled = value;
                    app.renderNextFrame = true;
                });
            }
            else if (collision instanceof MeshCollision) {
                this.meshOverlay = new MeshDebugOverlay(app, collision, camera, !!this.cameraFrame);
                state.hasCollisionOverlay = true;
                events.on('collisionOverlayEnabled:changed', (value) => {
                    this.meshOverlay.enabled = value;
                    app.renderNextFrame = true;
                });
            }
            this.cameraManager = new CameraManager(global, sceneBound, collision);
            this.collision = collision ?? null;
            this.sceneBound = sceneBound;
            applyCamera(this.cameraManager.camera);
            // ★ 2026-11-06（拾取命中错点/未命中的根因）：按需渲染下相机实体只在出帧的 update
            //   里同步；两次出帧之间（对齐枢纽、切模式后）相机实体的世界矩阵与裁剪面都可能是
            //   旧值，而拾取 ray 正是用这份旧矩阵算的 ⇒ 射线偏到别处 ⇒ 单击/双击聚焦"未命中"
            //   或落到远处的错误点（观感=镜头乱摆，像飞行）。这里把「实体同步」抽成唯一入口，
            //   拾取前调用即可保证射线与当前渲染机位一致。
            global.syncCamera = () => {
                try {
                    applyCamera(this.cameraManager.camera);
                    global.camera.syncHierarchy();
                } catch (_e) { /* 实体未就绪时忽略 */ }
            };
            // ★ 点击落点光圈（官方 NavCursor：贴地椭圆环 + 跟随目标法线）。
            //   上游用 `!config.noui` 整段关掉，而 showcase/后台预览都是 noui 嵌入 ⇒ 用户
            //   从来没见它画出来过，"点了到底走哪个点"完全无从判断（实测 DOM 里连
            //   CursorRing 的两个 path 都不存在）。它本身是 pointer-events:none 的 SVG 覆盖层，
            //   不是界面控件，嵌入态没有理由不显示 ⇒ 无条件创建。
            this.navCursor = new NavCursor(app, camera, collision ?? null, events, state);
            this.debugPanel = new DebugPanel(global, this.cameraManager);
            const { gsplat } = app.scene;
            // ★★ 2026-11-04（LOD 大模型卡顿的根因治理）：按显卡分级"每帧泼溅预算"。
            //   实测（本仓 2026-11-02 复测）：drawn 72.5万→52~60fps；380万→29fps；635万→17fps；
            //   1437万→8~12fps。即"每帧画多少点"才是帧率的唯一主因，而引擎出厂预算给桌面 4M，
            //   对 Intel 核显明显偏高；再叠加 m27 的"停稳后把预算抬到 16M"⇒ 静止时直接 8~12fps。
            //   ⇒ 这里按显卡分级给默认预算（不改动任何功能路径，只是把默认值调到与算力匹配）：
            //       Intel/核显/软件渲染 → 2M（m27 抬升上限 4M）
            //       独显(NVIDIA/AMD/Apple) → 4M（上限仍 16M，行为与以前一致）
            //       未知 → 3M（上限 8M）
            //   可用 URL 覆盖：?wbbudget=4（M 为单位）；?wbgpu=skip 跳过探测。
            const _wbGpuTier = (() => {
                const q = (typeof location !== 'undefined' && location.search) || '';
                const info = { cls: 'unknown', name: '', budgetM: 3, capM: 8 };
                if (/[?&]wbgpu=skip/.test(q)) { try { window.__wbGpuTier = info; } catch (e) {} return info; }
                let name = '';
                try {
                    const cv = document.createElement('canvas');
                    const gl = cv.getContext('webgl2') || cv.getContext('webgl');
                    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
                    name = (ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || '';
                    // 探测用的临时 WebGL 上下文必须主动释放，否则白占一个（浏览器上限 ~16 个），
                    // 极端情况下会把主画布的上下文挤掉。
                    try { const lc = gl.getExtension('WEBGL_lose_context'); if (lc) lc.loseContext(); } catch (e2) { /* ignore */ }
                } catch (e) { /* 探测失败按 unknown */ }
                const n = String(name).toLowerCase();
                if (/intel|iris|uhd graphics|hd graphics|llvmpipe|swiftshader|software/.test(n)) {
                    info.cls = 'intel'; info.budgetM = 2;
                    // ★ 2026-11-22 用户实锤「LOD 噪点/不清」：Iris Xe 上 4M 上限只给到源 19M 的 21%
                    //   （可见区 3.7M），碎叶场景颗粒明显。Iris Xe / Arc 抬到 8M（实测可见区 7.7M，
                    //   画面显著清晰且无崩溃）；UHD/HD/软渲染维持 4M。m27 仅在停稳后抬升，
                    //   持续拖动 600ms 会回落到出厂 2M，操作手感不受影响。
                    info.capM = /iris|arc/i.test(n) ? 8 : 4;
                } else if (/nvidia|geforce|rtx|gtx|quadro|amd|radeon|apple m\d/.test(n)) {
                    info.cls = 'discrete'; info.budgetM = 4; info.capM = 16;
                }
                info.name = name;
                const mo = q.match(/[?&]wbbudget=([\d.]+)/);
                if (mo) { const v = parseFloat(mo[1]); if (Number.isFinite(v) && v >= 0.5) info.budgetM = v; }
                try { window.__wbGpuTier = info; } catch (e) { /* ignore */ }
                try {
                    console.log('[wb:gpu] tier=' + info.cls + ' budget=' + info.budgetM + 'M cap=' + info.capM
                        + 'M renderer="' + name + '"');
                } catch (e) { /* ignore */ }
                return info;
            })();
            // quality budget（★ 桌面的 high/low 已被 _wbGpuTier 取代，保留 mobile 档）
            const budgets = {
                mobile: {
                    low: 1,
                    high: 2
                },
                desktop: {
                    low: 2,
                    high: 4
                }
            };
            const applyPerfSettings = () => {
                const budget = () => {
                    if (config.budget !== undefined && Number.isFinite(config.budget) && config.budget > 0) {
                        return config.budget;
                    }
                    if (platform.mobile) {
                        return state.performanceMode ? budgets.mobile.low : budgets.mobile.high;
                    }
                    // ★ 桌面按显卡分级（见 _wbGpuTier）：性能模式再减半（不低于 1M）
                    if (state.performanceMode) return Math.max(1, Math.round(_wbGpuTier.budgetM / 2));
                    return _wbGpuTier.budgetM;
                };
                gsplat.splatBudget = budget() * 1000000;
                gsplatComponent.lodRangeMin = 0;
                gsplatComponent.lodRangeMax = 1000;
                gsplat.colorUpdateAngle = state.performanceMode ? 4 : 2;
                gsplat.minContribution = 1;
                gsplat.alphaClip = 1 / 255;
                gsplat.antiAlias = config.aa;
            };
            if (config.fullload) {
                // reveal once full quality has finished loading (used for screenshots)
                applyPerfSettings();
            }
            else {
                // reveal once low lod has loaded for fastest possible reveal
                const resource = results[0].gsplat.resource;
                const lodLevels = resource?.octree?.lodLevels;
                if (lodLevels) {
                    gsplatComponent.lodRangeMax = gsplatComponent.lodRangeMin = lodLevels - 1;
                }
            }
            // these two allow LOD behind camera to drop, saves lots of splats
            gsplat.lodUpdateAngle = 90;
            gsplat.lodBehindPenalty = 5;
            // same performance, but rotating on slow devices does not give us unsorted splats on sides
            gsplat.radialSorting = true;
            const eventHandler = app.systems.gsplat;
            // Once on demand (autoRender is disabled at ready, below), render when gsplat streaming
            // produces new data a render would show (new LOD/world-state, pending sort). This also
            // keeps work-buffer texture lifetime coupled to the submit under app.autoRender = false.
            eventHandler.on('frame:request', () => {
                app.renderNextFrame = true;
            });
            let current = 0;
            let watermark = 1;
            const readyHandler = (camera, layer, ready, loading) => {
                if (ready && loading === 0) {
                    // scene is done with initial/reveal loading
                    eventHandler.off('frame:ready', readyHandler);
                    // switch to on-demand rendering (frame:request + camera-change detection)
                    app.autoRender = false;
                    // handle quality mode changes
                    events.on('performanceMode:changed', applyPerfSettings);
                    applyPerfSettings();
                    // ★ LOD 锁定（仅非流式模型）：config.locklod 为真时才强制锁最高 LOD。
                    //   项目要求"直接渲染，不要渐进 LOD"——非流式模型数据一次性全在，锁最高 LOD
                    //   让第一帧即全细节。流式模型绝不可锁（其 octree 最高 LOD 需等全部数据下完才
                    //   可用，锁住会导致加载期间只渲染极少最高级 splats → "萎缩一团"）。
                    if (config.locklod) {
                        const _resource = results[0]?.gsplat?.resource;
                        const _lodLevels = results[0]?.gsplat?.resource?.octree?.lodLevels
                            ?? _resource?.octree?.lodLevels;
                        if (_lodLevels) {
                            gsplatComponent.lodRangeMax = gsplatComponent.lodRangeMin = _lodLevels - 1;
                            console.log('[engine] 🔒 LOD 锁到最高级:', _lodLevels - 1);
                        }
                        else {
                            console.warn('[engine] ⚠️ locklod 开启但找不到 octree.lodLevels，跳过');
                        }
                    }
                    else {
                        console.log('[engine] 🌊 不锁 LOD（流式/未请求 locklod），自然流式到终态');
                    }
                    // ★ 应用保存的镜头（第一帧渲染前，同步执行）
                    //   数据库存储三种格式（必须全部识别！）：
                    //   a) 引擎 snapshot 简写 → {p:[x,y,z], a:[pitch,yaw,roll], d:distance, f:fov, cm:mode}
                    //   b) captureCameraState 完整输出 → {position:[x,y,z], angles:[..], distance, fov, mode}
                    //      ★★★ 这是 DB 实际存储的格式（captureCameraState 保存的）★★★
                    //   c) 前端 CameraConfig → {position:[x,y,z], target:[x,y,z], zoom:num}
                    //   之前只识别 a) 和 c)：b) 格式因 position 存在被误判成 c)，target 缺失时用 (0,0,0)
                    //   导致相机看向原点 → 模型"萎缩一团"。必须优先用 restoreCameraState 精确还原位姿。
                    // ★★ 2026-10-18 防御性机位闸门（萎缩一团收口·引擎侧最后一道）：
                    //   父页 savedCam 自洽校验之外，直达 URL / 分享链接 / 历史坏库位可能带
                    //   camera= 绕过父页直接进来。近垂直俯仰(±80°)的轨道机位在模型展示中
                    //   无合法构图（日晷实证 pitch=-86.4° ⇒ target 被反推到模型上方高空=
                    //   背对模型 ⇒ 画面空/萎缩）；格式 c) 的退化 target（position==target
                    //   或非有限值）同理（2026-09-30「看向原点」同型事故）。
                    //   ⇒ 中和 config.camera，保留 CameraManager 构造时的 sceneBound 紧凑自动取景。
                    if (config.camera) {
                        const _cam = config.camera;
                        const _pit = (_cam.angles && _cam.angles[0]) ?? (_cam.a && _cam.a[0]);
                        const _t = _cam.target;
                        const _degenerate = Array.isArray(_t) && (!_t.every(Number.isFinite)
                            || Math.hypot((_cam.position?.[0] ?? 0) - _t[0], (_cam.position?.[1] ?? 0) - _t[1], (_cam.position?.[2] ?? 0) - _t[2]) < 1e-6);
                        // ★★★ 2026-10-19 r 闸**收窄为只拦「太远」**（原「r<0.35 也拦」已被实测否决）：
                        //   【旧判据（2026-10-18 引入）】r<0.35 ⇒ 相机在模型内部/贴脸 ⇒ 只见边缘碎片，
                        //     依据是「好八连揭幕只见右缘碎片/整屏黑」。当时只看了**揭幕瞬间**的像素
                        //     （fadeEnd），把「加载中的暗窗（#195）」错记成了「机位坏」。
                        //   【2026-10-19 同模型 A/B 实锤（探针 + 截图，两模型全一致）】
                        //     | 模型 | 放行保存机位 | 退回 auto-fit |
                        //     | 叁月陶艺 r=0.09 d=15.55 | litRatio 0.973 meanLuma 111.8 **内景清晰** | 0.364 / 34.9 灰糊 |
                        //     | 好八连   r=0.26 d=3.55  | litRatio 0.998 meanLuma 150.4 **展板文字可读** | 0.477 / 38.7 拉丝碎片 |
                        //     ⇒ r 小只说明「轨道距离相对取景盒小」（内景/展馆/室内场景天然如此），
                        //       **不等于贴脸**；把它当坏位会系统性地把「策展人精心摆好的机位」换成
                        //       远处 auto-fit（LOD 只给粗层 ⇒ 糊成一团），观感反而更差。
                        //   【保留】r>8 ⇒ 太远/萎缩一团（模型占比极小），仍拦；
                        //           pitch>±80° 与退化 target 由下方既有守卫拦（才是真退化）。
                        //   【逃生口】`?wbrgate=0` 可整体关闭本闸（A/B 与线上回退用）。
                        let _rBad = false, _r = null;
                        try {
                            const _half = sceneBound.halfExtents.length();
                            const _p = _cam.p || _cam.position;
                            if (_half > 0 && Number.isFinite(_half) && Array.isArray(_p) && _p.every(Number.isFinite)) {
                                // ★ r 口径必须与探针 C2 严格同源：r = 轨道距离 d / halfLen
                                //   （首版用「位置到盒心距离」，扬州实证 target 偏离盒心时放行了
                                //   d=2.86/halfLen=36 的内部坏位 r=0.08 ⇒ 必须用轨道距离）。
                                let _dOrbit = null;
                                if (typeof _cam.d === 'number' && _cam.d > 0) _dOrbit = _cam.d;
                                else if (typeof _cam.distance === 'number' && _cam.distance > 0) _dOrbit = _cam.distance;
                                else if (Array.isArray(_t) && _t.every(Number.isFinite)) {
                                    _dOrbit = Math.hypot(_p[0] - _t[0], _p[1] - _t[1], _p[2] - _t[2]);
                                }
                                if (_dOrbit == null) {
                                    // 无轨道距离（无 target）：退化为位置到盒心距离
                                    _dOrbit = Math.hypot(_p[0] - sceneBound.center.x, _p[1] - sceneBound.center.y, _p[2] - sceneBound.center.z);
                                }
                                _r = _dOrbit / _half;
                                // ★ 只拦「太远」；r<0.35 一律放行（2026-10-19 内景 A/B 否决，见上）。
                                _rBad = !/[?&]wbrgate=0\b/.test(location.search) && _r > 8;
                            }
                        } catch (e) { /* sceneBound 未就绪：跳过 r 闸，交原有守卫 */ }
                        if ((typeof _pit === 'number' && Math.abs(_pit) > 80) || _degenerate || _rBad) {
                            console.warn('[engine] ⚠️ camera 为瞬态坏位（pitch='
                                + (typeof _pit === 'number' ? _pit.toFixed(1) : '?')
                                + '°/退化 target/r=' + (_r != null ? _r.toFixed(2) : '?')
                                + '）⇒ 跳过应用，保留 sceneBound 自动取景（模型居中）');
                            config.camera = null;
                        }
                    }
                    if (config.camera) {
                        try {
                            if (config.camera.p) {
                                // a) 简写 snapshot：{p,a,d,f,cm}
                                restoreCameraState(this.cameraManager, state, {
                                    position: config.camera.p,
                                    angles: config.camera.a ?? [0, 0, 0],
                                    distance: config.camera.d ?? 1,
                                    fov: config.camera.f ?? 60,
                                    mode: config.camera.cm ?? 'orbit'
                                });
                                console.log('[engine] ✅ restoreCameraState 完成 (简写 snapshot)');
                                // ★ 2026-11-28：显式保存镜头不再 alignOrbitPivotToScene。
                                //   该对齐会在视轴偏离 sceneBound 中心时 cam.look(中心)，
                                //   把海报镜头直接换朝向（塔山公园实测海报特写→模型跳远）。
                                //   保存镜头的 position/angles/distance 必须原样尊重。
                            }
                            else if (config.camera.position && config.camera.angles && config.camera.distance) {
                                // b) 完整 captureCameraState 输出（DB 实际存储格式！）
                                //    用 restoreCameraState 精确还原：位置 + 欧拉角 + 距离 + FOV + 模式
                                restoreCameraState(this.cameraManager, state, {
                                    position: config.camera.position,
                                    angles: config.camera.angles,
                                    distance: config.camera.distance,
                                    fov: config.camera.fov ?? 60,
                                    // ★★ 2026-11-21 修复「保存镜头纵向 FOV 丢失」：DB/savedCam 的
                                    //   `fov` 是**水平**值（hfov:true），真正的纵向 FOV 在 `vfov`
                                    //   （雅鹿 45.51 vs fov 75）。此前这里只传 fov ⇒
                                    //   restoreCameraState 的 `vfov ?? fov` 回退成 75°，
                                    //   构图比海报更广（实测日志 [wb:fov] vfov=75）。
                                    vfov: (typeof config.camera.vfov === 'number') ? config.camera.vfov : undefined,
                                    mode: config.camera.mode ?? 'orbit'
                                });
                                console.log('[engine] ✅ restoreCameraState 完成 (captureCameraState 完整格式)');
                                // ★ 2026-11-28：同上，显式镜头不做 pivot 对齐（禁止改朝向/机位）。
                            }
                            else if (config.camera.position && config.camera.target) {
                                // c) 前端 CameraConfig：{position, target, zoom}
                                const pos = new Vec3(config.camera.position[0], config.camera.position[1], config.camera.position[2]);
                                const target = new Vec3(config.camera.target[0], config.camera.target[1], config.camera.target[2]);
                                this.cameraManager.camera.look(pos, target);
                                this.cameraManager.snap();
                                console.log('[engine] ✅ Camera.look 完成');
                            }
                            else {
                                console.warn('[engine] ⚠️ camera 格式无法识别，跳过应用（保留默认相机）:', config.camera);
                            }
                        }
                        catch (e) {
                            console.error('[engine] ❌ 应用 camera 失败:', e);
                        }
                    }
                    else {
                        console.warn('[engine] ⚠️ config.camera 为 null，用默认相机');
                    }
                    // debug colorize lods
                    gsplat.debug = config.colorize ? GSPLAT_DEBUG_LOD : GSPLAT_DEBUG_NONE;
                    gsplat.renderer = rendererTable[renderer];
                    // wait for the first valid frame to complete rendering
                    app.once('frameend', () => {
                        events.fire('firstFrame');
                        // emit first frame event on window
                        window.firstFrame?.();
                    });
                }
                // update loading status
                if (loading !== current) {
                    watermark = Math.max(watermark, loading);
                    current = watermark - loading;
                    state.progress = Math.trunc(current / watermark * 100);
                }
            };
            eventHandler.on('frame:ready', readyHandler);
        });
    }
    // configure camera based on application mode and post process settings
    configureCamera(settings) {
        const { global } = this;
        const { app, config, camera } = global;
        const { postEffectSettings } = settings;
        const { background } = settings;
        // hpr override takes precedence over settings.highPrecisionRendering
        const highPrecisionRendering = config.hpr ?? settings.highPrecisionRendering;
        const postFxRequested = !config.nofx &&
            (anyPostEffectEnabled(postEffectSettings) || highPrecisionRendering);
        const enableCameraFrame = !app.xr.active && postFxRequested;
        if (enableCameraFrame) {
            // create instance
            if (!this.cameraFrame) {
                this.cameraFrame = new CameraFrame(app, camera.camera);
            }
            const { cameraFrame } = this;
            cameraFrame.enabled = true;
            cameraFrame.rendering.toneMapping = tonemapTable[settings.tonemapping];
            cameraFrame.rendering.renderFormats = highPrecisionRendering ? [PIXELFORMAT_RGBA16F, PIXELFORMAT_RGBA32F] : [];
            applyPostEffectSettings(cameraFrame, postEffectSettings);
            cameraFrame.update();
            // force gsplat shader to write gamma-space colors
            ShaderChunks.get(app.graphicsDevice, 'glsl').set('gsplatOutputVS', gammaChunkGlsl);
            ShaderChunks.get(app.graphicsDevice, 'wgsl').set('gsplatOutputVS', gammaChunkWgsl);
            // force skybox shader to write gamma-space colors (inline pow replaces the
            // gammaCorrectOutput call which is a no-op under CameraFrame's GAMMA_NONE)
            ShaderChunks.get(app.graphicsDevice, 'glsl').set('skyboxPS', patchChunk(this.origChunks.glsl.skyboxPS, 'gammaCorrectOutput(toneMap(processEnvironment(linear)))', 'pow(toneMap(processEnvironment(linear)) + 0.0000001, vec3(1.0 / 2.2))', 'glsl skyboxPS gamma override'));
            ShaderChunks.get(app.graphicsDevice, 'wgsl').set('skyboxPS', patchChunk(this.origChunks.wgsl.skyboxPS, 'gammaCorrectOutput(toneMap(processEnvironment(linear)))', 'pow(toneMap(processEnvironment(linear)) + 0.0000001, vec3f(1.0 / 2.2))', 'wgsl skyboxPS gamma override'));
            // ensure the final compose blit doesn't perform linear->gamma conversion.
            RenderTarget.prototype.isColorBufferSrgb = function (index) {
                return this === app.graphicsDevice.backBuffer ? true : origIsColorBufferSrgb.call(this, index);
            };
            camera.camera.clearColor = new Color(background.color);
        }
        else {
            // no post effects needed, destroy camera frame if it exists
            if (this.cameraFrame) {
                this.cameraFrame.destroy();
                this.cameraFrame = null;
            }
            // restore shader chunks to engine defaults
            ShaderChunks.get(app.graphicsDevice, 'glsl').set('gsplatOutputVS', this.origChunks.glsl.gsplatOutputVS);
            ShaderChunks.get(app.graphicsDevice, 'wgsl').set('gsplatOutputVS', this.origChunks.wgsl.gsplatOutputVS);
            ShaderChunks.get(app.graphicsDevice, 'glsl').set('skyboxPS', this.origChunks.glsl.skyboxPS);
            ShaderChunks.get(app.graphicsDevice, 'wgsl').set('skyboxPS', this.origChunks.wgsl.skyboxPS);
            // restore original isColorBufferSrgb behavior
            RenderTarget.prototype.isColorBufferSrgb = origIsColorBufferSrgb;
            if (!app.xr.active) {
                camera.camera.toneMapping = tonemapTable[settings.tonemapping];
                camera.camera.clearColor = new Color(background.color);
            }
        }
        // Mesh overlay bakes its vertex colors based on the current gamma
        // path; reapply when CameraFrame is created/destroyed (e.g. on XR
        // start/end) so the overlay tracks the new path.
        this.meshOverlay?.setCameraFrameEnabled(!!this.cameraFrame);
    }
}

/** @import { XrInputSource } from 'playcanvas' */

/**
 * Automatically loads and displays WebXR controller models (hands or gamepads) based on the
 * WebXR Input Profiles specification. The script fetches controller models from the WebXR
 * Input Profiles asset repository and updates their transforms each frame to match the
 * tracked input sources.
 *
 * Features:
 * - Automatic controller model loading from WebXR Input Profiles repository
 * - Support for both hand tracking and gamepad controllers
 * - Automatic cleanup on input source removal or XR session end
 * - Visibility control for integration with other XR scripts
 * - Fires events for controller lifecycle coordination
 *
 * This script should be attached to a parent entity (typically the same entity as XrSession).
 * Use it in conjunction with the `XrNavigation` and `XrMenu` scripts.
 *
 * @example
 * // Add to camera parent entity
 * cameraParent.addComponent('script');
 * cameraParent.script.create(XrControllers, {
 *     properties: {
 *         basePath: 'https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets/dist/profiles'
 *     }
 * });
 */
