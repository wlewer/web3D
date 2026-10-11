/**
 * m27-wb-octree-fx.js — LOD/octree 路线显形特效（图案切换）· WGSL hybrid 材质注入
 * ---------------------------------------------------------------------------------------------
 * 【为什么需要这个 mod】（2026-10-11 实测定性）
 *   右侧显形特效面板（m24）的完整链路 = m23 策略算 rank → m22 重建 uWbOrder 纹理 →
 *   m14 GLSL 显形闸门 —— 全部挂在单一 GSplat 资源 + GSPLatQuadRenderer（GLSL 材质）上。
 *   LOD 路线（lod-meta.json → GSPLatOctreeResource 分块流式 + GSPLatHybridRenderer WGSL 材质）
 *   没有任何 quad renderer ⇒ m22 守卫 `not-ready` ⇒ m24 早退 ⇒ 图案切换点了没反应（用户实测）。
 *   本 mod = 方案文档规划 m17 的落地实现（m17 文件名已被 m17-wb-loop.js 占用 ⇒ 编号 m27）。
 *
 * 【怎么做到（v1 · 零 vendor 结构改动 · 零 bind group 布局改动）】
 *   1. WGSL 源串补丁：在 ShaderChunks(WGSL) 注册表的 `gsplatHybridVS` 源串上注入
 *      8 个 material uniform（wbInvVP/wbFxCenter/wbFxOn/wbRevealK/wbFxRadius/wbFxSeed/
 *      wbFxCount/wbFxMode）+ 显形闸门（key > revealK ⇒ discardVec 早退，与引擎
 *      numSplats 越界早退同款机制）。时机 = 首个 hybrid renderer 的
 *      setHybridSortedRendering 首调（必然早于任何 hybrid 编译/绘制）。
 *      ★ 依据：hybrid 自身就用 material.setParameter("clipToViewZ") 驱动 WGSL 源串里
 *        声明的 uniform（vendor-engine.js:61203 ⇔ 64509）⇒ 反射机制对新增 uniform 同样成立，
 *        不需要碰手写 BindGroupFormat 表。
 *   2. 每帧推送：包装 GSPLatHybridRenderer.prototype.setHybridSortedRendering
 *      （vendor-engine.js:61197，每帧调用）→ 向材质推 uniforms。
 *   3. 策略 v1（shader 内计算 key，免 CPU 逐点 rank / 免新增纹理）：
 *        random     hash(cacheIdx+seed)
 *        sequential cacheIdx / 总点数（分块拼接序）
 *        radial     |world-center|/radius（world = wbInvVP × clip；radial/ring/disc/
 *                   wedge/spiral 家族统一映射，观感同族）
 *        block      world 网格 hash（block/noise 家族）
 *   4. 接管 m24：包装 window.__wbStrategiesSetStrategy（记 lastKey）与
 *      window.__wbOrderTexRebuild —— octree 模式下直接走本 mod 并返回 {ok:true}，
 *      quad/GLSL 模式原样回落 m22（两条路线互不影响）。
 *   5. 水位自驱动：rAF 时间轴 progress 0→1（默认 2400ms），apply 时归零重播；
 *      与 m14/m15 的 quad 水位互不干扰（octree 路线下那套 uniform 推不到 hybrid 材质）。
 *
 * 【红线（继承 m16/m22/m23 纪律）】
 *   · fail-soft：任一步失败写 state.reason 并回落引擎原生行为，绝不抛错断渲染。
 *   · 终态全量原画质：progress=1 时 key<=1 恒真 ⇒ 全部点可见（进度条只控制"何时出现"）。
 *   · PICK/SHADOW/PREPASS pass 不做闸门（拾取必须全量）——WGSL 用 pass 宏守卫。
 *   · 不改 vendor-engine.js / m13~m15 / m22 / m24 一行代码。
 */
