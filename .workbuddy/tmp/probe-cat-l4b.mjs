// 猫 PLY：L3/L4 全程取证（用户投诉「到第四层后等 6 秒、画面偏暗、头部先写实」）
// ★ 抓帧必须走「页面内 rAF + drawImage → toDataURL」：GPU 满载时 Playwright 自身截屏会超时。
// 用法：BASE_URL=http://localhost:519x node probe-cat-l4b.mjs
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5190';
const MODEL = process.env.MODEL ?? '小猫 47M';
const SPEED = process.env.SPEED ?? '0.5';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

/** 页面内抓帧器（与 PSS 采样器同源思路：必须在 rAF 内读 WebGL canvas） */
const GRABBER = () => {
  const w = window;
  w.__wbShots = {};
  w.__wbShotReq = null;
  const grab = () => {
    const src = document.querySelector('canvas');
    if (!src || !src.width) return null;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  };
  const loop = () => {
    const tag = w.__wbShotReq;
    if (tag) {
      w.__wbShotReq = null;
      try { w.__wbShots[tag] = grab(); } catch (e) { w.__wbShots[tag] = 'ERR:' + String(e); }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

// ★ 抓帧器必须在**页面加载后**注册：initScript 的 rAF 排在 three.js 渲染之前，
//   读到的是已清空的绘制缓冲 ⇒ 全黑帧（首版实测 5 帧字节数完全相同）。
await page.evaluate(GRABBER);
await page.addInitScript((spd) => { try { localStorage.setItem('wb:progressive-speed', spd); } catch { /* ignore */ } }, SPEED);

await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const t0 = Date.now();
// ★ 模型列表是异步渲染的：先等卡片出现再滚入视口点击（此前直接 click 会 30s 超时）
const item = page.getByText(MODEL).first();
  await item.waitFor({ state: 'attached', timeout: 60_000 });
  await item.scrollIntoViewIfNeeded().catch(() => {});
  await item.click({ timeout: 30_000 });

const seq = [];
let shots = 0;
const SHOT_AT = [0.1, 0.3, 0.5, 0.7, 0.9];
const grabAt = async (tag) => {
  await page.evaluate((tv) => { window.__wbShotReq = tv; }, tag);
  await page.waitForTimeout(160);
};

while (Date.now() - t0 < 70_000) {
  const s = await page.evaluate(() => ({
    ramp: window.__wbRamp ? { k: +(window.__wbRamp.k ?? 0).toFixed(3), n: window.__wbRamp.n, done: !!window.__wbRamp.done } : null,
    tone: window.__wbTone ?? null,
    fill: window.__wbFill ? { n: window.__wbFill.n, count: window.__wbFill.count, sk: window.__wbFill.sk } : null,
    silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
  }));
  seq.push({ t: Date.now() - t0, ...s });
  const k = s.ramp?.k ?? null;
  if (k != null && shots < SHOT_AT.length && k >= SHOT_AT[shots]) {
    const tag = `catL4-k${String(Math.round(SHOT_AT[shots] * 100)).padStart(3, '0')}`;
    await grabAt(tag);
    console.log(`  📸 ${tag}  t=${((Date.now() - t0) / 1000).toFixed(2)}s  k=${k}  tone=${s.tone?.tone ?? '-'}`);
    shots += 1;
  }
  if (s.ramp?.done) {
    await page.waitForTimeout(600);
    await grabAt('catL4-final');
    break;
  }
  await page.waitForTimeout(180);
}

const shotsOut = await page.evaluate(() => window.__wbShots ?? {});
for (const [tag, url] of Object.entries(shotsOut)) {
  if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) { console.log(`  ⚠ ${tag} 抓帧失败: ${String(url).slice(0, 80)}`); continue; }
  writeFileSync(resolve(OUT, `${tag}.png`), Buffer.from(url.split(',')[1], 'base64'));
}
writeFileSync(resolve(OUT, 'cat-l4-timeline.json'), JSON.stringify({ seq, errs }, null, 0));

console.log('\n   t(s)   ramp.k  tone  tone.p   el/span(ms)     fill.n/count        silMs');
let prevTone = null;
seq.forEach((x) => {
  const tone = x.tone ?? {};
  const stuck = prevTone != null && tone.tone != null && Math.abs(tone.tone - prevTone) < 1e-6;
  if (tone.tone != null) prevTone = tone.tone;
  if (x.t % 1 < 0.3 || stuck) {
    console.log(
      `  ${String((x.t / 1000).toFixed(2)).padStart(6)}  ${String(x.ramp?.k ?? '-').padStart(6)}  ${String(tone.tone ?? '-').padStart(5)} ${String(tone.p ?? '-').padStart(6)}  ${String((tone.el ?? '-') + '/' + (tone.span ?? '-')).padStart(13)}  ${String((x.fill?.n ?? '-') + '/' + (x.fill?.count ?? '-')).padStart(18)}  ${String(x.silMs ?? '-').padStart(6)}${stuck ? '  ⏸tone停' : ''}`,
    );
  }
});
console.log('\n  console errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
