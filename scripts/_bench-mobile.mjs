#!/usr/bin/env node
/**
 * _bench-mobile.mjs — 手机端四层渐进性能基线测量（真实浏览器 + iPhone 视口）
 *
 * 用法： node scripts/_bench-mobile.mjs [模型路径]
 *   例： node scripts/_bench-mobile.mjs models/butterfly.spz
 *
 * 【为什么需要基线】
 *   没有基线，任何"优化"都无法证伪 —— 3.35MB 脚本到底是慢还是不慢、
 *   performanceMode 到底砍没砍分辨率、L4 多久到，全是凭感觉争论。
 *   本脚本把这些变成可复现的数字，供优化前后对比。
 *
 * 【测量项】
 *   ① JS 资源加载耗时（含 3.35MB index.js 的下载+解析）
 *   ② 首帧 / model-ready 时间
 *   ③ 四层到达 L4（__wbPhase.phase==='L4'）耗时
 *   ④ canvas 实际渲染分辨率 vs CSS 尺寸 ⇒ 实锤 performanceMode 是否砍了画质
 *   ⑤ 稳态 FPS（注意：headless 用 SwiftShader 软渲染，绝对 FPS 远低于真机，
 *      这里的价值在于**优化前后同环境对比**，不是绝对值）
 *
 * 【红线】本脚本只读不写，不修改任何源文件。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const MODEL = process.argv[2] || 'models/butterfly.spz';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream', '.ply': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.obj': 'application/octet-stream', '.glb': 'model/gltf-binary', '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const file = join(WWW, p);
    if (!existsSync(file)) { res.writeHead(404); res.end('404'); return; }
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const PORT = 8151;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${PORT}/viewer.html?content=${MODEL}`;

// ---- 静态体积报告 ----
console.log('=== 静态体积 ===');
const size = (rel) => {
  const f = join(WWW, rel);
  return existsSync(f) ? (statSync(f).size / 1024 / 1024).toFixed(2) + ' MB' : '(缺失)';
};
console.log(`  index.js      ${size('index.js')}`);
console.log(`  index.js.map  ${size('index.js.map')}`);
let hasMapRef = false;
try {
  hasMapRef = (await readFile(join(WWW, 'index.js'), 'utf-8')).includes('sourceMappingURL=index.js.map');
} catch {}
console.log(`  bundle 尾部引用 map: ${hasMapRef ? '是（会拖累 devtools 解析）' : '否'}`);

const browser = await chromium.launch();
let failed = 0;

try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });

  for (const ROUND of [1, 2]) {
    if (ROUND === 2) console.log('\n（第二轮：消除首次冷启抖动）');
    const page = await ctx.newPage();
    // ★ 在页面任何脚本前注入计时锚点，避免依赖引擎自己的日志
    await page.addInitScript(() => {
      window.__t0 = performance.now();
      window.__bench = { ready: null, phaseLog: [] };
      window.addEventListener('web3d:model-ready', () => { window.__bench.ready = performance.now(); });
    });

    const t0 = Date.now();
    await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });

    // ① 资源耗时
    const res = await page.evaluate(() => {
      const e = performance.getEntriesByType('resource') || [];
      const js = e.filter((x) => x.name.endsWith('.js')).map((x) => ({
        f: x.name.split('/').pop(), dur: Math.round(x.duration), size: x.transferSize,
      }));
      return js.sort((a, b) => b.dur - a.dur).slice(0, 5);
    });

    // ② 等首帧
    await page.waitForFunction('window.__bench && window.__bench.ready', { timeout: 60000 }).catch(() => {});
    const ready = await page.evaluate(() => window.__bench.ready);
    const wallMs = Date.now() - t0;

    // ③ 等 L4
    let l4 = null;
    try {
      await page.waitForFunction(
        () => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 90000 });
      l4 = await page.evaluate(() => performance.now());
    } catch { /* headless 软渲染慢，不作为失败项 */ }

    // ④ canvas 分辨率 —— 实锤 performanceMode
    const cv = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      // 复算引擎的 m12-entry.js:158~180 链路，得出「全分辨率」应是多少，
      // 否则会把已达上限的 1080 误判成"被降采样"。
      const shortDim = Math.min(window.screen.width, window.screen.height);
      const maxPixelDim = 1080;                       // platform.mobile 分支
      const ratio = Math.min(maxPixelDim / shortDim, window.devicePixelRatio);
      return {
        w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight,
        dpr: window.devicePixelRatio, ratio: ratio,
        fullW: Math.round(c.clientWidth * ratio),     // 未开 performanceMode 时的目标宽度
      };
    });
    const perfMode = await page.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('performanceMode') || 'null'); } catch { return null; }
    });

    // ⑤ FPS 采样（2 秒）
    const fps = await page.evaluate(() => new Promise((resolve) => {
      let n = 0; const t = performance.now();
      const tick = () => { n++; if (performance.now() - t < 2000) requestAnimationFrame(tick); else resolve(Math.round(n / ((performance.now() - t) / 1000))); };
      requestAnimationFrame(tick);
    }));

    console.log(`\n--- 第 ${ROUND} 轮 ---`);
    console.log(`  资源耗时 Top: ${res.map((x) => `${x.f} ${x.dur}ms`).join(' | ')}`);
    console.log(`  model-ready : ${ready ? Math.round(ready) + 'ms' : '(超时未到)'}   wall=${wallMs}ms`);
    console.log(`  到达 L4     : ${l4 ? Math.round(l4) + 'ms' : '(未到 L4，软渲染环境常见）'}`);
    if (cv) {
      const half = Math.ceil(cv.fullW * 0.5);
      // 三档判据：全画质 / 性能模式（0.5 系数）/ 其它
      const state = cv.w >= cv.fullW - 2 ? '✅ 全画质'
        : Math.abs(cv.w - half) <= 2 ? '⚠ 性能模式半分辨率（0.5×）'
        : '❓ 非预期档位';
      console.log(`  canvas      : ${cv.w}×${cv.h}   CSS ${cv.cw}×${cv.ch}   dpr=${cv.dpr}  ratio=${cv.ratio.toFixed(3)}`);
      console.log(`     全画质应为 ${cv.fullW}px，性能模式应为 ${half}px ⇒ 当前 ${state}`);
      if (cv.w < cv.fullW - 2) {
        console.log(`     （注意：${cv.fullW} 已是 maxPixelDim=1080 封顶后的上限，再往上要改引擎常量）`);
      }
    }
    console.log(`  performanceMode (localStorage) = ${perfMode}`);
    console.log(`  稳态 FPS    : ${fps}（SwiftShader 软渲染，仅供前后对比）`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}

console.log('');
if (failed > 0) { console.error(`[bench-mobile] ❌ ${failed} 项异常`); process.exit(1); }
console.log('[bench-mobile] ✅ 基线测量完成（结果用于优化前后对比）');
