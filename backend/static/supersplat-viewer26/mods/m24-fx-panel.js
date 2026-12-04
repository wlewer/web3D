/**
 * m24-fx-panel.js —— 引擎页「显形特效」选择面板（2026-10-02）
 *
 * ── 做什么 ────────────────────────────────────────────────────────────────
 * 在 viewer26 画布右侧加一列**透明圆形图标按钮**（竖排），点「特效」图标弹出一个
 * 形状网格：矩形块 / 同心环 / 磁盘 / 扇形 / 中心扩散 / 柔和噪声 / 随机 / 文件序 ……
 * 选中后**立即**用新策略重算 rank、重建 uWbOrder 纹理、把显形水位打回 0 重播一遍动画。
 *
 * ── ★ 零中文（用户硬要求）─────────────────────────────────────────────────
 *   面板里所有可见文本一律英文（tooltip / label）。策略名本身就是英文标识
 *   （block / ring / disc / wedge / radial / noise / random / sequential），
 *   正好直接当 label 用，不需要任何中文映射表。
 *
 * ── 图标为什么用内联 SVG 而不是字体图标 ────────────────────────────────────
 *   引擎页不引入任何图标库（零外部依赖铁律：viewer26 是原生引擎，不能被外部技术污染）。
 *   每个形状 12×12 的极简线框图：矩形栅格 / 同心环 / 扇形 / 圆盘 / 中心点 / 噪点 / 顺序条。
 *   当前选中项用实心高亮 + 环形描边表示（不是颜色，是形状，符合深色背景）。
 *
 * ── 为什么切策略要「重建纹理 + 打回水位」而不是只换 uniform ────────────────
 *   uWbOrder 纹理里装的就是显形序 rank。换了策略 = 换了 rank 的语义 ⇒ 必须换纹理数据
 *   （m22.__wbOrderTexRebuild）。同时水位若停在 1（已放完），换完也是满屏 ⇒ 观感上
 *   像「没生效」⇒ 必须 `setProgress(0)` 再 `auto()` 重播，用户才能直接看到对比。
 *
 * ── 降级纪律 ──────────────────────────────────────────────────────────────
 *   任一步失败（策略未知 / 纹理重建失败 / 模块缺失）都**保留当前状态**并把原因
 *   写进 `window.__wbFxPanel.state().error`，绝不把正在放的特效弄坏。
 */
