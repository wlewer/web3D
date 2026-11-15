#!/usr/bin/env node
/**
 * 官网入口探针（/showcase → 点开模型 → 真实 viewer26 渲染路径）
 * ---------------------------------------------------------------------------
 * 为什么这样测：直接拼 ?content= 参数会绕过官网的相机/设置/海报/路由逻辑，
 * 测出来的不是用户真实看到的路径（用户已指出这一点）。
 *
 * 本探针按真实用户操作：
 *   ① 打开 http://localhost:5173/showcase
 *   ② 按徽标筛选（LOD / SOG / STREAM …）点开一张卡片
 *   ③ 等 iframe 里**画面真正出现**（覆盖率 > 阈值），记录"点击→首帧可见"耗时
 *   ④ 读 iframe 内 window.__wbLodRoute（渲染器路由：webgl / webgpu）
 *   ⑤ 测 iframe 内帧率、亮度/覆盖率/梯度，并截图
 *
 * 用法：
 *   HEADFUL=1 node scripts/probe-showcase-viewer.mjs
 *   HEADFUL=1 BADGE=LOD node scripts/probe-showcase-viewer.mjs
 *   HEADFUL=1 BADGE=SOG node scripts/probe-showcase-viewer.mjs
 *   HEADFUL=1 CARD="画展" node scripts/probe-showcase-viewer.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { decodePng, imageStats } from './lib/png.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const BADGE = process.env.BADGE || 'LOD';
const CARD = process.env.CARD || '';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const READY_COV = Number(process.env.READY_COV || 0.05);
const MAX_WAIT = Number(process.env.MAX_WAIT || 120_000);
const SAMPLE_MS = Number(process.env.SAMPLE_MS || 3000);

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: null });
const errs = [];
page.on('pageerror', (e) => errs.push('PE: ' + String(e).slice(0, 160)));

await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
// 等画廊渲染出卡片
await page.waitForFunction((b) => (document.body.innerText || '').includes(b), BADGE, { timeout: 60_000, polling: 300 }).catch(() => {});
await new Promise((r) => setTimeout(r, 3000));

// ② 点开卡片（多候选重试：按文本长度取最内层，依次尝试直到 iframe 出画面）
const candidates = await page.evaluate(({ badge, card }) => {
  const nodes = Array.from(document.querySelectorAll('div,li,article,section'));
  const cands = nodes.filter((el) => {
    const t = el.innerText || '';
    return t.length < 260 && (card ? t.includes(card) : t.includes(badge)) && el.querySelector('img');
  });
  cands.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  // 返回前 3 张（名称 + 序号），点击由调用方按序号执行
  return cands.slice(0, 3).map((el, i) => ({ i, txt: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60) }));
}, { badge: BADGE, card: CARD });

const clickAt = (idx) => page.evaluate(({ badge, card, idx: k }) => {
  const nodes = Array.from(document.querySelectorAll('div,li,article,section'));
  const cands = nodes.filter((el) => {
    const t = el.innerText || '';
    return t.length < 260 && (card ? t.includes(card) : t.includes(badge)) && el.querySelector('img');
  });
  cands.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  const el = cands[k];
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  el.querySelector('img').click();
  return (el.innerText || '').replace(/\s+/g, ' ').slice(0, 80);
}, { badge: BADGE, card: CARD, idx });

let clickInfo = null;
let frame = null;
let readyMs = null;
let cov = 0;
console.log('候选卡片:', JSON.stringify(candidates));

/** 用真实截图判断画面是否出现（PlayCanvas/WebGPU 的 canvas 不能用 drawImage 回读） */
const covInFrame = async (fr) => {
  try {
    const el = await page.$('iframe');
    if (!el) return 0;
    const buf = await el.screenshot({ type: 'png' });
    const st = imageStats(decodePng(buf));
    return st.coverage;
  } catch { return 0; }
};

for (const cand of candidates) {
  clickInfo = await clickAt(cand.i);
  const tClick = Date.now();
  const deadline = Date.now() + Math.min(MAX_WAIT, 60_000);
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 700));
    const f = page.frames().find((fr) => fr.url().includes('supersplat-viewer26'));
    if (!f) continue;
    frame = f;
    cov = await covInFrame(f);
    if (cov > READY_COV) { readyMs = Date.now() - tClick; break; }
  }
  if (readyMs != null) { console.log(`采用卡片: ${clickInfo}`); break; }
  console.log(`卡片「${cand.txt}」未出画面（覆盖率 ${(cov * 100).toFixed(1)}%），试下一张…`);
  // 返回画廊重试
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await new Promise((r) => setTimeout(r, 3000));
}
need(clickInfo != null, `官网上没找到含「${CARD || BADGE}」的模型卡片`);
if (frame && readyMs == null) need(false, `iframe 已加载但 ${MAX_WAIT}ms 内画面未出现（最后覆盖率 ${(cov * 100).toFixed(1)}%）`);

// ④ 渲染器路由 + ⑤ 指标
let route = null;
let metrics = null;
if (frame && readyMs != null) {
  route = await frame.evaluate(() => window.__wbLodRoute ?? null).catch(() => null);
  {
    const el = await page.$('iframe');
    const buf = await el.screenshot({ type: 'png' });
    const img = decodePng(buf);
    const st = imageStats(img);
    // 帧率：在 iframe 内用 rAF 计数
    const fps = await frame.evaluate(async (ms) => {
      const n = await new Promise((res) => {
        let k = 0; const t1 = performance.now();
        const tick = () => { k += 1; if (performance.now() - t1 < ms) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
        requestAnimationFrame(tick);
      });
      return n;
    }, SAMPLE_MS).catch(() => 0);
    metrics = { fps: +fps.toFixed(1), luma: st.luma, coverage: st.coverage, grad: st.grad, size: [st.width, st.height], rgb: st.rgb };
  }
}

const shot = resolve(OUT, `showcase-${BADGE}-${Date.now()}.png`);
await page.screenshot({ path: shot });
await browser.close();

console.log(`渲染器路由: ${JSON.stringify(route)}`);
if (metrics) console.log(`首帧可见: ${readyMs}ms · 画布 ${metrics.size.join('×')} · fps≈${metrics.fps} · 亮度 ${metrics.luma} · 覆盖 ${(metrics.coverage * 100).toFixed(1)}% · 梯度 ${metrics.grad}`);
if (errs.length) console.log(`页面错误: ${errs.slice(0, 2).join(' | ')}`);

need(!!route, 'iframe 内没有 window.__wbLodRoute（无法确认渲染器路由）');
need(route?.isLod ? route?.renderer === 'webgpu' : true, `LOD 内容应走 webgpu，实际 ${route?.renderer}`);
need(metrics && metrics.coverage >= 0.05, `画面覆盖不足（${metrics ? (metrics.coverage * 100).toFixed(1) : '?'}%）`);
need(!errs.length, `页面错误 ${errs.length} 条`);

const rec = { badge: BADGE, card: CARD, clickInfo, route, readyMs, metrics, errs, fails, shot };
writeFileSync(resolve(OUT, `showcase-${BADGE}-${Date.now()}.json`), JSON.stringify(rec, null, 2));

if (fails.length) { console.error(`\n✗ ${fails.length} 项：`); for (const f of fails) console.error('  -', f); process.exit(1); }
console.log(`\n✓ 官网入口通过：${BADGE} 卡片 → ${route?.isLod ? 'LOD 流式(webgpu)' : '普通(webgl)'} · 首帧 ${readyMs}ms · fps ${metrics.fps} · 覆盖 ${(metrics.coverage * 100).toFixed(1)}%`);
