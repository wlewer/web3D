#!/usr/bin/env node
/**
 * 华为 / 鸿蒙端取证（2026-10-11）
 *
 * 背景：用户报华为手机上黑屏、加载慢。先取证再动手。
 *
 * 根因假设（已从源码实锤一半）：
 *   vendor-engine.js:149  platformName 只认 android/ios/windows/osx/linux/cros。
 *   纯血鸿蒙 ArkWeb 的 UA = "Phone; OpenHarmony ... ArkWeb/..." —— 不含 Android
 *   ⇒ platformName=null ⇒ platform.mobile=false ⇒ maxPixelDim 取桌面档 2160
 *     且 performanceMode 不砍半 ⇒ 移动 GPU 跑桌面级像素量 ⇒ 卡顿/上下文丢失/黑屏。
 *
 * 本脚本四组对照：
 *   A ArkWeb（纯血鸿蒙系统 WebView，不含 Android）—— 预期暴露问题
 *   B HuaweiBrowser（华为浏览器，UA 含 Android）—— 预期正常（命中 android）
 *   C iPhone —— 既有基线（对照组）
 *   D ArkWeb + 修复开关（若壳层已落地华为治理，验证其生效）
 *
 * 每组读：渲染路径 / canvas 实际像素 / __wbPhase（四层是否推进=黑屏关键判据）/
 *         屏幕中心命中栈（#poster 透明墙）/ pageerror。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.spz':'application/octet-stream','.ply':'application/octet-stream','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp' };
const MODEL = process.argv[2] || 'models/robot-head.spz';
const PORT = 8662;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// 华为两类 UA + iPhone 对照
const CASES = [
  { key: 'A', name: 'ArkWeb 纯血鸿蒙（系统 WebView，UA 不含 Android）',
    ua: 'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) ArkWeb/4.1.6.1 Mobile Safari/537.36',
    vw: 412, vh: 915, dpr: 3.5, extra: '' },
  { key: 'B', name: 'HuaweiBrowser（华为浏览器，UA 含 Android）',
    ua: 'Mozilla/5.0 (Linux; Android 10; HarmonyOS; ELS-AN00; HMSCore 6.13.0.312) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 HuaweiBrowser/14.0.5.310 Mobile Safari/537.36',
    vw: 412, vh: 915, dpr: 3, extra: '' },
  { key: 'C', name: 'iPhone（既有基线对照）',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    vw: 390, vh: 844, dpr: 3, extra: '' },
  { key: 'D', name: 'ArkWeb + ?wbhuawei=0（阴性对照：停用华为治理，应维持桌面档）',
    ua: 'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) ArkWeb/4.1.6.1 Mobile Safari/537.36',
    vw: 412, vh: 915, dpr: 3.5, extra: '&wbhuawei=0' },
];

async function runCase(browser, c) {
  const ctx = await browser.newContext({
    viewport: { width: c.vw, height: c.vh }, deviceScaleFactor: c.dpr,
    isMobile: true, hasTouch: true, userAgent: c.ua,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('[console.error] ' + m.text().slice(0, 160)); });

  await page.goto(`http://127.0.0.1:${PORT}/viewer.html?content=/${MODEL}${c.extra}`,
    { waitUntil: 'domcontentloaded', timeout: 60000 });

  // 等 L0 海报退场或 28s 兜底
  await page.waitForFunction(
    () => { const p = document.getElementById('loadPoster'); return p && p.classList.contains('hidden'); },
    { timeout: 45000 }).catch(() => {});
  await sleep(4000);

  const info = await page.evaluate(() => {
    const el = document.querySelector('canvas');
    const ph = window.__wbPhase || {};
    const q = window.__wbPerfQ || {};
    const sse = window.__wbDiag || {};
    const cx = Math.round(innerWidth / 2), cy = Math.round(innerHeight / 2);
    const stack = document.elementsFromPoint(cx, cy).map((e) => e.id || e.tagName).slice(0, 4);
    return {
      canvas: el ? `${el.width}×${el.height}` : 'NO-CANVAS',
      px: el ? (el.width * el.height / 1e6).toFixed(2) + 'M' : '-',
      renderer: sse.renderer || (window.sse && sse.config && sse.config.renderer) || window.__wbRenderer || '?',
      phase: ph.phase || 'no-__wbPhase',
      revealK: typeof ph.revealK === 'number' ? ph.revealK.toFixed(3) : '?',
      deviceClass: q.deviceClass || '-', posterGuard: q.posterGuard || '-', touchGuard: q.touchGuard || '-',
      baselineGuard: q.baselineGuard || '-',
      centerHit: stack[0] || '-', stack: stack.join('>'),
    };
  });

  console.log(`【${c.key}】${c.name}`);
  console.log(`  canvas 实际像素 : ${info.canvas} = ${info.px}`);
  console.log(`  renderer        : ${info.renderer}`);
  console.log(`  四层            : phase=${info.phase} revealK=${info.revealK}  ${info.phase !== 'off' && info.phase !== 'no-__wbPhase' ? '✅ 在跑' : '❌ 未推进（黑屏判据）'}`);
  console.log(`  治理            : deviceClass=${info.deviceClass} baselineGuard=${info.baselineGuard}`);
  console.log(`  posterGuard=${info.posterGuard} touchGuard=${info.touchGuard}`);
  console.log(`  中心命中栈      : ${info.stack}`);
  console.log(`  JS 错误         : ${errors.length ? errors.slice(0, 3).join(' | ') : '无'}`);
  console.log('');
  await ctx.close();
  return { key: c.key, phase: info.phase, canvas: info.canvas, errs: errors.length };
}

async function main() {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();
  console.log('════ 华为 / 鸿蒙端全链路取证 ════\n');
  const results = [];
  for (const c of CASES) results.push(await runCase(browser, c));
  console.log('════ 结论 ════');
  const byK = Object.fromEntries(results.map((r) => [r.key, r]));
  const ok = (k) => byK[k] && byK[k].phase !== 'off' && byK[k].phase !== 'no-__wbPhase';
  const big = (r) => r && r.canvas && parseInt(r.canvas) > 1000;   // 宽 >1000 ≈ 桌面档未治理
  console.log(`  A ArkWeb 四层推进      : ${ok('A') ? '✅' : '❌'}  phase=${byK.A?.phase}`);
  console.log(`  A ArkWeb 像素已收敛    : ${!big(byK.A) ? '✅（华为治理生效，halved 档）' : '❌（仍为桌面档 4.62M）'}  canvas=${byK.A?.canvas}`);
  console.log(`  B 华为浏览器四层推进   : ${ok('B') ? '✅' : '❌'}  phase=${byK.B?.phase}`);
  console.log(`  C iPhone 基线不受影响  : ${!big(byK.C) ? '✅' : '❌'}  canvas=${byK.C?.canvas}`);
  console.log(`  D 阴性对照维持桌面档   : ${big(byK.D) ? '✅（wbhuawei=0 停用后回 4.62M，证明收敛确由治理所致）' : '❌'}  canvas=${byK.D?.canvas}`);
  await browser.close(); server.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