(function () {
    'use strict';

    var TAG = '[wb:fx-panel]';
    if (window.__wbFxPanelProbe) return;
    window.__wbFxPanelProbe = true;

    // ── 形状清单（label 一律英文；icon 是 12×12 viewBox 的极简线框）──────────
    var SHAPES = [
        {
            key: 'block', label: 'Grid block',
            hint: 'Tiles light up in rows',
            icon: '<rect x="1.2" y="1.2" width="4" height="4" rx=".6"/><rect x="6.8" y="1.2" width="4" height="4" rx=".6" opacity=".55"/><rect x="1.2" y="6.8" width="4" height="4" rx=".6" opacity=".55"/><rect x="6.8" y="6.8" width="4" height="4" rx=".6" opacity=".3"/>',
        },
        {
            key: 'morton', label: 'Morton sweep',
            hint: 'Z-order spatial locality',
            icon: '<path d="M1.5 1.5h4v4h4v4h-4v-4h-4z" fill-opacity=".85"/><path d="M6.5 6.5h4v4h-4z" opacity=".45"/>',
        },
        {
            key: 'curtain', label: 'Curtain',
            hint: 'Sweep across the screen',
            icon: '<rect x="1.2" y="1.2" width="2.2" height="9.6" rx=".7"/><rect x="4.9" y="1.2" width="2.2" height="9.6" rx=".7" opacity=".6"/><rect x="8.6" y="1.2" width="2.2" height="9.6" rx=".7" opacity=".3"/>',
        },
        {
            key: 'ring', label: 'Concentric rings',
            hint: 'Ring cells push outward',
            icon: '<circle cx="6" cy="6" r="1.1"/><circle cx="6" cy="6" r="2.9" opacity=".7"/><circle cx="6" cy="6" r="4.7" opacity=".42"/><circle cx="6" cy="6" r="6.4" stroke-dasharray="1.4 1.1" opacity=".7"/>',
        },
        {
            key: 'disc', label: 'Pulse disc',
            hint: 'Whole rings expand',
            icon: '<circle cx="6" cy="6" r="1"/><circle cx="6" cy="6" r="3.4" opacity=".55"/><circle cx="6" cy="6" r="5.9" stroke-dasharray="1.2 1.3" opacity=".75"/>',
        },
        {
            key: 'wedge', label: 'Wedge scan',
            hint: 'Sectors sweep around',
            icon: '<path d="M6 6 L6 1.1 A4.9 4.9 0 0 1 9.8 3.55 Z"/><path d="M6 6 L10.5 5.2 A4.9 4.9 0 0 1 10.5 7.1 Z" opacity=".5"/><path d="M6 6 L9.2 9.6 A4.9 4.9 0 0 1 6.4 11 Z" opacity=".28"/>',
        },
        {
            key: 'spiral', label: 'Spiral',
            hint: 'Archimedean spiral sweep',
            icon: '<path d="M6 6 a1.1 1.1 0 0 1 1.1 1.1 a2.2 2.2 0 0 1 -2.2 2.2 a3.3 3.3 0 0 1 -3.3 -3.3 a4.4 4.4 0 0 1 4.4 -4.4 a5.4 5.4 0 0 1 5.4 5.4"/>',
        },
        {
            key: 'gyroid', label: 'Gyroid',
            hint: 'Labyrinth shell crystallizes',
            icon: '<path d="M2.2 4.4 C4.4 2.4 7.4 2.6 9.4 4.4 C11.2 6 11 8.8 9 10.2"/><path d="M3 9.8 C4.8 8.4 5 6.2 3.8 4.6" opacity=".6"/><path d="M8.6 10.8 C6.4 11.4 4.4 10.4 3.4 8.6" opacity=".38"/>',
        },
        {
            key: 'hilbert', label: 'Hilbert scan',
            hint: 'Curve fills the space',
            icon: '<path d="M2.2 9.8 V4.2 H6 V6 H9.8 V2.2 M9.8 9.8 H4.2" fill="none"/><path d="M9.8 5.4 V9.8" opacity=".5" fill="none"/>',
        },
        {
            key: 'helix', label: 'Double helix',
            hint: 'DNA strands unwind',
            icon: '<path d="M3.2 1.8 C9 4 9 8 3.2 10.2" fill="none"/><path d="M8.8 1.8 C3 4 3 8 8.8 10.2" fill="none" opacity=".6"/><path d="M4.4 3.4 H7.6 M4.0 6 H8.0 M4.4 8.6 H7.6" opacity=".45" fill="none"/>',
        },
        {
            key: 'torus', label: 'Torus',
            hint: 'Ring spine lights first',
            icon: '<ellipse cx="6" cy="6" rx="4.8" ry="2.6"/><ellipse cx="6" cy="6" rx="2.2" ry="1.1" opacity=".55"/>',
        },
        {
            key: 'pinwheel', label: 'Pinwheel',
            hint: 'Swirling arms unfold',
            icon: '<path d="M6 6 C6 3.1 7.8 1.5 9.9 2.5 C9.4 4.7 8 5.9 6 6 Z"/><path d="M6 6 C8.6 4.9 10.5 6.2 10.3 8.5 C8.1 8.5 6.7 7.5 6 6 Z" opacity=".66"/><path d="M6 6 C7 8.7 5.8 10.6 3.5 10.4 C3.5 8.2 4.5 6.8 6 6 Z" opacity=".38"/>',
        },
        {
            key: 'radial', label: 'Center out',
            hint: 'Smooth radial fade',
            icon: '<circle cx="6" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="6" cy="6" r="3" opacity=".6"/><circle cx="6" cy="6" r="4.8" opacity=".34"/><circle cx="6" cy="6" r="6.4" opacity=".16"/>',
        },
        {
            key: 'shape:heart', label: 'Heart outline',
            hint: 'Outline drawn first',
            icon: '<path d="M6 10.6 C2.6 8.1 1.3 5.7 2.6 3.9 C3.7 2.4 5.6 2.6 6 4 C6.4 2.6 8.3 2.4 9.4 3.9 C10.7 5.7 9.4 8.1 6 10.6 Z"/>',
        },
        {
            key: 'noise', label: 'Soft noise',
            hint: 'Smooth random field',
            icon: '<circle cx="2.6" cy="2.4" r=".9" opacity=".9"/><circle cx="6.2" cy="2" r=".7" opacity=".45"/><circle cx="9.6" cy="2.9" r=".9" opacity=".8"/><circle cx="3.4" cy="5.8" r=".8" opacity=".5"/><circle cx="7.4" cy="5.2" r=".9" opacity=".85"/><circle cx="10" cy="6.4" r=".7" opacity=".4"/><circle cx="2.8" cy="9.2" r=".9" opacity=".75"/><circle cx="6.6" cy="9.6" r=".8" opacity=".5"/><circle cx="9.8" cy="9.4" r=".9" opacity=".7"/>',
        },
        {
            key: 'random', label: 'Random',
            hint: 'Even scatter',
            icon: '<circle cx="2.2" cy="3" r=".6"/><circle cx="5.4" cy="1.8" r=".6"/><circle cx="8.8" cy="2.6" r=".6"/><circle cx="11" cy="1.9" r=".6"/><circle cx="3.4" cy="6.2" r=".6"/><circle cx="6.6" cy="5.4" r=".6"/><circle cx="9.8" cy="6.4" r=".6"/><circle cx="2" cy="9.4" r=".6"/><circle cx="5" cy="10.2" r=".6"/><circle cx="8" cy="9.6" r=".6"/><circle cx="11" cy="9.9" r=".6"/>',
        },
        {
            key: 'sequential', label: 'File order',
            hint: 'Raw data sequence',
            icon: '<rect x="1.4" y="1.6" width="9.2" height="2" rx=".5"/><rect x="1.4" y="4.8" width="9.2" height="2" rx=".5" opacity=".62"/><rect x="1.4" y="8" width="9.2" height="2" rx=".5" opacity=".32"/>',
        },
        // ── 2026-10-04 新增 4 个「正交族」模板（取证结论驱动）───────────────────
        //   撞型矩阵实测 ring≈spiral 0.80 / ring≈disc 0.75 / disc≈spiral 0.68，
    //   根因是 radial/ring/disc/spiral 的键**都由「到中心距离」主导**（同一单调族）。
    //   这 4 个的 ρ(策略, radial) 分别 0.31 / -0.24 / 0.03 / 0.16（正交），
    //   且新模板两两最大 Jaccard 仅 0.50（torus≈mobius）⇒ 都在 0.60 线以下。
        {
            key: 'shell', label: 'Shell layer',
            hint: 'Hollow sphere first, then fills',
            icon: '<circle cx="6" cy="6" r="4.5"/><circle cx="6" cy="6" r="2.3" opacity=".4"/><ellipse cx="6" cy="6" rx="4.5" ry="1.9" opacity=".72"/>',
        },
        {
            key: 'shape:star', label: 'Star outline',
            hint: 'Gielis superformula, 5 points',
            icon: '<path d="M6 1.2 L7.4 4.5 L10.9 4.6 L8.2 6.8 L9.2 10.2 L6 8.4 L2.8 10.2 L3.8 6.8 L1.1 4.6 L4.6 4.5 Z"/>',
        },
        {
            key: 'wave', label: 'Wave nodes',
            hint: 'Standing-wave node lines',
            icon: '<path d="M1 3.8 C3 1.4 4 6.6 6 4 S9 1.4 11 3.8"/><path d="M1 8.2 C3 5.8 4 10.6 6 8 S9 5.8 11 8.2"/><path d="M3.6 1.4 V10.6" opacity=".5"/><path d="M8.4 1.4 V10.6" opacity=".5"/>',
        },
        {
            key: 'mobius', label: 'Twist band',
            hint: 'Mobius ribbon, half twist',
            icon: '<path d="M1.6 6 C1.6 2.6 10.4 2.6 10.4 6 C10.4 9.4 1.6 9.4 1.6 6 Z"/><path d="M4 3.4 C6 5.2 6 6.8 8 8.6" opacity=".7"/>',
        },
    ];

    // ══════════════════════════════════════════════════════════════════════
    // ★★ 2026-10-05 旋钮元数据（Knobs）—— 释放后端已实现却一直取不到的能力
    //
    // 【为什么加这个】m23 的策略全部通过 `ctx.params` 暴露数值旋钮，**13 个模板共 22 个**
    //   （block bc/br/bs、ring wr/ws/wf、disc wd/wf、wedge ww/wl/wf、spiral sk、
    //     pinwheel ar/sw、gyroid gk、helix ht、torus tr、shell sr、star st、wave wk、
    //     mobius mr/mt），另有 `secondary`（双策略混合）+ `weight` + `noiseFreq`。
    //   后端 `__wbStrategiesSetStrategy(key, opts)` **本来就完整支持**这些入参，
    //   但面板的 `apply(key)` **只传了 key** ⇒ 用户永远只能拿到每种形状的**出厂默认**观感，
    //   同一个模板没法调出第二种效果。这不是功能缺失，是**已建好的能力没接线**。
    //
    // 【口径纪律】范围必须与 m23 的 `pnum(key, dflt, lo, hi)` **逐项对齐**。
    //   ⚠ 本表**第一版是手抄的，抄错了 6 处**（wr/ws/wf、wd、ww/wl、ar/sw、bc/br/bs），
    //   已由 `scripts/_verify-fx-knobs.mjs` 的"同物同值核对"当场判红后按 m23 真值重写。
    //   ⇒ **这类"看起来只是几行常量"的东西必须机器核对**，肉眼抄必错，且错的表现是
    //     "滑杆拖到底也没反应"的静默失真，不报任何错。
    //   另注：`bc`/`bs` 的默认值在 m23 是**命名常量**（BLOCK_N=12 / BLOCK_SOFT=0.9），
    //   核对脚本会顺着常量解析出来，不靠字面量硬猜。
    //
    // 【零中文】label 一律英文，与既有面板一致。
    //   字段：k=键名（须与 m23 完全同物异名禁：这里就是 m23 的字面量）、
    //        l=显示名、d=默认、a=min、b=max、st=步进。
    // ══════════════════════════════════════════════════════════════════════
    // ★★ 2026-10-05 旋钮：规格来自 m23 运行时反查，面板只保留「显示名」
    //
    // 【背景】m23 的策略通过 `pnum(key, dflt, lo, hi)` 暴露 23 个数值旋钮，
    //   后端 `__wbStrategiesSetStrategy(key, opts)` 本就支持 params/secondary/weight，
    //   但面板 `apply(key)` 只传 key ⇒ 用户永远只拿到出厂观感。接线后才有可调性。
    //
    // 【★ 为什么不再手抄规格（即消除第二份事实源）】第一版把 默认值/上下限 全手抄进 KNOBS，
    //   **抄错了 6 处**（wr/ws/wf、wd、ww/wl、ar/sw、bc/br/bs，还漏了 wedge.wr0），
    //   是靠 `scripts/_verify-fx-knobs.mjs` 的同物同值核对当场判红才发现的。
    //   后果不是"值不好看"，而是**静默失真**：滑杆拖到端点仍与后端默认值重合，
    //   用户看到"参数没生效"，而面板不报错、引擎不报错。
    //   ⇒ 现在规格由 `window.__wbStrategiesKnobs()`（m23 在注册时从**策略函数体**自动提取）
    //   提供，面板**只保留英文显示名**（那是 UI 文案，本就不属于引擎口径）。
    //   引擎改了 pnum ⇒ 滑杆范围自动跟随，**不再可能漂移**。
    var KNOB_LABELS = {
        block:      { bc: 'Cell size', br: 'Row ratio', bs: 'Size soft' },
        ring:       { wr: 'Ring count', ws: 'Ring step', wf: 'Wave wobble' },
        disc:       { wd: 'Disc split', wf: 'Wave wobble' },
        wedge:      { ww: 'Wedge span', wl: 'Sweep width', wr0: 'Start angle', wf: 'Wave wobble' },
        spiral:     { sk: 'Turn bias' },
        pinwheel:   { ar: 'Arm count', sw: 'Sweep width' },
        gyroid:     { gk: 'Shell scale' },
        helix:      { ht: 'Turns' },
        torus:      { tr: 'Tube ratio' },
        shell:      { sr: 'Shell ratio' },
        'shape:star': { st: 'Points' },
        wave:       { wk: 'Wave count' },
        mobius:     { mr: 'Band ratio', mt: 'Twist turns' },
    };

    /**
     * 步进：**0 = 连续滑杆**（交给浏览器给细粒度）。
     *
     * ★★ 2026-10-05 修正：首版按"区间宽度"推一个整齐档位（1/0.5/0.1/0.05/0.01），
     *   结果是**把用户的值量化掉了**：sk 的区间 [0.02, 1.5] 跨度 1.48 ⇒ 推出 step=0.1，
     *   于是用户存的 **0.37 被 clampKnob 对齐成 0.32**（lo + round((0.37-0.02)/0.1)*0.1）。
     *   实测症状：预置 0.37、重载后变 0.32，`落盘 0.37 / 生效 0.32` 自相矛盾。
     *   ⇒ **步进不是"好看的量化档位"，而是"引擎真实接受的精度"**。
     *     引擎的 `pnum` 接受**任意有限浮点**（只是越界才夹回），
     *     所以诚实的做法就是 **step=0（连续）**，
     *     让 range 用浏览器默认的 0.01 细粒度，用户想拖到哪就填哪。
     *   （推 step 看着"专业"，实际是**在用户和引擎之间插入一层没必要的失真**。）
     */
    function stepFor() { return 0; }

    /**
     * 从 m23 反查某策略的旋钮规格，组装成面板可直接渲染的数组。
     * 返回空数组 = 该模板无旋钮（面板整条隐藏）。**绝不回退到手抄表**。
     */
    function resolveKnobs(key) {
        var api = window.__wbStrategiesKnobs;
        if (typeof api !== 'function') return [];
        var all;
        try { all = api() || {}; } catch (e) { return []; }
        var spec = all[key];
        if (!spec) return [];
        var labels = KNOB_LABELS[key] || {};
        var out = [];
        for (var k in spec) {
            if (!Object.prototype.hasOwnProperty.call(spec, k)) continue;
            var s = spec[k];
            // dflt 没解析出来（命名常量找不到）⇒ **不显形**。
            //   显示一个猜的默认值比不显示更糟：用户会以为"调了没用"。
            if (s.dfltUnknown) {
                console.warn(TAG + ' ⚠️ 策略「' + key + '」旋钮 ' + k
                    + ' 默认值未能解析 ⇒ 该项不显形滑杆（宁缺勿猜）');
                continue;
            }
            var lo = s.lo, hi = s.hi;
            if (typeof lo !== 'number') lo = s.dflt - 1;
            if (typeof hi !== 'number') hi = s.dflt + 1;
            if (!(lo < hi)) { lo = s.dflt - 1; hi = s.dflt + 1; }
            out.push({
                k: k,
                l: labels[k] || k,          // 没配显示名就退回键名（英文，零中文）
                d: s.dflt, a: lo, b: hi,
                st: stepFor(lo, hi)
            });
        }
        return out;
    }

    /** 兼容旧调用点：KNOBS 语义 = 「按当前 key 动态解析」。 */
    function KNOBS(key) {
        if (!KNOBS.cache) KNOBS.cache = {};
        if (!KNOBS.cache[key]) KNOBS.cache[key] = resolveKnobs(key);
        return KNOBS.cache[key];
    }

    var CSS = [
        '#wb-fx-panel{position:absolute;top:50%;right:14px;transform:translateY(-50%);',
        'z-index:40;display:flex;flex-direction:column;gap:10px;align-items:center;',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}',
        '#wb-fx-panel button{width:38px;height:38px;border-radius:50%;border:1px solid rgba(255,255,255,.24);',
        'background:rgba(18,20,24,.34);backdrop-filter:blur(6px);color:rgba(255,255,255,.82);',
        'display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;',
        'transition:background .15s,border-color .15s,transform .15s}',
        '#wb-fx-panel button:hover{background:rgba(40,46,54,.72);border-color:rgba(255,255,255,.55);transform:scale(1.06)}',
        '#wb-fx-panel button svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.15;',
        'stroke-linecap:round;stroke-linejoin:round;pointer-events:none}',
        '#wb-fx-panel button.wb-fx-on{border-color:#6ee7d7;box-shadow:0 0 0 2px rgba(110,231,215,.28)}',
        '#wb-fx-panel .wb-fx-title{position:absolute;right:54px;white-space:nowrap;pointer-events:none;',
        'background:rgba(12,14,18,.9);border:1px solid rgba(255,255,255,.2);border-radius:6px;',
        'padding:5px 9px;font-size:11px;line-height:1.35;color:#e8eef6;opacity:0;transition:opacity .12s}',
        '#wb-fx-panel .wb-fx-title b{display:block;font-weight:600;letter-spacing:.2px}',
        '#wb-fx-panel .wb-fx-title i{font-style:normal;opacity:.66;font-size:10px}',
        '#wb-fx-panel button:hover+.wb-fx-title{opacity:1}',
        // ★★ 2026-10-04 改版（用户实测反馈「占用地方太多 / 想透明 / 想两列 / 多了要能滑」）：
        //   ① **透明**：底色从 rgba(12,14,18,.88) 降到 .30，blur 从 10px 降到 4px ⇒
        //      模型能透过来，不再是一块挡视线的黑板；
        //   ② **两列**：repeat(3,1fr) → repeat(2,1fr)，同高度下横向省约 1/3 宽；
        //   ③ **可滑动**：max-height:min(66vh,560px) + overflow-y:auto + overscroll-behavior
        //      ⇒ 后续加模板不会把面板顶出屏幕（细滚动条 + 不穿透滚动到引擎）；
        //   ④ **不抢焦点**：hover 才浮出英文标签，平时只留线框图标，视觉占位最小。
        //   ★ 顺手修掉一个真 bug：`.wb-fx-lab` 是 position:absolute 而按钮**没有**
        //     position:relative ⇒ 标签全部相对**整个弹层**定位，15 个标签叠在面板底部。
        //     加 `position:relative` 后各按钮标签才各自归位。
        '#wb-fx-pop{position:absolute;right:58px;top:50%;transform:translateY(-50%);z-index:41;',
        'display:none;grid-template-columns:repeat(2,1fr);gap:5px;padding:7px;',
        'background:rgba(10,12,16,.30);border:1px solid rgba(255,255,255,.13);border-radius:12px;',
        'backdrop-filter:blur(4px);box-shadow:0 6px 26px rgba(0,0,0,.26);',
        'max-height:min(66vh,560px);overflow-y:auto;overscroll-behavior:contain;',
        'scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.28) transparent}',
        '#wb-fx-pop::-webkit-scrollbar{width:5px}',
        '#wb-fx-pop::-webkit-scrollbar-thumb{background:rgba(255,255,255,.26);border-radius:3px}',
        '#wb-fx-pop::-webkit-scrollbar-track{background:transparent}',
        '#wb-fx-pop.wb-fx-open{display:grid}',
        '#wb-fx-pop button{width:46px;height:42px;border-radius:9px;padding:0;position:relative;',
        'background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.14);',
        'color:rgba(255,255,255,.86);display:flex;align-items:center;justify-content:center;',
        'cursor:pointer;transition:background .15s,border-color .15s,transform .15s}',
        '#wb-fx-pop button:hover{background:rgba(255,255,255,.15);border-color:rgba(255,255,255,.42);transform:translateY(-1px)}',
        '#wb-fx-pop button.wb-fx-on{background:rgba(110,231,215,.18);border-color:#6ee7d7;',
        'box-shadow:0 0 0 1px rgba(110,231,215,.45)}',
        // ★★ 2026-10-14 路线诚实化：当前渲染路线不支持的图案置灰（见 refreshSupport）
        '#wb-fx-pop button.wb-fx-off{opacity:.32;filter:grayscale(1);cursor:not-allowed}',
        '#wb-fx-pop button.wb-fx-off:hover{transform:none;background:rgba(255,255,255,.05);border-color:rgba(255,255,255,.14)}',
        '#wb-fx-pop button svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.15;',
        'stroke-linecap:round;stroke-linejoin:round;pointer-events:none;position:relative;z-index:1}',
        '#wb-fx-pop .wb-fx-lab{position:absolute;left:0;right:0;bottom:0;font-size:7px;line-height:1.15;',
        'text-align:center;opacity:0;color:rgba(255,255,255,.94);pointer-events:none;white-space:nowrap;',
        'background:linear-gradient(rgba(0,0,0,0),rgba(0,0,0,.74));border-radius:0 0 8px 8px}',
        '#wb-fx-pop button:hover .wb-fx-lab{opacity:1}',
        // ★ 时长按钮：圆钮内直接显示当前秒数（英文+数字，零中文）
        '#wb-fx-panel #wb-fx-dur{font-size:11px;font-weight:600;letter-spacing:.2px}',
        '#wb-fx-panel #wb-fx-dur.wb-fx-on{border-color:#8ab4ff;box-shadow:0 0 0 2px rgba(138,180,255,.28)}',
        // ★★ 手机端形态（2026-10-04）：触屏没 hover + 屏幕窄 + 竖排会压住模型。
        //   ① **触摸目标**：桌面 46×42 低于 48px 触控下限（Apple HIG 44 / Material 48）
        //      ⇒ 手机上放大到 54×50，触发器与时长钮 38 → 44；
        //   ② **标签常显**：`.wb-fx-lab` 只在 :hover 浮出，而**触屏根本没有 hover**
        //      ⇒ 手机上这 19 个英文标签等于永远不可见（桌面看不出，真机才暴露）；
        //   ③ **不遮模型**：19 个模板两列竖排 = 10 行 ≈ 481px，在 390×844 的手机上
        //      从 y≈181 铺到 y≈662，**正好盖住模型中心**——与"避免遮挡渲染"直接冲突。
        //      ⇒ 改成 `grid-auto-flow:column` 的 **2 行 × N 列横向滑动条**并贴底部：
        //        高度仅约 118px（y≈628~746），核心视觉区整块空出来，且横向滑是手机最自然的手势。
        //   ④ 选择器必须写成 `#wb-fx-pop.wb-fx-pop-mob`（1,1,0）才能压过上面的 `#wb-fx-pop`（1,0,0）；
        //      只写 `.wb-fx-pop-mob`（0,1,0）会被 ID 优先级反杀，改了等于没改。
        '@media (hover:none),(pointer:coarse),(max-width:640px){',
        '#wb-fx-panel{right:10px}',
        '#wb-fx-panel button{width:44px;height:44px}',
        '#wb-fx-panel button svg{width:23px;height:23px}',
        '#wb-fx-pop.wb-fx-pop-mob{position:fixed;left:10px;right:10px;',
        //   注意：这里**不能**再写 right:auto —— 上面刚设的 left:10/right:10 正是滚动条的横向边界，
        //   被覆盖后宽度会退化成内容宽（19×54px），直接横出屏幕且不再可滚。
        'bottom:calc(98px + env(safe-area-inset-bottom));top:auto;transform:none;',
        'display:none;grid-auto-flow:column;grid-template-columns:none;',
        'grid-template-rows:repeat(2,1fr);grid-auto-columns:54px;gap:6px;padding:6px;',
        'background:rgba(10,12,16,.42);border:1px solid rgba(255,255,255,.16);border-radius:14px;',
        'backdrop-filter:blur(6px);box-shadow:0 6px 26px rgba(0,0,0,.34);',
        'max-height:none;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;',
        '-webkit-overflow-scrolling:touch;scrollbar-width:none}',
        '#wb-fx-pop.wb-fx-pop-mob::-webkit-scrollbar{display:none}',
        '#wb-fx-pop.wb-fx-pop-mob.wb-fx-open{display:grid}',
        '#wb-fx-pop.wb-fx-pop-mob button{width:54px;height:50px;border-radius:10px}',
        '#wb-fx-pop.wb-fx-pop-mob button svg{width:22px;height:22px}',
        '#wb-fx-pop.wb-fx-pop-mob .wb-fx-lab{opacity:1;font-size:8px}',
        //   ⑤ **手机端必须藏掉 .wb-fx-title 气泡**：它靠 `button:hover + .wb-fx-title` 显示，
        //      而触屏 tap 会让 CSS :hover **粘住**（移动 Safari/Chrome 的既有行为，直到点别处才解锁）
        //      ⇒ tap 一次触发器，"Reveal effect / pick a shape" 这块深色气泡就一直挂在屏幕中间，
        //      正好压在模型上。实测截图（fx-mob-open.png）就是这个形态。
        //      手机端本来就有常显的英文标签，气泡属冗余 ⇒ 直接不显示。
        '#wb-fx-panel .wb-fx-title{display:none}',
        //   ⑥ **横滑可发现性**：370px 宽的条只露得下约 6 列，而 19 个模板里新加的 4 个
        //      「高级特效」排在末尾 —— 没有任何暗示的话，用户会以为「就这几个」，
        //      等于白做。⇒ 右缘给一道渐隐（mask），滚到尽头时去掉（不再暗示有更多）。
        //      用 mask 而非渐变遮罩层：mask 不参与布局、不挡点击、不随内容滚动。
        '#wb-fx-pop.wb-fx-pop-mob{-webkit-mask-image:linear-gradient(to right,#000 80%,rgba(0,0,0,.12));',
        'mask-image:linear-gradient(to right,#000 80%,rgba(0,0,0,.12))}',
        '#wb-fx-pop.wb-fx-pop-mob.wb-fx-end{-webkit-mask-image:none;mask-image:none}',
        // ── ⑦ 旋钮条（2026-10-05）────────────────────────────────────────────
        //   形状网格之下挂一条参数条：只有当前模板声明了旋钮（KNOBS 命中）才显形，
        //   否则整条隐藏 ⇒ 不给"无旋钮模板"（radial/noise/hilbert/…）留空条占地方。
        //   ★ 必须**独立于 pop 网格**定位：pop 在手机端是 grid-auto-flow:column 的横滑条，
        //     把旋钮条塞进同一个 grid 会让 19 个按钮后面多出几格，破坏"2 行 × N 列"的横滑节奏。
        '#wb-fx-knob{position:absolute;left:0;right:0;top:100%;margin-top:6px;',
        'background:rgba(10,12,16,.42);border:1px solid rgba(255,255,255,.16);border-radius:10px;',
        'backdrop-filter:blur(6px);padding:7px 9px;display:none;',
        'font-size:9px;line-height:1.2;color:rgba(255,255,255,.86);',
        'grid-template-columns:1fr;gap:5px;max-height:34vh;overflow-y:auto;overscroll-behavior:contain}',
        '#wb-fx-knob.wb-fx-knob-on{display:grid}',
        '#wb-fx-knob .wb-fx-kr{display:grid;grid-template-columns:74px 1fr 34px;gap:7px;align-items:center}',
        '#wb-fx-knob .wb-fx-kl{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.9}',
        '#wb-fx-knob .wb-fx-kv{text-align:right;font-variant-numeric:tabular-nums;opacity:.72}',
        //   触摸目标 ≥44px 是**行高**层面的：滑杆本体在手机端加高到 26px（远宽于 44px 的最小可点跨度），
        //   避免"能拖到但难点中"；桌面保持 14px 细杆，靠 74px 的行内留白保证可点。
        '#wb-fx-knob input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:14px;',
        'background:transparent;margin:0;cursor:pointer}',
        '#wb-fx-knob input[type=range]::-webkit-slider-runnable-track{height:3px;border-radius:2px;',
        'background:rgba(255,255,255,.26)}',
        '#wb-fx-knob input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;',
        'width:12px;height:12px;border-radius:50%;background:#6ee7d7;border:none;margin-top:-4.5px;',
        'box-shadow:0 0 0 2px rgba(110,231,215,.24)}',
        '#wb-fx-knob input[type=range]::-moz-range-track{height:3px;border-radius:2px;background:rgba(255,255,255,.26)}',
        '#wb-fx-knob input[type=range]::-moz-range-thumb{width:12px;height:12px;border-radius:50%;',
        'background:#6ee7d7;border:none}',
        //   混合条：secondary 策略 + weight。跨模板组合是"高级感"的最大来源
        //   （342 种组合），零新依赖，只是把后端已有的能力接到 UI 上。
        '#wb-fx-knob .wb-fx-ksec{display:grid;grid-template-columns:74px 1fr;gap:7px;align-items:center;',
        'margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,.14)}',
        '#wb-fx-knob select{width:100%;height:20px;border-radius:5px;border:1px solid rgba(255,255,255,.22);',
        'background:rgba(20,24,30,.9);color:rgba(255,255,255,.9);font-size:9px;padding:0 3px;cursor:pointer}',
        '#wb-fx-knob .wb-fx-kw{grid-template-columns:74px 1fr 34px}',
        //   手机端：旋钮条同样贴底部（在 pop 上方），触摸目标放大；标签恒显（无 hover）。
        '#wb-fx-knob.wb-fx-knob-mob{position:fixed;left:10px;right:10px;top:auto;',
        'bottom:calc(196px + env(safe-area-inset-bottom));margin-top:0;max-height:30vh}',
        '#wb-fx-knob.wb-fx-knob-mob .wb-fx-kr{grid-template-columns:66px 1fr 32px;gap:9px;min-height:34px}',
        '#wb-fx-knob.wb-fx-knob-mob input[type=range]{height:26px}',
        '#wb-fx-knob.wb-fx-knob-mob input[type=range]::-webkit-slider-thumb{width:18px;height:18px;margin-top:-7.5px}',
        '#wb-fx-knob.wb-fx-knob-mob select{height:34px;font-size:11px}',
        '#wb-fx-knob.wb-fx-knob-mob .wb-fx-ksec{grid-template-columns:66px 1fr;min-height:34px}',
        '}',
    ].join('');

    // ★★ 观赏时长档位（2026-10-04）：8s 紧凑 / 15s 标准 / 30s 沉浸。循环切换。
    //     与 m18 的 `?wbdur=`、localStorage `wb:fxdur` 同一真源（面板点击即持久化）。
    var DUR_STEPS = [8, 15, 30];
    var DUR_LS_KEY = 'wb:fxdur';

    function readDurSec() {
        // ★ 2026-11-21 单一真源：URL > 父页 URL > localStorage（m14-wb-core）
        var k = (typeof window !== 'undefined') ? window.__wbCore : null;
        if (k && typeof k.wbResolveDurSec === 'function') return k.wbResolveDurSec();
        try {
            var m = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec(location.search);
            if (m) return Number(m[1]);
            try {
                var pm = /[?&]wbdur=(\d+(?:\.\d+)?)\b/.exec((window.parent !== window) ? window.parent.location.search : '');
                if (pm) return Number(pm[1]);
            } catch (e0) { /* 跨域忽略 */ }
            var ls = localStorage.getItem(DUR_LS_KEY);
            if (ls && Number(ls) > 0) return Number(ls);
        } catch (e) { /* ignore */ }
        return 0;   // 0 = 未指定（走 m18 自动节奏）
    }

    function durLabel(sec) { return sec > 0 ? (sec + 's') : 'auto'; }

    // ══════════════════════════════════════════════════════════════════════
    // 偏好持久化 + 使用次数（2026-10-05）
    //
    // 【为什么不用桌面栈那个 wb:fx】它只读不写（全仓唯一引用是
    //   `fxStrategies.ts:655` 的 getItem），且默认 `FX_DEFAULT='stripe'` 这个策略
    //   **在引擎侧 m23 里根本不存在**（`grep -c "'stripe'" m23` = 0，只在桌面栈注册）。
    //   ⇒ 那是桌面栈的孤儿残留，引擎侧的真源只有 URL `?wbfx=`。
    //   复用该键会造出"同物异名 + 一边有一边无"，本模块因此另立引擎侧专用键。
    //
    // 【为什么双层（localStorage + 后端）而不是只用一个】
    //   手机端是**离线优先 App**（engine-core.js 明写「离线兜底」「后端不可达：保留缓存」，
    //   并已有 localStorage + 后端缓存的双层先例）。若只存后端：
    //     · 飞行模式/后端宕机 ⇒ 用户选好的图案丢失，观感回退到默认值；
    //     · 每次点选都要等一个网络往返，弱网下会觉得"点了没反应"。
    //   若只存 localStorage：换设备/清缓存 ⇒ 计数归零、排序回到原样（你自己担心的那个问题）。
    //   ⇒ **localStorage 是"即时生效的主存"（含使用次数，保证离线可用 + 零延迟）**，
    //     后端是"跨设备的权威副本"，**在后台静默同步、失败不打扰用户**。
    //     这样两头的问题都不存在：弱网不卡、不丢；清缓存后从后端拉回。
    //
    // 【排序必须稳定】用户已明确要求稳定排序：
    //   · 排序只在**面板挂载时**做一次，会话内用户点选**不重排** ——
    //     否则按钮当场跳位，"再点下一个"就会点错（这是最真实的副作用）。
    //   · 同次数的模板保持**原有艺术顺序**（Array.prototype.sort 在 ES2019+
    //     已是稳定排序，给 key 加原始下标做 tiebreak 即可，不依赖实现细节）。
    // 路径口径：`AppConfig.apiUrl(p)` 会自己拼 `{base}/api/v1`（app-config.js:69），
    // 而 settings 路由挂在 `/api/v1/settings`（main.py:170）⇒ 这里传 '/settings/wb-fx-pref'。
    // ⚠ 别写成 '/api/v1/settings/...' —— 会被再拼一次前缀 ⇒ /api/v1/api/v1/... ⇒ 404。
    var PREF_PATH = '/settings/wb-fx-pref';
    var PREF_KEY = 'wb:fxpref';           // { last, usage:{key:n}, mix:{...}, knobs:{key:{...}} }
    var PREF_SYNC_TMO = 4000;

    var pref = { last: '', usage: {}, mix: { secondary: '', weight: 0.5 }, knobs: {} };
    /** 原始下标：稳定排序的 tiebreak（按用户既定的艺术顺序，不另造一套） */
    var artOrder = {};
    var patternManifest = {};   // ★ 2026-11-22 后台覆盖：key → {enabled, sort, default_params}
    // ★ 2026-11-22 图案目录扩展：注册表里有、SHAPES 未编排的策略自动追加
    //   （label 回退 key、默认图标）；排序/图标仍由 SHAPES 维护。新增算法不改本文件。
    function allShapes() {
        var out = SHAPES.slice();
        var seen = {};
        SHAPES.forEach(function (s) { seen[s.key] = 1; });
        var list = (typeof window.__wbStrategiesCatalog === 'function') ? window.__wbStrategiesCatalog() : [];
        list.forEach(function (x) {
            if (x && x.key && !seen[x.key]) {
                out.push({ key: x.key, label: x.key, hint: 'Custom strategy', icon: '<circle cx="6" cy="6" r="4"/>' });
                seen[x.key] = 1;
            }
        });
        // ★★ 2026-11-25 后台预设（base 非空）：不改引擎代码就能新增图案卡片
        Object.keys(patternManifest).forEach(function (pk) {
            var mf = patternManifest[pk];
            if (!mf || !mf.base || seen[pk]) return;
            var icon = '<circle cx="6" cy="6" r="4"/>';
            SHAPES.forEach(function (sp) { if (sp.key === mf.base) icon = sp.icon; });
            out.push({ key: pk, label: mf.label || pk, hint: 'Preset · ' + mf.base, icon: icon });
            seen[pk] = 1;
        });
        // ★ 后台覆盖：disabled 的图案不进目录（内置默认=全启用，行为不变）
        out = out.filter(function (s2) {
            var mf = patternManifest[s2.key];
            return !(mf && mf.enabled === false);
        });
        return out;
    }
    allShapes().forEach(function (s, i) { artOrder[s.key] = i; });

    function readPref() {
        try {
            var raw = localStorage.getItem(PREF_KEY);
            if (!raw) return;
            var o = JSON.parse(raw);
            if (!o || typeof o !== 'object') return;
            if (typeof o.last === 'string') pref.last = o.last;
            if (o.usage && typeof o.usage === 'object') pref.usage = o.usage;
            if (o.mix && typeof o.mix === 'object') {
                if (typeof o.mix.secondary === 'string') pref.mix.secondary = o.mix.secondary;
                if (typeof o.mix.weight === 'number') pref.mix.weight = o.mix.weight;
            }
            if (o.knobs && typeof o.knobs === 'object') pref.knobs = o.knobs;
        } catch (e) { /* 隐私模式/损坏 ⇒ 用默认值，不打断面板 */ }
    }

    function writePref() {
        try { localStorage.setItem(PREF_KEY, JSON.stringify(pref)); } catch (e) { /* 隐私模式 ⇒ 仅本次会话 */ }
    }

    /**
     * 后端副本同步（**静默**：失败一律不提示、不重试、不阻塞）。
     * 为什么不做成"必须成功"：这是个纯观感偏好，为它弹错误框只会招人烦；
     * 而 localStorage 已经保证了本设备体验完整。
     */
    function pushPref() {
        try {
            if (typeof AppConfig === 'undefined' || !AppConfig.apiUrl) return;   // 离线 ⇒ 本地已是主存
            var url = AppConfig.apiUrl(PREF_PATH);
            if (!url) return;
            var headers = AppConfig.authHeaders ? AppConfig.authHeaders() : {};
            var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            var to = setTimeout(function () { if (ctrl) ctrl.abort(); }, PREF_SYNC_TMO);
            fetch(url, {
                method: 'PUT', headers: headers, signal: ctrl ? ctrl.signal : undefined,
                body: JSON.stringify(pref)
            }).catch(function () { /* 后端不可达是常态（离线 App），静默 */ })
              .then(function () { clearTimeout(to); });
        } catch (e) { /* ignore */ }
    }

    /** 从后端拉副本。**只在本地没有记录时**用（首次跨设备），避免覆盖本机更新的数据。 */
    function pullPref() {
        try {
            if (typeof AppConfig === 'undefined' || !AppConfig.apiUrl) return;
            if (localStorage.getItem(PREF_KEY)) return;      // 本机已有 ⇒ 不拉
            var url = AppConfig.apiUrl(PREF_PATH);
            if (!url) return;
            var headers = AppConfig.authHeaders ? AppConfig.authHeaders() : {};
            fetch(url, { headers: headers }).then(function (r) {
                if (!r || !r.ok) return;
                return r.json().then(function (j) {
                    // 后端返回 `{key, value, exists}`（settings.py 的 HomepageSettings 口径）
                    var v = j && j.value;
                    // ★ 必须看 exists：未设置过时后端会返回**空形状 + exists:false**。
                    //   若不判就 writePref()，会把一份空偏好写进 localStorage ⇒
                    //   下次 `if (localStorage.getItem(PREF_KEY)) return` 直接早退
                    //   ⇒ **这台设备再也不会从后端拉取**（一次空拉把跨设备同步永久关掉了）。
                    if (!j || j.exists === false) return;
                    if (!v || typeof v !== 'object') return;
                    var any = v.last || (v.usage && Object.keys(v.usage).length)
                        || (v.knobs && Object.keys(v.knobs).length);
                    if (!any) return;                          // 空偏好也别落盘，同上
                    if (typeof v.last === 'string') pref.last = v.last;
                    if (v.usage && typeof v.usage === 'object') pref.usage = v.usage;
                    if (v.mix && typeof v.mix === 'object') pref.mix = v.mix;
                    if (v.knobs && typeof v.knobs === 'object') pref.knobs = v.knobs;
                    writePref();
                    applyPrefToUi();
                });
            }).catch(function () { /* 静默 */ });
        } catch (e) { /* ignore */ }
    }

    /** 把已加载的偏好刷到 UI（用于后端副本拉回后的重绘） */
    function applyPrefToUi() {
        var pop = document.getElementById('wb-fx-pop');
        if (!pop) return;
        if (!manifestHasSort()) orderPopByUsage(pop);   // 后台排序优先；无覆盖时保持“常用在前”
        var k = pref.last || state().strategy;
        if (k) { mark(k); lastKey = k; if (pop.classList.contains('wb-fx-open')) renderKnobs(k); }
    }

    /**
     * 按使用次数重排网格（**稳定**：次数降序，同次数按原艺术序）。
     * ★ 必须在 addEventListener('click') **之外**调用 —— 会话内不重排，
     *   否则用户点完一个按钮，整排按钮当场跳位，"再点下一个"会点错。
     */
    function orderPopByUsage(pop) {
        if (!pop) return;
        var used = pref.usage || {};
        var cards = Array.prototype.slice.call(pop.querySelectorAll('button[data-fx]'));
        cards.sort(function (a, b) {
            var ka = a.dataset.fx, kb = b.dataset.fx;
            var na = Number(used[ka]) || 0, nb = Number(used[kb]) || 0;
            if (nb !== na) return nb - na;                       // 常用在前
            return (artOrder[ka] ?? 0) - (artOrder[kb] ?? 0);   // 同次数 ⇒ 原艺术序（稳定）
        });
        cards.forEach(function (el) { pop.appendChild(el); });  // 重新 append 即重排
    }

    /** 记一次使用并落盘（后端同步在后台） */
    function noteUsage(key) {
        if (!key) return;
        pref.usage = pref.usage || {};
        pref.usage[key] = (Number(pref.usage[key]) || 0) + 1;
        writePref();
        pushPref();
    }

    // ══════════════════════════════════════════════════════════════════════
    // 旋钮状态（2026-10-05）：per-key 记忆 + 混合配置
    //
    // 【为什么必须有状态】滑杆一动就要重算 rank（177k 点排序）⇒ 拖动过程会**每帧**重建纹理。
    //   实测这是手机上最容易被察觉的卡顿源。策略：
    //     · 拖动中（input）只更新数值显示，**不**触发重算；
    //     · 松手时（change）才 apply 一次 ⇒ 一次拖动 = 一次重算。
    //   这也是原生 range 控件的 change 语义（commit）而非 input（continuous）。
    //
    // 【per-key 而非全局】不同模板的旋钮键名会撞（wave 也有 `wf`、ring 也有 `wf`），
    //   且各模板默认值不同 ⇒ 必须按 key 各存一份，切回模板时回到它自己的值。
    var knobState = {};
    var mixState = { secondary: '', weight: 0.5 };
    /** 当前主策略 key —— 旋钮 change 回调需要它来定位"改的是哪个模板的旋钮" */
    var lastKey = '';

    function knobDefaults(key) {
        var list = KNOBS(key) || [];
        var o = {};
        list.forEach(function (k) { o[k.k] = k.d; });
        var dp = (patternManifest[key] && patternManifest[key].default_params) || {};
        Object.keys(dp).forEach(function (k2) { if (k2 in o) o[k2] = dp[k2]; });
        return o;
    }
    function knobsFor(key) {
        if (!knobState[key]) {
            // ★ 优先取持久化的旋钮值（跨会话保留），没有才用声明默认值。
            //   深拷贝，避免直接持有 pref 对象引用被后续写入污染。
            var saved = pref.knobs && pref.knobs[key];
            var base = knobDefaults(key);
            if (saved && typeof saved === 'object') {
                var out = {};
                (KNOBS(key) || []).forEach(function (k) {
                    var meta = null;
                    (KNOBS(key) || []).forEach(function (m) { if (m.k === k.k) meta = m; });
                    out[k.k] = (saved[k.k] !== undefined && meta) ? clampKnob(meta, saved[k.k]) : k.d;
                });
                knobState[key] = out;
            } else {
                knobState[key] = base;
            }
        }
        return knobState[key];
    }
    /** 旋钮变更后写回 pref（供持久化/后端同步） */
    function saveKnobs(key) {
        pref.knobs = pref.knobs || {};
        var src = knobState[key];
        if (!src) return;
        var out = {};
        for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
        pref.knobs[key] = out;
    }
    /** 把当前模板的旋钮值裁进 [a,b] 并对齐 step —— 与 m23 的 pnum 同口径，防止静默失真
     *  ★★ 必须**从 min 起算**对齐 step，而不是从 0 起算：原生 range 就是这么做的
     *     （`min + round((v-min)/step)*step`）。首版从 0 起算，于是 spiral.sk
     *     （min=0.02 step=0.05）在 0.95 处：我算 0.95、浏览器算 0.97 ⇒ 滑杆显示与
     *     实际传下去的值**不一致**，用户会看到"我拨到 0.95，系统说是 0.97"。
     *     浏览器是权威（它决定 input.value），所以这里必须跟它对齐。
     *     这也解释了为什么 K2b 首版假红：判据写死 0.95，而真实档位就是 0.97。 */
    function clampKnob(k, v) {
        var n = Number(v);
        if (!isFinite(n)) n = k.d;
        n = Math.max(k.a, Math.min(k.b, n));
        var st = k.st || 0;
        if (st > 0) {
            n = k.a + Math.round((n - k.a) / st) * st;
            n = Math.max(k.a, Math.min(k.b, n));       // 吸附后可能越界，再夹一次
        }
        // 浮点运算会留下 0.9700000000000001 这类值 ⇒ 定点化到 4 位
        return parseFloat(n.toFixed(4));
    }

    function manifestHasSort() {
        return Object.keys(patternManifest).some(function (k) { return typeof patternManifest[k].sort === 'number'; });
    }
    function buildShapeCards(pop) {
        Array.prototype.slice.call(pop.querySelectorAll('button[data-fx]')).forEach(function (b) { b.remove(); });
        var list = allShapes();
        if (manifestHasSort()) {
            list.sort(function (a, b) {
                var sa = patternManifest[a.key] && patternManifest[a.key].sort;
                var sb = patternManifest[b.key] && patternManifest[b.key].sort;
                sa = (typeof sa === 'number') ? sa : 1e9;
                sb = (typeof sb === 'number') ? sb : 1e9;
                return sa - sb;
            });
        }
        list.forEach(function (s) {
            var b = document.createElement('button');
            b.title = s.label;
            b.setAttribute('aria-label', s.label);
            b.dataset.fx = s.key;
            b.innerHTML = svg(s.icon) + '<span class="wb-fx-lab">' + s.label + '</span>';
            pop.appendChild(b);
        });
    }
    function svg(inner) {
        return '<svg viewBox="0 0 12 12" aria-hidden="true">' + inner + '</svg>';
    }

    /** 挂载面板（幂等；宿主容器找不到 ⇒ 静默退出，绝不抛错打断引擎） */
    function mount() {
        if (document.getElementById('wb-fx-panel')) return true;
        // ★ 宿主选择器（2026-10-02 实测修正）：viewer26 的 canvas 是**裸元素**
        //   `<canvas id="application-canvas">` 直接挂在 body 下，**没有** `.application` 包装
        //   ⇒ 第一版写 `.application, #application, canvas && canvas.parentNode`
        //      整条都落空（且 `canvas && ...` 作为选择器是非法的）⇒ 面板静默不出现。
        //   正确：优先 `#ui`（引擎自己的 overlay 层，在 canvas 之上、z-index 更高），
        //   其次 body（面板自带 z-index，absolute 相对 body 定位同样正确）。
        // ★★ 2026-10-04 修「showcase 里面板看不见」：showcase 的 iframe 带 `noui=true`
        //   ⇒ m03-ui 给整个 `#ui` 容器加 `.hidden`（display:none）⇒ 挂在 #ui 里的面板
        //   **作为子节点一起被藏掉**（用户截图实证：L1→L4 徽标在演、右缘图标列消失）。
        //   判据用 URL 参数（确定性，无初始化时序竞态）+ hidden 类双保险：
        //   noui 命中或 #ui 已 hidden ⇒ 直接挂 body（面板自带 z-index/pointer-events，定位等价）。
        var host = document.getElementById('ui') || document.body;
        var noui = /[?&]noui=(?:1|true)\b/.test(location.search);
        if ((host.id === 'ui' && host.classList.contains('hidden')) || noui) host = document.body;
        if (!host) return false;
        var st = document.createElement('style');
        st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);

        var panel = document.createElement('div');
        panel.id = 'wb-fx-panel';
        // 触发器：拼图图标（表示"可插拔特效"）+ 时长圆钮（显示当前档位秒数）
        panel.innerHTML = '<button id="wb-fx-btn" title="Reveal effect"></button>'
            + '<div class="wb-fx-title"><b>Reveal effect</b><i>pick a shape</i></div>'
            + '<button id="wb-fx-dur" title="Reveal duration"></button>'
            + '<div class="wb-fx-title" id="wb-fx-dur-tip"><b>Reveal duration</b><i>total L1→L4 time</i></div>';
        panel.querySelector('#wb-fx-btn').innerHTML = svg(
            '<rect x="1.4" y="1.4" width="4.2" height="4.2" rx=".8"/><rect x="6.6" y="1.4" width="4" height="4.2" rx=".8" opacity=".6"/>'
            + '<circle cx="3.5" cy="8.5" r="2.1" opacity=".75"/><path d="M6.6 8.5 L10.6 6.4 M6.6 8.5 L10.6 10.6" opacity=".5"/>');
        panel.querySelector('#wb-fx-dur').textContent = durLabel(readDurSec());

        var pop = document.createElement('div');
        pop.id = 'wb-fx-pop';
        // ★ 读持久化偏好必须在**建网格之前**：既要恢复上次的混合/旋钮，
        //   也要让 orderPopByUsage 能按累计次数排好序。
        readPref();
        if (pref.mix && typeof pref.mix.secondary === 'string') mixState.secondary = pref.mix.secondary;
        if (pref.mix && typeof pref.mix.weight === 'number') mixState.weight = pref.mix.weight;
        buildShapeCards(pop);

        // ★ 手机端形态判定（与上方 @media 判据同源，且**必须是运行时判定**）：
        //   CSS 的 media query 无法改 DOM 归属，而 pop 一旦留在 panel 里就会继承
        //   `transform:translateY(-50%)` ⇒ 其内部的 position:fixed **退化成相对 panel 定位**
        //   （transform 会创建 containing block，这是 CSS 规范里最容易踩的一条），
        //   于是"贴底部"会变成"贴着 panel 跑"，等于白改。⇒ 手机端直接把 pop 挂到 body。
        var coarse = false;
        try {
            coarse = (window.matchMedia && (
                matchMedia('(pointer:coarse)').matches || matchMedia('(hover:none)').matches))
                || Math.min(window.innerWidth, window.innerHeight) <= 640;
        } catch (e) { coarse = window.innerWidth <= 640; }
        if (coarse) pop.classList.add('wb-fx-pop-mob');

        // ★ 稳定排序：只在挂载时做一次（常用在前，同次数按原艺术序）。
        //   绝不在 click 回调里重排 —— 那会让按钮当场跳位，"再点下一个"会点错。
        orderPopByUsage(pop);

        if (coarse) (document.body || host).appendChild(pop);
        else panel.appendChild(pop);
        host.appendChild(panel);

        // ── 旋钮条（2026-10-05）────────────────────────────────────────────
        //   与 pop 同理：手机端必须挂 body（pop 已是 fixed 定位的兄弟节点，
        //   若把旋钮条留在 panel 里，panel 的 transform:translateY(-50%) 会让它跟着漂）。
        var knob = document.createElement('div');
        knob.id = 'wb-fx-knob';
        (document.body || host).appendChild(knob);
        if (coarse) knob.classList.add('wb-fx-knob-mob');

        /**
         * 渲染当前模板的旋钮（无旋钮 ⇒ 整条隐藏，不给无旋钮模板留空条）。
         * ★ 每次切换模板都重建：不同模板的旋钮键与范围都不同，复用 DOM 必然错位。
         */
        function renderKnobs(key) {
            var list = KNOBS(key) || [];
            // 混合条对**所有**模板都可用（secondary 是通用能力）⇒ 即使自身无旋钮也显形，
            // 但要有一行说明当前主策略，避免"凭空多出一个下拉"。
            if (!list.length) { knob.classList.remove('wb-fx-knob-on'); knob.innerHTML = ''; return; }
            var vals = knobsFor(key);
            var html = '';
            list.forEach(function (k) {
                var v = clampKnob(k, vals[k.k]);
                vals[k.k] = v;
                html += '<label class="wb-fx-kr">'
                    + '<span class="wb-fx-kl">' + k.l + '</span>'
                    + '<input type="range" data-k="' + k.k + '" min="' + k.a + '" max="' + k.b
                    + '" step="' + k.st + '" value="' + v + '" aria-label="' + k.l + '">'
                    + '<span class="wb-fx-kv" data-v="' + k.k + '">' + v + '</span></label>';
            });
            // 混合行：secondary（下拉）+ weight（滑杆）
            var optsHtml = '<option value="">— none —</option>';
            allShapes().forEach(function (s2) {
                if (s2.key === key) return;                 // 不能和自己混（双份同图案 = 纯浪费）
                var sel = mixState.secondary === s2.key ? ' selected' : '';
                optsHtml += '<option value="' + s2.key + '"' + sel + '>' + s2.label + '</option>';
            });
            html += '<div class="wb-fx-ksec"><span class="wb-fx-kl">Blend with</span>'
                + '<select data-mix aria-label="Blend with">' + optsHtml + '</select></div>'
                + '<label class="wb-fx-kr wb-fx-kw"><span class="wb-fx-kl">Blend</span>'
                + '<input type="range" data-w min="0" max="1" step="0.05" value="' + mixState.weight
                + '" aria-label="Blend"><span class="wb-fx-kv" data-vw="1">' + mixState.weight + '</span></label>';
            knob.innerHTML = html;
            knob.classList.add('wb-fx-knob-on');
        }

        // 拖动中只更新数字，松手才重算（一次拖动 = 一次 177k 点排序）
        knob.addEventListener('input', function (e) {
            var t = e.target;
            if (t && t.type === 'range' && t.dataset && t.dataset.k) {
                var vs = knob.querySelector('[data-v="' + t.dataset.k + '"]');
                if (vs) vs.textContent = t.value;
            } else if (t && t.type === 'range' && t.dataset && t.hasAttribute('data-w')) {
                var vw = knob.querySelector('[data-vw]');
                if (vw) vw.textContent = t.value;
            }
        });
        knob.addEventListener('change', function (e) {
            var t = e.target;
            if (!t) return;
            e.stopPropagation();
            var cur = state().strategy || lastKey;
            if (t.dataset && t.dataset.k) {
                var kk = t.dataset.k;
                var meta = null;
                (KNOBS(cur) || []).forEach(function (m) { if (m.k === kk) meta = m; });
                if (!meta) return;
                var nv = clampKnob(meta, t.value);
                t.value = nv;
                knobsFor(cur)[kk] = nv;
                var vs = knob.querySelector('[data-v="' + kk + '"]');
                if (vs) vs.textContent = nv;
                // ★ 调参也要持久化（否则下次加载回到出厂值，用户会觉得"白调了"）
                saveKnobs(cur);
                pref.last = cur;
                writePref(); pushPref();
                apply(cur);
            } else if (t.hasAttribute && t.hasAttribute('data-w')) {
                mixState.weight = Math.max(0, Math.min(1, Number(t.value) || 0));
                var vw2 = knob.querySelector('[data-vw]');
                if (vw2) vw2.textContent = mixState.weight;
                pref.mix = { secondary: mixState.secondary, weight: mixState.weight };
                pref.last = cur; saveKnobs(cur);
                writePref(); pushPref();
                apply(cur);
            } else if (t.hasAttribute && t.hasAttribute('data-mix')) {
                mixState.secondary = t.value || '';
                pref.mix = { secondary: mixState.secondary, weight: mixState.weight };
                pref.last = cur; saveKnobs(cur);
                writePref(); pushPref();
                apply(cur);
            }
        });
        // 触摸设备上 change 在部分浏览器对 range 不触发（iOS Safari 已知）⇒ 补 touchend 兜底
        knob.addEventListener('touchend', function (e) {
            var t = e.target;
            if (t && t.type === 'range' && t.dataset) {
                // 用已更新的 value 走与 change 相同的三条分支
                knob.dispatchEvent(new Event('change', { bubbles: false }));
            }
        });
        // 点旋钮条**不能**触发"点外部关闭"（它不在 panel/pop 里）
        knob.addEventListener('click', function (e) { e.stopPropagation(); });
        // ★ 挂到 #ui 下时它可能自带 pointer-events:none（引擎 overlay 常见约定）⇒ 强制打开
        panel.style.pointerEvents = 'auto';

        // 横滑到尽头 ⇒ 去掉右缘渐隐（没有更多内容了，再暗示就是误导）
        function syncEnd(el) {            if (!el.classList.contains('wb-fx-pop-mob')) return;
            var atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
            el.classList.toggle('wb-fx-end', atEnd);
        }
        pop.addEventListener('scroll', function () { syncEnd(pop); }, { passive: true });

        panel.querySelector('#wb-fx-btn').addEventListener('click', function (e) {
            e.stopPropagation();
            var open = pop.classList.toggle('wb-fx-open');
            panel.querySelector('#wb-fx-btn').classList.toggle('wb-fx-on', open);
            if (open) {
                // ★ 每次打开都重新同步选中态：mount() 时同步过一次，但那时 m23 的策略
                //   可能还没定（实测初次打开 selKey 为空 ⇒ 用户看不到"当前是哪个模板"）。
                var cur0 = state();
                if (cur0.strategy) { mark(cur0.strategy); lastKey = cur0.strategy; }
                // 旋钮条跟随当前策略重建（首次打开时 lastKey 为空 ⇒ 这里是它第一次显形）
                if (lastKey) renderKnobs(lastKey);
            }
            // ★ 2026-10-14 每次打开都刷新置灰态（渲染路线/注入状态可能已变）
            refreshSupport();
            if (open && pop.classList.contains('wb-fx-pop-mob')) {
                // ★ 打开时把**当前选中项**带进可见区：否则选中项（可能被上次滑到了末尾）
                //   停在视口外，用户一打开看到的是"没选中任何东西"，且不知道能横滑。
                var cur = pop.querySelector('button.wb-fx-on') || pop.querySelector('button[data-fx]');
                if (cur) {
                    var pr = pop.getBoundingClientRect(), cr = cur.getBoundingClientRect();
                    if (cr.left < pr.left + 4 || cr.right > pr.right - 4) {
                        pop.scrollLeft += (cr.left + cr.width / 2) - (pr.left + pr.width / 2);
                    }
                }
                syncEnd(pop);
            }
        });
        pop.addEventListener('click', function (e) {
            var b = e.target.closest('button[data-fx]');
            if (!b) return;
            e.stopPropagation();
            // ★ 2026-10-14 置灰按钮直接拦截（当前路线无确切效果，见 refreshSupport）
            if (b.classList.contains('wb-fx-off')) {
                console.log(TAG + ' ⏸ 图案「' + b.dataset.fx + '」在当前渲染路线无独立效果，已忽略');
                return;
            }
            // ★ 切模板 ⇒ 旋钮条必须跟着换（键名/范围/默认值全不同）
            lastKey = b.dataset.fx;
            renderKnobs(lastKey);
            // ★ 记录偏好 + 使用次数（用户主动选择才计数；恢复上次选择不计数）
            pref.last = lastKey;
            noteUsage(lastKey);
            writePref();
            apply(lastKey);
        });
        // ★ 时长圆钮：循环 8s → 15s → 30s → auto → 8s（auto=交还 m18 自动节奏）。
        //   立即生效：setDuration（用户锁，m18 让位）+ 四层从头重播；并持久化供下次加载。
        panel.querySelector('#wb-fx-dur').addEventListener('click', function (e) {
            e.stopPropagation();
            var cur = readDurSec();
            var idx = DUR_STEPS.indexOf(cur);
            var next;
            if (idx < 0) next = DUR_STEPS[0];                       // auto/未知 → 第一档
            else if (idx + 1 < DUR_STEPS.length) next = DUR_STEPS[idx + 1];
            else next = 0;                                          // 30s → auto
            try { localStorage.setItem(DUR_LS_KEY, String(next)); } catch (err) { /* 隐私模式 ⇒ 仅本次 */ }
            var btn = panel.querySelector('#wb-fx-dur');
            btn.textContent = durLabel(next);
            var sk = window.__wbSkeleton;
            // ★★ 2026-10-20（审查 P1）**无条件**调 setDuration（含 next=0 = auto）：
            //   旧实现 next=0 时干脆不调 ⇒ m15 里 `_durLocked` 残留 true、`_durTotalMs` 残留
            //   8000 ⇒ 用户明明切回 auto，L1 平台仍被收窄到 2.4s，**直接违反「auto 档 L1 恒 3s」
            //   的定稿口径**；m18 的 durationLocked() 让位逻辑也会永久误判。
            //   m15 侧已支持 `setDuration(0)` = 释放锁并回内置标定（见 m15 setDuration 开头）。
            if (sk && typeof sk.setDuration === 'function') {
                try { sk.setDuration(next); } catch (err) { /* 骨架未就绪 ⇒ 下次加载由 m18 应用 */ }
            }
            // 重播让新时长立刻可见（auto 档无法立即恢复基准 ⇒ 仅对已定档重播）
            var replayed = false;
            if (next > 0 && sk && typeof sk.replay === 'function') {
                try { replayed = !!sk.replay(); } catch (err) { /* ignore */ }
            }
            // ★ 2026-10-14：octree/LOD 路线此前**不吃这个档位**（上面只调 __wbSkeleton=quad 路线）
            //   ⇒ 面板显示 8s 而实际演 20s+。这里同步给 m27 并重播，两条路线口径一致。
            try {
                var ox = window.__wbOctreeFx;
                // ★★ 2026-11-21 修复：不再用 `ox.active` 闸住 setDuration。
                //   LOD 模型加载中「count>0 但 active=false」时点档位会被静默丢弃
                //   （实测北站切 30s 后 ocDur 仍为 0，演出按旧时长跑）。
                //   setDuration 只是写 DUR_TOTAL_MS，提前写是安全的；激活后即按新档位。
                //   仅「重播」仍要求 active（否则会在数据未就绪时起播）。
                if (ox && typeof ox.setDuration === 'function') {
                    ox.setDuration(next);
                    if (next > 0 && ox.active && typeof ox.auto === 'function') { ox.auto(); replayed = true; }
                }
            } catch (err) { /* 未走 octree 路线 ⇒ 静默 */ }
            console.log(TAG + ' ⏱ 观赏时长 → ' + durLabel(next) + (replayed ? '（已重播）' : '（下次加载生效）'));
        });
        // ★ pop 在手机端已挂到 body，不再是 panel 的子节点 ⇒ 判定"点在外头"必须把 pop 也算进来，
        //   否则**点中任意模板的瞬间就先把面板关掉**（点 pop 会被判成外部点击），切换看起来时灵时不灵。
        //   ★★ 2026-10-05：旋钮条同样挂 body ⇒ 也必须计入，否则调滑杆会先把面板关掉。
        document.addEventListener('click', function (e) {
            if (!panel.contains(e.target) && !pop.contains(e.target) && !knob.contains(e.target)) {
                pop.classList.remove('wb-fx-open');
                panel.querySelector('#wb-fx-btn').classList.remove('wb-fx-on');
            }
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') {
                pop.classList.remove('wb-fx-open');
                panel.querySelector('#wb-fx-btn').classList.remove('wb-fx-on');
            }
        });

        // 同步当前生效策略的高亮（URL 指定或默认）
        var st2 = state();

        // ★★ 恢复「上次选择」（2026-10-05）。优先级口径（与 m23 的 cfg 解析一致）：
        //     URL `?wbfx=`（运营/分享链接，最明确） > 本机记忆 pref.last > m23 当前值。
        //   ⇒ 只有**既没有 URL 指定、m23 也没定**（cfg.primary 为空）时才用记忆值，
        //     避免覆盖掉 URL 的显式选择（那是别人分享的意图）。
        var urlPicked = /[?&]wbfx=([\w:]+)/.exec(location.search);
        var usePref = !urlPicked && !st2.strategy && pref.last &&
            allShapes().some(function (s) { return s.key === pref.last; });
        if (usePref) {
            try {
                var r0 = __wbPatternSet(pref.last, {
                    params: knobsFor(pref.last),
                    secondary: mixState.secondary, weight: mixState.weight
                });
                if (r0 && r0.ok) {
                    var b0 = __wbPatternRebuild();
                    if (b0 && b0.ok) {
                        st2.strategy = r0.strategy;
                        // 恢复出来的图案**不计入使用次数** —— 它是"接着上次看"，
                        // 不是"用户又选了一次"；否则每次打开都 +1，排序会自我强化。
                        console.log(TAG + ' ↺ 恢复上次选择：' + r0.strategy
                            + '（' + (pref.mix.secondary ? 'blend ' + pref.mix.secondary : 'no blend') + '）');
                    }
                }
            } catch (e) { /* 恢复失败 ⇒ 保持 m23 原状，不打断 */ }
        }
        if (st2.strategy) { mark(st2.strategy); lastKey = st2.strategy; }

        // 后端副本（跨设备/清缓存后恢复）。**异步、静默**，且只在本地无记录时生效。
        pullPref();
        return true;
    }

    // ── 通用图案切换调度（2026-10-12 插件化）：面板只调门面，路线由 __wbPattern 分发 ──
    //   向后兼容：门面(window.__wbPattern)缺失时回落 legacy 全局(__wbStrategiesSetStrategy/
    //   __wbOrderTexRebuild)，旧 viewer 构建行为不变。新增渲染路线只需 register，面板不改。
    function __wbPatternSet(key, payload) {
        if (window.__wbPattern && typeof window.__wbPattern.setStrategy === 'function') {
            return window.__wbPattern.setStrategy(key, payload);
        }
        if (typeof window.__wbStrategiesSetStrategy !== 'function') {
            return { ok: false, reason: 'strategy-api-missing' };
        }
        return window.__wbStrategiesSetStrategy(key, payload);
    }
    function __wbPatternRebuild() {
        if (window.__wbPattern && typeof window.__wbPattern.rebuild === 'function') {
            return window.__wbPattern.rebuild();
        }
        if (typeof window.__wbOrderTexRebuild !== 'function') {
            return { ok: false, reason: 'rebuild-api-missing' };
        }
        return window.__wbOrderTexRebuild();
    }
    function __wbPatternAvailable() {
        return !!(window.__wbPattern && typeof window.__wbPattern.setStrategy === 'function')
            || typeof window.__wbStrategiesSetStrategy === 'function';
    }

    /**
     * ★★ 2026-10-14 路线诚实化（LOD parity 修复的一部分）：
     *   quad 路线 20 个图案是 20 种真效果（m22 精确 rank 纹理）；octree 路线仅有 4 模式
     *   （KEY2MODE 归并：random/sequential/radial/block），WebGL2 回落仅 random(均匀)/
     *   radial(中心优先) 两种真图案。
     *   ⇒ 用 __wbPattern.supports(key) 把当前路线**没有确切效果**的按钮置灰 + title 说明，
     *   点击直接拦截；octree 路线同时隐藏旋钮条（payload 未贯通 shader，不假装有效）。
     *   无 supports（legacy 路线）时全部放行，保持旧行为零回归。
     */
    function refreshSupport() {
        try {
            var pop = document.getElementById('wb-fx-pop');
            if (!pop || !window.__wbPattern || typeof window.__wbPattern.supports !== 'function') return;
            var route = (typeof window.__wbPattern.activeRoute === 'function') ? window.__wbPattern.activeRoute() : null;
            pop.querySelectorAll('button[data-fx]').forEach(function (b) {
                var ok = true;
                try { ok = window.__wbPattern.supports(b.dataset.fx); } catch (e) { ok = true; }
                b.classList.toggle('wb-fx-off', !ok);
                try {
                    b.title = ok ? '' : (route === 'octree'
                        ? 'LOD 路线无法在 shader 内合成该形状/精确序，已近似为随机显形'
                        : '当前渲染路线不支持该图案');
                } catch (e2) { /* 忽略 */ }
            });
            // octree 路线旋钮参数不进 shader ⇒ 隐藏旋钮条（诚实：不给无效控件）
            if (route === 'octree') {
                var knob = document.getElementById('wb-fx-knob');
                if (knob) knob.classList.remove('wb-fx-knob-on');
            }
        } catch (e) { /* fail-soft：置灰失败不影响切换功能 */ }
    }

    function mark(key) {
        // ★ 必须按 #wb-fx-pop 查，不能按 #wb-fx-panel 查：手机端 pop 挂到了 body，
        //   不再是 panel 的子节点 ⇒ 按 panel 查会得到 0 个按钮 ⇒ 选中态永远不高亮
        //   （这种"点了没反馈"在桌面上完全复现不出来，只有手机端才暴露）。
        var pop = document.getElementById('wb-fx-pop');
        if (!pop) return;
        pop.querySelectorAll('button[data-fx]').forEach(function (b) {
            b.classList.toggle('wb-fx-on', b.dataset.fx === key);
        });
    }

    /**
     * 应用策略：改 m23 配置 → 重建纹理 → 水位打回 0 重播。
     * ★ 顺序不能变：先换策略配置，再重建纹理（重建时会调 __wbOrderTexGen 重算 rank），
     *   最后重播（否则会在旧 rank 上把水位打回 0，看到的还是旧图案）。
     */
    function apply(key, opts) {
        // ★ 预设解析：点的是 preset key ⇒ 实际下发 base，参数 = base 默认 + 后台 default_params 覆盖
        var _dispKey = key;
        var _mf0 = patternManifest[key];
        if (_mf0 && _mf0.base) {
            var _pd0 = {};
            try { var _kn0 = knobsFor(_mf0.base); Object.keys(_kn0).forEach(function (k2) { _pd0[k2] = _kn0[k2]; }); } catch (e0) { /* ignore */ }
            Object.keys(_mf0.default_params || {}).forEach(function (k2) { _pd0[k2] = _mf0.default_params[k2]; });
            key = _mf0.base;
            opts = Object.assign({}, opts || {}, { params: _pd0 });
        }
        var s = state();
        if (!__wbPatternAvailable()) {
            s.error = 'pattern-dispatch-unavailable';
            // ★ 2026-10-06：静默失败是排查黑洞（"点了没反应"却无任何日志）⇒ 必须报出
            console.warn(TAG + ' ⚠️ 切换失败：图案调度门面与 legacy 全局均不可用（wb 四层未启用或未接管）');
            return s;
        }
        // ★★ 2026-10-20（审查 P1）重入检查**必须在任何副作用之前**：
        //   旧实现把守卫放在 `__wbPatternSet` / `sk.holdAt` 之后 ⇒ 连点时第二次点击仍会
        //   ① 改掉 m23 策略、② 钉住 m15 相位并重置 holdPainted、③ 让首次点击的
        //   `_waitPainted` 必等满 400ms 超时（低帧率下每次都白等）；
        //   更隐蔽的是 mark()/noteUsage() 记的是**首次**点击的 key，而 rebuild 用的是
        //   **最后一次**的配置 ⇒ 偏好/使用次数与实际生效图案错位（连点越多错越远）。
        //   本处只"看"不置位：检查与下方置位之间是同步段（无 await）⇒ 不会被别的点击插入。
        if (apply._switching) { s.error = 'switching'; return s; }
        // ★★ 2026-10-05：把旋钮/混合真正传给后端。
        //   此前只传 key ⇒ m23 的 params/secondary/weight/noiseFreq 全部拿默认值，
        //   13 个模板的 22 个旋钮形同虚设（同一种形状永远只有一种观感）。
        //   opts 缺省时用该模板已记住的旋钮 + 当前混合配置（保证"只点形状"也能带上之前的调参）。
        var o = opts || {};
        var payload = {
            params: o.params || knobsFor(key),
            secondary: typeof o.secondary === 'string' ? o.secondary : mixState.secondary,
            weight: typeof o.weight === 'number' ? o.weight : mixState.weight
        };
        if (typeof o.noiseFreq === 'number') payload.noiseFreq = o.noiseFreq;
        var r = __wbPatternSet(key, payload);
        if (!r || !r.ok) { s.error = (r && r.reason) || 'set-strategy-failed'; return s; }
        s.strategy = r.strategy;
        s.available = r.available || s.available;
        s.error = '';
        // ★★ 2026-10-18 #199 修复：重排「阻塞重建」与「揭幕复位」，消除写实闪烁一秒。
        //   旧序：先 __wbPatternRebuild()（阻塞，主线程冻结，定格 100% 写实满模）再 replay()
        //         ⇒ 冻结帧即"写实大半的模型闪烁一秒"。
        //   新序：先 sk.holdAt(fillFrom) 把相位钉到 fillFrom 时间点的 L2 中段（尘态半显），
        //         让出一帧（double rAF）使尘态半显先上屏，再阻塞重建（冻结帧=尘态半显，非写实）；
        //         重建返回后 replay() 清 hold 并从 fillFrom 续播（t0 在 rebuild 之后设，
        //         冻结时间不被计入时间轴，无跳变；compensateStall 兜底 >3s 阻塞）。
        var sk = window.__wbSkeleton;
        // ★★ 2026-10-20 用户定稿（第三次反转，反转成立）：切图案**从 L1 彩色微尘重演**。
        //   【历史】10-05 跳过 L1（当时 L1=灰白骨架空窗，用户嫌干等）；10-06 取 max 消虚晃；
        //   【今天反转成立的理由】POINTS 层已实现「1.3px 彩色细颗粒」⇒ L1 不再是空窗，
        //   而是有观赏价值的彩色微尘 ⇒ 从 L1 重演 = 用户要的「按 L1-L4 渐进点云写实渲染」。
        //   · fillFrom=0 ⇒ 从 L1 头起播（phase='L1'，彩色微尘 9.3% 点数重现，随后按新图案补满）；
        //   · fillMs=0 ⇒ **不压缩**（_fillSpeed=0）⇒ 保持原完整观赏时长（auto 档 L1 恒 3s 定稿），
        //     避免 900ms 压缩把微尘期一闪而过（那就又不是"L1-L4 渐进"了）；
        //   · 颗粒期由 m31 彩色层接管（fillFrom<0.85 ⇒ 纯尘埃口径下 skelScale=0.05、
        //     本层 colorMode 真彩、revealed 回 DUST_MIN_RATIO 9.3%）。
        //   ★ 逃生口 ?wbfillfrom= / ?wbfill= 语义与优先级不变（仍可强制旧口径排障）。
        var fillMs = 0, fillFrom = 0, forceFill = false;
        try { var hm = /[#?&]wbfill=(\d+(?:\.\d+)?)/.exec(location.href); if (hm) fillMs = Number(hm[1]); } catch (e) { /* ignore */ }
        try {
            var hfm = /[#?&]wbfillfrom=(\d+(?:\.\d+)?)/.exec(location.href);
            if (hfm) { fillFrom = Number(hfm[1]); forceFill = true; }   // ★ 逃生口=强制，跳过 m15 的取 max
        } catch (e) { /* ignore */ }
        // ★★ 2026-10-20 #199-b：hold 的**前提**必须真成立（holdAt 返回 true），不能只判断函数存在。
        //   octree/LOD 路线：m15 骨架未接管（holdAt 内部 return false），且 m17 对该路线
        //   不强制出帧（m17:102 `__wbOctreeRouteActive !== true`）⇒ holdPainted 永远为 false
        //   ⇒ 必然白等 400ms，这 400ms 画面定格在 L4 写实满模 =「闪一下写实大半轮廓」。
        //   m27 的图案切换是同步轻量（改模式/种子/水位），不需要"先上屏再阻塞重建"的保护
        //   ⇒ 该路线直接切，零定格。
        var _octreeRoute = false;
        try { _octreeRoute = (window.__wbOctreeRouteActive === true); } catch (e0) { /* ignore */ }
        var canHold = !_octreeRoute && !!(sk && typeof sk.holdAt === 'function');
        if (canHold) {
            try { canHold = !!sk.holdAt(fillFrom); } catch (e) { canHold = false; }
        }
        // ★ 置位重入闸（判空已在函数入口做过，见上方「重入检查必须在副作用之前」）。
        //   保持在这里是因为从这里到 doSwitch 结束都在同一同步段/单次 rAF 内，
        //   由 doSwitch 的 finally 统一清位，避免漏清导致面板永久 'switching'。
        apply._switching = true;
        var doSwitch = function () {
            try {
                // ★★ 2026-10-18 #199 取证（?wbdiag=1 开启）：打印「阻塞重建前那一帧」的相位值，
                //   即主线程冻结期间被定格的帧。修复前（无 holdAt）该值≈1.0（写实满模 ⇒ 闪烁一秒）；
                //   修复后 holdAt 已把相位钉到尘态半显，此处应≈ fillFrom 映射值（<1.0 且 tone 偏暗）。
                //   在带 GPU 的真机上开 ?wbdiag=1 切一次图案，console 即可对比旧/新构建的冻结帧差异。
                if (/[#?&]wbdiag=1/.test(location.href)) {
                    var _ph = window.__wbPhase || null;
                    console.log(TAG + ' [freeze-frame] revealK=' + (_ph ? _ph.revealK.toFixed(4) : '?')
                        + ' phase=' + (_ph ? _ph.phase : '?') + ' tone=' + (_ph ? _ph.tone.toFixed(3) : '?'));
                }
                var b = __wbPatternRebuild();
                if (!b || !b.ok) {
                    // ★★ 2026-11-24 「点图案没反应」根因：首次排序纹理还在建（m22 已将本次切换排队），
                    //   面板却直接放弃 ⇒ 状态切了、贴图未换、也不重播 = 看不出图案价值。
                    //   现在：等建完后自动重试整次切换（含 hold/replay），有界不死循环。
                    if (b && b.reason === 'building') {
                        if (sk && typeof sk.endHold === 'function') { try { sk.endHold(); } catch (e) {} }
                        var _k0 = key, _o0 = o;
                        var _t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                        apply._retry = (apply._retry || 0) + 1;
                        var _again = function () {
                            var ot = (window.__wbOrderTex && typeof window.__wbOrderTex.state === 'function') ? window.__wbOrderTex.state() : null;
                            var busy = !!(ot && (ot.building || ot.pending));
                            var now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                            if (busy && now - _t0 < 8000 && apply._retry <= 3) { setTimeout(_again, 250); return; }
                            apply._retry = 0;
                            apply(_k0, _o0);
                        };
                        setTimeout(_again, 250);
                        console.log(TAG + ' ⏳ 贴图首建中，已排队建完后重试切换：' + key);
                        return;
                    }
                    console.warn(TAG + ' ⚠️ 纹理重建失败，保持原状态: rebuild:' + ((b && b.reason) || 'unknown'));
                    if (sk && typeof sk.endHold === 'function') { try { sk.endHold(); } catch (e) {} }
                    return;
                }
                var replayed = false;
                // ★ 2026-10-20（审查 P2）：octree 路线连 `sk.replay` 一起跳过 —— 该路线的
                //   水位真源是 m27 的 STATE.progress，m15 骨架对它没有管辖权。
                //   （实测 m15 的 octree 守卫使 st.count=0 ⇒ replay 本来就返回 false，无实害，
                //     但"语义上不插手"必须写进代码，否则后来者会以为这条分支在管 LOD 路线。）
                if (!_octreeRoute && sk && typeof sk.replay === 'function') {
                    try { replayed = !!sk.replay({ fillFrom: fillFrom, fillMs: fillMs, force: forceFill }); } catch (e) { /* ignore */ }
                }
                // ★★ 2026-10-20 #199-b：fallback 绝不能再「打回 0」。
                //   旧写法 replayed=false 时 setProgress(0)+auto() ⇒ 四层从 L1 微尘重播，
                //   这是「切图案重复倒退」的另一条独立路径（quad 未标定 / octree 路线都会命中）。
                //   改为：quad 路线把水位对齐到 fillFrom 对应的 revealK（续播而非归零）；
                //   octree 路线水位由 m27 seamlessSwitch 自管 ⇒ 直接跳过，绝不插手。
                if (!replayed && !_octreeRoute) {
                    var rv = window.__wbReveal;
                    if (rv && typeof rv.setProgress === 'function') {
                        try {
                            var stk = (sk && typeof sk.state === 'function') ? sk.state() : null;
                            var sf = (stk && Number.isFinite(stk.skelRatio)) ? stk.skelRatio : 0.35;
                            var fk = Math.max(0, Math.min(1, fillFrom));
                            rv.setProgress(sf + (1 - sf) * Math.pow(fk, 0.9));   // 与 m15 续播同式
                        } catch (e) { /* m14 未就绪 ⇒ 保持原水位（比归零安全） */ }
                    }
                    if (rv && typeof rv.auto === 'function') { try { rv.auto(); } catch (e) {} }
                }
                mark(_dispKey);
                // ★ 日志语义必须与真实行为一致（审查 P2）：octree 路线既没 replay 也没重置，
                //   水位由 m27 自管；写成「水位已重置」会误导后续取证。
                console.log(TAG + ' ✅ 已切到策略「' + r.strategy + '」'
                    + (replayed ? '并从 fillFrom 续播'
                        : (_octreeRoute ? '（LOD 水位由 m27 自管）' : '（水位已重置）')));
            } finally {
                apply._switching = false;
            }
        };
        // ★ holdAt 支持：尘态半显先上屏再阻塞重建。
        //   ★★ 2026-10-19 #199 残余缺口修复（用户实锤「写实大半闪烁一秒再来一遍」仍在）：
        //   旧写法 blind double rAF「保证至少一帧 paint」的假设**不成立**——四层演完后
        //   m17 已归还按需渲染（done+L4 停帧），rAF 回调≠渲染帧 ⇒ hold 钉的尘态从未上屏
        //   ⇒ 阻塞重建定格的仍是停帧前的最后一帧 = 100% 写实满模 = 闪烁一秒。
        //   新写法：rAF 轮询 sk.state().holdPainted（m15 driver 在**真实渲染帧**里置位；
        //   m17 已改为 hold 期间持续强制出帧）⇒ 上屏后才进阻塞重建；≤400ms 超时
        //   fail-soft 照旧重建（绝不把用户锁死在切换上）。
        if (canHold) {
            var _wt0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            var _waitPainted = function () {
                var _painted = false;
                try {
                    var _sk2 = window.__wbSkeleton;
                    var _ks = _sk2 && typeof _sk2.state === 'function' ? _sk2.state() : null;
                    _painted = !!(_ks && _ks.holdPainted);
                } catch (e) { /* 读取失败按未上屏继续等 */ }
                var _wn = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
                if (_painted || (_wn - _wt0) > 400) { doSwitch(); return; }
                requestAnimationFrame(_waitPainted);
            };
            requestAnimationFrame(_waitPainted);
        } else {
            doSwitch();
        }
        return s;
    }

    function state() {
        var st = {
            installed: true, mounted: false, strategy: '', available: [], error: '',
            shapes: allShapes().map(function (x) { return { key: x.key, label: x.label, hint: x.hint }; }),
        };
        try {
            var ss = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
            if (ss) {
                st.strategy = ss.strategy || '';
                st.available = ss.names || [];
                // ★ 2026-10-05：把 m23 侧的真实生效配置回读出来（取证用）。
                //   没有这一项就无法判"面板滑杆到底有没有真的传下去" ——
                //   只能看到"策略名变了"，看不到"参数变了"，那和没接线是同一种假绿。
                st.params = ss.params || {};
                st.secondary = ss.secondary || '';
                st.weight = ss.weight;
            }
        } catch (e) { /* ignore */ }
        // 面板自己认为的旋钮值（与上面 m23 回读互为对照）
        st.knobs = knobState[st.strategy] || (st.strategy ? knobDefaults(st.strategy) : {});
        st.mix = { secondary: mixState.secondary, weight: mixState.weight };
        st.knobCount = (KNOBS(st.strategy) || []).length;
        // ★ 偏好与使用次数（2026-10-05）：取证脚本据此判"恢复上次选择 / 排序真的按次数"
        st.pref = { last: pref.last, usage: pref.usage, mix: pref.mix, knobs: pref.knobs };
        // 网格实际顺序（键数组）—— 判"稳定排序"必须读**DOM 实际顺序**，不能读排序函数
        var popEl = document.getElementById('wb-fx-pop');
        st.popOrder = popEl
            ? [].map.call(popEl.querySelectorAll('button[data-fx]'), function (b) { return b.dataset.fx; })
            : [];
        st.artOrder = allShapes().map(function (s) { return s.key; });
        st.durSteps = DUR_STEPS.slice(0);
        return st;
    }
    window.__wbFxPanel = {
        apply: apply, state: state,
        list: function () { return allShapes(); },
        /** ★ 2026-11-22 档案覆盖时长档位（默认 [8,15,30]，行为不变） */
        setDurationPresets: function (presets) {
            var arr = (Array.isArray(presets) ? presets : []).map(Number).filter(function (v) {
                return isFinite(v) && v > 0 && v <= 600;
            });
            if (!arr.length || arr.length > 8) return false;
            DUR_STEPS = arr;
            var btn = document.getElementById('wb-fx-dur');
            if (btn) btn.textContent = durLabel(readDurSec());
            console.log(TAG + ' ⏱ 时长档位覆盖 ' + arr.join('/'));
            return true;
        },
        /** ★ 2026-11-22 后台图案清单覆盖：启停/排序/默认参数（失败不影响渲染） */
        setPatternManifest: function (items) {
            patternManifest = {};
            (Array.isArray(items) ? items : []).forEach(function (it) {
                if (it && it.key) patternManifest[it.key] = {
                    enabled: it.enabled !== false,
                    sort: (typeof it.sort === 'number') ? it.sort : null,
                    default_params: (it.default_params && typeof it.default_params === 'object') ? it.default_params : {},
                    // ★ 2026-11-25 后台预设：base 非空 ⇒ 渲染一张卡片，点击时映射到 base + params
                    label: it.label || it.key,
                    base: (typeof it.base === 'string' && it.base) ? it.base : '',
                    hint: it.hint || '',
                };
            });
            var pop = document.getElementById('wb-fx-pop');
            if (pop) {
                buildShapeCards(pop);
                if (!manifestHasSort()) orderPopByUsage(pop);
                try { var cur = state().strategy; if (cur) mark(cur); } catch (e) { /* ignore */ }
            }
            console.log(TAG + ' 🧩 图案清单覆盖已应用（' + Object.keys(patternManifest).length + ' 项）');
            return true;
        },
        /** 旋钮元数据（取证用：核对面板声明的范围与 m23 的 pnum 是否同口径） */
        knobs: function () { return KNOBS; },
        knobState: function () { return knobState; },
        mix: function () { return mixState; },
        lastKey: function () { return lastKey; },
        /** 偏好真源（取证用） */
        pref: function () { return pref; },
        /** 手动触发重排（仅测试用；正常路径只在 mount 时排一次） */
        reorder: function () {
            var p = document.getElementById('wb-fx-pop');
            if (p) orderPopByUsage(p);
            return state();
        }
    };

    function boot() {
        // ★★ 2026-10-06 修「完成加载后点图案没反应」（用户 showcas 实测反馈）：
        //   wb 未启用时面板**不再挂载**。判据与 index.html 的 __wbM14 同口径
        //   （?wb=1 或 localStorage['wb:m14']='1'）。
        //   此前面板无条件挂载 ⇒ 非高斯模型（showcase 只给高斯传 wb=1）/ wb=direct 直渲
        //   模式下，面板照样显示，但 __wbOrderTexRebuild 等管线 API 根本不存在
        //   ⇒ apply() 静默 return（rebuild-api-missing，连 warn 都没有）
        //   ⇒ 用户看到面板、点了图案、画面纹丝不动 = "点击没效果"。
        if (window.__wbM14 !== true) {
            console.log(TAG + ' ⓘ wb 四层未启用（URL 无 ?wb=1 且未开 localStorage wb:m14）'
                + ' ⇒ 显形图案面板不挂载（该模式无四层显形可调）');
            return;
        }
        if (mount()) {
            var s = state();
            // 用一个一次性探针把「strategy」字段填上（state() 里若为空则从 m22 兜底）
            console.log(TAG + ' ✅ 特效面板就绪（' + allShapes().length + ' shapes, labels in English）'
                + (s.strategy ? ' current=' + s.strategy : ''));
        } else {
            console.log(TAG + ' ⓘ 未找到宿主容器，面板不挂载（不影响渲染）');
        }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
