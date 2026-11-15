/**
 * ★ 西红柿首富 双格式大模型 · 引擎特效取证探针（2026-10-04）
 * 用户报告：showcase 里 30s 时长「基本没有变化」、形状选择「没起作用」。
 * 取证项（每个模型）：
 *   D1 count 生长曲线（3 次采样——流式会涨，涨了 rank 纹理是否跟着重建？）
 *   D2 m23 位置获取（positions/hasPositions/reason——失败=全策略静默降级 random）
 *   D3 切 ring 后 state.strategy 与纹理重建结果
 *   D4 策略切换前后画面 diff（策略真的改变渲染了吗）
 *   D5 时长：wbdur=30 是否生效（观赏时长日志 + L1/L2 实测墙钟）
 * 用法：node scripts/_probe-bigmodels.mjs
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODELS = [
  { tag: 'meta-json', url: '/static-models/converted/西红柿首富/meta.json' },
  { tag: 'sog', url: '/static-models/ztx/西红柿首富.sog' },
];

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  for (const m of MODELS) {
    console.log(`\n══════════ ${m.tag}: ${m.url} ══════════`);
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
    const logs = [];
    page.on('console', (msg) => {
      const t = msg.text();
      if (/wb:|观赏时长|策略|降级|位置/.test(t)) logs.push(t.slice(0, 170));
    });
    const url = `${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(m.url)}&noanim=1&wbdur=30`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    // D1 count 生长曲线（60s 内每 3s 采样）
    const curve = [];
    let revealDone = false;
    for (let i = 0; i < 20 && !revealDone; i += 1) {
      await sleep(3000);
      const s = await page.evaluate(() => {
        const rv = window.__wbReveal && window.__wbReveal.state();
        const sk = window.__wbSkeleton && window.__wbSkeleton.state();
        const ot = window.__wbOrderTex && window.__wbOrderTex.state();
        const ss = window.__wbStrategiesState && window.__wbStrategiesState();
        return rv ? { c: rv.count, done: rv.done, phase: sk && sk.phase, toneP: sk && sk.toneP,
          otCount: ot && ot.count, otReady: ot && ot.ready, strat: ss && ss.strategy,
          pos: ss && ss.positions, hasPos: ss && ss.hasPositions, reason: ss && ss.reason } : null;
      }).catch(() => null);
      if (!s) continue;
      curve.push({ t: (i + 1) * 3, ...s });
      revealDone = s.done;
    }
    console.log('D1 count 曲线:');
    curve.forEach((c) => console.log(`  t=${c.t}s count=${c.c} phase=${c.phase} toneP=${c.toneP?.toFixed?.(2)} done=${c.done} | 纹理count=${c.otCount} ready=${c.otReady} | 策略=${c.strat} pos=${c.pos} hasPos=${c.hasPos} ${c.reason ? 'reason=' + c.reason : ''}`));

    // D5 时长日志
    const durLogs = logs.filter((l) => /观赏时长|时间轴标定/.test(l));
    console.log('D5 时长相关日志:');
    durLogs.slice(0, 4).forEach((l) => console.log('  ' + l));

    // D3/D4：切 ring → 前后帧 diff
    const st0 = await page.evaluate(() => window.__wbReveal.state());
    if (st0.count > 0) {
      await page.evaluate(() => { window.__wbReveal.setProgress(0.5); try { window.__wbSkeleton.fastForward(); } catch (e) {} });
      await sleep(800);
      const f1 = `D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/probe-${m.tag}-before.png`;
      await page.screenshot({ path: f1, timeout: 45000 });
      const sw = await page.evaluate(async () => {
        const r = window.__wbStrategiesSetStrategy('ring');
        if (!r || !r.ok) return { ok: false, reason: r && r.reason };
        const b = window.__wbOrderTexRebuild();
        return { ok: true, rebuild: b, st: window.__wbStrategiesState() };
      });
      await sleep(900);
      const f2 = `D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/probe-${m.tag}-after-ring.png`;
      await page.screenshot({ path: f2, timeout: 45000 });
      console.log(`D3 切 ring: ok=${sw.ok} strategy=${sw.st && sw.st.strategy} pos=${sw.st && sw.st.positions} reason=${sw.st && sw.st.reason} rebuild=${JSON.stringify(sw.rebuild)}`);
      const d = await page.evaluate(async ([ua, ub]) => {
        const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
        const [ia, ib] = await Promise.all([load(ua), load(ub)]);
        const c = document.createElement('canvas'); c.width = 480; c.height = 320;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        const grab = (img) => { ctx.clearRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height); return ctx.getImageData(0, 0, c.width, c.height).data; };
        const da = grab(ia), db = grab(ib);
        let diff = 0;
        for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 30) diff += 1;
        return diff / (da.length / 4);
      }, [`data:image/png;base64,${(await (await import('node:fs/promises')).readFile(f1)).toString('base64')}`,
          `data:image/png;base64,${(await (await import('node:fs/promises')).readFile(f2)).toString('base64')}`]);
      console.log(`D4 切 ring 前后画面 diff=${(d * 100).toFixed(2)}%（>2%=策略真改变渲染；≈0%=没起作用）`);
    }
    const warns = logs.filter((l) => /⚠️|⛔/.test(l));
    if (warns.length) { console.log('关键告警:'); warns.slice(0, 4).forEach((l) => console.log('  ' + l)); }
    await page.close();
  }
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
} finally {
  await browser.close().catch(() => {});
}
