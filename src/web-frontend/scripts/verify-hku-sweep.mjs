#!/usr/bin/node
/**
 * #143 香港科技大学扫掠锋面验证（2026-09-30）
 *
 * 目的：m16-wb-octree 改空间交错序入队后，验证 L1 预取阶段是否消除
 *      「相邻块成片浮现 = 锐利扫掠锋面」。出帧序列 + 锋面度量。
 *
 * 判据：
 *   - 序列帧逐列覆盖率差异（左/中/右三列 cov 应同步增长，不应出现左→右推进）
 *   - m16 日志：「空间交错序」字样
 *   - 0 console error
 *
 * 用法：node scripts/verify-hku-sweep.mjs
 */
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8000';
// ★ 用 4-models.ply（22MB lod-meta.json）替代 HKU 150MB——SwiftShader 软渲下 HKU 太慢
//   首帧无法在合理时间出画。4-models 同样走 octree 路径，足以验证交错序入队。
const MODEL = (process.argv.find((a) => a.startsWith('--model='))?.split('=').slice(1).join('='))
  || '/static-models/supersplat/860f2874/meta.json';
const PAGE_URL = `${BASE}/app/supersplat-viewer26/index.html`
  + `?content=${MODEL}&noui=1&aa=0&wb=1`;
const OUT_DIR = resolve('test-artifacts/hku-sweep');
mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: [
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--disk-cache-dir=/dev/null',   // ★ 禁磁盘缓存确保拉新 m16
  ],
});

const errors = [];
try {
  // 预热
  {
    const pw = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await pw.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });
    await sleep(8000);
    await pw.close();
    console.log('[warmup] done');
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
    if (m.text().includes('[wb:octree]')) console.log('  引擎 :', m.text());
  });
  await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded' });

  // 等 m16 触发预取（updateLod 首帧）
  for (let i = 0; i < 30; i++) {
    const s = await page.evaluate(() => window.__wbOctree || null).catch(() => null);
    if (s && s.prefetched > 0) {
      console.log('[m16] prefetched:', s.prefetched, '/', s.totalNodes);
      break;
    }
    await sleep(500);
  }

  // 序列抓帧：每 3s 一张，共 6 张（覆盖 L1 预取到细化收敛）
  for (let i = 1; i <= 6; i++) {
    await sleep(3000);
    const path = `${OUT_DIR}/frame-${String(i).padStart(2, '0')}.png`;
    try {
      await page.screenshot({ path, type: 'png', timeout: 60000 });
    } catch (e) {
      console.log(`  frame ${i}: 截图超时跳过`);
      continue;
    }
    // 计算三列覆盖率（左/中/右各 1/3 宽度内非背景像素比）
    const cov = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      // 读 canvas 像素（WebGL drawing buffer）
      const gl = c.getContext('webgl') || c.getContext('webgl2');
      if (!gl) return null;
      const w = c.width, h = c.height;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const cols = [0, 0, 0];   // 三列亮像素计数
      const total = [0, 0, 0];  // 三列总像素
      const TH = 32;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const lum = (px[idx] * 0.299 + px[idx+1] * 0.587 + px[idx+2] * 0.114) | 0;
          const col = x < w/3 ? 0 : (x < 2*w/3 ? 1 : 2);
          total[col]++;
          if (lum > TH) cols[col]++;
        }
      }
      return {
        left: +(cols[0] / total[0] * 100).toFixed(1),
        mid:  +(cols[1] / total[1] * 100).toFixed(1),
        right:+(cols[2] / total[2] * 100).toFixed(1),
      };
    }).catch(() => null);
    console.log(`  frame ${i}: 左${cov?.left ?? '?'}% 中${cov?.mid ?? '?'}% 右${cov?.right ?? '?'}%`);
  }

  console.log('\n── 判据 ──');
  console.log('console.error 数:', errors.length);
  if (errors.length) errors.slice(0, 5).forEach((e) => console.log('  ', e));
  console.log('出帧目录:', OUT_DIR);
  console.log('判读：左/中/右覆盖率应同步上升（差<15%）；若左→右阶梯明显=扫掠未消除');
} finally {
  await browser.close();
}