(function () {
    'use strict';

    var TAG = '[wb:octree-fx]';
    if (window.__wbOctreeFxProbe) return;
    window.__wbOctreeFxProbe = true;

    var STATE = {
        installed: false,        // setHybridSortedRendering 钩子是否挂上
        patched: false,          // WGSL 源串是否已注入
        reason: '',              // 未生效原因（排障）
        renderers: 0,            // 已捕获的 hybrid renderer 数
        active: false,           // 是否处于 octree 特效接管模式
        mode: 0,                 // 0=random 1=sequential 2=radial 3=block
        modeKey: 'random',
        lastKey: 'random',
        progress: 1,             // 水位 0~1
        playing: false,
        duration: 2400,
        seed: 0,
        center: null,            // Float32Array(3)
        radius: 1,
        count: 0,                // 模型总点数（sequential 归一化用）
        error: ''
    };

    // m24 图案 key → WGSL v1 模式映射（同族观感归并，见文件头【怎么做到】第 3 点）
    var KEY2MODE = {
        random: 0, noise: 0, heart: 0, soft: 0,
        sequential: 1, file: 1, order: 1,
        radial: 2, ring: 2, disc: 2, wedge: 2, spiral: 2, scan: 2,
        block: 3, grid: 3, tile: 3
    };

    var _mat4a = null, _mat4b = null, _mat4vp = null;   // 懒初始化（依赖引擎全局 Mat4）
    var _centerArr = new Float32Array(3);

    // ── WGSL 源串补丁 ─────────────────────────────────────────────────────────
    var UNIFORM_DECL = [
        'uniform wbInvVP: mat4x4f;',
        'uniform wbFxCenter: vec3f;',
        'uniform wbFxOn: f32;',
        'uniform wbRevealK: f32;',
        'uniform wbFxRadius: f32;',
        'uniform wbFxSeed: f32;',
        'uniform wbFxCount: f32;',
        'uniform wbFxMode: u32;'
    ].join('\n');

    // 插在两个 proj 分支合流之后（cornerUV 之前）：proj/cacheIdx 均已在作用域。
    // pass 宏守卫：拾取/阴影/prepass 不做闸门（拾取必须全量）。
    var GATE_SRC = [
        '#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)',
        '\tif (uniform.wbFxOn > 0.5) {',
        '\t\tvar wbKey: f32 = 0.0;',
        '\t\tif (uniform.wbFxMode == 1u) {',
        '\t\t\twbKey = f32(cacheIdx) / max(uniform.wbFxCount, 1.0);',
        '\t\t} else if (uniform.wbFxMode == 2u) {',
        '\t\t\tlet wbW = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP = wbW.xyz / max(wbW.w, 0.0001);',
        '\t\t\twbKey = length(wbP - uniform.wbFxCenter) / max(uniform.wbFxRadius, 0.0001);',
        '\t\t} else if (uniform.wbFxMode == 3u) {',
        '\t\t\tlet wbW2 = uniform.wbInvVP * vec4f(proj.x, proj.y, proj.z, proj.w);',
        '\t\t\tlet wbP2 = wbW2.xyz / max(wbW2.w, 0.0001);',
        '\t\t\tlet wbCell = floor(wbP2 / max(uniform.wbFxRadius * 0.14, 0.001));',
        '\t\t\twbKey = fract(sin(dot(wbCell, vec3f(12.9898, 78.233, 37.719)) + uniform.wbFxSeed) * 43758.5453);',
        '\t\t} else {',
        '\t\t\twbKey = fract(sin(f32(cacheIdx) * 0.61803398875 * 12.9898 + uniform.wbFxSeed) * 43758.5453);',
        '\t\t}',
        '\t\tif (wbKey > uniform.wbRevealK) {',
        '\t\t\toutput.position = discardVec;',
        '\t\t\treturn output;',
        '\t\t}',
        '\t}',
        '#endif'
    ].join('\n');

    function findWgslRegistry(device) {
        // ShaderChunks.get(device, lang)：按 vendor-engine.js:65048-65049 同款签名；
        // lang 常量跨版本取值不确定 ⇒ 用「注册表里能取到 gsplatHybridVS」作为判据。
        var candidates = [];
        try { if (typeof SHADERLANGUAGE_WGSL !== 'undefined') candidates.push(SHADERLANGUAGE_WGSL); } catch (e) { /* ignore */ }
        candidates.push(1, 0);
        for (var i = 0; i < candidates.length; i++) {
            try {
                var reg = ShaderChunks.get(device, candidates[i]);
                var src = reg && (typeof reg.get === 'function' ? reg.get('gsplatHybridVS') : reg['gsplatHybridVS']);
                if (typeof src === 'string' && src.indexOf('vertexMain') !== -1) return reg;
            } catch (e) { /* 试下一个候选 */ }
        }
        return null;
    }

    function patchWgsl(device) {
        if (STATE.patched) return true;
        try {
            var reg = findWgslRegistry(device);
            if (!reg) { STATE.reason = 'wgsl-registry-not-found'; return false; }
            var src = typeof reg.get === 'function' ? reg.get('gsplatHybridVS') : reg['gsplatHybridVS'];
            if (typeof src !== 'string' || src.indexOf('vertexMain') === -1) {
                STATE.reason = 'hybrid-source-not-found'; return false;
            }
            if (src.indexOf('wbFxOn') !== -1) { STATE.patched = true; return true; }   // 已打过（幂等）
            var anchorU = 'uniform clipToViewZ: vec4f;';
            var anchorG = 'let cornerUV = vec2f(vertex_position.xy);';
            if (src.indexOf(anchorU) === -1 || src.indexOf(anchorG) === -1) {
                STATE.reason = 'anchor-missing(引擎结构变化)'; return false;
            }
            var patched = src.replace(anchorU, anchorU + '\n' + UNIFORM_DECL)
                             .replace(anchorG, GATE_SRC + '\n\t' + anchorG);
            if (typeof reg.set === 'function') reg.set('gsplatHybridVS', patched);
            else reg['gsplatHybridVS'] = patched;
            STATE.patched = true;
            console.log(TAG + ' ✅ gsplatHybridVS WGSL 注入完成（uniform ×8 + 显形闸门，pass 宏守卫）');
            return true;
        } catch (e) {
            STATE.reason = 'patch-exception:' + (e && e.message);
            console.warn(TAG + ' ⚠️ WGSL 注入失败（回退引擎原生）: ' + (e && e.message));
            return false;
        }
    }

    // ── 八叉树包围盒 → 特效中心/半径 ────────────────────────────────────────────
    function captureOctreeBounds(inst) {
        try {
            var octree = inst && inst.octree;
            if (!octree || !Array.isArray(octree.nodeBoundsMinMax) || octree.nodeBoundsMinMax.length < 6) return;
            var bf = octree.nodeBoundsMinMax;
            var minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
            for (var i = 0; i * 6 + 5 < bf.length; i++) {
                var b = i * 6;
                if (bf[b] < minx) minx = bf[b];     if (bf[b + 1] < miny) miny = bf[b + 1]; if (bf[b + 2] < minz) minz = bf[b + 2];
                if (bf[b + 3] > maxx) maxx = bf[b + 3]; if (bf[b + 4] > maxy) maxy = bf[b + 4]; if (bf[b + 5] > maxz) maxz = bf[b + 5];
            }
            if (!isFinite(minx)) return;
            _centerArr[0] = (minx + maxx) * 0.5;
            _centerArr[1] = (miny + maxy) * 0.5;
            _centerArr[2] = (minz + maxz) * 0.5;
            var dx = maxx - minx, dy = maxy - miny, dz = maxz - minz;
            STATE.radius = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz) * 0.5, 0.001) * 1.05;
            STATE.center = _centerArr;
            try { STATE.count = octree.numSplats || STATE.count; } catch (e) { /* ignore */ }
        } catch (e) { /* 包围盒失败只影响 radial/block 精度，不致命 */ }
    }

    // ── 每帧 invVP（缓存到帧级，多 renderer 共享）──────────────────────────────
    function ensureMat4() {
        if (_mat4a || typeof Mat4 === 'undefined') return !!_mat4a;
        try {
            _mat4a = new Mat4(); _mat4b = new Mat4(); _mat4vp = new Mat4();
        } catch (e) { _mat4a = null; }
        return !!_mat4a;
    }

    function computeInvVP(renderer) {
        if (!ensureMat4()) return null;
        try {
            var cam = renderer.cameraNode && renderer.cameraNode.camera && renderer.cameraNode.camera.camera;
            if (!cam || !cam.viewMatrix || !cam.projectionMatrix) return null;
            _mat4b.copy(cam.viewMatrix);
            _mat4a.copy(cam.projectionMatrix);
            _mat4vp.mul2(_mat4a, _mat4b);      // VP = P × V
            _mat4vp.invert();
            return _mat4vp;
        } catch (e) { return null; }
    }

    // ── 水位时间轴（rAF 自驱动）───────────────────────────────────────────────
    var _t0 = 0;
    function tick(ts) {
        try {
            if (STATE.playing) {
                if (!_t0) _t0 = ts;
                var k = Math.min((ts - _t0) / STATE.duration, 1);
                STATE.progress = k;
                if (k >= 1) { STATE.playing = false; STATE.progress = 1; }
            }
        } catch (e) { /* ignore */ }
        requestAnimationFrame(tick);
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick);

    function replay() {
        STATE.progress = 0; STATE.playing = true; _t0 = 0;
    }

    // ── 对外 API（apply 给 __wbOrderTexRebuild 包装器调用）────────────────────
    var API = {
        get active() {
            // octree 模式判定：已捕获 hybrid renderer 且 WGSL 已注入成功
            return !!(STATE.installed && STATE.patched && STATE.renderers > 0);
        },
        apply: function (key) {
            try {
                if (!this.active) { STATE.error = 'octree-not-active'; return false; }
                var m = KEY2MODE[key];
                if (m === undefined) m = 0;
                STATE.mode = m;
                STATE.modeKey = KEY2MODE[key] !== undefined ? key : 'random';
                STATE.lastKey = STATE.modeKey;
                STATE.seed = (STATE.seed + 0.61803398875) % 1000;   // 每次切换换布局
                if (STATE.center && (STATE.mode === 2 || STATE.mode === 3) && STATE.radius <= 0.001) {
                    STATE.error = 'no-bounds'; return false;
                }
                replay();
                console.log(TAG + ' ✅ octree 图案切换: ' + STATE.modeKey + ' (mode=' + m + ') 重播开始');
                return true;
            } catch (e) {
                STATE.error = 'apply-exception:' + (e && e.message);
                return false;
            }
        },
        state: function () { return JSON.parse(JSON.stringify(STATE)); },
        setProgress: function (p) { STATE.progress = Math.max(0, Math.min(1, Number(p) || 0)); STATE.playing = false; },
        auto: function () { replay(); }
    };
    window.__wbOctreeFx = API;

    // ── 钩子 ①：hybrid renderer 每帧入口（首调时打 WGSL 补丁 + 建 renderer 计数）──
    function hookHybridRenderer() {
        if (typeof GSPLatHybridRenderer === 'undefined' || !GSPLatHybridRenderer.prototype) {
            STATE.reason = 'hybrid-class-missing';
            console.warn(TAG + ' ⚠️ GSPLatHybridRenderer 不可见，octree 特效不启用');
            return false;
        }
        var proto = GSPLatHybridRenderer.prototype;
        var origSorted = proto.setHybridSortedRendering;
        if (typeof origSorted !== 'function') {
            STATE.reason = 'sorted-rendering-missing(引擎结构变化)';
            console.warn(TAG + ' ⚠️ setHybridSortedRendering 不存在，降级引擎原生');
            return false;
        }
        proto.setHybridSortedRendering = function () {
            try {
                if (!STATE.patched) patchWgsl(this.device);
                if (STATE.patched && this._material) {
                    if (this.__wbFxCounted !== true) {
                        this.__wbFxCounted = true;
                        STATE.renderers++;
                        try {
                            var n = (this.splat && this.splat.numSplats) ||
                                    (this.resource && this.resource.numSplats) || 0;
                            if (n > STATE.count) STATE.count = n;
                        } catch (e) { /* 点数拿不到只影响 sequential 归一化 */ }
                    }
                    var mat = this._material;
                    var m4 = computeInvVP(this);
                    mat.setParameter('wbFxOn', 1);
                    mat.setParameter('wbRevealK', STATE.progress);
                    mat.setParameter('wbFxMode', STATE.mode);
                    mat.setParameter('wbFxCenter', STATE.center || new Float32Array(3));
                    mat.setParameter('wbFxRadius', STATE.radius || 1);
                    mat.setParameter('wbFxSeed', STATE.seed);
                    mat.setParameter('wbFxCount', STATE.count || 1);
                    if (m4) mat.setParameter('wbInvVP', m4.data);
                }
            } catch (e) {
                // fail-soft：推 uniform 失败不阻断渲染（uniform 缺省 0 = 原生行为）
                if (!STATE.error) STATE.error = 'push-exception:' + (e && e.message);
            }
            return origSorted.apply(this, arguments);
        };
        STATE.installed = true;
        return true;
    }

    // ── 钩子 ②：octree 实例每帧（拿包围盒算 center/radius）────────────────────
    function hookOctreeInstance() {
        try {
            if (typeof GSPLatOctreeInstance === 'undefined' || !GSPLatOctreeInstance.prototype) return false;
            var orig = GSPLatOctreeInstance.prototype.updateLod;
            if (typeof orig !== 'function') return false;
            GSPLatOctreeInstance.prototype.updateLod = function () {
                try { if (!STATE.center) captureOctreeBounds(this); } catch (e) { /* ignore */ }
                return orig.apply(this, arguments);
            };
            return true;
        } catch (e) { return false; }
    }

    // ── 钩子 ③：接管 m24 的策略切换（octree 模式走本 mod，quad 模式回落 m22）────
    function hookPanelBridge() {
        try {
            var origSet = window.__wbStrategiesSetStrategy;
            window.__wbStrategiesSetStrategy = function (key, payload) {
                if (typeof key === 'string' && key) STATE.lastKey = key;
                return (typeof origSet === 'function') ? origSet.call(this, key, payload)
                    : { ok: true, strategy: key };
            };
            var origRebuild = window.__wbOrderTexRebuild;
            window.__wbOrderTexRebuild = function () {
                if (API.active) {
                    var ok = API.apply(STATE.lastKey || 'random');
                    return ok ? { ok: true, strategy: STATE.lastKey }
                              : { ok: false, reason: STATE.error || 'octree-apply-failed' };
                }
                return (typeof origRebuild === 'function') ? origRebuild.apply(this, arguments)
                    : { ok: false, reason: 'not-ready' };
            };
            return true;
        } catch (e) {
            console.warn(TAG + ' ⚠️ 面板桥接失败（m24 保持原行为）: ' + (e && e.message));
            return false;
        }
    }

    // ── 启动（本文件在 index.html 中排 m16/m22/m24 之后 ⇒ 三个全局都已就绪）──────
    var okRenderer = hookHybridRenderer();
    var okOctree = hookOctreeInstance();
    var okBridge = hookPanelBridge();
    console.log(TAG + (okRenderer
        ? ' ✅ 已激活（hybrid WGSL 注入待首次渲染生效；桥接=' + (okBridge ? 'ok' : 'fail')
          + '，octree bounds=' + (okOctree ? 'ok' : 'n/a') + '）'
        : ' ❌ 未激活（octree 显形特效保持引擎原生）: ' + STATE.reason));
})();
