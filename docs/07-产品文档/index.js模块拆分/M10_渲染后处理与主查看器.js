/* =====================================================================
 * 【M10】渲染后处理与主查看器
 * =====================================================================
 * 层级      : L3 查看器主体层
 * 原始范围  : index.js 第 88371 ~ 88919 行（共 549 行）
 * 功能      : 渲染后处理设置（渲染器/色调映射/后效开关）与 Viewer 主类：负责加载 GS 模型、装配碰撞/标注/拾取/输入/相机等全部子系统、性能预算、LOD 策略、加载流程与首帧事件。
 * 主要声明  : const patchChunk = (source, search, replacement, name) => {; const gammaChunkGlsl = `; const gammaChunkWgsl = `; const rendererTable = {; const tonemapTable = {; const applyPostEffectSettings = (cameraFrame, settings) => {; const anyPostEffectEnabled = (settings) => {; const vec = new Vec3();; const origIsColorBufferSrgb = RenderTarget.prototype.isColorBufferSrgb; class Viewer {
 * 依赖      : L0；M02~M09 全部核心模块
 * 供谁使用  : M12 主入口
 * 二次开发点: ★ LOD 锁定、保存镜头应用、性能预算（88741~88764）
 * ---------------------------------------------------------------------
 * ⚠️ 重要说明：
 *   本文件是从打包产物 index.js 按行号切出的「查阅切片」，代码仍处于
 *   原 bundle 的全局闭包作用域，不能独立运行。
 *   用途：定位功能、理解逻辑、精准修改。修改后如需合并回原文件，
 *   使用同目录 merge_back.py 脚本（按原始行号区间替换）。
 * ===================================================================== */
const patchChunk = (source, search, replacement, name) => {
    if (!source.includes(search)) {
        console.warn(`patchChunk: substring not found in '${name}', shader chunk patch may be out of sync with the engine.`);
    }
    return source.replace(search, replacement);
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
            cameraEntity.camera.horizontalFov = graphicsDevice.width > graphicsDevice.height;
            // fit clipping planes to bounding box
            const boundRadius = sceneBound.halfExtents.length();
            // calculate the forward distance between the camera to the bound center
            vec.sub2(sceneBound.center, camera.position);
            const dist = vec.dot(cameraEntity.forward);
            const far = Math.max(dist + boundRadius, 1e-2);
            const near = Math.max(dist - boundRadius, far / (1024 * 16));
            cameraEntity.camera.farClip = far;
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
            }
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
            if (!config.noui) {
                this.navCursor = new NavCursor(app, camera, collision ?? null, events, state);
            }
            this.debugPanel = new DebugPanel(global, this.cameraManager);
            const { gsplat } = app.scene;
            // quality budget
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
                    const quality = platform.mobile ? budgets.mobile : budgets.desktop;
                    return state.performanceMode ? quality.low : quality.high;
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
                    if (config.camera) {
                        console.log('[engine] 🎯 readyHandler 开始应用 camera:', config.camera);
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
                            }
                            else if (config.camera.position && config.camera.angles && config.camera.distance) {
                                // b) 完整 captureCameraState 输出（DB 实际存储格式！）
                                //    用 restoreCameraState 精确还原：位置 + 欧拉角 + 距离 + FOV + 模式
                                restoreCameraState(this.cameraManager, state, {
                                    position: config.camera.position,
                                    angles: config.camera.angles,
                                    distance: config.camera.distance,
                                    fov: config.camera.fov ?? 60,
                                    mode: config.camera.mode ?? 'orbit'
                                });
                                console.log('[engine] ✅ restoreCameraState 完成 (captureCameraState 完整格式)');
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