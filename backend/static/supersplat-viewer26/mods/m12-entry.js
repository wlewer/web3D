/* ===== M12 主入口与消息协议 (含自研:postMessage/camera广播/pick ★) =====
 * 物理拆分模块 (M12)
 * 原始范围: index.js 第 89876~90976 行  (源: index - 副本.js)
 * 加载方式: 经典 <script> 顺序加载，与相邻模块共享全局作用域
 * 改动约定: 可直接编辑本文件；自研改动标 ★ 并同步 CUSTOM_PATCHES.md
 *
 * ██████ ⚠️ 高危区：本文件承载【单击聚焦 / 双击飞近】的拾取全链（doPick）⚠️ ██████
 * 三处易改失效点（2026-10-16 多轮排查定案，详见 index.html 头部横幅）：
 *   ① sceneBound 读取必须 `viewer.sceneBound || window.__wbSceneBound`（全局回退）
 *   ② modal/iframe 嵌套下 screenToWorld 存在但返回无效、AABB 射线打偏
 *      ⇒ doPick 最终 null 处的 pickSurface 兜底（Promise.race 1.2s）绝不可删
 *   ③ 改完本文件必须 bump index.html 的 ?_cb= 且同步 ShowcasePage.tsx 的
 *      VIEWER_VERSION，否则展厅 modal 的 iframe 刷新也不生效
 * 验证手段：standalone 正常 ≠ modal 正常，必须两者都测（历史踩坑 4 次）。
 */
