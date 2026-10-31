#!/usr/bin/env node
/**
 * _verify-mobile-path.mjs — 手机端 viewer 渲染路径取证件（真实浏览器）
 *
 * 用法： node scripts/_verify-mobile-path.mjs
 *
 * 【为什么这么设计：避开两个假绿陷阱】
 *
 * 陷阱一：等 headless 环境去"碰巧跑出 WebGPU"来证明问题存在 —— 不可靠。
 *   headless Chromium 通常压根没有 navigator.gpu，于是**无论改不改**都落在 WebGL，
 *   取证一律全绿，等于没测。⇒ 不能拿 deviceType 当唯一判据。
 *
 * 陷阱二：只测"不带参数"这一种情况。那只证明了默认值，证明不了「URL 语义确实反过来了」。
 *
 * 本脚本的做法 = **控制组对照**：同一页面开三组 URL，读取**运行期真实写入**
 * window.sse.config.renderer 的值（这是 Page → 引擎的唯一入口，不依赖 GPU 有没有）：
 *     A 组：不带任何参数      ⇒ 期望 webgl   ← 本次修复的核心：默认值反转
 *     B 组：显式 ?webgpu      ⇒ 期望 webgpu  ← 证明 URL 语义确实反过来了（不只是"永远是 webgl"）
 *     C 组：旧写法 ?webgl=1   ⇒ 期望 webgl   ← 向后兼容：排查用老参数不应失效
 * 只有 A/C 为 webgl **且** B 为 webgpu，才算真正验证通过了&mdash;&mdash;
 * 三者全为 webgl 说明压根没生效（假绿），三者全为 webgpu 则说明方向反了。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream', '.ply': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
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

const PORT = 8137;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const BASE = `http://127.0.0.1:${PORT}/viewer.html?content=models/butterfly.spz`;
const CASES = [
  { name: 'A 不带参数（默认）', url: BASE, expect: 'webgl' },
  { name: 'B 显式 ?webgpu', url: BASE + '&webgpu', expect: 'webgpu' },
  { name: 'C 旧写法 ?webgl=1（兼容）', url: BASE + '&webgl=1', expect: 'webgl' },
];

let failed = 0;
const browser = await chromium.launch();

try {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },      // iPhone 14 尺寸
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });

  for (const c of CASES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(c.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForFunction('window.sse && window.sse.config && window.sse.config.renderer', { timeout: 20000 })
      .catch(() => {});
    const got = await page.evaluate(() => (window.sse && window.sse.config) ? window.sse.config.renderer : null);
    const ok = got === c.expect;
    if (!ok) failed++;
    console.log(`  ${ok ? '✅' : '❌'} ${c.name.padEnd(26)} renderer=${got}  (期望 ${c.expect})`);
    if (errors.length) console.log(`     ⚠ console.error ${errors.length} 条：${errors.slice(0, 2).join(' | ').slice(0, 160)}`);
    await page.close();
  }

  // ④ 四层是否真的推进（整条链路的活证据，不带入 failed——headless 环境限制需人工判读）
  console.log('\n④ 四层渐进是否真的推进（辅助判读）');
  {
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 45000 });
    try {
      await page.waitForFunction(
        () => window.__wbPhase && window.__wbPhase.phase && window.__wbPhase.phase !== 'off',
        { timeout: 60000 });
      const s = await page.evaluate(() => ({ p: window.__wbPhase.phase, k: window.__wbPhase.revealK }));
      console.log(`  ✅ __wbPhase 已脱离 off：phase=${s.p} revealK=${typeof s.k === 'number' ? s.k.toFixed(3) : s.k}`);
    } catch (e) {
      const s = await page.evaluate(() => (window.__wbPhase
        ? { p: window.__wbPhase.phase, k: window.__wbPhase.revealK } : null));
      console.log(`  ⚠ 60s 内 __wbPhase 未脱离 off（实测 ${s ? JSON.stringify(s) : 'null'}）`);
      console.log('    headless SwiftShader 下加载/解码极慢属常态，此处不作为失败项；');
      console.log('    真机应结合 window.__wbDiag.fourLayer 与 m19 汇总日志判读。');
    }
    const diag = await page.evaluate(() => window.__wbDiag || null);
    if (diag) console.log(`    __wbDiag: ${JSON.stringify(diag).slice(0, 220)}`);
    if (errs.length) console.log(`    console.error(${errs.length}): ${errs.slice(0, 3).join(' | ').slice(0, 200)}`);
    await page.close();
  }

  // 附：看看 headless 环境是否支持 WebGPU（用于判断上面 B 组结果的可信度）
  const probe = await ctx.newPage();
  await probe.goto('about:blank');
  const hasGpu = await probe.evaluate(() => !!navigator.gpu);
  console.log(`\n  环境探针：navigator.gpu = ${hasGpu}` +
    (hasGpu ? '（B 组 webgpu 结果可信）'
            : '（headless 无 GPU ⇒ deviceType 类判据会假绿，本脚本改用 sse.config.renderer 正是为此）'));
  await probe.close();
} finally {
  await browser.close();
  server.close();
}

console.log('');
if (failed > 0) { console.error(`[verify-mobile-path] ❌ ${failed}/${CASES.length} 组不符`); process.exit(1); }
console.log('[verify-mobile-path] ✅ 三组对照全部符合：默认 WebGL、显式 ?webgpu 可切、旧 ?webgl 仍兼容');
