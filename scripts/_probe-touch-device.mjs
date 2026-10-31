#!/usr/bin/env node
/**
 * _probe-touch-device.mjs — 「触屏但伪装成 Macintosh」设备的渲染分辨率取证
 *
 * 【为什么单独做这个脚本】
 *   iPadOS 13+ 的 Safari / WKWebView 出于兼容考虑，UA 伪装成 Macintosh：
 *       Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ...
 *   里面**没有 iPad/iPhone 字样**，但 navigator.maxTouchPoints > 0。
 *
 *   引擎 vendor-engine.js 的 platform 判定：
 *       visionos = /Macintosh/i.test(ua) && maxTouchPoints>0 && !/iPhone|iPad|iPod/i.test(ua)
 *       desktop  = ["windows","osx","linux","cros"].includes(platformName)
 *       mobile   = ["android","ios"].includes(platformName)
 *   ⇒ iPad 被判成 platformName='osx' ⇒ mobile=false, desktop=true。
 *
 *   后果（m12-entry.js 的 canvas 定尺链路）：
 *       maxPixelDim = platform.mobile ? 1080 : 2160
 *       performanceMode 默认 = platform.mobile ⇒ iPad 为 false（不砍半）
 *   ⇒ iPad 的 canvas 像素量可达 iPhone 的 4~5 倍，却仍是移动 GPU。
 *      具体表现为掉帧、发热、WebGL 上下文丢失、乃至闪退。
 *
 * 【本脚本做什么】
 *   三组 UA/视口对照，实测 canvas 实际渲染分辨率与像素总量：
 *     A iPhone          —— 移动端基准（5.6M 之外的对照组）
 *     B iPadOS WKWebView —— 本次怀疑对象（Macintosh UA + 触屏）
 *     C 桌面 Mac（无触屏）—— 证明 Macintosh UA 本身不是问题，**只有叠加触屏才是**
 *   C 组是关键：若 C 也超采样，说明是 UA 判断错了；若只有 B 超采样，说明漏的是「触屏」这一维。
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
  '.glb': 'model/gltf-binary', '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const f = join(WWW, p);
    if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
    res.end(await readFile(f));
  } catch { res.writeHead(500); res.end('500'); }
});

const PORT = 8611;
const URL_ = `http://127.0.0.1:${PORT}/viewer.html?content=/${MODEL}`;

const CASES = [
  {
    key: 'A', name: 'iPhone (基准)',
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  },
  {
    key: 'B', name: 'iPadOS WKWebView (伪装 Macintosh + 触屏)',
    viewport: { width: 1024, height: 1366 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    // iPadOS 13+ 真实 UA：无 iPad 字样，纯 Macintosh
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  },
  {
    key: 'C', name: '桌面 Mac (同样 Macintosh，但无触屏)',
    viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, isMobile: false, hasTouch: false,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  },
];

async function main() {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();

  console.log('════ 触屏 Macintosh 伪装：canvas 分辨率三组对照 ════\n');
  const rows = [];

  for (const c of CASES) {
    const ctx = await browser.newContext({
      viewport: c.viewport, deviceScaleFactor: c.deviceScaleFactor,
      isMobile: c.isMobile, hasTouch: c.hasTouch, userAgent: c.userAgent,
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__bench = { ready: null };
      window.addEventListener('web3d:model-ready', () => { window.__bench.ready = performance.now(); });
    });
    await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction('window.__bench && window.__bench.ready', { timeout: 60000 }).catch(() => {});
    // 运行时治理每 900ms 一轮，基线保护内含 300ms 的 flip 等待
    await page.waitForFunction(
      () => window.__wbPerfQ && window.__wbPerfQ.baselineGuard !== 'not-run',
      { timeout: 20000 }).catch(() => {});

    const info = await page.evaluate(() => {
      const el = document.querySelector('canvas');
      const ua = navigator.userAgent;
      // 复算引擎 vendor-engine.js 的 platform 判定（与真机同式）
      const visionos = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 0 && !/iPhone|iPad|iPod/i.test(ua);
      if (!el) return { noCanvas: true, visionos, mtp: navigator.maxTouchPoints };
      return {
        w: el.width, h: el.height, cw: el.clientWidth, ch: el.clientHeight,
        dpr: window.devicePixelRatio, mtp: navigator.maxTouchPoints, visionos,
        sw: window.screen.width, sh: window.screen.height,
        perfQ: window.__wbPerfQ ? {
          deviceClass: window.__wbPerfQ.deviceClass,
          baselineGuard: window.__wbPerfQ.baselineGuard,
          effMinFps: window.__wbPerfQ.effMinFps, verifyRounds: window.__wbPerfQ.verifyRounds,
        } : null,
      };
    });

    const px = info.noCanvas ? 0 : info.w * info.h;
    rows.push({ key: c.key, name: c.name, ...info, px });

    console.log(`【${c.key}】${c.name}`);
    if (info.noCanvas) { console.log('  ⚠ 无 canvas\n'); await ctx.close(); continue; }
    console.log(`  UA                 : ${/Macintosh/.test(c.userAgent) ? 'Macintosh' : 'iPhone'} / maxTouchPoints=${info.mtp}`);
    console.log(`  屏幕(逻辑)         : ${info.sw}×${info.sh}  dpr=${info.dpr}`);
    console.log(`  canvas CSS 尺寸    : ${info.cw}×${info.ch}`);
    console.log(`  canvas 实际像素    : ${info.w}×${info.h}  = ${(px / 1e6).toFixed(2)} M 像素`);
    if (info.perfQ) {
      console.log(`  deviceClass        : ${info.perfQ.deviceClass}`);
      console.log(`  基线保护           : ${info.perfQ.baselineGuard}`);
      console.log(`  门槛(有效最低fps / 校验轮次) : ${info.perfQ.effMinFps} / ${info.perfQ.verifyRounds}`);
    }
    console.log('');
    await ctx.close();
  }

  const base = rows.find((r) => r.key === 'A');
  const ipad = rows.find((r) => r.key === 'B');
  const desk = rows.find((r) => r.key === 'C');

  console.log('════ 结论 ════');
  if (!base || !ipad || base.px === 0 || ipad.px === 0) {
    console.log('⚠ 数据不全（模型未加载？），无法下结论');
  } else {
    const mult = (ipad.px / base.px).toFixed(2);
    const deskMult = desk && desk.px ? (desk.px / base.px).toFixed(2) : 'n/a';
    console.log(`  iPad / iPhone 像素倍数 : ${mult}×`);
    console.log(`  桌面Mac / iPhone 倍数  : ${deskMult}×`);
    console.log(`  iPad visionos 判定     : ${ipad.visionos}`);
    console.log('');
    console.log(`  ⇒ iPad 用 ${mult}× 的像素量渲染却是移动 GPU` +
      (Number(mult) >= 2 ? '  ⚠ 超采样风险成立，需要治理' : '  （未超采样）'));
  }

  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
