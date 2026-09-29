/**
 * PSS（Perceived Show Score）采样器 —— **唯一真源**。
 *
 * 2026-09-28：从 `verify-four-layer.mjs` 抽出，供「桌面 three.js 路径」与
 * 「PlayCanvas viewer26 路径（m14/m15）」共用。此前 PlayCanvas 侧根本没有 PSS，
 * 若各写一个就会重新制造「同一套四层技术、两套 PSS 算法」的碎片化（红线 §0.5）。
 *
 * 定义：PSS = 每 500ms 窗口「有可感知画面变化」的窗口数 ÷ 总墙钟。
 *   检验「等待即观赏」是否成立：加载的每一秒都应有可感知的变化，而不是「干等 + 突然出现」。
 *
 * ★ 采样放在**页面内**（drawImage 80×60 降采样 + 页面内逐格 diff），只回传 {t,d,dm,dr}。
 *   初期用 Playwright screenshot 实测 ~1.5s/次，把主轮询从 200ms 拖到 1.8s ⇒ 反而采不到
 *   L4 的 13 个档位（样本=1，误报「多档渐现失败」）。页面内采样开销可忽略。
 *
 * ★ 必须在 rAF 内读：WebGL 的 drawing buffer 在合成后即失效，
 *   在定时器/task 里 drawImage 会抓到空白（实测首版全 0 即是此因）。
 *
 * ★ 本文件被 `page.evaluate(PSS_INIT)` 注入页面，故**必须自包含**：
 *   不得引用任何模块作用域变量（注入时会序列化为独立函数体）。
 */

export const PSS_MS = 500;                // 窗口宽度（= PSS 定义）
export const PSS_MIN_DELTA = 0.005;       // 结构性变化阈值：0.5% 抽样像素发生明显变化（|Δ|>24）
// ★ 全局色调演化阈值：上面那维只能捕捉**结构变化**（点出现/消失），会漏掉整幅渐变——
//   而「微尘由暗转亮」这类渐进写实恰恰是 L3 的主要观感（色调通道）。
export const PSS_MIN_MEAN_DELTA = 1.0;    // 绝对兜底（防极暗/噪声）
// ★ 相对阈值：模型区平均亮度的**变化率** ≥1%（大面积亮度的感知阈约 1~2%）。
//   绝对阈值对暗模型不公平：均亮 23 的模型全幅色调变化也只有 0.8 绝对差，却已是 3.5% 相对变化。
export const PSS_MIN_MEAN_REL = 0.01;

/** 单窗口是否算「有可感知变化」（三维度取并集） */
export const isPssHit = (x) =>
    x.d >= PSS_MIN_DELTA || x.dr >= PSS_MIN_MEAN_REL || x.dm >= PSS_MIN_MEAN_DELTA;

export const PSS_INIT = () => {
    const W = 80; const H = 60;
    let prev = null; let rafId = 0; let running = false; let lastGrab = 0;
    const samples = [];
    const c2 = document.createElement('canvas');
    c2.width = W; c2.height = H;
    const ctx = c2.getContext('2d', { willReadFrequently: true });
    const grab = () => {
        const src = document.querySelector('canvas');
        if (!src || !src.width) return null;
        ctx.drawImage(src, 0, 0, W, H);
        const d = ctx.getImageData(0, 0, W, H).data;
        const g = new Float32Array(W * H);
        let sum = 0;
        for (let i = 0, j = 0; i < d.length; i += 4, j += 1) {
            g[j] = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
            sum += g[j];
        }
        window.__wbPssMean = Math.round(sum / g.length);   // 诊断：≈0 表示抓到空白（未在 rAF 内）
        return g;
    };
    const loop = () => {
        if (!running) return;
        rafId = requestAnimationFrame(loop);
        const now = performance.now();
        if (now - lastGrab < 500) return;
        lastGrab = now;
        try {
            const g = grab();
            if (!g) return;
            if (prev) {
                let c = 0; let sa = 0; let sb = 0; let na = 0;
                for (let i = 0; i < g.length; i += 1) {
                    const dd = Math.abs(g[i] - prev[i]);
                    if (dd > 24) c += 1;
                    // ★ dm 只统计**非背景格**：全幅平均会被恒定黑背景稀释——
                    //   模型区约占屏 40% 时，真实的模型亮度变化 2.0 被摊薄成 0.8，导致「整幅缓亮」
                    //   这一核心观感被误判为「无变化」（实测静止段 dm 卡在 0.2）。阈值 20 区分近黑背景。
                    if (g[i] > 20 || prev[i] > 20) { sa += g[i]; sb += prev[i]; na += 1; }
                }
                const mA = na > 0 ? sa / na : 0;
                const mB = na > 0 ? sb / na : 0;
                samples.push({
                    t: Math.round(now),
                    d: +(c / g.length).toFixed(4),                        // 结构变化：明显变化像素占比
                    dm: +Math.abs(mA - mB).toFixed(2),                     // 色调演化：模型区平均亮度差（绝对值）
                    // ★ 相对量：绝对差对**暗模型**不公平——小猫模型区均亮仅约 23，色调全幅变化
                    //   也只带来 0.8 绝对差，但这已是 **3.5% 的相对变化**（人眼可感）。
                    dr: +(mB > 1 ? Math.abs(mA - mB) / mB : 0).toFixed(4),
                    // ★ 2026-09-28 新增：模型区**绝对亮度**（非差值）。桌面当年用 PSS 抓出
                    //   「L3 有 7.0s 无可见变化」靠的就是亮度维度；PlayCanvas 路径缺它就只能看
                    //   「tone 探针在推」——而探针推了 uniform 却没接上 shader 恰好是**静默半截注入**
                    //   （本项目反复踩：注入正则不匹配时不报错、不告警，只是补丁没打上）。
                    //   有了它才能判断「tone=0.4 ⇒ 画面亮度和终态差得远」，从而证伪/证实着色链路。
                    m: +((sa / (na || 1))).toFixed(2),
                    // ★ 2026-09-28 新增：模型区非背景格数。用于「抓到空白帧」自检——
                    //   若 rAF 抓帧失效（drawing buffer 已合成、或抓帧器注册太早），
                    //   每帧 m=0 且 n=0，PSS 的 hit 率会因为「全程无变化」而**看似有数据**；
                    //   有了 n 才能把「抓帧链路失效」与「画面真的静止」区分开。
                    n: na,
                });
            }
            prev = g;
        } catch (e) { window.__wbPssErr = String(e); }
    };
    window.__wbPssStart = () => {
        samples.length = 0; prev = null; running = true; lastGrab = 0;
        if (!rafId) loop();
        return true;
    };
    window.__wbPssStop = () => {
        running = false;
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
        return { samples: samples.slice(), err: window.__wbPssErr ?? null, mean: window.__wbPssMean ?? null };
    };
};
