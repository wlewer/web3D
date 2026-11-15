/**
 * ★.17 引擎融合 · 步骤 3 后半「跨端 PSS 观赏性 + 色调通道隔离验证」（PlayCanvas 侧）
 *
 *   node src/web-frontend/scripts/verify-pc-pss.mjs [--model=/app/.../xxx.splat] [--save]
 *                                                   [--device=low|mid|high|desktop]
 *
 * ★ 步骤 4「低端机 PSS 门」入口 = --device=low（2026-09-29 新增）：
 *   映射与 `verify-mobile-four-layer.mjs` **同一套**（三档口径跨脚本一致）。
 *   判定仍走「hit 率 + 无 STALL」（铁律 ④：swiftshader 下 PSS 被系统性低估，
 *   窗口宽 >500ms 时哪怕 100% 命中 PSS 也到不了 1.0），全局 PSS 打印作跨档参考。
 *   ★ 这是**模拟档位**（viewport/UA/DPR/touch），GPU 仍是桌面 swiftshader ——
 *     真机 Adreno/Mali 数值另行取证，勿把本结果当真机结论。
 *
 * 补的是 `verify-pc-skeleton.mjs`（判「分层对不对」）与 `verify-pc-valve.mjs`
 * （判「闸门连不连得上」）都答不了的问题：
 *
 *   **等待即观赏是否成立？** —— 加载的每一秒都有可感知的画面变化，而不是「干等 + 突然出现」。
 *
 * PSS 定义与桌面同口径（共用 `./lib/pss-sampler.mjs` 唯一真源）：
 *   PSS = 「窗口内有可感知变化」的窗口数 ÷ 可见期墙钟。≥1.0 为达标。
 *
 * ★★ 两个阶段（2026-09-28 分拆的原因，勿合并）：
 *   阶段 A「全流程 PSS」——在正常加载里逐窗口赋层，判「有没有长时间静止」。
 *   阶段 B「色调通道隔离」——把显形水位**钉死在骨架段**，只让 tone 从 0.4 推到 1.0，
 *     再检验「画面亮度是否随 tone 线性变化」。
 *   ★ 为什么必须拆开：阶段 A 里 tone 压暗骨架与「填充不断加亮点」两个效应**同时存在**，
 *     实测 tone 0.404→0.790 期间整体亮度 m 反而略降（与 tone 的相关系数 -0.148）。
 *     那是填充稀释，不是色调失效 —— 把两者混在一个判据里会得出「负相关 ⇒ 通道坏了」的
 *     错误结论（本脚本第一版就踩了这个坑）。隔离掉填充变量后，两者的关系才是可判的。
 *
 * ── 环境铁律（2026-09-28 实测，勿删）──
 *   ① **预热页**：同一 browser 里第一个页面无论加载什么都渲染不出内容（全黑）。
 *      正/倒序对照取证：正序 原始 lit=0 / 重排 15707；倒序 重排 15942 / 原始 15942。
 *   ② **抓帧只能在页面内 rAF + drawImage**：GPU 满载时 page.screenshot 必超时。
 *   ③ **抓帧器必须在页面加载之后注册**：放 addInitScript 会排在渲染之前 ⇒ 全黑帧。
 *   ④ **swiftshader 下 PSS 窗口会被拉宽**：实测 wall.splat 的采样间隔达 ~1.0~2.2s/窗口，
 *      ⇒ 「每 500ms 有变化」在软件渲染下不成立，全局 PSS 会被**系统性低估**。
 *        故本脚本以「hit 率 + 无 STALL」为判定，全局 PSS 只作参考并打印实测窗口宽度。
 *   ⑤ **shader 补丁必须验到「编译产物」才算数**（阶段 0，见 `lib/shader-guard.mjs`）：
 *      注入日志 / `stats.shaderPatched` / `material.getParameter(uWbTone)` 读回值这三样，
 *      在「补丁压根没进 program」时**全都照样是绿的** —— 2026-09-28 色调通道因此白跑了
 *      三轮取证（真因：`applyInject` 在同文件里定义了两次，函数声明提升让色调分支成了死代码）。
 *      ⇒ 阶段 0 先断言调制语句出现在送进驱动器的 GLSL 里，不通过直接判红，别去跑后面的数字。
 */
