#!/usr/bin/node
/**
 * demo（Spark LOD Demo）L2 纯薄膜 · 当前真实出帧（三重对照用）
 *
 * verify-dust-quality.mjs 对 butterfly 这种小模型会因渐进过快漏掉纯薄膜窗口、
 * 抓到「已上色终态」帧（本次实测 coloredPct=28.2%）。本脚本用更慢的渐进速度 +
 * 纯薄膜门控（ramp.k 低位且未上色）专门抓 demo 当前真实的 L2 微尘帧，
 * 供与引擎帧同口径（dust-metrics）对比。
 *
 * 用法：
 *   node src/web-frontend/scripts/verify-demo-dust.mjs
 *   node src/web-frontend/scripts/verify-demo-dust.mjs --url=http://localhost:5173/models/butterfly.spz
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const OUT_DIR = resolve('test-artifacts');
mkdirSync(OUT_DIR, { recursive: true });
const URL_ARG = (process.argv.find((a) => a.startsWith('--url='))?.split('=').slice(1).join('='))
  || 'http://localhost:5173/models/butterfly.spz';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function grabPNG(page, path) {
  const dataUrl = await page.evaluate(() => new Promise((res) => {
    const cv = document.querySelector('canvas');
    if (!cv) return res(null);
    requestAnimationFrame(() => {
      const off = document.createElement('canvas');
      off.width = cv.width; off.height = cv.height;
      const ctx = off.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(cv, 0, 0);
      res(off.toDataURL('image/png'));
    });
  }));
  if (!dataUrl) return false;
  writeFileSync(path, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return true;
}

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
  // ★ 更慢渐进（0.08×），放大纯薄膜窗口，避免漏采
  await page.evaluate(() => localStorage.setItem('wb:progressive-speed', '0.08'));
  await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.deleteDatabase('wb-sil-cache');
    r.onsuccess = r.onerror = r.onblocked = () => res(null);
  }));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox').first().fill(URL_ARG);
  await page.getByText('重新加载').first().click();

  console.log('\n── demo 纯薄膜追踪 ──');
  let shotL2 = false, shotFinal = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 180_000) {
    const s = await page.evaluate(() => ({
      ramp: window.__wbRamp ?? null,
      fill: window.__wbFill ?? null,
      silMs: window.__silMs ?? null,
    })).catch(() => null);
    if (!s) { await sleep(100); continue; }
    const k = s.ramp?.k ?? 0;
    const fk = s.fill?.k ?? 0;
    const done = s.ramp?.done ?? false;
    // ★ 纯薄膜：ramp 刚起步（k<0.15）且填充未展开（fk<0.1）
    if (!shotL2 && s.silMs != null && k < 0.15 && fk < 0.1) {
      shotL2 = true;
      await sleep(80);
      const okG = await grabPNG(page, resolve(OUT_DIR, 'dust-demo-L2.png'));
      console.log(`  ✅ demo L2 纯薄膜 captured=${okG} (ramp.k=${k.toFixed(3)} fill.k=${fk.toFixed(3)})`);
    }
    if (done && !shotFinal) {
      shotFinal = true;
      await sleep(500);
      await grabPNG(page, resolve(OUT_DIR, 'dust-demo-final.png'));
      console.log('  ✅ demo 终态 captured');
      break;
    }
    await sleep(100);
  }
  if (!shotL2) console.log('  ⚠️ 未捕获 demo 纯薄膜帧（门控未满足）');
  const fatal = errs.filter((e) => !/favicon|AbortError|加载已中止/.test(e));
  console.log(fatal.length === 0 ? '✅ demo 出帧完成（无 console error）' : `⚠️ ${fatal.length} 条 error`);
  await browser.close();
  process.exit(shotL2 ? 0 : 3);
} catch (e) {
  console.error('FATAL', e);
  await browser.close();
  process.exit(9);
}
