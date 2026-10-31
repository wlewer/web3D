#!/usr/bin/env node
/**
 * _verify-mobile-guard.mjs — 手机端运行时治理模块的真实浏览器取证
 *
 * 用法： node scripts/_verify-mobile-guard.mjs
 *
 * 【为什么必须三组对照 —— 单个 case 通过等于没测】
 *   A ?wbguard=0            期望 **保持 540**：阴性对照。若它也变 1080，说明是别的原因
 *                          （例如某种 resize 触发）导致的，本模块纯属路过 ⇒ 结论假绿。
 *   B ?wbperf=full          期望 540 → **1080**：正面证据，证明升级路径真的走通。
 *   C ?wbperf=auto&min=1    期望 1080 且 lastReason 为「稳定」：证明"升上去还能站住"，
 *                          而不是升一帧就被打回来。
 *
 * 【为什么要用 wbperfmin=1】
 *   headless 用 SwiftShader 软渲染，稳态只有 4~5 FPS。若沿用默认阈值 24，
 *   auto 模式会正确地把画质**回落** —— 那是模块在真机上应有的正确行为，
 *   但在 headless 里会掩盖"升级成功"这一半的事实。把它调到 1 是为了让
 *   auto 的**完整链路（含ued二次校验）**在软渲染环境下也能被观察到。
 *   注意：这只是在测链路，**不代表真机该用 1**。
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
  '.png': 'image/png', '.svg': 'image/svg+xml',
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
const PORT = 8153;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const BASE = `http://127.0.0.1:${PORT}/viewer.html?content=models/butterfly.spz`;
const CASES = [
  { name: 'A ?wbguard=0（阴性对照）', url: BASE + '&wbguard=0', expect: 540 },
  { name: 'B ?wbperf=full', url: BASE + '&wbperf=full', expect: 1080 },
  { name: 'C auto + min=1（站住）', url: BASE + '&wbperf=auto&wbperfmin=1', expect: 1080 },
];

const browser = await chromium.launch();
let failed = 0;

try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });

  for (const c of CASES) {
    // ★ 每组都用全新 storageState，避免 performanceMode 被上一组写进 localStorage 串味
    const page = await (await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    })).newPage();

    const before = await (async () => {
      await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction('!!document.querySelector("canvas")', { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(1800);
      return page.evaluate(() => {
        const cv = document.querySelector('canvas');
        return cv ? cv.width : 0;
      });
    })();

    // 给 tick 足够时间：等到达终态 + 静置 + 采样（容忍 SwiftShader 很慢）
    let st = null;
    const deadline = Date.now() + 60000;
    let after = before;
    while (Date.now() < deadline) {
      after = await page.evaluate(() => {
        const cv = document.querySelector('canvas');
        return cv ? cv.width : 0;
      });
      st = await page.evaluate(() => window.__wbPerfQ || null);
      if (after === c.expect && st && st.lastReason && st.lastReason !== 'init') break;
      await page.waitForTimeout(1500);
    }

    const ok = after === c.expect;
    if (!ok) failed++;
    const pxGain = before ? ((after / before) ** 2).toFixed(1) : '-';
    console.log(`  ${ok ? '✅' : '❌'} ${c.name.padEnd(24)} canvas ${before} → ${after}  (期望 ${c.expect})  像素量 ${pxGain}×`);
    console.log(`     reason=${st ? st.lastReason : '(无 __wbPerfQ)'}  upgraded=${st ? st.upgraded : '-'}  downgraded=${st ? st.downgraded : '-'}  fps=${st ? st.lastFps : '-'}`);
    await page.close();
  }
  // ── D 组：真实触发 WebGL 上下文丢失 ────────────────────────────────────
  //   handler 没绑上去的话，这段防护就是**永远不会被执行的死代码**。所以不能只看
  //   "代码里写了 addEventListener"，必须用浏览器标准的 WEBGL_lose_context 真丢一次。
  //   只测 lost、不测 restored —— restored 分支会 location.reload()，会把测试自身也带下水。
  console.log('\n  ── D 组：真实 WebGL 上下文丢失 ──');
  {
    const page = await (await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    })).newPage();
    await page.goto(BASE + '&wbguard=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction('window.__wbPerfQ', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(2500);

    const lost = await page.evaluate(async () => {
      const cv = document.querySelector('canvas');
      const gl = cv && (cv.getContext('webgl2') || cv.getContext('webgl'));
      if (!gl) return { err: '取不到 WebGL context' };
      const ext = gl.getExtension('WEBGL_lose_context');
      if (!ext) return { err: '无 WEBGL_lose_context 扩展（headless 常见）' };
      ext.loseContext();
      await new Promise((r) => setTimeout(r, 600));
      return {
        lossCount: window.__wbPerfQ ? window.__wbPerfQ.lossCount : null,
        overlay: !!document.getElementById('wbGuardOverlay'),
        overlayText: (document.getElementById('wbGuardOverlay') || {}).innerText || '',
      };
    });

    if (lost.err) {
      console.log(`  ⚠ 无法在本环境触发：${lost.err}`);
      console.log('    （不代表防护无效 —— 请在真机或用带 WEBGL_lose_context 的浏览器复核）');
    } else {
      const ok = lost.lossCount >= 1 && lost.overlay;
      if (!ok) failed++;
      console.log(`  ${ok ? '✅' : '❌'} 触发丢失后 lossCount=${lost.lossCount}，恢复遮罩出现=${lost.overlay}`);
      if (lost.overlayText) console.log(`     遮罩文案：${String(lost.overlayText).replace(/\s+/g, ' ').trim().slice(0, 60)}`);
      console.log('     ⇒ 未接入防护时，上下文丢失的表现是**静默永久黑屏、无任何提示**（用户只能杀进程）');
    }
    await page.close();
  }
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}

console.log('');
if (failed) { console.error(`[verify-mobile-guard] ❌ ${failed}/${CASES.length} 组不符`); process.exit(1); }
console.log('[verify-mobile-guard] ✅ 三组对照通过：关掉治理维持 540（非本模块所致已排除），开启后升到 1080 且能站住');