import { chromium, devices as PW_DEVICES } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PSS_INIT, isPssHit } from './lib/pss-sampler.mjs';
import { SHADER_GUARD_INIT, SHADER_GUARD_READ, guardHas, guardShaderHas } from './lib/shader-guard.mjs';

/**
 * ★★ 要断言的 shader 补丁特征串（必须是**编译产物里逐字能找到**的片段）。
 *   刻意不用 `uWbTone` 这种"能证明声明存在、证不出作用"的弱判据 —— 必须用调制语句本身。
 *   2026-09-28 血案：色调通道三轮取证全绿却从未生效，就因为判据是「日志 + uniform 声明 + 探针读回」，
 *   而那三样在「补丁压根没进 program」时也照样全绿。
 */
const TOK_GATE = 'float(splatId) >= uRevealK';                 // 显形闸门
const TOK_TONE = 'gaussianColor.rgb *= uWbTone';                // 骨架色调调制
const GUARD_TOKENS = [TOK_GATE, TOK_TONE];

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
const MODEL = process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('=')
    || '/app/_progressive-test/wall.splat';
const SAVE = process.argv.includes('--save');
/** 加载全程上限（wall.splat ≈ 11s，放大到 90s 留足余量） */
const TIMEOUT_MS = 90000;

/**
 * ★ 2026-09-29 新增：--device=low|mid|high 设备模拟档（步骤 4「低端机 PSS 门」入口）。
 *   ★ 键名必须先验证存在于 playwright 设备表 —— 'Galaxy S24+' 是错误记忆（不存在），
 *     undefined 静默回退会让「high」档跑出 mid 的 UA/DPR（09-28 白跑一轮的教训）。
 */
const DEVICE_KEY = (process.argv.find((a) => a.startsWith('--device=')) || '').split('=')[1] || 'desktop';
const DEVICE_PRESETS = {
    low: 'Pixel 4',      // 353×745 @ DPR 3 · Android 10 —— 低端档
    mid: 'Pixel 7',      // 412×839 @ DPR 2.625 · Android 14 —— 中高端档
    high: 'Galaxy S24',  // 360×780 @ DPR 3 · Android 14 —— 旗舰压力档
};
const DEV_DESC = DEVICE_PRESETS[DEVICE_KEY] ? PW_DEVICES[DEVICE_PRESETS[DEVICE_KEY]] : null;
if (DEVICE_KEY !== 'desktop' && !DEV_DESC) {
    console.error(`❌ --device=${DEVICE_KEY} 无法解析：档位无效，或设备键 `
        + `"${DEVICE_PRESETS[DEVICE_KEY]}" 不在 playwright 设备表（有效：low/mid/high/desktop）`);
    process.exit(2);
}

