#!/usr/bin/env node
/**
 * _probe-perfmode.mjs — 取证：手机端能否在运行时把 performanceMode 切到「全分辨率」
 *
 * 【背景（务必先读，避免后人重复踩）】
 *   engine m12-entry.js 的 canvas 定尺链路：
 *     maxPixelDim = platform.mobile ? 1080 : 2160
 *     calcPixelRatio = min(maxPixelDim / min(screen.w, screen.h), window.devicePixelRatio)
 *     deviceSize = clientSize * ratio               // 已封顶 1080
 *     apply():  w = ceil(deviceSize * (state.performanceMode ? 0.5 : 1.0))   // ← 又砍一刀
 *   ⇒ iPhone 视口实测 deviceSize=1080，performanceMode 默认 true ⇒ **canvas 只有 540px**。
 *
 *   state.performanceMode 只活在 app 闭包里，外部拿不到；__wbCore 也不暴露 state/events。
 *   所以候选途径只有三条，**必须实测哪条走得通，不能猜**：
 *     途径 1：覆写 window.devicePixelRatio —— 理论上限仍是 1080，随后还要乘 0.5 ⇒ 无法突破 540
 *     途径 2：点击 UI 的 #performanceModeRow（m03-ui.js 绑定了 click ⇒ 改 state + 派发事件）
 *     途径 3：写 localStorage 后 reload —— 可靠但要重载画面，体验断层
 *
 * 【判据】canvas.width 必须从 540 → 1080，才算途径 2 真走得通。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream', '.ply': 'application/octet-stream',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const file = join(WWW, p);
    if (!existsSync(file)) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});
const PORT = 8152;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/viewer.html?content=models/butterfly.spz`,
    { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction('window.sse && window.sse.config', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(2500);

  // ---- 途径 1：devicePixelRatio 理论上限（纯计算，不需要动页面）----
  console.log('途径 1：覆写 window.devicePixelRatio');
  const t1 = await page.evaluate(() => {
    const maxPixelDim = 1080;
    const m = Math.min(window.screen.width, window.screen.height);
    return {
      dprReal: window.devicePixelRatio,
      ratioAtRealDpr: Math.min(maxPixelDim / m, window.devicePixelRatio),
      ratioAtHugeDpr: Math.min(maxPixelDim / m, 99), // 即使把 dpr 吹到 99
      shortDim: m,
      afterHalf: Math.ceil(m * Math.min(maxPixelDim / m, 99) * 0.5),
    };
  });
  console.log(`   短边=${t1.shortDim}  真实 dpr=${t1.dprReal}`);
  console.log(`   ratio(真实dpr)=${t1.ratioAtRealDpr.toFixed(3)}  ratio(dpr吹到99)=${t1.ratioAtHugeDpr.toFixed(3)}`);
  console.log(`   ⇒ ratio 已被 maxPixelDim 封顶；再乘 performanceMode 的 0.5 ⇒ 上限 ${t1.afterHalf}px`);
  console.log(`   ❌ 途径 1 无法突破封顶，放弃\n`);

  // ---- 途径 2：点击 UI 的 performanceModeRow ----
  console.log('途径 2：派发 click 到 #performanceModeRow');
  const before = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const row = document.getElementById('performanceModeRow');
    return {
      canvasW: c ? c.width : null,
      rowExists: !!row,
      rowHidden: row ? row.classList.contains('hidden') || row.offsetParent === null : null,
      ls: localStorage.getItem('performanceMode'),
    };
  });
  console.log(`   切换前 canvas.width=${before.canvasW}  #performanceModeRow存在=${before.rowExists}  视觉隐藏=${before.rowHidden}`);
  console.log(`   localStorage['performanceMode']=${before.ls}（null ⇒ 走 platform.mobile 默认值）`);

  let after = before;
  if (before.rowExists) {
    const clicked = await page.evaluate(() => {
      const row = document.getElementById('performanceModeRow');
      row.click();                       // 触发 m03-ui.js:1258 的监听器
      localStorage.setItem('performanceMode', 'false'); // 同步持久化（UI 自身也会写）
      return true;
    });
    await page.waitForTimeout(1200);
    // 强制触发一次 apply()：framerender 每帧都会跑 apply，让其有机会生效
    await page.evaluate(() => {
      const c = document.querySelector('canvas');
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(1500);
    after = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      return { canvasW: c ? c.width : null, ls: localStorage.getItem('performanceMode') };
    });
    console.log(`   clicked=${clicked}  切换后 canvas.width=${after.canvasW}  localStorage=${after.ls}`);
  }

  const ok = before.rowExists && after.canvasW > before.canvasW;
  console.log('');
  if (ok) {
    console.log(`✅ 途径 2 走得通：canvas ${before.canvasW} → ${after.canvasW}px（${(after.canvasW / before.canvasW).toFixed(2)}× 像素量 ${((after.canvasW / before.canvasW) ** 2).toFixed(1)}×）`);
  } else {
    console.log(`❌ 途径 2 未能提升分辨率（${before.canvasW} → ${after.canvasW}）`);
    console.log('   ⇒ 需改用“写 localStorage 后 reload”或注入入口事件中转到 state');
  }
} finally {
  await browser.close();
  server.close();
}
