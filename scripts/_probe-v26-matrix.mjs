import { chromium } from 'playwright';
import { PNG } from 'pngjs';
/**
 * viewer26 稳定性/观感矩阵（2026-11-23）。只测 viewer26（/showcase 弹窗）。
 * 每个样本：海报揭幕用时、是否到达 L4、L1 亮度/覆盖、暗窗时长、L4 是否中性（filter=none）、
 * 控制台错误；最后做一次「开A→关→开B→关→再开A」的切换稳定性检查。
 * 用法：node scripts/_probe-v26-matrix.mjs
 */
const MODELS = (process.env.MODELS || '切叶蜂,车八岭吊桥清涧,车八岭滚水坝,雅鹿展台').split(',').map((s) => s.trim()).filter(Boolean);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const results = [];

async function measure(name) {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  p.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /GL_INVALID|zero size|compile error/i.test(t)) errs.push(t.slice(0, 160)); });
  const t0 = Date.now();
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4000);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) {
    const txt = await c.innerText().catch(() => '');
    if (txt.includes(name)) { card = c; break; }
  }
  for (let i = 0; i < 40 && !card; i++) {
    await p.mouse.wheel(0, 2500); await p.waitForTimeout(500);
    for (const c of await p.locator('.showcase-card').all()) {
      const txt = await c.innerText().catch(() => '');
      if (txt.includes(name)) { card = c; break; }
    }
  }
  if (!card) { await ctx.close(); return { name, skip: 'card_not_found' }; }
  await card.click();
  let f = null;
  for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  if (!f) { await ctx.close(); return { name, skip: 'no_iframe', errs }; }
  // 海报揭幕
  let liftedAt = null;
  for (let i = 0; i < 180; i++) {
    await p.waitForTimeout(500);
    const gone = await p.evaluate(() => {
      const ps = [...document.querySelectorAll('.sg-modal-poster')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      return ps.length === 0 || ps.every((e) => String(e.className).includes('fading') || getComputedStyle(e).opacity === '0');
    }).catch(() => false);
    if (gone) { liftedAt = (Date.now() - t0) / 1000; break; }
  }
  const box = await p.locator('iframe').last().boundingBox();
  const clip = box ? { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } : null;
  const lumaOf = (buf) => {
    const png = PNG.sync.read(buf); let s = 0, n = 0, hit = 0;
    for (let y = 0; y < png.height; y += 8) for (let x = 0; x < png.width; x += 8) {
      const i = (png.width * y + x) << 2;
      const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
      s += l; n++; if (l > 12) hit++;
    }
    return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) };
  };
  const seen = new Set(); let l4At = null; let l1 = null; let neutralL4 = null; let series = [];
  const tLift = Date.now();
  for (let i = 0; i < 40; i++) {
    await p.waitForTimeout(700);
    const st = await f.evaluate(() => {
      const cv = document.querySelector('canvas');
      return { cls: document.body.className, filter: (cv && cv.style.filter) || '' };
    }).catch(() => null);
    if (!st) continue;
    for (const m of (st.cls || '').match(/wb-l\d/g) || []) seen.add(m);
    if (st.cls.includes('wb-l1') && !l1 && clip) l1 = lumaOf(await p.screenshot({ clip }).catch(() => Buffer.alloc(0)));
    if (clip) {
      const m = lumaOf(await p.screenshot({ clip }).catch(() => Buffer.alloc(0)));
      series.push({ cls: st.cls, luma: m.luma });
    }
    if (st.cls.includes('wb-l4') && !l4At) {
      l4At = (Date.now() - tLift) / 1000;
      // ★ 2026-11-23：L4 有 700ms CSS transition（m33 grade → 空）⇒ 必须等 ≥1s 再读，
      //   否则会把过渡中的 L3 滤镜误判成"L4 非中性"（踩过一次）。
      await p.waitForTimeout(1200);
      const f2 = await f.evaluate(() => { const cv = document.querySelector('canvas'); return (cv && cv.style.filter) || ''; }).catch(() => '');
      neutralL4 = f2 === 'none' || f2 === '';
      break;
    }
  }
  // ★ 2026-11-23：暗窗必须相对该模型**终态**亮度判（切叶蜂 L4 自身只有 17.9，
  //   绝对阈值会把它误判成“黑屏”）。先收样本，再按 L4 亮度算相对暗窗。
  const l4Samples = series.filter((x) => /wb-l4/.test(x.cls));
  const finalLuma = l4Samples.length ? l4Samples[l4Samples.length - 1].luma : null;
  let darkMax = 0, run = 0;
  if (finalLuma != null) {
    const floor = Math.max(8, finalLuma * 0.30);
    for (const x of series) {
      if (x.luma < floor) { run += 0.7; darkMax = Math.max(darkMax, run); } else { run = 0; }
    }
  }
  const modes = await f.evaluate(() => ({
    effects: window.__wbEffects ? { applied: window.__wbEffects.applied, src: window.__wbEffects.source } : null,
    skel: window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state().phase : null,
    oct: window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state().phase : null,
  })).catch(() => ({}));
  await ctx.close();
  return {
    name, liftedAt, l4At, l1, finalLuma, darkMax: +darkMax.toFixed(1), neutralL4,
    seen: [...seen].sort().join(','), modes, errs: errs.slice(0, 3),
  };
}

for (const n of MODELS) {
  const r = await measure(n);
  results.push(r);
  console.log('RESULT', JSON.stringify(r));
}

// 切换稳定性：连开关 3 次（同一会话）
let switchErrs = 0;
try {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  p.on('pageerror', () => { switchErrs += 1; });
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(3500);
  for (let k = 0; k < 3; k++) {
    const c = p.locator('.showcase-card').nth(k % 2);
    if (!(await c.count())) break;
    await c.click();
    for (let i = 0; i < 120; i++) { await p.waitForTimeout(250); if (p.frames().some((fr) => /supersplat-viewer26/.test(fr.url()))) break; }
    await p.waitForTimeout(2500);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(1200);
  }
  await ctx.close();
} catch { switchErrs += 1; }

const fails = results.filter((r) => r.skip ||
  !!r.errs?.length || r.l4At == null || (r.darkMax || 0) > 3 || r.neutralL4 === false ||
  !String(r.seen || '').includes('wb-l4'));
console.log('SWITCH errors =', switchErrs);
console.log(`MATRIX ${results.length - fails.length}/${results.length} ok；fails=`, fails.map((f) => f.name));
await b.close();
process.exit(fails.length === 0 && switchErrs === 0 ? 0 : 1);