const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html`
    + `?content=${encodeURIComponent(MODEL)}&webgl=1&noui=1&aa=0&wb=1`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (n) => (Number.isFinite(n) ? n.toFixed(3) : String(n));

/** 浏览器参数必须与 verify-pc-valve / skeleton **完全一致**，否则跨端 PSS 数字不可比 */
const LAUNCH_ARGS = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

/**
 * 四层状态序列跟踪器（60ms 一次）。★ 比桌面脚本多记 `pt`（页面绝对时刻）：
 *   PSS 采样器的 t 也是页面 performance.now() 基准，两边对齐需要同一基准。
 */
const TRACKER_SRC = (timeoutMs) => {
    window.__wbTrack = () => new Promise((resolve) => {
        const out = [];
        const t0 = performance.now();
        const tick = () => {
            const s = window.__wbSkeleton && window.__wbSkeleton.state();
            const r = window.__wbReveal && window.__wbReveal.state();
            if (s && s.ready) {
                out.push({
                    pt: performance.now(),                     // ★ 页面绝对时刻（对齐基准）
                    el: s.el, phase: s.phase, tone: +s.tone.toFixed(3), toneP: +s.toneP.toFixed(3),
                    count: s.count, skelK: s.skelK, revealK: r ? r.revealK : 0, done: !!s.done,
                });
            }
            if ((s && s.done) || performance.now() - t0 > timeoutMs) return resolve(out);
            setTimeout(tick, 60);
        };
        tick();
    });
};

/**
 * 阶段 B：色调通道隔离实验（rAF 内完成「钉水位 + 读亮度」，铁律 ②③）。
 *   钉住 `revealK = skelK`（`__wbReveal.setProgress` 的手动锁），填充不再推进 ⇒
 *   画面亮度的**唯一变量**就是 tone。若 `uWbTone` 真进了着色，m 应与 tone 强线性相关。
 */
const TONE_AB_SRC = (timeoutMs) => {
    window.__wbToneAB = () => new Promise((resolve) => {
        const rec = { low: [], high: [] };
        const tail = [];
        const t0 = performance.now();
        let cur = 'low';
        let cnt = 0;
        let spilled = null;
        // ★★ 切档条件 = 「洗掉 WASH 帧 **且** 该档已攒够 KEEP 个样本」，不能用固定帧数。
        //   2026-09-28 修正：原先写 `cnt === WASD + KEEP`（固定 8 帧），但切换后 phase 会在
        //   ~第 7 帧跳 L4（时间轴照跑，只是水位被钉住），L4 帧按设计不入样 ⇒ high 档只凑到
        //   2 个样本，报「采样不足」——而 ⑦ 的亮度比其实是 1.95 已达标，纯属被 ⑥ 卡死。
        //   改成按样本数切档后，WASH 只作「别采太早」的下限。
        const WASD = 3;         // 进入某档后的前 N 帧不记（等画面收敛）
        const KEEP = 3;         // 每档只取稳定段的 KEEP 个样本
        // ★★ 不再按 phase 剔样本：m15 的 phase 由 `el = now - st.t0` 推导（切档不可逆，
        //    第 4~7 帧就会跳 L4），按 phase 排除会让 high 档永远凑不满 KEEP。
        //    phase 只是读数，不影响「对照里只有一个变量」这个前提 —— 水位与 tone 都是
        //    **每帧**被本循环覆盖的，L4 分支照样是钉死状态。真正要防的是**时间漂移**：
        //    实测钉死水位后 m 仍以 ~1.5%/帧衰减，故取「洗掉 WASD 帧后的头 KEEP 帧就收工」，
        //    既避开漂移尾段，也不会拖到 60s 超时。

        const snap = () => {                       // 与 PSS 同口径：80×60 降采样、非背景格均值
            const src = document.querySelector('canvas');
            if (!src || !src.width) return null;
            const off = document.createElement('canvas');
            off.width = 80; off.height = 60;
            const c = off.getContext('2d', { willReadFrequently: true });
            c.drawImage(src, 0, 0, 80, 60);
            const d = c.getImageData(0, 0, 80, 60).data;
            let s = 0; let n = 0;
            for (let i = 0; i < d.length; i += 4) {
                const v = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
                if (v > 20) { s += v; n += 1; }                 // ★ 与 PSS 的 dm 同口径，滤背景
            }
            return n > 0 ? { m: +(s / n).toFixed(2), n } : null;
        };

        const loop = () => {
            requestAnimationFrame(loop);
            if (performance.now() - t0 > timeoutMs) {
                window.__wbSkeleton.setToneOverride(null);
                window.__wbReveal.auto();
                console.warn('[tone-ab] 超时退出，tail=' + JSON.stringify(tail.slice(-8)));
                return resolve({ rec, spilled, tail });
            }
            const s = window.__wbSkeleton && window.__wbSkeleton.state();
            const r = window.__wbReveal && window.__wbReveal.state();
            if (!s || !s.ready || !s.skelK) return;
            // ★★ 每帧钉两件事，缺一不可：
            //   ① 水位（m14 的 tick 每帧用 driver 返回值覆写 revealK，只在节流间隔里钉
            //      一次 ⇒ 两次之间水位自由推进，实测波动 23040）；
            //   ② tone（否则时间轴继续推进 tone，A/B 就不再"同水位同相位"）。
            window.__wbReveal.setProgress(s.skelK / s.count);
            window.__wbSkeleton.setToneOverride(cur === 'low' ? 0.4 : 1.0);

            // ★ 逐帧留痕：2026-09-28 第一版这里 `if (phase==='idle'||phase==='L4') return;`
            //   **把计数卡在了原地** —— 切到 high 档后 L4 一出现就每帧提前 return，
            //   `cnt` 永远到不了 8 ⇒ rec.high 一个样本都没有，报出来像「色调通道不生效」，
            //   实际是**验收脚本自己的计数 bug**（症状误导性极强，务必留痕防复发）。
            //   ⇒ 现在：idle 才 return（画面还没东西）；L4 也计数但**不记亮度**，避免 L4 混入对照。
            if (s.phase === 'idle') return;
            const sp = snap();
            if (!sp) return;                                      // 跳过未初始化/全黑帧
            cnt += 1;
            if (s.phase !== 'L4') { spilled = { phase: s.phase, revealK: r ? r.revealK : 0, skelK: s.skelK }; }
            tail.push({
                cur, cnt, phase: s.phase, tone: s.tone,
                pinned: +(s.skelK / s.count).toFixed(3),
                m: sp.m, n: sp.n,
            });
            if (tail.length > 24) tail.shift();
            if (cnt > WASD && rec[cur].length < KEEP) rec[cur].push(sp);
            if (rec[cur].length >= KEEP) {
                if (cur === 'low') { cur = 'high'; cnt = 0; }
                else {
                    window.__wbSkeleton.setToneOverride(null);
                    window.__wbReveal.auto();
                    return resolve({ rec, spilled, tail });
                }
            }
        };
        loop();
    });
};

/** 取稳定段均值（数组元素为 {m,n}） */
const meanOf = (arr) => (arr.length
    ? +(arr.reduce((a, x) => a + x.m, 0) / arr.length).toFixed(2) : null);
const meanN = (arr) => (arr.length
    ? Math.round(arr.reduce((a, x) => a + x.n, 0) / arr.length) : 0);

let fail = 0;
const check = (name, ok, extra = '') => {
    console.log(`  ${ok ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`);
    if (!ok) fail += 1;
    return ok;
};

/** Pearson 相关系数（样本不足或方差为 0 时返回 0） */
const corr = (xs, ys) => {
    const n = Math.min(xs.length, ys.length);
    if (n < 3) return 0;
    const mx = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
    const my = ys.slice(0, n).reduce((a, b) => a + b, 0) / n;
    let sxy = 0; let sxx = 0; let syy = 0;
    for (let i = 0; i < n; i += 1) {
        const a = xs[i] - mx; const b = ys[i] - my;
        sxy += a * b; sxx += a * a; syy += b * b;
    }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
};

(async () => {
    console.log('═══ ★.17 步骤 3 后半：PlayCanvas 四层渐进 PSS + 色调通道隔离验证 ═══');
    console.log(`  页面 : ${PAGE_URL}`);
    console.log(`  模型 : ${MODEL}`);
    const CTX_OPTS = DEV_DESC
        ? { ...DEV_DESC }                                     // viewport/UA/DPR/touch 一并生效
        : { viewport: { width: 1100, height: 900 } };
    console.log(`  档位 : ${DEVICE_KEY}${DEV_DESC
        ? `（${DEVICE_PRESETS[DEVICE_KEY]} · ${DEV_DESC.viewport.width}×${DEV_DESC.viewport.height} @${DEV_DESC.deviceScaleFactor}x）`
        : '（桌面 1100×900）'}`);

    const browser = await chromium.launch({ args: LAUNCH_ARGS });

    // ---- 0. 预热页（铁律 ①）----
    {
        const pw = await browser.newPage(CTX_OPTS);
        await pw.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
        await sleep(12000);
        await pw.close();
        console.log('  [预热页] 已丢弃（消耗「首个页面全黑」假象）');
    }

    const errs = [];
    const ctx = await browser.newContext(CTX_OPTS);
    // ★ 必须在**任何页面加载之前**装：material 一旦编译完 variant，chunk 补丁就来不及了。
    //   本钩子只收集文本不碰 drawing buffer，故不会踩「addInitScript ⇒ 抓帧全黑」那个坑。
    await ctx.addInitScript(SHADER_GUARD_INIT, GUARD_TOKENS);
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));

    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
        () => !!(window.__wbSkeleton && (window.__wbSkeleton.state().ready || window.__wbSkeleton.state().done)),
        null, { timeout: 60000 },
    ).catch(() => { });
    await sleep(300);

    // ════════════ 阶段 A：全流程 PSS ════════════
    console.log('\n── A. 全流程 PSS 采集 ──');
    await page.evaluate(PSS_INIT);                                  // 铁律 ②③
    const pssT0 = await page.evaluate(() => { window.__wbPssStart(); return Math.round(performance.now()); });
    await page.evaluate(TRACKER_SRC, TIMEOUT_MS);                   // 安装型函数，先装
    const trackPromise = page.evaluate(() => window.__wbTrack());   // 不 await：PSS 的 rAF 独立并行
    await sleep(500);
    const track = await trackPromise;
    const pss = await page.evaluate(() => window.__wbPssStop());

    if (!track.length) {
        console.log('  ❌ 未采到四层状态（__wbSkeleton 未就绪？）');
        await browser.close();
        process.exit(1);
    }
    if (!pss.samples || pss.samples.length < 4) {
        console.log(`  ❌ PSS 采样不足（${pss.samples?.length ?? 0} 窗口）—— 抓帧链路失效，判定不成立`);
        await browser.close();
        process.exit(1);
    }

    // ════════════ 阶段 0：shader 补丁「编译产物」守卫 ════════════
    //   ★ 这是阶段 A/B 的**前置条件**：色调通道没进编译产物时，后面所有与 tone 相关的
    //     判据都是在给一个死代码做压力测试（2026-09-28 就白跑了三轮，见文件头注释）。
    console.log('\n── 0. shader 补丁「编译产物」守卫（防静默半截注入）──');
    const guard = await page.evaluate(SHADER_GUARD_READ);
    console.log(`  共捕获 ${guard.total} 个编译产物，命中特征串的 ${guard.shaders.length} 个`);
    console.log(`  特征串命中次数：${Object.entries(guard.byToken)
        .map(([k, v]) => `${k}×${v}`).join('  ') || '(无)'}`);
    const gateOK = guardHas(guard, TOK_GATE);
    const toneOK = guardShaderHas(guard, [TOK_GATE, TOK_TONE]);
    check('⓪-A 显形闸门进了编译产物（float(splatId) >= uRevealK）', gateOK);
    check('⓪-B ★ 骨架色调进了编译产物（同一 shader 内同时命中闸门 + 调制语句）', toneOK,
        toneOK ? `shader len=${guard.shaders.find((s) => s.hit.includes(TOK_TONE)).len}` : '');

    {
        console.log(`  采样均值 ${pss.mean} · err=${pss.err ?? 'null'} · 状态样本 ${track.length}`);
        // 逐窗口赋层：t 取 ≤ t 的最后一个状态样本（状态 60ms 一采，误差 ≪ 500ms 窗口）
        const sample = pss.samples.map((s) => {
            let st = track[0];
            for (const x of track) { if (x.pt <= s.t) st = x; else break; }
            // ★ `el` 必须显式从 st 拷出：PSS 样本自身没有 el 字段，漏拷则 x.el === undefined
            //   ⇒ NaN 比较让可见期过滤把**全部**窗口滤掉（症状：明细一行不打印、逐层为空）。
            return { ...s, el: st.el, layer: st.phase, tone: st.tone, revealK: st.revealK };
        });
        const firstL1 = track.find((s) => s.phase === 'L1');
        const silAt = firstL1 ? firstL1.el : 0;
        const visible = sample.filter((x) => x.el >= silAt - 250);
        const secs = Math.max(0.5, (track[track.length - 1].el - silAt) / 1000);

        const gaps = visible.slice(1).map((x, i) => x.t - visible[i].t);
        const gapMs = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;

        console.log(`  可见期 ${secs.toFixed(1)}s（骨架上屏 el=${Math.round(silAt)}ms）`
            + ` · 参与判定窗口 ${visible.length}/${sample.length} · 实测窗口宽 ${gapMs}ms`);
        if (gapMs > 800) {
            console.log(`  ⚠️ 软件渲染降级：窗口宽 ${gapMs}ms 远大于 PSS 定义的 500ms；`
                + `「每 500ms 有变化」在此环境不成立，全局 PSS 会被系统性低估 ⇒ 以 hit 率 + STALL 为准。`);
        }

        const byLayer = new Map();
        visible.forEach((x) => { const a = byLayer.get(x.layer) ?? []; a.push(x); byLayer.set(x.layer, a); });
        const layerLine = [...byLayer.entries()]
            .map(([L, arr]) => `${L}:${(arr.filter(isPssHit).length / arr.length).toFixed(2)}(n=${arr.length})`)
            .join('  ') || '(空)';
        const hit = visible.filter(isPssHit).length;
        console.log(`  PSS 逐层 = ${layerLine}`);
        console.log(`  PSS 全局 = ${(hit / secs).toFixed(2)}（命中 ${hit}/${visible.length} 窗口 / ${secs.toFixed(1)}s）⇒ 参考值`);

        let streak = 0; let maxStreak = 0;
        visible.forEach((x) => { streak = isPssHit(x) ? 0 : streak + 1; maxStreak = Math.max(maxStreak, streak); });

        console.log('\n── A. 判定 ──');
        // ★ 抓帧自检：把「抓帧链路失效」与「画面真的静止」分开。
        //   全 0 的 n 说明 drawImage 读到的是空白（rAF 时机错 / 抓帧器注册太早），
        //   此时 hit 率会因「全程无变化」而偏低，若不拦住会被误读成「PSS 不达标」。
        const minN = Math.min(...sample.map((x) => x.n ?? 0));
        const blank = sample.filter((x) => !(x.n > 0)).length;
        check('① PSS 采样链路有效（≥8 窗口、无空白帧）',
            pss.samples.length >= 8 && blank === 0 && minN >= 20,
            `样本 ${pss.samples.length} · mean=${pss.mean} · 最少非背景像素 ${minN} · 空白帧 ${blank}`);
        check('② 可见期 hit 率 ≥ 0.8（每个采样窗口都在变）',
            visible.length >= 4 && hit / visible.length >= 0.8,
            `${hit}/${visible.length} = ${(hit / visible.length).toFixed(2)}`);
        check('③ 逐层 PSS ≥ 0.6（样本 ≥3 的层才计入）', (() => {
            const low = [...byLayer.entries()]
                .filter(([, arr]) => arr.length >= 3 && arr.filter(isPssHit).length / arr.length < 0.6)
                .map(([L]) => L);
            if (low.length) { console.log(`     · 未达标层：${low.join(', ')}`); return false; }
            return true;
        })(), layerLine);
        check('④ 无 STALL（连续 ≥3 窗口无变化）', maxStreak < 3, `最长静止 ${maxStreak} 窗口`);

        console.log('\n── A. 逐窗口明细（●=命中 ·=静止）──');
        visible.forEach((x) => {
            const bar = isPssHit(x) ? '●' : '·';
            console.log(`  ${bar} el=${String(Math.round(x.el)).padStart(5)}ms ${x.layer.padEnd(3)}`
                + ` tone=${fmt(x.tone)} revealK=${String(x.revealK).padStart(6)}`
                + ` d=${x.d.toFixed(4)} dr=${x.dr.toFixed(4)} dm=${x.dm.toFixed(2)} m=${x.m}`);
        });

        globalThis.__A = { track, sample, visible, secs, globalPss: hit / secs };
    }

    // ════════════ 阶段 B：色调通道隔离 ════════════
    console.log('\n── B. 色调通道隔离实验（钉死显形水位，只推 tone）──');
    const page2 = await ctx.newPage();
    page2.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page2.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
    await page2.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await page2.waitForFunction(
        () => !!(window.__wbSkeleton && window.__wbSkeleton.state().ready),
        null, { timeout: 60000 },
    ).catch(() => { });
    await page2.evaluate(TONE_AB_SRC, 60000);
    const { rec, spilled, tail } = await page2.evaluate(() => window.__wbToneAB());
    const mLow = meanOf(rec.low), mHigh = meanOf(rec.high);

    if (tail && tail.length) {
        console.log('  逐帧留痕（cur/cnt/phase/tone/钉住水位/m/n）：');
        tail.forEach((x) => console.log(`    ${x.cur.padEnd(4)} cnt=${String(x.cnt).padStart(2)} `
            + `${String(x.phase).padEnd(3)} tone=${fmt(x.tone)} pinned=${x.pinned} `
            + `m=${fmt(x.m)} n=${x.n}`));
    }

    console.log('\n── B. 判定 ──');
    const nLow = rec.low.length; const nHigh = rec.high.length;
    if (!mLow || !mHigh) {
        check(`A/B 对照采样不足（low=${nLow} high=${nHigh}）—— 色调通道无法判定`, false,
            `spilled=${JSON.stringify(spilled)}`);
    } else {
        const ratio = mHigh / mLow;
        const kSpread = spilled ? Math.abs(spilled.revealK - spilled.skelK) : -1;
        console.log(`  tone=0.40 稳定段 : m=${mLow}（非背景像素 ${meanN(rec.low)}，${nLow} 帧）`);
        console.log(`  tone=1.00 稳定段 : m=${mHigh}（非背景像素 ${meanN(rec.high)}，${nHigh} 帧）`);
        console.log(`  亮度比 m(1.0)/m(0.4) = ${ratio.toFixed(2)}（tone 之比 2.50）`);
        check('⑤ 对照期显形被钉在水位上（|revealK - skelK| ≤ 2）',
            kSpread >= 0 && kSpread <= 2, `偏差 ${kSpread}`);
        check('⑥ 两个档位都采到了稳定段（各 ≥3 帧）', nLow >= 3 && nHigh >= 3,
            `low=${nLow} high=${nHigh}`);
        // ★ 核心判据：tone 是线性乘子 ⇒ 亮度比应≈1/0.4=2.5。取 1.8 作门（留 28% 余量）。
        //   若 uWbTone 没进着色 ⇒ 两档亮度相同 ⇒ 比值≈1.0 ⇒ 必红。
        //   若只进了探针没进 shader ⇒ 同样是 1.0。此判据对「静默半截注入」免疫。
        check('⑦ ★ 色调通道真的在着色：同水位下 tone 1.0/0.4 的画面亮度比 ≥ 1.8',
            ratio >= 1.8, `实测 ${ratio.toFixed(2)}（期望≈2.50）`);
    }

    console.log('\n── C. 页面错误 ──');
    const real = errs.filter((t) => !/favicon|Failed to load resource.*404/i.test(t));
    if (real.length) { real.slice(0, 5).forEach((t) => console.log(`  ❌ ${t.slice(0, 200)}`)); fail += real.length; }
    else console.log('  ✅ 无 console error');

    if (SAVE) {
        const dir = fileURLToPath(new URL('../tmp/', import.meta.url));
        mkdirSync(dir, { recursive: true });
        // ★ 2026-09-29：原 JSON 里引用了未定义的 `iso`（--save 一跑就 ReferenceError），
        //   `silAt` 也取自 __A 上不存在的字段 ⇒ 存档功能实际从未可用。一并修正。
        const f = `${dir}pc-pss-${DEVICE_KEY}-${MODEL.replace(/[^\w.]+/g, '_')}.json`;
        writeFileSync(f, JSON.stringify({
            device: DEVICE_KEY, model: MODEL, pssT0, track,
            errs: [...new Set(errs)],
        }, null, 2));
        console.log(`\n  [存档] ${f}`);
    }

    console.log(`\n${fail === 0 ? '✅ 步骤 3 后半判定全部通过' : `❌ ${fail} 项未通过`}`
        + `${DEVICE_KEY !== 'desktop' ? `（档位 ${DEVICE_KEY}）` : ''}`);
    await browser.close();
    process.exit(fail === 0 ? 0 : 1);
})();