const loadGsplat = async (app, config, progressCallback) => {
    const { contents, contentUrl } = config;
    // ★ 2026-09-02 加固：加载前确保 SPZ parser 已注册（双保险）。
    //   模块级 patch 若因任何时机原因未生效，此处兜底注册，避免 .spz 被当成 PLY
    //   fallback 去加载 xxx.spz-gsplat companion → "Invalid ply header" 黑屏。
    const _gsplatHandler = app.loader.getHandler('gsplat');
    if (_gsplatHandler && _gsplatHandler.parsers && _gsplatHandler.parsers.splat && !_gsplatHandler.parsers.spz) {
        _gsplatHandler.parsers.spz = registerSpzParser(_gsplatHandler.parsers.splat);
        console.log('[M12 PATCH] SPZ parser 延迟注册（loadGsplat 兜底）');
    }
    const c = contents;
    const filename = new URL(contentUrl, location.href).pathname.split('/').pop();
    const data = filename.toLowerCase() === 'meta.json' ? await (await contents).json() : undefined;
    const asset = new Asset(filename, 'gsplat', { url: contentUrl, filename, contents: c }, data);
    return new Promise((resolve, reject) => {
        asset.on('load', () => {
            const entity = new Entity('gsplat');
            // 模型自身坐标系校正：优先用 URL 传入的 modelTransform（动态镜头校正，来自拍照/metadata）
			// 注意：camera（拍照保存的镜头）是相机位姿，与此处模型自身坐标校正相互独立，互不覆盖
			if (config.modelTransform && config.modelTransform.rotation) {
			// ★ 2026-09-23 单位契约修复（用户实测「后台设 X180° 但界面无变化」的终极根因）：
			//   modelTransform.rotation 的**存储契约是弧度**（后台编辑器 toRad、THREE 生态一致），
			//   而 PlayCanvas 的 setLocalEulerAngles/Quat.setFromEulerAngles **吃角度**——
			//   直接传 3.1416 会被当 3.14°≈不转；else 分支的 180（度）却有效，
			//   造成「没配置的模型被硬翻、认真配了校正的模型反而没效果」的悖论。
			//   此处按契约做弧度→度转换：admin 设 180° → 存 3.1416 → 这里 setLocalEulerAngles(180,…)。
			const RAD2DEG = 180 / Math.PI;
			const r = config.modelTransform.rotation;          // [x, y, z] 弧度（存储契约）
			entity.setLocalEulerAngles(r[0] * RAD2DEG, r[1] * RAD2DEG, r[2] * RAD2DEG);
			if (config.modelTransform.position) {
				const p = config.modelTransform.position;        // [x, y, z]
				entity.setLocalPosition(p[0], p[1], p[2]);
			}
			if (config.modelTransform.scale !== undefined) {
				const s = config.modelTransform.scale;
				if (Array.isArray(s)) entity.setLocalScale(s[0], s[1], s[2]);
				else entity.setLocalScale(s, s, s);
			}
			} else {
			// 兜底：无 modelTransform 时保持原硬编码 Z 轴 180° 翻转（历史行为，单位为度）
			entity.setLocalEulerAngles(0, 0, 180);
			}
            entity.addComponent('gsplat', {
                unified: true,
                asset
            });
            app.root.addChild(entity);
            // ★ 2026-11-11：暴露给后台向导的"旋转工具"（拖动实时转，松手再落库）
            //   角度单位为度（与 setLocalEulerAngles 一致）；读取同样返回度
            window.__wbEntity = entity;
            window.__wbGridLocalBox = null;   // 换模型：网格局部盒缓存失效
            window.__wbSetModelRotation = (x, y, z) => {
                try { entity.setLocalEulerAngles(x, y, z); } catch (e) { /* ignore */ }
            };
            window.__wbGetModelRotation = () => {
                try {
                    const e = entity.getLocalEulerAngles();
                    return [e.x || 0, e.y || 0, e.z || 0];
                } catch (e) { return [0, 0, 180]; }
            };
            // ★ 2026-11-12：姿态整体写入（旋转度 + 位移米）——「移动」工具的功劳与「撤销」都走这里
            window.__wbSetModelPose = (rotDeg, pos) => {
                try {
                    if (Array.isArray(rotDeg) && rotDeg.length === 3) {
                        entity.setLocalEulerAngles(rotDeg[0], rotDeg[1], rotDeg[2]);
                    }
                    if (Array.isArray(pos) && pos.length === 3) {
                        entity.setLocalPosition(pos[0], pos[1], pos[2]);
                    }
                    // 姿态改了 ⇒ 网格要跟着落回新的世界地面/中心（仅编辑网格开启时）
                    if (window.__wbGridOn) { try { window.__wbSetGridVisible(true); } catch (_e2) { /* ignore */ } }
                    return true;
                } catch (e) { return false; }
            };
            window.__wbGetModelPosition = () => {
                try {
                    const p = entity.getLocalPosition();
                    return [p.x, p.y, p.z];
                } catch (e) { return [0, 0, 0]; }
            };
            resolve(entity);
        });
        let watermark = 0;
        asset.on('progress', (received, length) => {
            const progress = Math.min(1, received / length) * 100;
            if (progress > watermark) {
                watermark = progress;
                progressCallback(Math.trunc(watermark));
            }
        });
        asset.on('error', (err) => {
            console.log(err);
            reject(err);
        });
        app.assets.add(asset);
        app.assets.load(asset);
    });
};
// ★ 引擎向父页面（ShowcasePage）上报进度的辅助函数。
//   父页面（ShowcasePage）监听 'viewer-loaded' / 'viewer:first-frame' / 'viewer:ready' / 'viewer:progress'
//   来推进 UI 进度条、解除加载遮罩、启用截图保存按钮（is3DReady 门控）。
//   之前引擎完全不汇报这些消息，导致父页面永远卡在 "流式加载中..."，is3DReady 永为 false，
//   保存按钮一直显示 "等待 3D 加载完成"——这是 "保存无反应" 的真正根因。
const _postToParent = (msg) => {
    try {
        if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
            window.parent.postMessage(msg, '*');
        }
    }
    catch { /* 跨域异常静默 */ }
};
let _viewerFirstFrameSent = false; // 防止 frame:ready 多次触发时重复发消息
let _viewerReadySent = false; // 防止 ready 多次触发时重复发消息
const loadSkybox = (app, url) => {
    return new Promise((resolve, reject) => {
        const asset = new Asset('skybox', 'texture', {
            url
        }, {
            type: 'rgbp',
            mipmaps: false,
            addressu: 'repeat',
            addressv: 'clamp'
        });
        asset.on('load', () => {
            resolve(asset);
        });
        asset.on('error', (err) => {
            console.log(err);
            reject(err);
        });
        app.assets.add(asset);
        app.assets.load(asset);
    });
};
const createApp = async (canvas, config) => {
    const useWebGPU = config.renderer === 'webgpu';
    // Create the graphics device. The engine auto-appends WebGL2/null fallbacks
    // when WebGPU isn't supported. Request xrCompatible so the device — WebGPU
    // (via XRGPUBinding) or the WebGL fallback — is usable for AR/VR.
    const device = await createGraphicsDevice(canvas, {
        deviceTypes: useWebGPU ? ['webgpu'] : [],
        antialias: false,
        depth: true,
        stencil: false,
        xrCompatible: true,
        powerPreference: 'high-performance'
    });
    console.log(`Renderer: ${device.deviceType}`);
    // The engine may have fallen back from WebGPU to WebGL2; downstream code
    // (voxel overlay, XR, gsplat renderer selection) needs the *actual* renderer.
    const renderer = device.deviceType === 'webgpu' ? 'webgpu' : 'webgl';
    // Set maxPixelRatio so the XR framebuffer scale factor is computed correctly.
    // Regular rendering bypasses maxPixelRatio via the custom initCanvas sizing.
    device.maxPixelRatio = window.devicePixelRatio;
    // Create the application
    const app = new App(canvas, {
        graphicsDevice: device,
        mouse: new Mouse(canvas),
        touch: new TouchDevice$1(canvas),
        keyboard: new Keyboard(window)
    });
    // enable anonymous CORS for image loading in safari (must be set before any
    // texture asset starts loading, otherwise the <img> is fetched without the
    // crossorigin attribute and WebGL rejects it with SecurityError)
    app.loader.getHandler('texture').imgParser.crossOrigin = 'anonymous';
    // ===== ★ 2026-11-12：世界坐标网格（对齐官方编辑器：十年尺度分层 + 径向淡出）=====
    //   旋转/移动模式下由父页 postMessage('wb:grid') 开/关；贴模型包围盒最低点。
    //   ★ 为什么不再用「单一固定范围线框」（2026-11-12 用户截图实证）：
    //     低机位看地面时，固定半宽的网格外沿会切出一条直线，线外全黑（"被切断黑屏一片"）；
    //     远处的 1m 线在透视下还会挤成一条白带（摩尔纹）。
    //   官方 infinite-grid 的口径是「按像素尺度分十年层、逐层淡出」。这里用等价的线框实现：
    //     · 三档十年层：1m（近场 44m）/ 5m（中景 160m）/ 25m（远景 420m）；
    //     · 每档在半径 70% 处开始逐顶点 alpha 淡出到 0 ⇒ 看不到边界，也没有白带；
    //     · 顶点色同时承载颜色与 alpha（emissiveVertexColor='rgb' + opacityVertexColor='a'）。
    let _wbGridEntity = null;
    /**
     * ★ 2026-11-22：网格必须落在“当前姿态下的世界 AABB”上。
     *   sceneBound（m10）是**加载时**的 world AABB；用户在第二步拖动/旋转模型后它就是旧值，
     *   网格会留在原地（用户截图「网格乱跑、没盖住模型」的一种成因）。
     *   做法：首次把 world AABB 的 8 角反变换回实体局部空间缓存；之后每次重建时再用
     *   当前 getWorldTransform() 正变换回来 ⇒ 网格中心/地面/尺度始终跟随模型。
     */
    function _wbGridWorldBox(sb) {
        const ent = window.__wbEntity;
        if (!sb || !sb.center || !sb.halfExtents || !ent) return sb;
        try {
            const wtm = ent.getWorldTransform();
            const corners = (m, c, h) => {
                let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
                for (let ix = 0; ix < 2; ix++) for (let iy = 0; iy < 2; iy++) for (let iz = 0; iz < 2; iz++) {
                    const p = m.transformPoint(new Vec3(
                        c.x + (ix ? h.x : -h.x), c.y + (iy ? h.y : -h.y), c.z + (iz ? h.z : -h.z)
                    ), new Vec3());
                    if (p.x < mn[0]) mn[0] = p.x; if (p.x > mx[0]) mx[0] = p.x;
                    if (p.y < mn[1]) mn[1] = p.y; if (p.y > mx[1]) mx[1] = p.y;
                    if (p.z < mn[2]) mn[2] = p.z; if (p.z > mx[2]) mx[2] = p.z;
                }
                return {
                    center: { x: (mn[0] + mx[0]) / 2, y: (mn[1] + mx[1]) / 2, z: (mn[2] + mx[2]) / 2 },
                    halfExtents: { x: (mx[0] - mn[0]) / 2, y: (mx[1] - mn[1]) / 2, z: (mx[2] - mn[2]) / 2 }
                };
            };
            if (!window.__wbGridLocalBox) {
                window.__wbGridLocalBox = corners(wtm.clone().invert(), sb.center, sb.halfExtents);
            }
            const lb = window.__wbGridLocalBox;
            return corners(wtm, lb.center, lb.halfExtents);
        } catch (_e) { return sb; }
    }
    /**
     * ★★ 2026-11-22：父页 `wb:grid` 往往早于模型加载完成（向导点开旋转工具即可下发），
     *   此时 `__wbSceneBound` 还不存在 ⇒ 网格会按默认 1m/180m 建好并**永久留在那儿**
     *   （用户截图「网格没盖住模型」的第二成因）。这里在包围盒缺席时挂一个低频观察，
     *   一旦 m10 写入 sceneBound 就按真实足印重建一次；关闭网格/离页自动清理。
     */
    let _wbGridWaitTimer = null;
    let _wbGridWaitSince = 0;
    function _wbGridStopWatch() {
        if (_wbGridWaitTimer) { clearInterval(_wbGridWaitTimer); _wbGridWaitTimer = null; }
    }
    function _wbGridWatchBound() {
        if (_wbGridWaitTimer) return;
        _wbGridWaitSince = performance.now();
        _wbGridWaitTimer = setInterval(() => {
            if (!window.__wbGridOn) { _wbGridStopWatch(); return; }
            if (performance.now() - _wbGridWaitSince > 120000) { _wbGridStopWatch(); return; }
            const s = window.__wbSceneBound;
            if (s && s.center && s.halfExtents) {
                _wbGridStopWatch();
                try { window.__wbSetGridVisible(true); } catch (_e) { /* ignore */ }
            }
        }, 400);
    }
    function _wbGridSig(sb) {
        if (!sb || !sb.center || !sb.halfExtents) return '';
        return [sb.center.x, sb.center.y, sb.center.z, sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z]
            .map((v) => (Math.round(v * 1000) / 1000)).join(',');
    }
    window.__wbSetGridVisible = (on) => {
        try {
            if (_wbGridEntity) { _wbGridEntity.destroy(); _wbGridEntity = null; }
            // 编辑模式标志：m10 的 applyCamera 据此放宽远平面（网格不会被 farClip 裁出硬边）
            window.__wbEditGridOn = !!on;
            if (!on) { window.__wbGridOn = false; _wbGridStopWatch(); return false; }
            const _sbRaw = window.__wbSceneBound;
            // m10 的 sceneBound 若更新过（如 LOD 紧凑化），局部盒缓存必须重取
            const _sig = _wbGridSig(_sbRaw);
            if (_sig && window.__wbGridBoundSig !== _sig) {
                window.__wbGridBoundSig = _sig;
                window.__wbGridLocalBox = null;
            }
            const sb = _wbGridWorldBox(_sbRaw);
            // sceneBound 是 AABB（没有 .min）⇒ 最低点 = center.y - halfExtents.y
            const y0 = (sb && sb.center && sb.halfExtents)
                ? (sb.center.y - sb.halfExtents.y + 0.002)
                : 0;
            const cx = Math.round(sb && sb.center ? sb.center.x : 0);
            const cz = Math.round(sb && sb.center ? sb.center.z : 0);
            // ★★ 2026-11-22 自适应尺度：旧网格半径写死 44/100/180m，几百米~公里的
            //   大场景只盖住一小块（用户截图实证）。这里按包围盒半对角线放大：
            //   · 用半对角线（不是 max(hx,hz)）⇒ 模型任意偏航旋转后仍在圆内；
            //   · 外圈 180×s ≥ 1.125×半对角线 ⇒ 网格完整涵盖模型；
            //   · 小模型（≤320m 半对角）s=1，保持原 1m/5m/25m 十年层观感。
            const he = (sb && sb.halfExtents) || null;
            const foot = he ? Math.hypot(Math.abs(he.x), Math.abs(he.z)) : 0;
            const gs = foot > 0 ? Math.max(1, foot / 160) : 1;
            const pos = [];
            const col = [];
            const idx = [];
            // 一条线按 sub 米分段，逐顶点算径向淡出（超过 fade0 后线性淡到 0）
            // 颜色在顶点上直接给出"实际亮度"（不透明度用抖动实现，见材质处）；alpha 只承载径向淡出
            const emit = (x1, z1, x2, z2, rgb, k, R, sub, fade0) => {
                const len = Math.hypot(x2 - x1, z2 - z1);
                const n = Math.max(1, Math.ceil(len / sub));
                let prev = -1;
                for (let i = 0; i <= n; i++) {
                    const t = i / n;
                    const x = x1 + (x2 - x1) * t;
                    const z = z1 + (z2 - z1) * t;
                    const d = Math.hypot(x - cx, z - cz);
                    const f = d <= fade0 ? 1 : Math.max(0, (R - d) / (R - fade0));
                    if (f <= 0.002) { prev = -1; continue; }
                    pos.push(x, y0, z);
                    // ★ 淡出用"亮度→0"而不是 alpha：本引擎 splat 不写深度，网格只能用不透明 pass 才
                    //   画在模型之下；若再用 alpha 抖动淡出，远处密排线会变成一片雪花噪点。
                    //   预览底色是黑 ⇒ 亮度渐隐与透明度渐隐视觉等价，且线条始终干净。
                    col.push(rgb[0] * k * f * 255, rgb[1] * k * f * 255, rgb[2] * k * f * 255, 255);
                    const cur = pos.length / 3 - 1;
                    if (prev >= 0) idx.push(prev, cur);
                    prev = cur;
                }
            };
            const bands = [
                { step: 1 * gs, R: 44 * gs, rgb: [0.68, 0.73, 0.80], k: 0.52, sub: 2 * gs },
                { step: 5 * gs, R: 100 * gs, rgb: [0.74, 0.79, 0.86], k: 0.56, sub: 10 * gs },
                { step: 25 * gs, R: 180 * gs, rgb: [0.80, 0.85, 0.92], k: 0.60, sub: 25 * gs }
            ];
            // 淡出起点：至少要盖到模型足印（否则外圈还没到模型边缘就消失了），
            // 但不超过本圈半径的 92%（保住"看不到硬边界"的原始设计）。
            const fadeStart = (R) => Math.min(R * 0.92, Math.max(R * 0.55, foot * 0.9));
            for (let k = 0; k < bands.length; k++) {
                const bd = bands[k];
                const n = Math.floor(bd.R / bd.step);
                const fd = fadeStart(bd.R);
                for (let i = -n; i <= n; i++) {
                    if (i === 0) continue; // 主轴单独用彩色线画
                    const off = i * bd.step;
                    emit(cx - bd.R, cz + off, cx + bd.R, cz + off, bd.rgb, bd.k, bd.R, bd.sub, fd);
                    emit(cx + off, cz - bd.R, cx + off, cz + bd.R, bd.rgb, bd.k, bd.R, bd.sub, fd);
                }
            }
            // 红 X / 蓝 Z 轴：穿过模型中心，端点同样淡出，不会在画面里突然断头
            const axR = 200 * gs, axSub = 20 * gs, axFade = fadeStart(axR);
            emit(cx - axR, cz, cx + axR, cz, [0.96, 0.30, 0.30], 1.0, axR, axSub, axFade);
            emit(cx, cz - axR, cx, cz + axR, [0.32, 0.54, 1.0], 1.0, axR, axSub, axFade);

            const mesh = new Mesh(app.graphicsDevice);
            mesh.clear(true, false);
            mesh.setPositions(pos);
            mesh.setColors32(col, pos.length / 3);
            mesh.setIndices(idx);
            mesh.update(PRIMITIVE_LINES);
            const mat = new StandardMaterial();
            mat.useLighting = false;
            mat.useSkybox = false;
            mat.useFog = false;
            mat.useTonemap = false;
            mat.ambient = new Color(0, 0, 0);
            mat.diffuse = new Color(0, 0, 0);
            mat.specular = new Color(0, 0, 0);
            mat.emissive = new Color(1, 1, 1);
            mat.emissiveVertexColor = true;
            mat.emissiveVertexColorChannel = 'rgb';
            mat.opacityVertexColor = true;
            mat.opacityVertexColorChannel = 'a';
            mat.opacity = 1;
            // ★ 2026-11-12 遮挡顺序：splat 渲染不写深度且排在透明 pass，若网格也用混合
            //   就会被画在模型之上（实测"网格线穿透模型"）。改为不透明 pass + 抖动透明
            //   （bayer8，与官方 dither 思路一致）⇒ 先画地面、再由模型覆盖，远近遮挡正确。
            mat.blendType = BLEND_NONE;
            mat.depthWrite = true;
            mat.update();
            const mi = new MeshInstance(mesh, mat);
            mi.cull = false;
            const ent = new Entity('wb-world-grid');
            ent.addComponent('render', { meshInstances: [mi], castShadows: false, receiveShadows: false });
            app.root.addChild(ent);
            _wbGridEntity = ent;
            window.__wbGridOn = true;
            window.__wbGridInfo = {
                unit: +gs.toFixed(3), majorEvery: 5,
                extent: Math.round(180 * gs), footprint: Math.round(foot), y: y0,
                bands: bands.map(b => ({ step: +b.step.toFixed(3), extent: Math.round(b.R) }))
            };
            // 包围盒缺席 ⇒ 先按默认网格顶上，等 m10 写入真实 AABB 后自动重建
            if (!(foot > 0)) _wbGridWatchBound(); else _wbGridStopWatch();
            return true;
        } catch (err) {
            console.log('[wb-grid] failed', err);
            window.__wbGridOn = false;
            return false;
        }
    };

    // ===== ★ 2026-11-12：官方 PlayCanvas 变换 gizmo（上传向导「移动 / 旋转」工具）=====
    //   需求：后台上传向导要"直接在模型上的变换工具"= 官方 SuperSplat 编辑器同款
    //        （官方 TransformTool：移动(1) / 旋转(2) 两个档位，各自一个 gizmo）。
    //   实现：m32-wb-official-gizmo.js 原样搬入 playcanvas/extras/gizmo 源码（见生成器
    //         backend/scripts/build_official_gizmo.mjs），这里只做装配：
    //     - 独立 Layer（clearDepthBuffer）⇒ 始终盖在模型上；
    //     - 旋转档 rotationMode='orbit' + local（官方 RotateTool 同款）；
    //       移动档 coordSpace='world'（X/Z 水平、Y 竖直，与地面网格一致）；
    //     - 直接 attach 到模型实体（不引入官方 pivot/handler 体系）⇒ 转/移的就是模型自身；
    //     - 官方把监听挂 canvas 上，会和 viewer26 相机输入抢同一事件 ⇒ 这里摘掉，
    //       改用 document 捕获层驱动：命中拖柄才截断（stopImmediatePropagation），
    //       空白处照常环绕、滚轮照常缩放；
    //     - 按需渲染（autoRender 关闭）⇒ 拖拽/hover 时主动 renderNextFrame。
    let _wbGizmo = null;              // 当前挂载的 gizmo（document 捕获层驱动它）
    let _wbGizmoMode = 'rotate';
    const _wbGizmos = { rotate: null, translate: null };
    let _wbGizmoLayer = null;
    let _wbGizmoDragging = false;
    let _wbGizmoBridge = null;
    const _wbGizmoCanvas = () => app.graphicsDevice.canvas;
    const _wbGizmoSize = () => {
        // 屏幕恒定尺寸。官方 TransformTool 口径 size = 1200 / max(clientW, clientH)（CSS 像素、
        // 假设 DPR=1）；本引擎按设备像素算屏幕尺寸 ⇒ 统一换算成设备像素 max(W,H)，
        // 系数 320：实拍环直径约占画布高 10%，与官方编辑器观感一致。
        const c = _wbGizmoCanvas();
        const w = c.width || (c.clientWidth || 1) * (window.devicePixelRatio || 1);
        const h = c.height || (c.clientHeight || 1) * (window.devicePixelRatio || 1);
        return 840 / Math.max(1, Math.max(w, h));
    };
    const _wbGizmoPose = () => {
        // 模型实体的当前姿态（度 + 米），随拖拽实时回报父页
        const ent = window.__wbEntity;
        if (!ent) return null;
        try {
            const e = ent.getLocalEulerAngles();
            const p = ent.getLocalPosition();
            return { rotation: [e.x || 0, e.y || 0, e.z || 0], position: [p.x, p.y, p.z] };
        } catch (_e) { return null; }
    };
    window.__wbGizmoPose = _wbGizmoPose;
    const _wbGizmoDropBridge = () => {
        if (!_wbGizmoBridge) return;
        document.removeEventListener('pointerdown', _wbGizmoBridge.down, true);
        document.removeEventListener('pointermove', _wbGizmoBridge.move, true);
        document.removeEventListener('pointerup', _wbGizmoBridge.up, true);
        document.removeEventListener('pointercancel', _wbGizmoBridge.up, true);
        _wbGizmoBridge = null;
    };
    const _wbGizmoCreate = (mode, camEnt) => {
        const lib = window.__wbOfficialGizmo;
        if (!_wbGizmoLayer) {
            const exist = app.scene.layers.layerList.find(l => l && l.name === 'WbEditGizmo');
            _wbGizmoLayer = exist || lib.Gizmo.createLayer(app, 'WbEditGizmo');
        }
        const g = mode === 'translate'
            ? new lib.TranslateGizmo(camEnt.camera, _wbGizmoLayer)
            : new lib.RotateGizmo(camEnt.camera, _wbGizmoLayer);
        if (mode === 'translate') {
            g.coordSpace = 'world';
        } else {
            g.rotationMode = 'orbit';
            g.coordSpace = 'local';
        }
        g.snap = false;
        g.size = _wbGizmoSize();
        // 官方自带 canvas 监听会与相机输入冲突（同一元素上的监听无法靠 stopPropagation 拦截）
        const cv = _wbGizmoCanvas();
        cv.removeEventListener('pointerdown', g._onPointerDown);
        cv.removeEventListener('pointermove', g._onPointerMove);
        cv.removeEventListener('pointerup', g._onPointerUp);
        g.on('render:update', () => { app.renderNextFrame = true; });
        g.on('transform:start', () => { _wbGizmoDragging = true; });
        g.on('transform:move', () => {
            app.renderNextFrame = true;
            const pose = _wbGizmoPose();
            if (pose) {
                try {
                    window.parent.postMessage({
                        type: 'wb:gizmo-move', mode, rotation: pose.rotation, position: pose.position
                    }, '*');
                } catch (_e) { /* ignore */ }
            }
        });
        g.on('transform:end', () => {
            _wbGizmoDragging = false;
            app.renderNextFrame = true;
            const pose = _wbGizmoPose();
            if (pose) {
                try {
                    window.parent.postMessage({
                        type: 'wb:gizmo-done', mode, rotation: pose.rotation, position: pose.position
                    }, '*');
                } catch (_e) { /* ignore */ }
            }
            // 拖拽结束 ⇒ 模型世界 AABB 变了，网格（若开着）跟着重算
            if (window.__wbGridOn) { try { window.__wbSetGridVisible(true); } catch (_e3) { /* ignore */ } }
        });
        return g;
    };
    /** on=false 关闭；on=true 时 mode 决定档位（rotate | translate），同一时刻只挂一个 */
    window.__wbSetGizmoVisible = (on, mode) => {
        try {
            const lib = window.__wbOfficialGizmo;
            if (!lib || !lib.RotateGizmo || !lib.TranslateGizmo) {
                return { ok: false, reason: 'gizmo-lib-missing' };
            }
            if (!on) {
                if (_wbGizmo) {
                    _wbGizmo.detach();
                    _wbGizmo.root.enabled = false;
                }
                _wbGizmoDropBridge();
                _wbGizmoDragging = false;
                window.__wbGizmoOn = false;
                app.renderNextFrame = true;
                return { ok: true, visible: false };
            }
            const ent = window.__wbEntity;
            if (!ent) {
                return { ok: false, reason: 'model-not-ready' };
            }
            const camEnt = app.root.findByName('camera');
            if (!camEnt || !camEnt.camera) {
                return { ok: false, reason: 'camera-not-ready' };
            }
            const want = mode === 'translate' ? 'translate' : 'rotate';
            // 换档：先摘掉旧档（detach + 停用），两条 gizmo 共用同一个 Layer
            if (_wbGizmo && _wbGizmoMode !== want) {
                _wbGizmo.detach();
                _wbGizmo.root.enabled = false;
                _wbGizmo = null;
            }
            if (!_wbGizmos[want]) _wbGizmos[want] = _wbGizmoCreate(want, camEnt);
            _wbGizmo = _wbGizmos[want];
            _wbGizmoMode = want;
            _wbGizmo.camera = camEnt.camera;
            _wbGizmo.size = _wbGizmoSize();
            _wbGizmo.attach([ent]);
            // document 捕获层（早于 canvas 上的相机输入监听）：命中拖柄才拦截
            if (!_wbGizmoBridge) {
                const down = (e) => {
                    if (!_wbGizmo || !_wbGizmo.enabled) return;
                    const hit = _wbGizmo._getSelection(e.offsetX, e.offsetY);
                    if (!hit[0]) return;
                    e.stopImmediatePropagation();
                    e.preventDefault();
                    _wbGizmo._onPointerDown(e);
                };
                const move = (e) => {
                    if (!_wbGizmo || !_wbGizmoDragging) return;
                    // 指针在 iframe 外松开时 button 已归零：按 up 收尾，避免拖拽状态卡死
                    if (e.buttons === 0) { e.stopImmediatePropagation(); _wbGizmo._onPointerUp(e); return; }
                    e.stopImmediatePropagation();
                    _wbGizmo._onPointerMove(e);
                };
                const up = (e) => {
                    if (!_wbGizmo || !_wbGizmoDragging) return;
                    e.stopImmediatePropagation();
                    _wbGizmo._onPointerUp(e);
                };
                _wbGizmoBridge = { down, move, up };
                document.addEventListener('pointerdown', down, true);
                document.addEventListener('pointermove', move, true);
                document.addEventListener('pointerup', up, true);
                document.addEventListener('pointercancel', up, true);
            }
            window.__wbGizmoOn = true;
            app.renderNextFrame = true;
            // 供父页/验收脚本定位环：把环半径与中心投影到屏幕像素（官方 gizmo 的 ringRadius=0.5）
            // 归一化到 canvas 尺寸（0~1），父页按 iframe 显示尺寸换算，避免 canvas 像素比误差
            let ringN = 0;
            let centerN = null;
            try {
                const cv = _wbGizmoCanvas();
                const pos = _wbGizmo.root.getLocalPosition();
                const edge = new Vec3(pos.x + _wbGizmo._scale * 0.5, pos.y, pos.z);
                const sp0 = new Vec2();
                const sp1 = new Vec2();
                camEnt.camera.worldToScreen(pos, sp0);
                camEnt.camera.worldToScreen(edge, sp1);
                ringN = Math.abs(sp1.x - sp0.x) / Math.max(1, cv.width);
                centerN = [sp0.x / Math.max(1, cv.width), sp0.y / Math.max(1, cv.height)];
            } catch (_e) { /* 投影失败不影响功能 */ }
            return {
                ok: true, mode: want, size: _wbGizmo.size, ringN, centerN,
                scale: _wbGizmo._scale, enabled: _wbGizmo.enabled
            };
        } catch (err) {
            console.log('[wb-gizmo] failed', err);
            window.__wbGizmoOn = false;
            return { ok: false, reason: (err && err.message) || String(err) };
        }
    };
    // 调试/标定钩子（只读+尺寸覆盖，不参与业务）：离线量环的屏幕像素尺寸用
    window.__wbGizmoDebug = () => ({
        on: !!window.__wbGizmoOn,
        mode: _wbGizmoMode,
        size: _wbGizmo ? _wbGizmo.size : null,
        scale: _wbGizmo ? _wbGizmo._scale : null,
        layerIndex: _wbGizmoLayer ? app.scene.layers.layerList.indexOf(_wbGizmoLayer) : null,
        layers: app.scene.layers.layerList.map(l => l.name)
    });
    // 三条轴的屏幕方向（归一化到画布宽/高）：验收/自动化拖拽用，避免猜屏幕方向
    window.__wbGizmoAxes = () => {
        try {
            if (!_wbGizmo) return null;
            const camEnt = app.root.findByName('camera');
            if (!camEnt || !camEnt.camera) return null;
            const cv = _wbGizmoCanvas();
            const pos = _wbGizmo.root.getLocalPosition();
            const sp0 = new Vec2();
            camEnt.camera.worldToScreen(pos, sp0);
            const dirs = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
            const out = {};
            for (const k in dirs) {
                const d = dirs[k];
                const sp1 = new Vec2();
                camEnt.camera.worldToScreen(
                    new Vec3(pos.x + d[0] * 2, pos.y + d[1] * 2, pos.z + d[2] * 2), sp1);
                out[k] = [(sp1.x - sp0.x) / Math.max(1, cv.width), (sp1.y - sp0.y) / Math.max(1, cv.height)];
            }
            return out;
        } catch (e) { return null; }
    };
    window.__wbGizmoSetSize = (sz) => {
        if (_wbGizmo && typeof sz === 'number' && sz > 0) { _wbGizmo.size = sz; app.renderNextFrame = true; return true; }
        return false;
    };

    // ★ 2026-11-12：海报/截屏专用——临时隐藏「编辑辅助」（世界网格 + gizmo 层）
    //   用户诉求：不管当时是否开着旋转/移动工具，拍出来的海报都必须干净不露工具。
    //   这里不销毁任何东西（仅切 enabled），返回同步的"恢复"闭包供 captureFrame 的 finally 调用。
    window.__wbHideEditOverlays = () => {
        const gridWas = !!(_wbGridEntity && _wbGridEntity.enabled);
        const layerWas = !!(_wbGizmoLayer && _wbGizmoLayer.enabled);
        if (_wbGridEntity) _wbGridEntity.enabled = false;
        if (_wbGizmoLayer) _wbGizmoLayer.enabled = false;
        return () => {
            if (_wbGridEntity) _wbGridEntity.enabled = gridWas;
            if (_wbGizmoLayer) _wbGizmoLayer.enabled = layerWas;
        };
    };

    // 实时读取环的屏幕度量（相机/模型异步就绪后位置会变，父页与验收脚本按需查询）
    window.__wbGizmoRing = () => {
        try {
            if (!_wbGizmo || !_wbGizmo.enabled) return null;
            const camEnt = app.root.findByName('camera');
            if (!camEnt || !camEnt.camera) return null;
            const cv = _wbGizmoCanvas();
            const pos = _wbGizmo.root.getLocalPosition();
            const edge = new Vec3(pos.x + _wbGizmo._scale * 0.5, pos.y, pos.z);
            const sp0 = new Vec2();
            const sp1 = new Vec2();
            camEnt.camera.worldToScreen(pos, sp0);
            camEnt.camera.worldToScreen(edge, sp1);
            return {
                ok: true,
                ringN: Math.abs(sp1.x - sp0.x) / Math.max(1, cv.width),
                centerN: [sp0.x / Math.max(1, cv.width), sp0.y / Math.max(1, cv.height)]
            };
        } catch (e) {
            return { ok: false, reason: (e && e.message) || String(e) };
        }
    };

    const cameraRoot = new Entity('camera root');
    app.root.addChild(cameraRoot);
    const camera = new Entity('camera');
    cameraRoot.addChild(camera);
    const light = new Entity('light');
    light.setEulerAngles(35, 45, 0);
    light.addComponent('light', {
        color: new Color(1.0, 0.98, 0.957),
        intensity: 1
    });
    app.root.addChild(light);
    app.scene.ambientLight.set(0.51, 0.55, 0.65);
    return { app, camera, renderer };
};
// initialize canvas size and resizing
const initCanvas = (global) => {
    const { app, events, state } = global;
    const { canvas } = app.graphicsDevice;
    // maximum pixel dimension we will allow along the shortest screen dimension based on platform
    const maxPixelDim = platform.mobile ? 1080 : 2160;
    // cap pixel ratio to limit resolution on high-DPI devices
    const calcPixelRatio = () => Math.min(maxPixelDim / Math.min(screen.width, screen.height), window.devicePixelRatio);
    // last known device pixel size (full resolution, before any quality scaling)
    const deviceSize = { width: 0, height: 0 };
    const set = (width, height) => {
        const ratio = calcPixelRatio();
        deviceSize.width = width * ratio;
        deviceSize.height = height * ratio;
    };
    const apply = () => {
        // don't resize the canvas during XR - the XR system manages its own framebuffers
        // and resetting canvas dimensions can invalidate the XRWebGLLayer
        if (app.xr?.active)
            return;
        const s = state.performanceMode ? 0.5 : 1.0;
        const w = Math.ceil(deviceSize.width * s);
        const h = Math.ceil(deviceSize.height * s);
        if (w !== canvas.width || h !== canvas.height) {
            canvas.width = w;
            canvas.height = h;
        }
    };
    const resizeObserver = new ResizeObserver((entries) => {
        const e = entries[0]?.contentBoxSize?.[0];
        if (e) {
            set(e.inlineSize, e.blockSize);
            app.renderNextFrame = true;
        }
    });
    resizeObserver.observe(canvas);
    events.on('performanceMode:changed', () => {
        app.renderNextFrame = true;
    });
    // Resize canvas before render() so the swap chain texture is acquired at the correct size.
    app.on('framerender', apply);
    // Disable the engine's built-in canvas resize — we handle it via ResizeObserver
    // @ts-ignore
    app._allowResize = false;
    set(canvas.clientWidth, canvas.clientHeight);
    apply();
};
// ★ [PATCH] SPZ parser 注册函数（模块级，供模块内 patch 与 loadGsplat 双重兜底调用）
//   SPZ = Niantic Spatial 的 .spz 格式（magic "NGSP"），是**独立量化格式**，不是 gzip(splat)！
//   结构（v2/v3，单 gzip 流 + 16 字节头）：
//     header(16): magic "NGSP" + version(u32) + numSplats(u32) + shDegree(u8) + fractionalBits(u8) + flags(u8)
//     属性块顺序：positions(9B/点,int24定点) + alphas(1B) + colors(3B,u8) + scales(3B,u8)
//                + rotations(3B v2 / 4B v3+,u8) + sh(harmonics 个字节/点,u8)
//   GSplatHandler._getParser() 不认识 .spz → fallback 到 PlyParser → 黑屏。
//   正确做法：完整解码 SPZ → 打包成标准 .splat 二进制(32B/点) → 用 blob URL 喂给 SplatParser
//            （SplatParser.load 内部硬 fetch url.load，不读 asset.file.contents，故必须用 blob URL 注入）。
//   格式细节来自官方 src/splat-transform/src/lib/readers/read-spz.ts（纯 JS，无 WASM）。
const registerSpzParser = (splatParser) => {
    const HARMONICS_COMPONENT_COUNT = [0, 9, 24, 45, 72]; // by shDegree 0..4
    const SPZ_COLOR_SCALE = 0.15;                         // SPZ 量化 color 的逆变换 scale
    const SH_C0 = 0.28209479177387814;                    // PlayCanvas .splat 的 SH_DC 约定
    const EPS = 1e-6;
    const clampU8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : (v | 0));

    // 读 1 个有符号 24-bit 定点 position 分量（little-endian，3 字节，符号扩展）
    const getFixed24 = (view, element, member) => {
        const o = element * 9 + member * 3;
        let v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
        if (v & 0x800000) v |= 0xff000000; // sign-extend
        return v;
    };

    // gzip 解压（与官方 read-spz.ts 同款）
    const decompressGzip = async (data) => {
        const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        const stream = new Blob([ab]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    };

    // SPZ → 标准 .splat 二进制(32B/点)，对齐 SplatParser 期望的输入格式
    const decodeSpzToSplat = (buf) => {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        if (dv.getUint32(0, true) !== 0x5053474e) throw new Error('invalid .spz (NGSP magic missing)');
        const version = dv.getUint32(4, true);
        if (version < 2 || version > 3) throw new Error(`unsupported .spz version ${version} (viewer26 仅支持 v2/v3 gzip)`);
        const numSplats = dv.getUint32(8, true);
        const shDegree = dv.getUint8(12);
        const fractionalBits = dv.getUint8(13);
        const HEADER = 16;
        const positionScale = 1.0 / (1 << fractionalBits);

        const positionsByteSize = numSplats * 9;
        const alphasByteSize = numSplats;
        const colorsByteSize = numSplats * 3;
        const scalesByteSize = numSplats * 3;
        const rotationsByteSize = numSplats * (version === 2 ? 3 : 4);
        const harmonics = HARMONICS_COMPONENT_COUNT[shDegree] || 0;
        const shByteSize = numSplats * harmonics;

        let off = HEADER;
        const positions = new DataView(buf.buffer, buf.byteOffset + off, positionsByteSize); off += positionsByteSize;
        const alphas = new DataView(buf.buffer, buf.byteOffset + off, alphasByteSize); off += alphasByteSize;
        const colors = new DataView(buf.buffer, buf.byteOffset + off, colorsByteSize); off += colorsByteSize;
        const scales = new DataView(buf.buffer, buf.byteOffset + off, scalesByteSize); off += scalesByteSize;
        const rotations = new DataView(buf.buffer, buf.byteOffset + off, rotationsByteSize); off += rotationsByteSize;
        // sh 块在此 viewer 中忽略（PlayCanvas GSplatData 仅含 DC 项 f_dc_0/1/2；高阶 SH 省略，颜色以 DC 为主）

        const out = new ArrayBuffer(numSplats * 32);
        const f32 = new Float32Array(out);
        const u8 = new Uint8Array(out);
        const q = [0, 0, 0, 0];
        for (let i = 0; i < numSplats; i++) {
            const f = i * 8;
            // position（raw float，SplatParser 直接读，不做变换）
            f32[f + 0] = getFixed24(positions, i, 0) * positionScale;
            f32[f + 1] = getFixed24(positions, i, 1) * positionScale;
            f32[f + 2] = getFixed24(positions, i, 2) * positionScale;
            // rotation → quaternion(w,x,y,z)；SplatParser 期望 uint8，解码为 (r/255*2-1) 后归一化
            if (version === 2) {
                const rx = rotations.getUint8(i * 3 + 0) / 127.5 - 1.0;
                const ry = rotations.getUint8(i * 3 + 1) / 127.5 - 1.0;
                const rz = rotations.getUint8(i * 3 + 2) / 127.5 - 1.0;
                q[3] = Math.sqrt(Math.max(0, 1 - (rx * rx + ry * ry + rz * rz)));
                q[0] = rx; q[1] = ry; q[2] = rz;
            } else {
                let packed = rotations.getUint32(i * 4, true);
                const cMask = (1 << 9) - 1;
                const largest = packed >>> 30;
                let sumSq = 0;
                q[0] = q[1] = q[2] = q[3] = 0;
                for (let j = 3; j >= 0; --j) {
                    if (j !== largest) {
                        const mag = packed & cMask;
                        const neg = (packed >>> 9) & 1;
                        packed >>>= 10;
                        let v = Math.SQRT1_2 * mag / cMask;
                        if (neg === 1) v = -v;
                        q[j] = v;
                        sumSq += v * v;
                    }
                }
                q[largest] = Math.sqrt(Math.max(0, 1 - sumSq));
            }
            // scale：SPZ 存 log 编码 → 还原 raw（SplatParser 会 Math.log(raw)）
            f32[f + 3] = Math.exp(scales.getUint8(i * 3 + 0) / 16.0 - 10.0);
            f32[f + 4] = Math.exp(scales.getUint8(i * 3 + 1) / 16.0 - 10.0);
            f32[f + 5] = Math.exp(scales.getUint8(i * 3 + 2) / 16.0 - 10.0);

            const u = i * 32 + 24;
            // color：SPZ f_dc = (byte/255 - 0.5)/0.15 → 编码回 PlayCanvas byte = (f_dc*SH_C0 + 0.5)*255
            u8[u + 0] = clampU8((((colors.getUint8(i * 3 + 0) / 255 - 0.5) / SPZ_COLOR_SCALE) * SH_C0 + 0.5) * 255);
            u8[u + 1] = clampU8((((colors.getUint8(i * 3 + 1) / 255 - 0.5) / SPZ_COLOR_SCALE) * SH_C0 + 0.5) * 255);
            u8[u + 2] = clampU8((((colors.getUint8(i * 3 + 2) / 255 - 0.5) / SPZ_COLOR_SCALE) * SH_C0 + 0.5) * 255);
            // opacity：SPZ 已量化 a*255（SplatParser 读 byte 后做 logit 还原），直接透传即可
            u8[u + 3] = clampU8(alphas.getUint8(i));
            // rotation：quaternion(w,x,y,z) → uint8 = (q*0.5+0.5)*255（SplatParser 解码为 (r/255*2-1) 后归一化）
            u8[u + 4] = clampU8((q[0] * 0.5 + 0.5) * 255); // x
            u8[u + 5] = clampU8((q[1] * 0.5 + 0.5) * 255); // y
            u8[u + 6] = clampU8((q[2] * 0.5 + 0.5) * 255); // z
            u8[u + 7] = clampU8((q[3] * 0.5 + 0.5) * 255); // w
        }
        return out;
    };

    return {
        _postError: splatParser._postError ? splatParser._postError.bind(splatParser) : undefined,
        load: async function (url, callback, asset) {
            let blobUrl = null;
            try {
                if (asset) asset.fire('progress', 5, 100);
                const compressed = new Uint8Array(await fetch(url.load).then(r => r.arrayBuffer()));
                if (asset) asset.fire('progress', 20, 100);
                let buf = compressed;
                if (buf[0] === 0x1f && buf[1] === 0x8b) buf = await decompressGzip(buf); // gzip 容器
                if (asset) asset.fire('progress', 60, 100);
                const splatBuf = decodeSpzToSplat(buf); // SPZ → .splat 二进制
                if (asset) asset.fire('progress', 80, 100);
                // 用 blob URL 注入解压+解码后的 .splat 数据（SplatParser.load 硬 fetch url.load）
                blobUrl = URL.createObjectURL(new Blob([splatBuf], { type: 'application/octet-stream' }));
                await splatParser.load.call(splatParser, { load: blobUrl, original: blobUrl }, callback, asset);
            } catch (err) {
                callback(err, null);
            } finally {
                if (blobUrl) URL.revokeObjectURL(blobUrl);
            }
        },
        open: splatParser.open.bind(splatParser)
    };
};

