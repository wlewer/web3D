/**
 * m38-wb-effects.js —— L1-L4 特效档案消费层（只读，不实现任何视觉）
 *
 * 设计（2026-11-22）：档案是引擎无关的声明式数据（后端 effect_profiles），
 *   按 引擎 → 菜单 → 模型 解析；本文件只负责「拉取 + 校验 + 分发给现有实现」：
 *     · 调色：__wbStageLook.setPreset(key, grade)（m33）
 *     · 时长/图案/色调等：后续阶段接入 m15/m27/m22（本版只应用调色，避免行为变化）
 *
 * 安全：拉不到/校验失败 ⇒ 保持内置默认（m33 硬编码），只告警不阻塞。
 * 用法：?wbeffects=0 关闭；?wbprofile=<url> 指定档案 JSON（预览/排障）。
 */
(function () {
    'use strict';

    var TAG = '[wb:effects]';
    if (window.__wbEffects && window.__wbEffects.__installed) return;

    var q = null;
    try { q = new URLSearchParams(location.search); } catch (e) { q = null; }
    if (q && q.get('wbeffects') === '0') {
        window.__wbEffects = { __installed: true, applied: false, reason: 'disabled' };
        console.log(TAG + ' ⏸ 已通过 ?wbeffects=0 关闭');
        return;
    }

    function apply(payload, source) {
        if (!payload || !Array.isArray(payload.tiers)) throw new Error('bad-profile');
        var look = (typeof window !== 'undefined') ? window.__wbStageLook : null;
        var grades = {};
        payload.tiers.forEach(function (t) {
            if (!t || !t.key) return;
            if (t.grade) {
                grades[t.key] = t.grade;
                try {
                    if (look && typeof look.setPreset === 'function') look.setPreset(t.key, t.grade);
                } catch (e) { /* 单档失败不致命 */ }
            }
        });
        // ★★ 2026-11-22 分层观感锚点：tone/colorMix/skelScale → m15(quad)/m27(LOD)
        //   只下发档案里**显式存在**的数值；未给的字段由引擎侧用内置常量（默认=现值）。
        var styles = {};
        payload.tiers.forEach(function (t) {
            if (!t || !t.key) return;
            var s = {};
            ['tone', 'colorMix', 'skelScale'].forEach(function (f) {
                if (typeof t[f] === 'number') s[f] = t[f];
            });
            if (Object.keys(s).length) styles[t.key] = s;
        });
        try {
            if (window.__wbSkeleton && typeof window.__wbSkeleton.setTierStyle === 'function') {
                window.__wbSkeleton.setTierStyle(styles);
            }
            if (window.__wbOctreeFx && typeof window.__wbOctreeFx.setTierStyle === 'function') {
                window.__wbOctreeFx.setTierStyle(styles);
            }
        } catch (e) { /* 单路线失败不致命 */ }
        // ★★ 2026-11-25 档案按档位可选「不源画质」：tiers[].source=false ⇒ 该档恢复旧调色/灰基
        try {
            var srcOff = {};
            (payload.tiers || []).forEach(function (t3) {
                if (t3 && t3.key && t3.source === false) srcOff[t3.key] = true;
            });
            window.__wbSourceOffTiers = srcOff;
        } catch (eSrc) { /* ignore */ }
        // ★ 2026-11-22 档案扩展：时长档位 + L4 后处理（默认=内置，行为不变）
        try {
            if (payload.durations && isFinite(payload.durations.wipeMs)) {
                window.__wbWipeMs = Math.max(0, Math.min(30000, Number(payload.durations.wipeMs)));
                console.log(TAG + ' ⏱ 擦拭时长档案值=' + window.__wbWipeMs + 'ms（0=自适应）');
            }
            if (payload.durations && Array.isArray(payload.durations.presets)
                && window.__wbFxPanel && typeof window.__wbFxPanel.setDurationPresets === 'function') {
                window.__wbFxPanel.setDurationPresets(payload.durations.presets);
            }
        } catch (e) { /* ignore */ }
        try {
            var l4 = (payload.tiers || []).filter(function (t2) { return t2 && t2.key === 'L4'; })[0];
            if (l4 && l4.postfx && window.__wbPostFx && typeof window.__wbPostFx.setL4 === 'function') {
                window.__wbPostFx.setL4(l4.postfx);
            }
        } catch (e) { /* ignore */ }
        window.__wbEffects = {
            __installed: true,
            applied: true,
            profile: payload,
            grades: grades,
            tierStyles: styles,
            source: source || 'api',
            state: function () {
                return {
                    applied: true,
                    id: (payload && payload.id) || '',
                    source: source || 'api',
                    grades: grades,
                    tiers: (payload.tiers || []).map(function (t) { return t.key; }),
                    tierStyles: styles,
                };
            },
        };
        console.log(TAG + ' ✅ 已应用档案 ' + ((payload && payload.id) || '') + '（L1-L4 调色：' + Object.keys(grades).join('/') + '）');
    }

    function fallback(reason) {
        window.__wbEffects = {
            __installed: true,
            applied: false,
            reason: reason,
            state: function () { return { applied: false, reason: reason }; },
        };
        // ★ 允许回退，但必须留痕（禁止静默回退）
        console.warn(TAG + ' ⚠ 档案不可用，使用内置默认: ' + reason);
    }

    var custom = q && q.get('wbprofile');
    if (custom) {
        fetch(custom, { cache: 'no-store' })
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function (p) { apply(p, 'url'); })
            .catch(function (e) { fallback('url:' + (e && e.message)); });
        return;
    }

    var ctl = null;
    try { ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null; } catch (e) { ctl = null; }
    var to = setTimeout(function () { try { if (ctl) ctl.abort(); } catch (e) { /* ignore */ } }, 3000);
    var engKey = (q && q.get('wbengine')) || 'iframe';   // showcase 未传时用 viewer26 的通用 key
    var qs = new URLSearchParams({ engine_key: engKey });
    var engVer = q && q.get('wbversion'); if (engVer) qs.set('engine_version', engVer);
    var effModel = q && q.get('wbeffmodel'); if (effModel) qs.set('model_id', effModel);
    var effMenu = q && q.get('wbeffmenu'); if (effMenu) qs.set('menu_id', effMenu);
    fetch('/api/v1/system/effects/profile?' + qs.toString(), { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function (r) { clearTimeout(to); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (res) { apply(res && res.profile ? res.profile : res, 'api'); })
        .catch(function (e) {
            clearTimeout(to);
            fallback(String((e && e.name === 'AbortError') ? 'timeout' : ((e && e.message) || e)));
        });
    console.log(TAG + ' ⏳ 加载特效档案…（?wbeffects=0 关闭；?wbprofile=<url> 指定）');
    // ★ 2026-11-22 图案目录上报：viewer 是目录真源（m23 注册表 + m24 标签），
    //   后台只存覆盖（enabled/sort/default_params）。失败不影响渲染。
    function reportPatterns() {
        try {
            var cat = (typeof window.__wbStrategiesCatalog === 'function') ? window.__wbStrategiesCatalog() : [];
            var shapes = (window.__wbFxPanel && window.__wbFxPanel.state) ? (window.__wbFxPanel.state().shapes || []) : [];
            var lab = {};
            shapes.forEach(function (x) { if (x && x.key) lab[x.key] = x; });
            var items = cat.map(function (x) {
                var m = lab[x.key] || {};
                var kraw = x.knobs, knobs = [];
                try {
                    if (Array.isArray(kraw)) knobs = kraw.slice(0, 24);
                    else if (kraw && typeof kraw === 'object') {
                        knobs = Object.keys(kraw).slice(0, 24).map(function (kk) {
                            var v = kraw[kk] || {};
                            return Object.assign({ k: kk }, (typeof v === 'object') ? v : { def: v });
                        });
                    }
                } catch (e) { knobs = []; }
                var lodOk = null;
                try {
                    if (window.__wbOctreeFx && typeof window.__wbOctreeFx.lodSupports === 'function') lodOk = !!window.__wbOctreeFx.lodSupports(x.key);
                } catch (eL) { lodOk = null; }
                return { key: x.key, label: m.label || x.key, hint: m.hint || '', knobs: knobs, lod: lodOk };
            });
            if (!items.length) return;
            fetch('/api/v1/system/effects/patterns/report', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ patterns: items }),
            }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
              .then(function (res) { console.log(TAG + ' ✅ 图案目录已上报 ' + ((res && res.count) || items.length)); })
              .catch(function (e) { console.warn(TAG + ' ⚠ 图案目录上报失败: ' + ((e && e.message) || e)); });
        } catch (e) { console.warn(TAG + ' ⚠ 图案目录上报异常: ' + e); }
    }
    setTimeout(reportPatterns, 1500);
    // ★ 2026-11-22 图案清单覆盖（启停/排序/默认参数）：后台只存覆盖，viewer 拉取后交给面板。
    function applyPatternManifest(retries) {
        var panel = window.__wbFxPanel;
        if (!panel || typeof panel.setPatternManifest !== 'function') {
            if ((retries || 0) < 10) setTimeout(function () { applyPatternManifest((retries || 0) + 1); }, 300);
            return;
        }
        fetch('/api/v1/system/effects/patterns', { cache: 'no-store' })
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(function (res) {
                var items = (res && res.items) || [];
                if (items.length) {
                    panel.setPatternManifest(items);
                    console.log(TAG + ' 🧩 已应用图案清单覆盖 ' + items.length + ' 项');
                }
            })
            .catch(function (e) { console.warn(TAG + ' ⚠ 图案清单读取失败（用内置目录）: ' + ((e && e.message) || e)); });
    }
    setTimeout(function () { applyPatternManifest(0); }, 600);


})();