const main = async (canvas, settingsJson, config) => {
    const { app, camera, renderer } = await createApp(canvas, config);
    // create events
    const events = new EventHandler();
    // migrate legacy `retinaDisplay` preference (inverted) to `performanceMode`
    const legacyRetina = localStorage.getItem('retinaDisplay');
    if (legacyRetina !== null && localStorage.getItem('performanceMode') === null) {
        localStorage.setItem('performanceMode', String(legacyRetina === 'false'));
        localStorage.removeItem('retinaDisplay');
    }
    const storedPerformanceMode = localStorage.getItem('performanceMode');
    const state = observe(events, {
        loaded: false,
        performanceMode: storedPerformanceMode !== null ? storedPerformanceMode === 'true' : platform.mobile,
        progress: 0,
        inputMode: platform.mobile ? 'touch' : 'desktop',
        cameraMode: 'orbit',
        hasAnimation: false,
        animationDuration: 0,
        animationTime: 0,
        animationPaused: true,
        hasAR: false,
        hasVR: false,
        hasCollision: false,
        hasCollisionOverlay: false,
        walkAllowed: false,
        collisionOverlayEnabled: false,
        isFullscreen: false,
        controlsHidden: false,
        showAnnotations: localStorage.getItem('showAnnotations') !== 'false',
        // ★ 2026-10-31 嵌入（iframe）时 gaming 恒为 false：指针锁在子帧不可用（m08
        //   PointerLockManager._activate 的 2026-10-29 早退），而 gamingControls=true 会把
        //   单击走动/单击对焦的门禁关掉。localStorage 里的历史 true 不能再把用户锁死。
        gamingControls: window.parent === window && localStorage.getItem('gamingControls') === 'true'
    });
    const global = {
        app,
        settings: importSettings(settingsJson),
        config,
        state,
        events,
        camera,
        renderer
    };
    initCanvas(global);
    // start the application
    app.start();

    // ★ [PATCH] 2026-08-25: 注册 .spz 格式支持（SuperSplat 原版缺失 spz → splat 的映射）
    //   SPZ = gzip 压缩的 .splat 数据。GSplatHandler._getParser() 不认识 .spz，
    //   fallback 到 PlyParser → readPly() 检查 PLY magic header → 失败 → 卡住 40%。
    //   修复：在 parsers 表里注册 spz → 先 inflate 解压，再用 SplatParser 解析。
    (function _patchSpzSupport(_app) {
        const handler = _app.loader.getHandler('gsplat');
        if (!handler || !handler.parsers || !handler.parsers.splat) {
            console.warn('[M12 PATCH] ⚠️ 无法注册 SPZ parser：gsplat handler/parsers.splat 缺失');
            return;
        }
        if (!handler.parsers.spz) {
            handler.parsers.spz = registerSpzParser(handler.parsers.splat);
            console.log('[M12 PATCH] SPZ format support registered (.spz → inflate → SplatParser)');
        }
    })(app);
    // ★ 上报：引擎已初始化，模型加载即将开始。父页面据此把进度从 0% 推到 30%。
    _postToParent('viewer-loaded');
    // Initialize the load-time poster
    if (config.poster) {
        initPoster(events);
    }
    camera.addComponent('camera');
    // Initialize XR support (any backend; when the current device can't host a
    // session the UI can offer a reload into WebGL instead)
    initXr(global);
    // Initialize user interface
    initLocalization(config.lang);
    initUI(global);
    // Load model
    const gsplatLoad = loadGsplat(app, config, (progress) => {
        state.progress = progress;
        // ★ 上报：模型下载进度 0~100，父页面据此推进 UI 进度条
        _postToParent({ type: 'viewer:progress', progress: progress / 100 });
    });
    // Load skybox (continue without if it fails — e.g. CORS, 404)
    const skyboxLoad = config.skyboxUrl &&
        loadSkybox(app, config.skyboxUrl).then((asset) => {
            app.scene.envAtlas = asset.resource;
        }).catch((err) => {
            console.warn('Failed to load skybox:', err);
        });
    // Load collision data (type determined by file extension)
    let collisionLoad;
    if (config.collisionUrl) {
        const ext = new URL(config.collisionUrl, location.href).pathname.split('.').pop()?.toLowerCase();
        if (ext === 'glb') {
            collisionLoad = MeshCollision.fromGlb(app, config.collisionUrl).catch((err) => {
                console.warn('Failed to load mesh collision:', err);
                return null;
            });
        }
        else {
            collisionLoad = loadVoxelCollision(config.collisionUrl).catch((err) => {
                console.warn('Failed to load voxel data:', err);
                return null;
            });
        }
    }
    // Load and play sound
    if (global.settings.soundUrl) {
        const sound = new Audio(global.settings.soundUrl);
        sound.crossOrigin = 'anonymous';
        document.body.addEventListener('click', () => {
            if (sound) {
                sound.play();
            }
        }, {
            capture: true,
            once: true
        });
    }
    // ==================================================================
    // ★★ 2026-10-05：交互即释放 hold（退让路径）
    //   父页手势层在「机位退化/缺失」时会 disable() 退让 ⇒ 事件原样落回本 iframe ⇒
    //   这里能收到。接管路径则由父页显式转发 wb:release-hold（见上面的 message 分支）。
    //   两条路径都调 m15.releaseHold()（幂等），目的只有一个：用户一动手就不再干等 L1 灰微尘。
    // ==================================================================
    (function armHoldReleaseOnFirstInput() {
        var done = false;
        function fire() {
            if (done) return;
            done = true;
            try {
                if (window.__wbSkeleton && window.__wbSkeleton.releaseHold) window.__wbSkeleton.releaseHold();
            } catch (e) { /* 静默 */ }
            window.removeEventListener('pointerdown', fire, true);
            window.removeEventListener('wheel', fire, true);
            window.removeEventListener('touchstart', fire, true);
            window.removeEventListener('keydown', fire, true);
        }
        window.addEventListener('pointerdown', fire, true);
        window.addEventListener('wheel', fire, true);
        window.addEventListener('touchstart', fire, true);
        window.addEventListener('keydown', fire, true);
        // 兜底：m18 自适应/自动播放路径下若用户始终不交互，也不该让 release 机制空转
    })();

    // Create the viewer
    const viewer = new Viewer(global, gsplatLoad, skyboxLoad, collisionLoad);
    // ★ 上报：模型第一帧已渲染（启用 locklod 后 = 终态已就绪）。
    //   父页面收到后立即揭开海报、设置 is3DReady=true、启用截图保存按钮。
    //   重要：frame:ready 事件不是发在 PlayCanvas App 上，而是发在 gsplat 系统上
    //   （viewer.ts line 474/488/578: eventHandler = app.systems.gsplat）。
    //   之前监听 app.on('frame:ready', ...) 永远不会触发，所以父页面永远收不到 viewer:first-frame，
    //   is3DReady 永远为 false，保存按钮一直显示"等待 3D 加载完成"。
    const _gsplatSystem = viewer.global.app.systems?.gsplat;
    if (_gsplatSystem) {
        _gsplatSystem.on('frame:ready', () => {
            if (_viewerFirstFrameSent)
                return;
            _viewerFirstFrameSent = true;
            _postToParent('viewer:first-frame');
            // first-frame 后再延 200ms 报 ready（让后处理/特效有时间完成）
            setTimeout(() => {
                if (_viewerReadySent)
                    return;
                _viewerReadySent = true;
                _postToParent('viewer:ready');
            }, 200);
        });
    }
    else {
        // 兜底：gsplat 系统未就绪时（如非 gsplat 模型），5 秒后强制报 ready 防卡死
        console.warn('[engine] ⚠️ 未找到 app.systems.gsplat，5s 后强制报 ready');
        setTimeout(() => {
            if (!_viewerFirstFrameSent) {
                _viewerFirstFrameSent = true;
                _postToParent('viewer:first-frame');
            }
            if (!_viewerReadySent) {
                _viewerReadySent = true;
                _postToParent('viewer:ready');
            }
        }, 5000);
    }
    // ★ LOD hybrid 路线（GSplatHybridRenderer）不走主 update 的 fireFrameReadyEvent ⇒
    //   frame:ready 永不触发 ⇒ 父页海报只能挂满 12s 兜底才撤（用户实测"14s 才见 L1 颗粒"）。
    //   m27-octree-fx 的粗层早揭闩锁（~1.6s，画面已有内容）调用本口提前发 first-frame。
    //   幂等：与 frame:ready / 5s 兜底先到先得，后到直接跳过。
    window.__wbNotifyFirstFrame = function () {
        if (_viewerFirstFrameSent)
            return;
        _viewerFirstFrameSent = true;
        _postToParent('viewer:first-frame');
        setTimeout(() => {
            if (_viewerReadySent)
                return;
            _viewerReadySent = true;
            _postToParent('viewer:ready');
        }, 200);
    };
    // ★ 关键：引擎之前完全没有任何 postMessage handler，
    //   导致父页面发的 capture-thumbnail / save-camera / restore-camera 全部失效，
    //   进而 DB 里 camera_params 永远是 null，保存镜头功能彻底不可用。
    //   这里补全所有跨 iframe 的命令处理（兼容字符串和 JSON 对象两种协议）：
    //   父页面发送：JSON 对象 {type:'viewer:save-camera'} / 字符串 'capture-thumbnail'
    //   引擎响应：字符串 'camera-saved:<json>' / 'thumbnail-captured:<dataURL>'
    // ★ 截图必须用引擎自带的 Capture（GPU 回读，无需 preserveDrawingBuffer）。
    //   window.captureFrame 返回 {width,height,data:base64RGBA}；再转成 PNG dataURL 给前端。
    const handleCapture = async () => {
        // ★ 关键：捕获期间禁用所有输入设备（鼠标/键盘/触摸），
        //   防止用户在这 ~100ms 窗口内拖动相机导致 captureCameraState 读到的快照
        //   和 captureFrame 实际拍的缩略图不对应（坐标精度丢失）。
        //   同时禁用 InputController 的 update，从源头切断 input→camera 的链路。
        const _app = viewer.global?.app;
        viewer.inputController != null;
        const _mouseWasEnabled = _app?.mouse?.enabled;
        const _keyboardWasEnabled = _app?.keyboard?.enabled;
        const _touchWasEnabled = _app?.touch?.enabled;
        if (_app?.mouse)
            _app.mouse.enabled = false;
        if (_app?.keyboard)
            _app.keyboard.enabled = false;
        if (_app?.touch)
            _app.touch.enabled = false;
        // 临时冻结 inputController（if any）— 防止 update() 处理积压事件
        const _ic = viewer.inputController;
        const _icWasEnabled = _ic?.enabled;
        if (_ic)
            _ic.enabled = false;
        // ★ 2026-11-19：先等"单击对焦+推进"的 280ms 缓动落定（最多 900ms）。
        //   否则快照读的是动画中途姿态、而 captureFrame 渲染的是落定姿态 ⇒ 海报与
        //   camera_params 不同源，重开就是"海报好好的、模型糊成一团"。
        try {
            const _t0 = Date.now();
            // pending = 延迟/拾取未完成；animating = 缓动未结束。两者都等，最多 2600ms。
            while ((window.__wbFocusPending || window.__wbFocusAnimating) && Date.now() - _t0 < 2600) {
                await new Promise((r) => setTimeout(r, 30));
            }
        } catch (_e) { /* ignore */ }
        // 1. 在禁用输入的同一同步块内读取相机状态——保证是用户点击保存那一瞬间的相机
        const cam = viewer.cameraManager.camera;
        const _snapObj = captureCameraState(viewer.cameraManager, global.state);
        // ★ 2026-11-12：快照额外记录**纵向 FOV**（构图单一真源）。消费端一律按 vfov 还原，
        //   宽屏/方形/竖屏构图一致；旧库没有 vfov ⇒ 消费端把 fov 当纵向（= 当时方形海报的口径）。
        try {
            const _cv = _app && _app.graphicsDevice && _app.graphicsDevice.canvas;
            const _aspect = Math.max(1e-6, ((_cv && _cv.width) || 1) / ((_cv && _cv.height) || 1));
            const _camEnt = (global && global.camera) || (_app && _app.root.findByName('camera'));
            const _hfov = !!(_camEnt && _camEnt.camera && _camEnt.camera.horizontalFov);
            _snapObj.hfov = _hfov;
            _snapObj.vfov = _hfov
                ? (2 * Math.atan(Math.tan((cam.fov * Math.PI) / 360)) / _aspect) * (180 / Math.PI)
                : cam.fov;
        } catch (_e) { /* 取不到画布/相机就只存 fov（旧口径） */ }
        // ★ 2026-11-25 保存机位合理性检查（只告警、不拦截）：
        //   轨道枢轴 = 相机位置 + 前向×distance。若枢轴落在内容包围盒外 0.5 个对角，
        //   或距盒心 > 1.2 个对角，说明镜头对着空处（用户在别处摆好镜头再回来保存的典型后果）。
        //   消费端（上传向导）弹提示让用户先「自动取景」，避免把这类机位写进库当作开场画面。
        //   内景模型枢轴天然在盒内，不会误报（历史上按 r=d/halfLen 拦截曾误杀内景，已否决）。
        try {
            const _sbx = window.__wbSceneBound;
            const _ent2 = (global && global.camera) || (_app && _app.root.findByName('camera'));
            const _fw = _ent2 && _ent2.forward;
            if (_sbx && _sbx.center && _sbx.halfExtents && _fw && cam.distance > 0) {
                const _c = _sbx.center, _h = _sbx.halfExtents;
                const _px = cam.position.x + _fw.x * cam.distance;
                const _py = cam.position.y + _fw.y * cam.distance;
                const _pz = cam.position.z + _fw.z * cam.distance;
                const _diag = 2 * Math.sqrt(_h.x * _h.x + _h.y * _h.y + _h.z * _h.z);
                const _dx = _px - _c.x, _dy = _py - _c.y, _dz = _pz - _c.z;
                const _outside = Math.abs(_dx) > _h.x + 0.5 * _diag
                    || Math.abs(_dy) > _h.y + 0.5 * _diag
                    || Math.abs(_dz) > _h.z + 0.5 * _diag;
                const _far = Math.sqrt(_dx * _dx + _dy * _dy + _dz * _dz) > 1.2 * _diag;
                if (_diag > 0.001 && (_outside || _far)) {
                    window.parent.postMessage('camera-warn:' + JSON.stringify({
                        reason: _far ? 'pivot-far-from-content' : 'pivot-outside-content',
                        diag: +_diag.toFixed(2),
                        offset: +Math.sqrt(_dx * _dx + _dy * _dy + _dz * _dz).toFixed(2),
                    }), '*');
                }
            }
        } catch (_e) { /* 取不到包围盒/前向就不检查：保存流程不因此失败 */ }
        const snapshot = JSON.stringify(_snapObj);
        let dataUrl = '';
        // 2. 防御性保存相机完整位姿 + FOV
        const _camSnapshot = {
            fov: cam.fov,
            focalLength: cam.focalLength,
            position: [cam.position.x, cam.position.y, cam.position.z],
            angles: [cam.angles.x, cam.angles.y, cam.angles.z],
            distance: cam.distance,
            nearClip: cam.nearClip,
            farClip: cam.farClip
        };
        // ★ 2026-11-12：拍之前先摘掉编辑辅助（世界网格 / 移动旋转 gizmo），拍完立刻恢复
        const _restoreOverlays = (typeof window.__wbHideEditOverlays === 'function')
            ? window.__wbHideEditOverlays()
            : function () {};
        try {
            const cap = await window.captureFrame({ width: 768, height: 768, supersample: 2 });
            if (cap?.data) {
                const bin = atob(cap.data);
                const rgba = new Uint8ClampedArray(bin.length);
                for (let i = 0; i < bin.length; i++)
                    rgba[i] = bin.charCodeAt(i);
                const cv = document.createElement('canvas');
                cv.width = cap.width;
                cv.height = cap.height;
                const ctx = cv.getContext('2d');
                if (ctx) {
                    ctx.putImageData(new ImageData(rgba, cap.width, cap.height), 0, 0);
                    // ★ 2026-11-03（#66 页面体量）：这里产出的是**卡片海报**，不是用户看到的 3D 渲染。
                    //   旧写法把 1536² 超采样帧原样编成 PNG（还带着全不透明的 alpha 通道），实测
                    //   backend/static/covers 260 张里 234 张是「PNG 字节 + .jpg 扩展名」，
                    //   中位 420KB、最大 2.08MB ⇒ 画廊一页 24 张卡 ≈ 10MB 图片。
                    //   改为最长边 1024（卡片显示 ≤400px，仍有 2.5x 余量）+ JPEG 0.85；
                    //   抽样 12 张 alpha 恒为 255（不透明），去掉 alpha 通道不影响画面。
                    const THUMB_MAX_EDGE = 1024;
                    const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(cv.width, cv.height));
                    let outCv = cv;
                    if (scale < 1) {
                        const dn = document.createElement('canvas');
                        dn.width = Math.round(cv.width * scale);
                        dn.height = Math.round(cv.height * scale);
                        const dctx = dn.getContext('2d');
                        if (dctx) {
                            dctx.imageSmoothingEnabled = true;
                            dctx.imageSmoothingQuality = 'high';
                            dctx.drawImage(cv, 0, 0, dn.width, dn.height);
                            outCv = dn;
                        }
                    }
                    dataUrl = outCv.toDataURL('image/jpeg', 0.85);
                }
            }
        }
        catch (e) {
            console.error('[engine] 截图失败:', e);
        }
        finally {
            // 0. 恢复编辑辅助（网格/gizmo）——必须在任何后续渲染前
            try { _restoreOverlays(); } catch (_e) { /* ignore */ }
            // 3. 强制恢复相机位姿 + FOV
            try {
                cam.fov = _camSnapshot.fov;
                if ('focalLength' in cam)
                    cam.focalLength = _camSnapshot.focalLength;
                cam.position.set(_camSnapshot.position[0], _camSnapshot.position[1], _camSnapshot.position[2]);
                cam.angles.set(_camSnapshot.angles[0], _camSnapshot.angles[1], _camSnapshot.angles[2]);
                cam.distance = _camSnapshot.distance;
                cam.nearClip = _camSnapshot.nearClip;
                cam.farClip = _camSnapshot.farClip;
                viewer.cameraManager.snap?.();
                console.log('[engine] 🛡️ 截图后已恢复相机位姿 (fov=' + _camSnapshot.fov + ', pos=[' + _camSnapshot.position.map((v) => v.toFixed(2)).join(',') + '])');
            }
            catch (restoreErr) {
                console.error('[engine] ❌ 恢复相机位姿失败:', restoreErr);
            }
            // 4. 恢复输入设备（finally 保证即便截图失败也会恢复）
            if (_app?.mouse)
                _app.mouse.enabled = _mouseWasEnabled !== false;
            if (_app?.keyboard)
                _app.keyboard.enabled = _keyboardWasEnabled !== false;
            if (_app?.touch)
                _app.touch.enabled = _touchWasEnabled !== false;
            if (_ic)
                _ic.enabled = _icWasEnabled !== false;
        }
        return { snapshot, dataUrl };
    };
    // ===== 标注拾取模式（pick）=====
    //   父页面发送 {type:'pick', enable:true} 进入拾取模式；
    //   引擎在 canvas 上监听下一次点击，用射线命中模型表面（优先 collision.queryRay，
    //   fallback 到 sceneBound 包围盒交点），将世界坐标回传给父页面 {type:'pick:result', position}。
    let pickMode = false;
    let pickOnce = false; // 单次拾取后自动退出
    // ★ E2：把拾取到的世界法线转换为「模型局部法线」（方向向量），供前端按表面朝向倾斜 pin（真实贴墙）。
    // ★ 2026-11-15：worldNormalToLocal 返回数组（给 postMessage 用），但内部事件
    //   orbitTarget:set 的消费方 m09 会 normal.clone() ⇒ 必须转成 Vec3，否则单击聚焦抛错、光圈完全不动。
    const normalToVec3 = (n) => (n ? new Vec3(n[0], n[1], n[2]) : null);
    const worldNormalToLocal = (wn) => {
        try {
            const me = viewer.modelEntity;
            if (me && me.getWorldTransform) {
                const rot = me.getWorldTransform().getRotation(new Quat());
                const out = rot.invert().transformVector(new Vec3(wn.x, wn.y, wn.z), new Vec3());
                return [out.x, out.y, out.z];
            }
        } catch (e) { /* 法线转换失败则退回世界法线 */ }
        return [wn.x, wn.y, wn.z];
    };
    /**
     * 拾取点击处的模型点。
     * ★ 2026-10-06 起**返回命中点**（{position: Vec3, normal?} | null）——
     *   「点按定位」（fly-to）要用它把镜头对到真实模型部位；父页 pick:result 协议保持不变。
     */
    const doPick = async (clientX, clientY, opts) => {
        // ★ 2026-10-16 fast 通道（修「单击聚焦/双击飞近迟缓 2-3s」）：镜头导航类点击
        //   （m08 单击 focus / 双击 fly）只需要命中方向上的一个目标点，AABB 射线交点
        //   （纯数学、微秒级）完全够用，**没必要等 pickSurface**——它首调要为全部 splat
        //   建拾取树（443 万点秒级阻塞，竞速 1.2s 超时也拦不住主线程同步段），导致
        //   每次点击先白等 1.2s 超时再落降级链。fast=true 跳过 pickSurface 直达降级链。
        //   精确拾取（标注 pickAt / doHover）不传 fast，行为不变。
        const fast = !!(opts && opts.fast);
        try {
            // ★ 2026-11-06：拾取前先把相机实体同步到当前机位（按需渲染下实体世界矩阵可能滞后
            //   于 cameraManager ⇒ 射线算错 ⇒ 聚焦落到错误点/未命中）。见 m10 global.syncCamera。
            try { viewer.global?.syncCamera?.(); } catch (_e) { /* 同步失败按旧路径继续 */ }
            const rect = canvas.getBoundingClientRect();
            const x = clientX - rect.left;
            const y = clientY - rect.top;
            const nx = x / rect.width;
            const ny = y / rect.height;

            // ★ 优先用 viewer26 内置 Picker（专为 gaussian splat 实现，能命中 splat 表面）
            //   ★★ 2026-10-06：必须**竞速超时**——pickSurface 首次调用要为全部 splat 建拾取
            //   结构（冷启动秒级甚至更久），若直接 await，挂起期间下面的降级链
            //   （collision → sceneBound AABB）永远走不到 ⇒ 用户点击长时间零响应。
            //   超时 1.2s 放弃精准拾取、落到包围盒级结果（镜头先动起来），后台预热
            //   （见 pickAt 分支 __wbPickWarm）建树完成后恢复精准命中。
            const picker = viewer.picker;
            // ★ 2026-11-15：对齐官方顺序 —— 官方点击链是 collision.queryRay → picker.pickSurface。
            //   有碰撞体时先走碰撞（体素表面最稳）；无碰撞体（本项目的 LOD/streaming 花园、展览等）
            //   才在这里直接 splat 拾取，避免落到 AABB 盒面（光圈悬空）。
            const hasCollision = !!(viewer.collision && typeof viewer.collision.queryRay === 'function');
            if (!hasCollision && picker && typeof picker.pickSurface === 'function' && !window.__wbPickSlow) {
                const pickTimeout = fast ? 450 : 1200;
                const _pt0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
                const hit = await Promise.race([
                    Promise.resolve(picker.pickSurface(nx, ny)),
                    new Promise((res) => setTimeout(() => res(null), pickTimeout)),
                ]);
                // ★ 超大点云首调建树会同步阻塞（实测 500K~1000 万点 1.7~3.4s）：
                //   首调虽然慢，但建树完成后后续点击只有几百毫秒 ⇒ **不能一慢就永久关掉精准拾取**。
                //   只在「阻塞很久且仍没拿到结果」或「连续两次 >2.5s」时降级，避免每次点击都卡死。
                const _ptMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - _pt0;
                if (_ptMs > 2500 && !hit) {
                    window.__wbPickSlow = true;
                    console.warn('[m12] ⚠️ splat 拾取阻塞 ' + Math.round(_ptMs) + 'ms 且未返回 ⇒ 本会话导航改用 AABB 内容中心');
                } else if (_ptMs > 2500) {
                    window.__wbPickSlowN = (window.__wbPickSlowN || 0) + 1;
                    if (window.__wbPickSlowN >= 2) {
                        window.__wbPickSlow = true;
                        console.warn('[m12] ⚠️ splat 拾取连续 ' + window.__wbPickSlowN + ' 次 >2.5s ⇒ 降级为 AABB 内容中心');
                    }
                }
                if (hit && hit.position && hit.position.x !== undefined) {
                    // pickSurface 返回世界坐标；当前 viewer 无 modelEntity，父页面 modelWorld 为单位阵，直接当局部坐标用
                    const pos = new Vec3(hit.position.x, hit.position.y, hit.position.z);
                    // ★ E2：回传模型局部法线（用于前端按墙面法线倾斜 logo/海报，真实贴墙）
                    const normal = hit.normal ? worldNormalToLocal(hit.normal) : null;
                    // fast 为纯内部导航用途，不向父页广播（避免污染标注拾取链路）
                    if (!fast)
                        window.parent.postMessage({ type: 'pick:result', position: [pos.x, pos.y, pos.z], normal }, '*');
                    return { position: pos, normal: normal ? normalToVec3(normal) : null };
                }
            }

            // 降级：手动射线
            const cam = camera.camera;
            if (!cam || typeof cam.screenToWorld !== 'function') {
                // ★ 修「modal/iframe 环境下单击双击无效」：该环境中 camera.camera.screenToWorld
                //   不可用（camera 引用失效），导致 fast 降级链直接 return null。
                //   回退到 pickSurface（短超时，避免首次建树长阻塞；树建好后同步返回即快）。
                if (picker && typeof picker.pickSurface === 'function') {
                    try {
                        const h = await Promise.race([
                            Promise.resolve(picker.pickSurface(nx, ny)),
                            new Promise((res) => setTimeout(() => res(null), 1200)),
                        ]);
                        if (h && h.position && h.position.x !== undefined) {
                            const pos = new Vec3(h.position.x, h.position.y, h.position.z);
                            const normal = h.normal ? worldNormalToLocal(h.normal) : null;
                            if (!fast)
                                window.parent.postMessage({ type: 'pick:result', position: [pos.x, pos.y, pos.z], normal }, '*');
                            return { position: pos, normal: normal ? normalToVec3(normal) : null };
                        }
                    } catch (e) { /* 回退失败继续 */ }
                }
                if (!fast) window.parent.postMessage({ type: 'pick:error', message: 'camera not ready' }, '*');
                return null;
            }
            // ★ 裁剪面可能因「未出帧」而残留旧值（near=0/far<=near）⇒ screenToWorld 返回无效点。
            //   给一组安全兜底平面，保证射线一定可算。
            const _near = (Number.isFinite(cam.nearClip) && cam.nearClip > 0) ? cam.nearClip : 0.1;
            const _far = (Number.isFinite(cam.farClip) && cam.farClip > _near) ? cam.farClip : 5000;
            const from = cam.screenToWorld(x, y, _near);
            const to = cam.screenToWorld(x, y, _far);
            if (!from || !to || from.x === undefined) {
                // ★ modal/iframe 下 screenToWorld 虽为 function 但返回无效（camera 引用失效）：
                //   回退 pickSurface 同步命中（短超时避免首次建树长阻塞）。
                if (picker && typeof picker.pickSurface === 'function') {
                    try {
                        const h = await Promise.race([
                            Promise.resolve(picker.pickSurface(nx, ny)),
                            new Promise((res) => setTimeout(() => res(null), 1200)),
                        ]);
                        if (h && h.position && h.position.x !== undefined) {
                            const pos = new Vec3(h.position.x, h.position.y, h.position.z);
                            const normal = h.normal ? worldNormalToLocal(h.normal) : null;
                            if (!fast)
                                window.parent.postMessage({ type: 'pick:result', position: [pos.x, pos.y, pos.z], normal }, '*');
                            return { position: pos, normal: normal ? normalToVec3(normal) : null };
                        }
                    } catch (e) { /* 回退失败继续 */ }
                }
                if (!fast) window.parent.postMessage({ type: 'pick:error', message: 'screenToWorld failed' }, '*');
                return null;
            }
            const dir = new Vec3(to.x - from.x, to.y - from.y, to.z - from.z).normalize();
            let hit = null;
            const maxDist = (_far - _near) || 5000;
            const collision = viewer.collision;
            if (collision && typeof collision.queryRay === 'function') {
                // ★ 2026-11-06：碰撞体内部异常（体素缓冲未就绪等）不能把整条拾取链打断，
                //   否则单击聚焦/双击聚焦直接静默失效；异常交给后面的 AABB 降级。
                try {
                    hit = collision.queryRay(from.x, from.y, from.z, dir.x, dir.y, dir.z, maxDist);
                } catch (_e) {
                    hit = null;
                }
                // ★ 2026-11-06：碰撞体 queryRay 返回的是带 x/y/z 的命中点（不是 {point}），
                //   旧代码只认 hit.point ⇒ 有碰撞体的模型命中被丢弃、继续走 pickSurface
                //   （≤1.2s 超时且常返回 null）⇒ 单击/双击聚焦在这些模型上"未命中"。
                if (hit && hit.point === undefined && hit.x !== undefined) {
                    hit = { point: new Vec3(hit.x, hit.y, hit.z), normal: hit.normal || null };
                }
            }
            if (!hit) {
                // ★ 2026-11-15：碰撞未命中（有碰撞体但射线打空/体素未就绪）时，按官方顺序先尝试
                //   splat 表面，再退 AABB。否则会直接落到盒面/盒心，点击位置与真实表面对不上。
                if (picker && typeof picker.pickSurface === 'function' && !window.__wbPickSlow) {
                    try {
                        const h = await Promise.race([
                            Promise.resolve(picker.pickSurface(nx, ny)),
                            new Promise((res) => setTimeout(() => res(null), fast ? 450 : 1200)),
                        ]);
                        if (h && h.position && h.position.x !== undefined) {
                            const pos = new Vec3(h.position.x, h.position.y, h.position.z);
                            const normal = h.normal ? worldNormalToLocal(h.normal) : null;
                            if (!fast)
                                window.parent.postMessage({ type: 'pick:result', position: [pos.x, pos.y, pos.z], normal }, '*');
                            return { position: pos, normal: normal ? normalToVec3(normal) : null };
                        }
                    } catch (_e) { /* fail-soft 继续 AABB */ }
                }
                // ★ 修「部分模型(巨石阵等)单击/双击无效」：m10 仅给全局 window.__wbSceneBound
                //   赋值，某些模型/路径下 viewer.sceneBound 为 undefined ⇒ 降级链被跳过 ⇒ 命中恒 null。
                //   优先 viewer.sceneBound，缺失时回退全局（m10 在 octree 路径捕获，必有效）。
                // ★ 2026-11-06：优先取带 getMin/getMax 的包围盒（LOD 流式路径下 viewer.sceneBound
                //   可能是别的结构，缺 getMin ⇒ 纯数学 slab 降级拿不到盒边界 ⇒ 聚焦又静默失效）。
                const sb = (viewer.sceneBound && typeof viewer.sceneBound.getMin === 'function')
                    ? viewer.sceneBound
                    : (window.__wbSceneBound || viewer.sceneBound);
                if (sb && typeof sb.intersectsRay === 'function') {
                    // ★ 2026-10-16 修复存量 bug：BoundingBox.intersectsRay 返回**布尔**，
                    //   交点写入第二参数；原代码把布尔当交点（hit.point=true ⇒ .x undefined
                    //   ⇒ 恒 null）⇒ 降级链形同虚设，每次点击都只能等 pickSurface 建树/
                    //   1.2s 超时 ⇒ 单击聚焦/双击飞近迟缓 2-3s 的真凶。
                    //   ★ 2026-11-06：引擎 Ray 构造/求交若不可用会抛错，整条拾取链会被外层 catch 吞成
                    //   null（= 点击彻底无声）；这里单独兜住，交给下方纯数学 slab 继续算。
                    try {
                        const _hitPoint = new Vec3();
                        const result = sb.intersectsRay(new Ray(from, dir), _hitPoint);
                        if (result)
                            hit = { point: _hitPoint };
                    } catch (_e) {
                        hit = null;
                    }
                }
                // ★ 2026-11-06 实测：本引擎 BoundingBox.intersectsRay 对同一条射线会返回 false
                //   （同一组 origin/dir 用标准 slab 算法算出来 t∈[-8.1, 42.0]，明确相交）⇒ 无碰撞体
                //   的模型（如上海展览中心 .sog）单击/双击聚焦全部"未命中"。这里补一条纯数学
                //   slab 求交（不依赖引擎 Ray），命中点取进入面，作为 AABB 级目标点。
                if (!hit && sb && typeof sb.getMin === 'function' && typeof sb.getMax === 'function') {
                    const lo = sb.getMin(), hi = sb.getMax();
                    const o = [from.x, from.y, from.z];
                    const d = [dir.x, dir.y, dir.z];
                    let tmin = -Infinity, tmax = Infinity, ok = true;
                    for (let i = 0; i < 3; i++) {
                        const mn = i === 0 ? lo.x : i === 1 ? lo.y : lo.z;
                        const mx = i === 0 ? hi.x : i === 1 ? hi.y : hi.z;
                        if (Math.abs(d[i]) < 1e-9) {
                            if (o[i] < mn || o[i] > mx) { ok = false; break; }
                        }
                        else {
                            let t1 = (mn - o[i]) / d[i];
                            let t2 = (mx - o[i]) / d[i];
                            if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
                            if (t1 > tmin) tmin = t1;
                            if (t2 < tmax) tmax = t2;
                        }
                    }
                    if (ok && Number.isFinite(tmax) && tmax >= Math.max(tmin, 0)) {
                        // ★ 2026-11-15（用户实锤"光圈一直在空中悬空、进不到最里面"）：
                        //   旧逻辑相机在盒外时取 tmin = **盒进入面** ⇒ 目标点落在场景外层空气里，
                        //   每次点击都停在同一张"看不见的墙"上，永远深入不到房子内部。
                        //   改为取「射线与内容中心的最近点」（夹在盒内）：目标落在场景内部，
                        //   至少能围着实际内容转；有 splat 拾取时上面已返回真实表面点，走不到这里。
                        const ctr = sb.center || {
                            x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2, z: (lo.z + hi.z) / 2,
                        };
                        const tCenter = (ctr.x - o[0]) * d[0] + (ctr.y - o[1]) * d[1] + (ctr.z - o[2]) * d[2];
                        const tLow = Math.max(tmin, 0) + 1e-3;
                        let t = Math.min(Math.max(tCenter, tLow), tmax);
                        if (!(t > 1e-3)) t = tmax;
                        hit = { point: new Vec3(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t) };
                    }
                }
            }
            if (!hit || !hit.point || hit.point.x === undefined) {
                // ★ 修「modal/iframe 下单击双击未命中」（真机日志：focus 拾取结果 未命中）：
                //   该环境下 screenToWorld 正常但 AABB 射线不中（相机视口与 canvas rect 失配）
                //   ⇒ fast 通道恒 null ⇒ 单击聚焦/双击飞近全部无声。
                //   实证 picker.pickSurface 在同一环境能命中 ⇒ 在此兜底再试一次：
                //   树已预热（后台 __wbPickWarm 建完）时立即返回；未预热最多竞时 1.2s。
                if (picker && typeof picker.pickSurface === 'function') {
                    try {
                        const h2 = await Promise.race([
                            Promise.resolve(picker.pickSurface(nx, ny)),
                            new Promise((res) => setTimeout(() => res(null), 1200)),
                        ]);
                        if (h2 && h2.position && h2.position.x !== undefined) {
                            const pos2 = new Vec3(h2.position.x, h2.position.y, h2.position.z);
                            const normal2 = h2.normal ? worldNormalToLocal(h2.normal) : null;
                            if (!fast)
                                window.parent.postMessage({ type: 'pick:result', position: [pos2.x, pos2.y, pos2.z], normal: normal2 }, '*');
                            return { position: pos2, normal: normal2 ? normalToVec3(normal2) : null };
                        }
                    } catch (e) { /* fail-soft 落回 null */ }
                }
                // fast 为纯内部导航用途，不对外广播（父页标注链路只应消费精准 pickAt 结果，
                //   否则放置标注时会误用 AABB 不精确点）
                if (!fast) window.parent.postMessage({ type: 'pick:error', message: 'no surface hit' }, '*');
                return null;
            }
            const worldPos = new Vec3(hit.point.x, hit.point.y, hit.point.z);
            // ★ 2026-10-07：AABB 降级**必须给出非空 normal**（取「命中点指向相机」的近似法线）。
            //   下游 m09.setTarget 会 normal.clone()，null 会在 events.fire('orbitTarget:set')
            //   的 handler 里抛错 ⇒ 后续 fire('pick') 被中断 ⇒ 原生「单击对焦」静默失效
            //   （实测：对焦链路一切正常唯独 angles 纹丝不动，就是这里炸的）。
            let approxNormal = null;
            try {
                approxNormal = new Vec3().sub2(from, worldPos).normalize();
            } catch (e2) { /* 罕见：相机与命中点重合 ⇒ 留空由下游兜底 */ }
            // ★ 同上：fast（镜头导航内部调用）不广播 pick:result，避免污染父页标注拾取链路
            if (!fast) window.parent.postMessage({ type: 'pick:result', position: [worldPos.x, worldPos.y, worldPos.z] }, '*');
            return { position: worldPos, normal: approxNormal };
        }
        catch (err) {
            window.parent.postMessage({ type: 'pick:error', message: err?.message || 'pick failed' }, '*');
            console.error('[engine] ❌ pick 失败:', err);
            return null;
        }
    };
    // ===== 实时 hover 拾取（调试用，鼠标划过模型表面即回传坐标）=====
    const doHover = async (clientX, clientY) => {
        try {
            const rect = canvas.getBoundingClientRect();
            const nx = (clientX - rect.left) / rect.width;
            const ny = (clientY - rect.top) / rect.height;

            const picker = viewer.picker;
            if (picker && typeof picker.pickSurface === 'function') {
                const hit = await picker.pickSurface(nx, ny);
                if (hit && hit.position && hit.position.x !== undefined) {
                    // ★ E2：hover 也回传法线（用于调试/悬停时显示朝向）
                    const normal = hit.normal ? worldNormalToLocal(hit.normal) : null;
                    // ★ F：同时回传鼠标像素坐标（相对 iframe 视口），前端蓝色准星直接画在鼠标位置，
                    //   避免拾取点投影在模型边缘"乱跑"（拾取点≠鼠标像素位置的固有偏差）
                    window.parent.postMessage({ type: 'pick:hover', position: [hit.position.x, hit.position.y, hit.position.z], normal, screen: [clientX, clientY] }, '*');
                    return;
                }
            }
            window.parent.postMessage({ type: 'pick:hover', position: null, screen: [clientX, clientY] }, '*');
        }
        catch (err) {
            window.parent.postMessage({ type: 'pick:hover', position: null }, '*');
        }
    };
    let _hoverTick = 0;
    // ★ 监听 canvas 而非 window：PlayCanvas 可能在 pointerdown 后 setPointerCapture，
    //   window 监听会失效；canvas 上 passive 监听不会干扰相机拖拽/缩放。
    canvas.addEventListener('pointermove', (e) => {
        // 节流：每 3 帧/约 50ms 发送一次，避免淹没父页面
        _hoverTick++;
        if (_hoverTick % 3 !== 0) return;
        doHover(e.clientX, e.clientY);
    }, { passive: true });

    // ===== 拾取事件：只在 pointerup 时判断为"点击"才执行拾取，拖拽过程完全不拦截 =====
    // 这样即使处于 pin 放置态，用户依然可以拖拽旋转/滚轮缩放模型。
    // ★ 媒体标注贴墙 mesh 池（annId → { entity, mat, texture, isVideo, videoEl }）
    const mediaMeshes = new Map();
    let _pickPointerDown = null;
    let _pickPointerUp = null;
    let _pickStart = null;
    const updatePickListeners = () => {
        const need = pickMode || pickOnce;
        const has = !!_pickPointerDown;
        if (need === has) return;
        if (need) {
            _pickPointerDown = (e) => {
                _pickStart = { x: e.clientX, y: e.clientY, t: performance.now() };
            };
            _pickPointerUp = async (e) => {
                if (!_pickStart) return;
                const dx = e.clientX - _pickStart.x;
                const dy = e.clientY - _pickStart.y;
                const dt = performance.now() - _pickStart.t;
                _pickStart = null;
                // 移动超过 5px 或长按超过 300ms 视为拖拽，不拾取
                if (Math.sqrt(dx * dx + dy * dy) > 5 || dt > 300) return;
                const rect = canvas.getBoundingClientRect();
                const inCanvas = e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;
                if (!inCanvas) return;
                // 不阻止传播：让 PlayCanvas 也收到 pointerup，避免其拖拽状态卡住
                await doPick(e.clientX, e.clientY);
                if (pickOnce) {
                    pickOnce = false;
                    pickMode = false;
                    updatePickListeners();
                    window.parent.postMessage({ type: 'pick:done' }, '*');
                }
            };
            canvas.addEventListener('pointerdown', _pickPointerDown, true);
            canvas.addEventListener('pointerup', _pickPointerUp, true);
        }
        else {
            canvas.removeEventListener('pointerdown', _pickPointerDown, true);
            canvas.removeEventListener('pointerup', _pickPointerUp, true);
            _pickPointerDown = null;
            _pickPointerUp = null;
            _pickStart = null;
        }
    };

    // ===== 相机状态每帧广播（camera:state）=====
    // 父页面(web)用真 three 假对象承接这些矩阵，驱动「引擎无关标注层」投影渲染。
    // 仅当 _camBroadcast=true 时广播（父页发 camera:subscribe 开启），避免无订阅时性能浪费。
    // 矩阵以「普通数组」(Array.from) 传输：THREE 端用 Array.isArray 守卫，Float32Array 不通过守卫。
    let _camBroadcast = false;
    const broadcastCameraState = () => {
        if (!_camBroadcast) return;
        try {
            const cam = camera.camera;
            if (!cam || !cam.entity) return;
            const me = viewer.modelEntity;
            const world = (me && me.getWorldTransform)
                ? Array.from(me.getWorldTransform().data)
                : null;
            const p = cam.entity.getPosition();
            // ★ 强制实时计算 view 矩阵：PlayCanvas 的 viewMatrix getter 依赖 _viewMatDirty，
            //   相机控制器更新相机 transform 时未置脏 → 广播给父页面的 view 一直是初始值，
            //   导致引擎无关标注层（THREE 假相机承接）的 Pin 不随相机旋转。
            //   修复：直接用实体世界矩阵求逆（与引擎 viewMatrix 同公式），不读缓存。
            let viewArr = null;
            try {
                const wtm = cam.entity.getWorldTransform();
                const viewMat = (wtm.clone ? wtm.clone() : new Mat4()).invert();
                viewArr = Array.from(viewMat.data);
            }
            catch (e) {
                // 兜底：强制置脏后读引擎缓存
                if (cam._camera) cam._camera._viewMatDirty = true;
                viewArr = Array.from(cam.viewMatrix.data);
            }
            window.parent.postMessage({
                type: 'camera:state',
                view: viewArr,                                 // Mat4，列主序（与 THREE 一致）
                proj: Array.from(cam.projectionMatrix.data), // Mat4，列主序
                camPos: [p.x, p.y, p.z],
                modelWorld: world,                            // 模型局部↔世界锚定，标注跟随模型变换
            }, '*');
        }
        catch (e) { /* 单帧异常不阻断渲染循环 */ }
    };
    // 注册到 PlayCanvas 每帧渲染钩子（在 main 内仅注册一次）
    // ★ Viewer 类没有 .app 属性，app 挂在 viewer.global.app 上
    viewer.global.app.on('framerender', broadcastCameraState);
    // ★ 每帧用「与覆盖层 Pin 完全相同的 modelWorld 矩阵」换算平面世界位姿（根治漂浮）。
    let _syncMediaFrame = 0;
    const _syncMediaTransform = (entry) => {
        try {
            if (!entry || !entry.entity || !entry.localPos) return;   // 未初始化保险
            const me = viewer.modelEntity;
            const wt = (me && me.getWorldTransform) ? me.getWorldTransform() : null;
            const pW = wt ? wt.transformPoint(entry.localPos) : entry.localPos.clone();
            const nW = wt ? wt.transformDirection(entry.localNormal).normalize() : entry.localNormal.clone();
            const off = 0.01;
            entry.entity.setLocalPosition(pW.x + nW.x * off, pW.y + nW.y * off, pW.z + nW.z * off);
            // 朝向：有法线 → +Z 对齐世界法线（贴墙）；无法线 → 面向相机（billboard），不再"竖着飘"
            let tgt;
            if (entry.hasNormal) tgt = nW.clone().normalize();
            else {
                const cam = camera && camera.camera;
                const cp = cam ? cam.entity.getPosition() : null;
                tgt = cp ? new Vec3(cp.x - pW.x, cp.y - pW.y, cp.z - pW.z).normalize() : new Vec3(0, 0, 1);
            }
            const _from = new Vec3(0, 0, 1);
            const _to = tgt;
            if (_to.lengthSq() < 1e-8) _to.set(0, 0, 1);
            _to.normalize();
            const _dot = _from.dot(_to);
            const _q = new Quat();
            if (Math.abs(_dot + 1) < 1e-6) _q.setFromEulerAngles(0, Math.PI, 0);
            else {
                const _s = Math.sqrt((1 + _dot) * 2);
                const _inv = 1 / _s;
                _q.set(
                    (_from.y * _to.z - _from.z * _to.y) * _inv,
                    (_from.z * _to.x - _from.x * _to.z) * _inv,
                    (_from.x * _to.y - _from.y * _to.x) * _inv,
                    0.5 * _s
                );
            }
            entry.entity.setLocalRotation(_q.x, _q.y, _q.z, _q.w);
            // ★ 诊断遥测（降频发主页面，F12 可见）：确认 Pin 与平面是否同矩阵
            if (++_syncMediaFrame % 30 === 0) {
                const mw = wt ? Array.from(wt.data) : null;
                window.parent.postMessage({ type: 'media:diag', annId: entry.annId, local: [entry.localPos.x, entry.localPos.y, entry.localPos.z], normal: [entry.localNormal.x, entry.localNormal.y, entry.localNormal.z], hasNormal: !!entry.hasNormal, world: [pW.x, pW.y, pW.z], modelWorld: mw }, '*');
            }
        }
        catch (e) { /* 单帧矩阵异常忽略 */ }
    };

    // ★ 视频纹理每帧上传新帧（PlayCanvas 的 HTML 视频纹理需要手动 upload）
    viewer.global.app.on('framerender', () => {
        if (!mediaMeshes.size) return;
        for (const entry of mediaMeshes.values()) {
            _syncMediaTransform(entry);   // ★ 每帧同步世界位姿 → 跟随模型 + 与 Pin 对齐
            if (entry.isVideo && entry.texture && entry.videoEl && entry.videoEl.readyState >= 2) {
                try {
                    if (entry.texture._needsUpload || true) entry.texture.upload();
                }
                catch { /* 视频帧未就绪跳过 */ }
            }
        }
    });

    // ★ 2026-10-29 相机模式真值主动广播（父页三按钮高亮实时跟随）：
    //   任何来源切换 cameraMode（WASD 自动切 fly / 键盘 1·2·3 / 父页按钮 / 双击）都从这里
    //   统一回传父页，父页不再靠 1s 轮询「猜」当前模式；进场也主动推一次，
    //   避免父页初始高亮硬编码成「环绕」而引擎实际是 fly/walk（相机在包围盒内的场景）。
    const _pushCameraMode = () => {
        const m = state.cameraMode;
        if (m !== 'orbit' && m !== 'fly' && m !== 'walk') {
            return;
        }
        window.parent.postMessage({ type: 'wb:camera-mode', mode: m, walkAllowed: state.walkAllowed }, '*');
    };
    global.events.on('cameraMode:changed', _pushCameraMode);
    _pushCameraMode();

    window.addEventListener('message', (e) => {
        const data = e.data;
        let msgType = null;
        let msgContent = null;
        // ★ 统一解析父页面协议（ShowcasePage 实际发送两种）：
        //   A) 字符串：'capture-thumbnail' / 'frame'
        //   B) 字符串 JSON：'{"command":"save-camera"}' / '{"command":"frame"}' / '{"command":"load-camera",...}'
        //   C) 对象：{type:'viewer:save-camera', content} / {type:'viewer:frame'}（IframeEngineAdapter 兼容）
        if (typeof data === 'string') {
            if (data === 'capture-thumbnail' || data === 'frame') {
                msgType = data;
            }
            else {
                // 尝试解析 JSON 字符串（{command:...}）
                try {
                    const obj = JSON.parse(data);
                    if (obj && typeof obj === 'object') {
                        msgType = obj.command ?? obj.type ?? null;
                        msgContent = obj.content;
                    }
                }
                catch { /* 不是 JSON，忽略 */ }
            }
        }
        else if (data && typeof data === 'object') {
            msgType = data.type ?? data.command ?? null;
            msgContent = data.content;
        }
        if (!msgType)
            return;
        // ===== 心跳探测 =====
        if (msgType === 'ping') {
            window.parent.postMessage({ type: 'pong', version: 'viewer26-bridge-20260824' }, '*');
            return;
        }
        // ===== ★ 2026-11-12：官方 RotateGizmo 开关（上传向导旋转模式）=====
        //   content: { visible, rotation?: [x,y,z] } —— rotation 为度，用于开启前对齐当前姿态
        if (msgType === 'wb:gizmo') {
            const visible = !!(msgContent && msgContent.visible);
            const mode = (msgContent && msgContent.mode) === 'translate' ? 'translate' : 'rotate';
            // 挂载前先对齐姿态（未保存的暂存值）：rotation 度 / position 米
            if (visible && msgContent && window.__wbSetModelPose) {
                const r = Array.isArray(msgContent.rotation) ? msgContent.rotation : null;
                const p = Array.isArray(msgContent.position) ? msgContent.position : null;
                window.__wbSetModelPose(r, p);
            }
            const res = window.__wbSetGizmoVisible
                ? window.__wbSetGizmoVisible(visible, mode)
                : { ok: false, reason: 'gizmo-not-implemented' };
            window.__wbGizmoInfo = res;
            window.parent.postMessage({
                type: 'wb:gizmo-state', visible, mode, ok: !!res.ok, reason: res.reason || null,
                ringN: res.ringN || 0, centerN: res.centerN || null
            }, '*');
            return;
        }
        // ===== ★ 2026-11-12：姿态整体应用（旋转 + 位移，向导「保存坐标 / 撤销」用）=====
        if (msgType === 'wb:model-transform') {
            try {
                const c = msgContent || {};
                window.__wbSetModelPose && window.__wbSetModelPose(
                    Array.isArray(c.rotation) ? c.rotation : null,
                    Array.isArray(c.position) ? c.position : null
                );
                const pose = window.__wbGizmoPose ? window.__wbGizmoPose() : null;
                window.parent.postMessage({ type: 'wb:model-transform-done', pose }, '*');
            } catch (err) {
                window.parent.postMessage({ type: 'wb:model-transform-done', pose: null }, '*');
            }
            return;
        }
        // ===== ★ 2026-11-11：世界网格开关（旋转模式）=====
        // ===== 2026-11-12: report model lowest world Y (upload wizard -> collision ground_y) =====
        if (msgType === 'wb:ground') {
            let gy = null;
            try {
                const sb = window.__wbSceneBound || viewer.sceneBound;
                if (sb && sb.center && sb.halfExtents) gy = sb.center.y - sb.halfExtents.y;
            } catch (_e) { /* ignore */ }
            window.parent.postMessage({ type: 'wb:ground-done', y: gy }, '*');
            return;
        }
        if (msgType === 'wb:grid') {
            const visible = !!(msgContent && msgContent.visible);
            const ok = window.__wbSetGridVisible ? window.__wbSetGridVisible(visible) : false;
            window.parent.postMessage({ type: 'wb:grid-done', visible, ok, info: window.__wbGridInfo || null }, '*');
            return;
        }
        // ===== ★ 2026-11-11：父页旋转工具（向导预览，拖动实时转模型）=====
        //   content: { x, y, z } 角度（度）；只改模型自身欧拉角，不动相机
        if (msgType === 'wb:model-rotate') {
            try {
                const c = msgContent || {};
                const cur = (window.__wbGetModelRotation && window.__wbGetModelRotation()) || [0, 0, 180];
                const x = typeof c.x === 'number' ? c.x : cur[0];
                const y = typeof c.y === 'number' ? c.y : cur[1];
                const z = typeof c.z === 'number' ? c.z : cur[2];
                if (window.__wbSetModelRotation) window.__wbSetModelRotation(x, y, z);
                window.parent.postMessage({ type: 'wb:model-rotate-done', rotation: [x, y, z] }, '*');
            } catch (err) {
                window.parent.postMessage({ type: 'wb:model-rotate-done', rotation: null }, '*');
            }
            return;
        }
        // ===== ★ 2026-11-11：父页缩放按钮（向导预览）=====
        //   content: { dir: 'in' | 'out' } → 向 canvas 派发一次滚轮事件（复用引擎自身的滚轮缩放）
        if (msgType === 'wb:zoom') {
            try {
                const dir = (msgContent && msgContent.dir) === 'out' ? 'out' : 'in';
                const canvas = document.querySelector('canvas');
                if (canvas) {
                    canvas.dispatchEvent(new WheelEvent('wheel', {
                        deltaY: dir === 'out' ? 120 : -120,
                        deltaMode: 0,
                        bubbles: true,
                        cancelable: true,
                        clientX: canvas.clientWidth / 2,
                        clientY: canvas.clientHeight / 2,
                        view: window,
                    }));
                }
                window.parent.postMessage({ type: 'wb:zoom-done', dir }, '*');
            } catch (err) {
                window.parent.postMessage({ type: 'wb:zoom-done', dir: 'error' }, '*');
            }
            return;
        }
        // ===== ★ 2026-10-05：父页首次交互 ⇒ 提前释放 L1 hold =====
        //   父页手势层（IframeCameraProxy）在接管状态下会 preventDefault，事件进不了本 iframe，
        //   只能由它显式转发；退让状态下事件本来就在本 iframe 里 ⇒ 走下面的自监听。两条路径
        //   都调 m15.releaseHold()（幂等），谁先到谁生效。
        if (msgType === 'wb:release-hold') {
            try {
                var _ok = !!(window.__wbSkeleton && window.__wbSkeleton.releaseHold && window.__wbSkeleton.releaseHold());
                window.parent.postMessage({ type: 'wb:release-hold', ok: _ok }, '*');
            } catch (e) { /* m15 未安装：静默，不影响主流程 */ }
            return;
        }
        // ===== ★ 2026-10-16：相机三模式切换（Orbit/Fly/Walk）父页按钮通道 =====
        //   引擎本就内置三模式（m06 模式管理 + m08 键盘 1/2/3），只是缺 UI 按钮。
        //   父页竖排三按钮 → postMessage 调本 case；state.cameraMode 赋值会触发
        //   m06 的 cameraMode:changed ⇒ 新控制器 onEnter（walk 自动找出生点），完整切换。
        //   walk 按钮仅在 state.walkAllowed 为真时可用（无碰撞数据/场景过小则禁用，同官方）。
        if (msgType === 'wb:get-camera-mode') {
            window.parent.postMessage({
                type: 'wb:camera-mode',
                mode: state.cameraMode,
                walkAllowed: state.walkAllowed
            }, '*');
            return;
        }
        if (msgType === 'wb:set-camera-mode') {
            try {
                var _m = (msgContent && msgContent.mode) || (typeof msgContent === 'string' ? msgContent : null);
                if (_m === 'orbit' || _m === 'fly') {
                    state.cameraMode = _m;            // 直接赋值 ⇒ m06 自动 onEnter 切换
                    window.parent.postMessage({ type: 'wb:camera-mode', mode: _m, walkAllowed: state.walkAllowed }, '*');
                } else if (_m === 'walk') {
                    if (!state.walkAllowed) {
                        window.parent.postMessage({ type: 'wb:camera-mode', error: 'walk-not-allowed' }, '*');
                    } else if (state.cameraMode !== 'walk') {
                        state.cameraMode = 'walk';
                        window.parent.postMessage({ type: 'wb:camera-mode', mode: 'walk', walkAllowed: true }, '*');
                    }
                } else {
                    window.parent.postMessage({ type: 'wb:camera-mode', error: 'unknown-mode:' + _m }, '*');
                }
            } catch (e) {
                window.parent.postMessage({ type: 'wb:camera-mode', error: String(e && e.message) }, '*');
            }
            return;
        }
        // ===== ★ 2026-10-31：相机速度（父页滑块，orbit/fly/walk 共用）=====
        //   官方参数：walk-source.walkSpeed / fly-source.flySpeed（m/s）；orbit 无速度字段，
        //   由 m05 OrbitController 缩放输入增量实现。值域 0.25~4（1 = 官方默认）。
        if (msgType === 'wb:set-camera-speed') {
            try {
                var _v = (msgContent && msgContent.value) != null ? msgContent.value : msgContent;
                var _applied = viewer.cameraManager.setSpeed(_v);
                // ★ 回读值挂在 viewer 上：m12 的 state 与 __wbGlobal().state 不一定是同一对象，
                //   写 state.cameraSpeed 会导致 wb:get-camera-speed 永远回 1（实测）。
                viewer.cameraSpeed = _applied;
                window.parent.postMessage({ type: 'wb:camera-speed', value: _applied }, '*');
            } catch (e) {
                window.parent.postMessage({ type: 'wb:camera-speed', error: String(e && e.message) }, '*');
            }
            return;
        }
        if (msgType === 'wb:get-camera-speed') {
            window.parent.postMessage({ type: 'wb:camera-speed', value: viewer.cameraSpeed || 1 }, '*');
            return;
        }
        // ===== 截图 + 相机捕获（capture-thumbnail / save-camera）=====
        //   响应：'camera-saved:<json>'（前端监听）+ 'thumbnail-data:<dataURL>'（前端监听，非 thumbnail-captured）
        const doCapture = async () => {
            try {
                const { snapshot, dataUrl } = await handleCapture();
                window.parent.postMessage('camera-saved:' + snapshot, '*');
                if (dataUrl) {
                    window.parent.postMessage('thumbnail-data:' + dataUrl, '*');
                }
                else {
                    window.parent.postMessage('thumbnail-error:canvas-not-sized（跨域或尚未渲染）', '*');
                }
            }
            catch (err) {
                window.parent.postMessage('thumbnail-error:' + (err?.message || 'capture failed'), '*');
            }
        };
        if (msgType === 'capture-thumbnail' || msgType === 'save-camera' || msgType === 'viewer:save-camera') {
            doCapture();
            return;
        }
        // ===== 自动框选（frame）=====
        if (msgType === 'frame' || msgType === 'viewer:frame') {
            try {
                viewer.cameraManager.snap();
                viewer.global.app.renderNextFrame = true;
            }
            catch { /* ignore */ }
            return;
        }
        // ===== 还原相机（load-camera / restore-camera）=====
        if (msgType === 'load-camera' || msgType === 'viewer:load-camera' || msgType === 'restore-camera') {
            // ★★ 2026-10-19 实测否决「在本入口加机位闸门」的方案（勿再回退到此思路）：
            //   曾在此处加「按 r=d/halfLen 判坏则拒绝回灌」的守卫，并用阴性对照做了
            //   同模型 A/B（tests/out/196-fix.png vs 196-neg.png）：
            //     · 拒绝回灌 ⇒ 退回 sceneBound auto-fit，d=281.2（halLen 171.2 的 1.64 倍）
            //       ⇒ **画面整块糊成一团**（远处取景 ⇒ LOD 只给粗层）；
            //     · 放行保存机位 d=15.55（r=0.09）⇒ **陶艺工作室内景清晰、构图完整**
            //       （货架/镜子/摆件全部可辨）。
            //   结论：`r<0.35 ⇒ 只见碎片` 这条判据对**内景模型**是假阳性 —— 相机在室内
            //   恰恰是对的，r 小只说明「离取景盒中心近」，不说明「贴脸」。
            //   ⇒ 本入口保持「父页推什么就应用什么」（父页已做自洽校验：pitch/朝向/position
            //     != target）；坏机位的收口应交由 m10 的 pitch/退化守卫与父页 saneSavedCam，
            //     不要再用 r 值在这里二次拦截。
            if (msgContent) {
                try {
                    // ★★ 2026-11-24 最新机位：带完整角度/距离/FOV 时走与 URL ?camera= 同效的适配
                    const _c = msgContent.camera;
                    const _cm = viewer.cameraManager;
                    if (_c && Array.isArray(_c.angles) && _c.angles.length >= 3
                        && typeof _c.distance === 'number' && isFinite(_c.distance) && _c.distance > 0
                        && _cm && _cm.camera && Array.isArray(_c.position)) {
                        _cm.camera.position.set(_c.position[0] || 0, _c.position[1] || 0, _c.position[2] || 0);
                        _cm.camera.angles.set(_c.angles[0] || 0, _c.angles[1] || 0, _c.angles[2] || 0);
                        _cm.camera.distance = _c.distance;
                        const _f = (typeof _c.vfov === 'number' && isFinite(_c.vfov)) ? _c.vfov
                            : (typeof _c.fov === 'number' && isFinite(_c.fov) ? _c.fov : null);
                        if (_f) _cm.camera.fov = _f;
                        _cm.snap();
                        console.log('[engine] ✅ 最新机位（角度/距离/FOV）已应用');
                        return;
                    }
                    const pos = new Vec3(msgContent.position?.[0] ?? 0, msgContent.position?.[1] ?? 0, msgContent.position?.[2] ?? 0);
                    const target = new Vec3(msgContent.target?.[0] ?? 0, msgContent.target?.[1] ?? 0, msgContent.target?.[2] ?? 0);
                    viewer.cameraManager.camera.look(pos, target);
                    viewer.cameraManager.snap();
                    // ★ 2026-11-28：显式 restore-camera 的 fallback 分支也不做枢纽对齐。
                    //   alignOrbitPivotToScene 在视轴偏离 sceneBound 中心时会 cam.look(中心)，
                    //   塔山公园实测保存镜头 [0.66,0.48,1.04]/d0.77 在 L3 被改成 yaw75.5/d2.28，
                    //   表现为“模型突然跳一下”。机位/朝向必须原样尊重。
                    console.log('[engine] restore-camera fallback：保留保存机位，不做 pivot 对齐');
                }
                catch { /* ignore */ }
            }
            return;
        }
        // ===== ★ 2026-10-06 主动拾取（pickAt）：父页指定屏幕坐标直接拾取，不依赖点击事件 =====
        //   结果以 pick:result / pick:error 回传父页（同源也可直调 window.__wbPickAt）。
        if (msgType === 'pickAt' && data && Array.isArray(data.xy)) {
            doPick(data.xy[0], data.xy[1]);
            return;
        }
        // ===== ★★ 2026-10-06 点按定位（fly-to）：单击聚焦 / 双击飞近 =====
        //   【用户口径】"以模型为中心，鼠标单击就切换到聚焦点击处的镜头"：
        //     · 单击（focus）= **相机位置不动**，把镜头切到「正对模型中心、且方位对应点击方向」
        //       的机位 —— 轨道中心始终是模型中心（sceneBound.center），符合"以模型为中心"；
        //       画面中心单击在本来就对正中心时保持不动（正确表现，不是"没反应"）。
        //     · 双击（fly）= 沿点击射线推进 65% 视距，飞近点击方向。
        //   【为什么点击路径不做 splat 拾取】viewer26 的 picker.pickSurface 首调要为
        //   全部 splat 建拾取树，本项目超大流式模型（1.8 亿点）实测**阻塞主线程 11.3s**，
        //   Promise.race 超时也拦不住（主线程被同步占满）⇒ 点击后长时间假死。
        //   预热同样会卡（已移除 __wbPickWarm），需要精确点选时由用户主动触发 __wbPickAt。
        //   【为什么不在父页做 tween】超大场景帧率 <1fps，父页 rAF tween 会饿死
        //   （实测双击只推进 22% 后弹回）。引擎 transition 由渲染循环驱动，稳。
        //   协议：{type:'fly-to', content:{kind:'focus'|'fly', x, y}}（iframe 视口坐标）。
        if (msgType === 'fly-to' && data && data.content && typeof data.content.x === 'number') {
            try {
                const pc = camera?.camera;   // ★ camera 是 CameraComponent，camera.camera 才是 pc.Camera
                const cm = viewer.cameraManager;
                if (!pc || !cm || typeof cm.flyTo !== 'function') return;
                const { kind, x, y } = data.content;
                const dist = Math.max(cm.camera.distance || 10, 0.5);
                const pos = cm.camera.position;
                const camPos = new Vec3(pos.x, pos.y, pos.z);
                if (kind === 'fly') {
                    // 双击：屏幕点 → 世界射线方向（p1-p0 即方向），沿其推进 65% 视距
                    const p0 = pc.screenToWorld(x, y, 1);
                    const p1 = pc.screenToWorld(x, y, dist);
                    const dx = p1.x - p0.x, dy = p1.y - p0.y, dz = p1.z - p0.z;
                    const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                    const ux = dx / len, uy = dy / len, uz = dz / len;
                    cm.flyTo(
                        new Vec3(pos.x + ux * dist * 0.65, pos.y + uy * dist * 0.65, pos.z + uz * dist * 0.65),
                        new Vec3(pos.x + ux * dist, pos.y + uy * dist, pos.z + uz * dist),
                        0.32,
                    );
                    return;
                }
                // 单击：以模型为中心 —— 轨道中心 = 模型包围盒中心，点击方向决定方位角/俯仰角
                const sb = viewer.sceneBound;
                const ctr = (sb && sb.center) ? sb.center : cm.camera.target || null;
                if (!ctr) return;   // 无模型中心（sceneBound 缺失）⇒ 保持原行为，不乱转
                // 点击方向（用于决定"从哪个方位看模型中心"）
                const q0 = pc.screenToWorld(x, y, 1);
                const q1 = pc.screenToWorld(x, y, dist);
                const ex = q1.x - q0.x, ey = q1.y - q0.y, ez = q1.z - q0.z;
                const el2 = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
                const dir = new Vec3(ex / el2, ey / el2, ez / el2);
                // 目标点 = 模型中心沿点击方向「拉出当前视距」——既保持"以模型为中心"，
                // 又让画面中心对到点击方向上的模型部位（不是空无一物的视线虚拟点）。
                const reach = Math.max(dist, 0.5);
                const tgt = new Vec3(
                    ctr.x + dir.x * reach,
                    ctr.y + dir.y * reach,
                    ctr.z + dir.z * reach,
                );
                cm.flyTo(camPos, tgt, 0.3);
            }
            catch (e) { console.warn('[m12] fly-to 执行异常:', e && e.message ? e.message : e); }
            return;
        }
        // ===== 标注拾取模式（pick）=====
        //   父页面发送 {type:'pick', once:true} / {type:'pick', enable:true/false}
        //   （注意：消息是扁平结构 {type, once/enabled}，无 content 包装，直接从 data 读取）
        if (msgType === 'pick') {
            if (data.enable === true) {
                pickMode = true;
                updatePickListeners();
                window.parent.postMessage({ type: 'pick:enabled' }, '*');
            }
            else if (data.enable === false || data.once) {
                if (data.once) {
                    pickOnce = true;
                }
                else {
                    // ★ 明确退出拾取态：连续模式和单次模式都要清，否则相机会被永久锁住
                    pickMode = false;
                    pickOnce = false;
                }
                updatePickListeners();
                window.parent.postMessage({ type: 'pick:disabled' }, '*');
            }
            return;
        }
        // ===== 相机状态订阅开关（camera:state 广播）=====
        //   {type:'camera:subscribe', enable:true/false} → 开启/关闭每帧相机矩阵广播
        if (msgType === 'camera:subscribe') {
            _camBroadcast = !!(data && data.enable);
            if (_camBroadcast) broadcastCameraState(); // 立即推送一帧，避免首帧等待 viewer 下一帧
            window.parent.postMessage({ type: 'camera:subscribe:done', enable: _camBroadcast }, '*');
            return;
        }
        // ===== 媒体标注贴墙（media mesh）=====
        //   {type:'media:upsert', annId, dataUrl, position, normal, width, height, type}
        //   → 在 PlayCanvas 场景创建平面实体 + 纹理（真实贴墙，非 DOM）
        if (msgType === 'media:upsert' || msgType === 'media:remove') {
            try {
                const annId = data && data.annId;
                if (msgType === 'media:remove') {
                    const entry = mediaMeshes.get(annId);
                    if (entry) {
                        // ★ P1 修复：完整释放资源（暂停视频 + 销毁纹理/材质/实体），避免泄漏
                        try { entry.videoEl?.pause?.(); } catch { /* ignore */ }
                        try { entry.texture?.destroy?.(); } catch { /* ignore */ }
                        try { entry.mat?.destroy?.(); } catch { /* ignore */ }
                        try { entry.entity?.destroy?.(); } catch { /* ignore */ }
                        mediaMeshes.delete(annId);
                    }
                    window.parent.postMessage({ type: 'media:done', annId, action: 'remove' }, '*');
                    return;
                }
                // upsert
                const app = viewer.global.app;
                if (!app || !data || !annId || !data.dataUrl) return;
                let entry = mediaMeshes.get(annId);
                if (!entry) {
                    const entity = new Entity('media-' + annId);
                    entity.addComponent('render', { type: 'plane' });
                    const mat = new StandardMaterial();
                    mat.useLighting = false;
                    mat.emissive.set(1, 1, 1); // ★ 修复黑化：unlit 材质用 emissive/emissiveMap 显示贴图（diffuseMap 需光照才生效）
                    mat.diffuse.set(1, 1, 1);
                    mat.opacity = 1;
                    mat.blendType = BLEND_NORMAL;
                    mat.depthWrite = false;
                    mat.cull = CULLFACE_NONE;
                    entry = { entity, mat, texture: null, isVideo: false, videoEl: null };
                    mediaMeshes.set(annId, entry);
                    // ★ P1：meshInstances 可能为空（plane primitive 异常时），加守卫避免 TypeError
                    if (entity.render?.meshInstances?.length) {
                        entity.render.meshInstances[0].material = mat;
                    }
                    // ★ A 方案（真 3D 贴墙）：平面挂场景根 app.root，由每帧 _syncMediaTransform 用 modelWorld 换算世界位姿
                    //   ——与覆盖层 Pin 完全同坐标 → 对齐；且每帧跟随模型变换（根治漂浮）。
                    app.root.addChild(entity);
                    entity.setLocalScale(1, 1, 1);
                }
                const isVideo = (data.mediaType === 'video' || data.type === 'video') || (data.dataUrl && !String(data.dataUrl).startsWith('data:image'));
                // 纹理：图片用 Image 加载，视频用 video 元素
                if (isVideo) {
                    if (!entry.videoEl) {
                        const video = document.createElement('video');
                        video.muted = true;
                        video.loop = true;
                        video.playsInline = true;
                        video.crossOrigin = 'anonymous';
                        entry.videoEl = video;
                        video.addEventListener('loadeddata', () => {
                            try {
                                if (!entry.texture) {
                                    const tex = new Texture(app.graphicsDevice, { format: PIXELFORMAT_RGBA8, mipmaps: false });
                                    entry.texture = tex;
                                    entry.mat.emissiveMap = tex;
                                    entry.mat.diffuseMap = tex;
                                    entry.mat.emissive.set(1, 1, 1);
                                    entry.mat.update();
                                }
                                entry.texture.setSource(video);
                            }
                            catch { /* ignore */ }
                        });
                    }
                    if (entry.videoEl.src !== data.dataUrl) entry.videoEl.src = data.dataUrl;
                    entry.videoEl.play().catch(() => { });
                }
                else if (!entry.texture) {
                    const img = new Image();
                    img.onload = () => {
                        try {
                            const tex = new Texture(app.graphicsDevice, { width: img.width, height: img.height, format: PIXELFORMAT_RGBA8, mipmaps: true });
                            tex.setSource(img);
                            tex.upload();
                            entry.texture = tex;
                            entry.mat.emissiveMap = tex;
                            entry.mat.diffuseMap = tex;
                            entry.mat.emissive.set(1, 1, 1);
                            entry.mat.update();
                        }
                        catch { /* ignore */ }
                    };
                    img.src = data.dataUrl;
                }
                // ★ A 方案（真 3D 贴墙）：存【模型局部坐标+法线】到 entry，尺寸一次设置；世界位姿由
                //   每帧 _syncMediaTransform 用 modelWorld 换算（与覆盖层 Pin 同坐标 → 对齐、跟随、不漂浮）。
                const p = data.position;
                const n = data.normal;
                entry.localPos = new Vec3(
                    Array.isArray(p) && p.length === 3 ? p[0] : 0,
                    Array.isArray(p) && p.length === 3 ? p[1] : 0,
                    Array.isArray(p) && p.length === 3 ? p[2] : 0
                );
                entry.localNormal = new Vec3(
                    Array.isArray(n) && n.length === 3 ? n[0] : 0,
                    Array.isArray(n) && n.length === 3 ? n[1] : 0,
                    Array.isArray(n) && n.length === 3 ? n[2] : 1
                );
                entry.annId = annId;
                entry.hasNormal = Array.isArray(data.normal) && data.normal.length === 3;
                // 尺寸：模型局部（前端 /100 → 引擎 /5 = /500），世界尺寸随 modelWorld 缩放
                const w = (data.width && data.width > 0 ? data.width / 5 : 1);
                const h = (data.height && data.height > 0 ? data.height / 5 : 1);
                entry.entity.setLocalScale(w, h, 1);
                entry.isVideo = isVideo;
                // 首次同步一次（后续每帧由 framerender 更新）
                _syncMediaTransform(entry);
                window.parent.postMessage({ type: 'media:done', annId, action: 'upsert' }, '*');
                console.log('[engine] 🖼 media:upsert', annId, 'w/h=', w, h, isVideo ? 'video' : 'image');
            }
            catch (e) {
                window.parent.postMessage({ type: 'media:error', message: e?.message }, '*');
            }
            return;
        }
        // ===== 飞向标注位置（focus）=====
        //   {type:'focus', position:[x,y,z]} → 相机平滑飞向该坐标
        //   前端下发的是「模型局部坐标」，相机飞行目标在世界空间，内部 localToWorld 转换
        if (msgType === 'focus') {
            const p = data.position;
            if (Array.isArray(p) && p.length === 3) {
                try {
                    console.log('[engine] 🎯 focus 收到 position=', p.map((v) => v.toFixed(2)));
                    // 局部坐标 → 世界坐标
                    const me = viewer.modelEntity;
                    const target = (me && me.getWorldTransform)
                        ? me.getWorldTransform().transformPoint(new Vec3(p[0], p[1], p[2]))
                        : new Vec3(p[0], p[1], p[2]);

                    // ★ 第 11 轮：先直接瞬移相机（用户期望立即看到），再同步 OrbitController
                    //   旧的 orbitTarget:set 只设目标点不动相机位置（OrbitController 内部插值），实测没反应
                    const cam = camera.camera;
                    const camEntity = cam.entity;
                    const curPos = camEntity.getPosition();
                    const dir = new Vec3().sub2(curPos, target);
                    const dist = Math.max(dir.length(), 1.0);
                    dir.normalize();
                    // 舒适观看距离：远距离按 40% 拉近，最少 5 最多 20
                    const viewDist = Math.max(5.0, Math.min(20.0, dist * 0.4));
                    const newPos = target.add(dir.mulScalar(viewDist));
                    camEntity.setPosition(newPos.x, newPos.y, newPos.z);
                    camEntity.lookAt(target.x, target.y, target.z);
                    console.log('[engine] 🎯 瞬移相机到', newPos.toArray().map((v) => +v.toFixed(2)).join(','), '看向', target.toArray().map((v) => +v.toFixed(2)).join(','));

                    // 同步 OrbitController target（让后续操作围绕 target 正确）
                    const g = viewer.global;
                    if (g && g.state && g.events) {
                        g.state.cameraMode = 'orbit';
                        const fallbackNormal = new Vec3().sub2(camEntity.getPosition(), target).normalize();
                        g.events.fire('orbitTarget:set', target, fallbackNormal);
                    }

                    // ★ 关键：snap 重置 OrbitController 内部状态（避免下一帧用旧 target 计算相机位置覆盖新位置）
                    if (viewer.cameraManager && typeof viewer.cameraManager.snap === 'function') {
                        viewer.cameraManager.snap();
                        console.log('[engine] 🎯 cameraManager.snap() 已重置 OrbitController 状态');
                    }

                    window.parent.postMessage({ type: 'focus:done', position: [target.x, target.y, target.z] }, '*');
                }
                catch (e) {
                    console.error('[engine] 🎯 focus error:', e);
                    window.parent.postMessage({ type: 'focus:error', message: e?.message }, '*');
                }
            }
            return;
        }
        // ===== 坐标转换（worldToScreen）=====
        //   {type:'worldToScreen', positions:[[x,y,z], ...]} → 回传屏幕坐标 [{x,y,visible}, ...]
        if (msgType === 'worldToScreen') {
            try {
                const cam = camera.camera;
                const positions = data.positions;
                if (!Array.isArray(positions)) {
                    window.parent.postMessage({ type: 'worldToScreen:error', message: 'positions must be array' }, '*');
                    return;
                }
                const results = positions.map(pos => {
                    try {
                        const v = new Vec3(pos[0], pos[1], pos[2]);
                        const screen = cam.worldToScreen(v);
                        // 检查是否在视锥内（screen.z 在 0~1 之间）
                        const visible = screen.z >= 0 && screen.z <= 1;
                        return {
                            x: screen.x,
                            y: screen.y,
                            z: screen.z,
                            visible,
                            worldPos: pos,
                        };
                    }
                    catch {
                        return { x: 0, y: 0, z: -1, visible: false, worldPos: pos };
                    }
                });
                window.parent.postMessage({ type: 'worldToScreen:result', results }, '*');
            }
            catch (e) {
                window.parent.postMessage({ type: 'worldToScreen:error', message: e?.message || 'worldToScreen failed' }, '*');
            }
            return;
        }
        // ===== 动态标注同步（annotation:sync）=====
        //   {type:'annotation:sync', annotations:[{position:[x,y,z], title, text}, ...]}
        //   全量替换 viewer26 原生 3D 标注（复用引擎标注系统：像素级定位 + 背面遮挡 + tooltip）。
        //   前端 AnnotationEditorPage 在编辑/加载标注后发送，引擎据此重建标注实体。
        if (msgType === 'annotation:sync') {
            try {
                const list = (data && Array.isArray(data.annotations)) ? data.annotations : [];
                const annInst = viewer.annotations;
                if (annInst && typeof annInst.syncFromData === 'function') {
                    // 前端下发的是「模型局部坐标」；viewer26 原生标注挂在 scene 世界空间，
                    // 这里 localToWorld 转成世界坐标再喂 syncFromData，确保与 pick 的局部语义对齐。
                    const me = viewer.modelEntity;
                    const mapped = list.map((a) => {
                        let pos = (Array.isArray(a.position) && a.position.length === 3) ? a.position : [0, 0, 0];
                        if (me && me.getWorldTransform) {
                            const w = me.getWorldTransform().transformPoint(new Vec3(pos[0], pos[1], pos[2]));
                            pos = [w.x, w.y, w.z];
                        }
                        return {
                            position: pos,
                            title: String(a.title || ''),
                            text: String(a.text || a.description || ''),
                            extras: a,
                        };
                    });
                    annInst.syncFromData(mapped);
                    window.parent.postMessage({ type: 'annotation:sync:done', count: mapped.length }, '*');
                }
                else {
                    window.parent.postMessage({ type: 'annotation:sync:error', message: 'annotations not ready' }, '*');
                }
            }
            catch (e) {
                window.parent.postMessage({ type: 'annotation:sync:error', message: e?.message || 'annotation sync failed' }, '*');
            }
            return;
        }
        // ===== 背景图（background）=====
        //   {type:'background', mode:'color'|'gradient'|'skybox'|'image', color?:string, gradient?:{from:string,to:string,angle?:number}, skyboxUrl?:string, imageUrl?:string}
        //   修改 app.scene.background / 加载 skybox / 加载 HDRI
        if (msgType === 'background') {
            try {
                const mode = (data && data.mode) || 'color';
                if (mode === 'color' && data.color) {
                    const c = parseHexColor(data.color);
                    if (c)
                        app.scene.background = c;
                    window.parent.postMessage({ type: 'background:done', mode, color: data.color }, '*');
                }
                else if (mode === 'gradient' && data.gradient) {
                    // 渐变：用 CSS canvas 模拟不实际可行（GL 层），降级使用 from 色 + 雾效过渡
                    const from = parseHexColor(data.gradient.from);
                    const to = parseHexColor(data.gradient.to);
                    if (from)
                        app.scene.background = from;
                    if (to && app.scene.fog) {
                        app.scene.fogColor = to;
                    }
                    window.parent.postMessage({ type: 'background:done', mode, gradient: data.gradient }, '*');
                }
                else if (mode === 'skybox' && data.skyboxUrl) {
                    loadSkybox(app, data.skyboxUrl).then((asset) => {
                        app.scene.envAtlas = asset.resource;
                        window.parent.postMessage({ type: 'background:done', mode, skyboxUrl: data.skyboxUrl }, '*');
                    }).catch((err) => {
                        window.parent.postMessage({ type: 'background:error', message: err.message }, '*');
                    });
                }
                else if (mode === 'image' && data.imageUrl) {
                    // 图片背景：用作纹理加载并赋给 scene.background（简化：用主色，复杂场景用 skybox 替代）
                    const img = new Image();
                    img.crossOrigin = 'anonymous';
                    img.onload = () => {
                        try {
                            const tex = new Texture(app.graphicsDevice, {
                                width: img.width, height: img.height,
                            });
                            tex.setSource(img);
                            app.scene.background = tex;
                            window.parent.postMessage({ type: 'background:done', mode, imageUrl: data.imageUrl }, '*');
                        }
                        catch (e) {
                            window.parent.postMessage({ type: 'background:error', message: e?.message || 'image bg failed' }, '*');
                        }
                    };
                    img.onerror = () => {
                        window.parent.postMessage({ type: 'background:error', message: 'image load failed: ' + data.imageUrl }, '*');
                    };
                    img.src = data.imageUrl;
                }
                else {
                    window.parent.postMessage({ type: 'background:error', message: 'invalid background payload' }, '*');
                }
            }
            catch (e) {
                window.parent.postMessage({ type: 'background:error', message: e?.message || 'background failed' }, '*');
            }
            return;
        }
        // ===== 装饰（decoration）=====
        //   {type:'decoration', action:'particle'|'fog'|'light'|'halo', enabled?:bool, params?:{...}}
        //   粒子/雾/光效/光晕 切换
        if (msgType === 'decoration') {
            try {
                const action = data && data.action;
                if (action === 'fog') {
                    const enabled = !!data.enabled;
                    if (enabled) {
                        app.scene.fog = 'linear';
                        if (data.fogStart !== undefined)
                            app.scene.fogStart = data.fogStart;
                        if (data.fogEnd !== undefined)
                            app.scene.fogEnd = data.fogEnd;
                        if (data.fogColor) {
                            const fc = parseHexColor(data.fogColor);
                            if (fc)
                                app.scene.fogColor = fc;
                        }
                    }
                    else {
                        app.scene.fog = 'none';
                    }
                    window.parent.postMessage({ type: 'decoration:done', action, enabled, params: data }, '*');
                }
                else if (action === 'light') {
                    // 全局补光强度调整
                    const ambient = app.scene.ambientLight;
                    if (ambient && data.intensity !== undefined) {
                        ambient.set(0.51 * data.intensity, 0.55 * data.intensity, 0.65 * data.intensity);
                    }
                    window.parent.postMessage({ type: 'decoration:done', action, intensity: data.intensity }, '*');
                }
                else if (action === 'particle') {
                    // 粒子装饰：响应事件让前端叠加 canvas 粒子层（不在 GL 层实现）
                    window.parent.postMessage({ type: 'decoration:event', action, enabled: !!data.enabled, params: data }, '*');
                }
                else if (action === 'halo') {
                    // 标注级光晕：同上，由前端 CSS 实现
                    window.parent.postMessage({ type: 'decoration:event', action, enabled: !!data.enabled, params: data }, '*');
                }
                else {
                    window.parent.postMessage({ type: 'decoration:error', message: 'unknown action: ' + action }, '*');
                }
            }
            catch (e) {
                window.parent.postMessage({ type: 'decoration:error', message: e?.message || 'decoration failed' }, '*');
            }
            return;
        }
    });
    // 定时重发 viewer:ready，直到父页面订阅相机广播（解决父页面监听挂载晚于 iframe 加载的竞态）
    // ★ 2026-10-05 手机端实测修复：停止条件此前**只认** _camBroadcast。而手机端 H5
    //   （viewer.html）与多数嵌入场景根本不订阅相机广播 ⇒ 该标志永为 false ⇒
    //   800ms 重发一路空转满 30s（≈37 次 postMessage + 父页面每条一记 console.log），
    //   低端机上是实打实的主线程/跨帧通信开销，且把真实日志彻底淹没。
    //   竞态本身只需「补发几次」即可覆盖（父页面监听器挂载通常 <1s），
    //   故加次数上限 8 次（≈6.4s）：订阅到位立即停，未订阅也不再空转到 30s。
    let _readyResendCount = 0;
    const _readyResendInterval = setInterval(() => {
        _readyResendCount += 1;
        if (_camBroadcast || _readyResendCount >= 8) {
            clearInterval(_readyResendInterval);
            return;
        }
        window.parent.postMessage({ type: 'viewer:ready' }, '*');
    }, 800);
    // 30 秒后无论是否订阅都停止重发，避免无意义循环
    setTimeout(() => { clearInterval(_readyResendInterval); }, 30000);
    // 通知父页面引擎已就绪，可接收 pick/focus 等命令
    window.parent.postMessage({ type: 'viewer:ready' }, '*');
    // ===== ★ 2026-10-06 同源直调入口（模块级一次性注册，勿放进 message handler——
    //   放 handler 里会随每条消息重复执行）。代理层可直调 __wbPickAt / __wbFlyTo。
    window.__wbPickAt = (x, y, fast) => doPick(x, y, { fast: !!fast });
    // ★ __wbGlobal：只读引擎句柄（排障/验收用：events/state 直查，勿在生产逻辑依赖）
    window.__wbGlobal = () => viewer.global;
    // ★ __wbCamMgr：CameraManager 句柄（m08 双击「orbit 内飞近」走 flyTo；只读转发）
    window.__wbCamMgr = () => viewer.cameraManager;
    // ★ __wbPicker：splat 表面拾取器句柄（只读，验收/排障用）。直调 pickSurface 可绕过
    //   doPick 的降级链，量出"真实表面点"与最终落点的偏差（深度是否贴面）。
    window.__wbPicker = () => viewer.picker;
    // ★ __wbCollision：碰撞体句柄（只读，验收/排障用）。__wbPickAt 未命中时会走 1.2s
    //   pickSurface 兜底 ⇒ 网格扫描一次几十秒；直查 queryRay/querySurfaceNormal 可同步量停距。
    window.__wbCollision = () => viewer.collision;
    // ★ __wbSceneBoundLocal：viewer 侧取景盒（拾取降级链的首选盒，只读）
    window.__wbSceneBoundLocal = () => viewer.sceneBound || null;
    window.__wbCam = () => {
        const c = viewer.cameraManager?.camera;
        return c ? {
            p: [c.position.x, c.position.y, c.position.z],
            a: [c.angles.x, c.angles.y, c.angles.z],
            d: c.distance,
            mode: viewer.global?.state?.cameraMode,
        } : null;
    };
    window.__wbFlyTo = (kind, x, y) => {
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'fly-to', content: { kind, x, y } } }));
    };
    // ★ 2026-10-31 取证钩子：程序化「走到 (x,z)」，与点选走同一条 navigateTo 通路
    //   （camera-manager 的 tap-to-navigate）。探针用它构造"目标在墙后"的受阻场景，
    //   验证受阻绕行；正常交互不经过这里。
    window.__wbWalkDbg = () => {
        const m = window.__wbCamMgr && window.__wbCamMgr();
        const w = m && m.walkSource;
        const cam = window.__wbCam && window.__wbCam();
        if (!w || !cam) return null;
        const t = w._target;
        return {
            active: !!t,
            xzDist: t ? +Math.hypot(t.x - cam.p[0], t.z - cam.p[2]).toFixed(2) : null,
            pathLen: w._path ? w._path.length : 0,
            pathIdx: w._pathIndex || 0,
            waypoint: w._path && w._path[w._pathIndex]
                ? [w._path[w._pathIndex].x, w._path[w._pathIndex].z].map((v) => +v.toFixed(2)) : null,
            avoid: +(w._avoid || 0).toFixed(1),
            detour: +(w._detour || 0).toFixed(2),
            detourCount: w._detourCount || 0,
            stall: +(w._stallTime || 0).toFixed(2),
            lastMoved: +(w._lastMoved || 0).toFixed(3),
            lastInput: +(w._lastInput || 0).toFixed(3),
        };
    };
    window.__wbWalkTo = (x, z, y) => {
        const g = window.__wbGlobal && window.__wbGlobal();
        const cam = g && g.camera;
        if (!cam) return false;
        const Vec3C = cam.position.constructor;
        const target = new Vec3C(x, (y != null ? y : cam.position.y), z);
        g.events.fire('navigateTo', target, null, 1);
        return true;
    };
    // ★ 2026-10-06 移除 pickSurface 预热：它在超大流式模型（1.8 亿点）上实测阻塞主线程
    //   **11.3s**（建拾取树），放在加载后定时打预热 = 页面刚出来就卡死十几秒。
    //   现口径：点击路径完全不碰 splat 拾取（见 fly-to 分支注释）；需要精确点选时由用户
    //   主动触发 __wbPickAt 并自行承担首次建树耗时。
    return viewer;
};
console.log(`SuperSplat Viewer v${version} | Engine v${version$1} (${revision})`);

