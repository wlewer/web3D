import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';
/**
 * 临时 A/B：L1「灰膜」vs「真彩微尘」（2026-11-24）
 *   A = 默认（grayscale 0.85 + colorMix 0.35）
 *   B = 页面内注入（setPreset L1 去灰 + tierStyle colorMix 0.9），不改后端/档案
 * 用法：MODELS="金环胡蜂,车八岭自然保护区" node scripts/_ab-l1color.mjs
 */
const MODELS = (process.env.MODELS || '金环胡蜂,车八岭自然保护区').split(',').map((s) => s.trim());
const CAP_MS = 900;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

const metrics = (buf) => {
  const png = PNG.sync.read(buf);
  const { width: w, height: h, data } = png;
  let n = 0, lit = 0, sumL = 0, sumS = 0, inner = 0, sumR = 0;
  const cx0 = w / 2, cy0 = h / 2, RR = Math.min(w, h) / 2;
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (w * y + x) << 2;
    const r = data[i], gg = data[i + 1], bb = data[i + 2];
    const l = 0.2126 * r + 0.7152 * gg + 0.0722 * bb;
    g[y * w + x] = l; sumL += l; n++;
    if (l > 12) { const rr = Math.hypot(x - cx0, y - cy0) / RR; lit++; sumR += rr; if (rr < 0.35) inner++; }
    const mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb);
    sumS += mx === 0 ? 0 : (mx - mn) / mx;
  }
  let ls = 0, lq = 0, m = 0, ed = 0;
  for (let y = 3; y < h - 3; y += 3) for (let x = 3; x < w - 3; x += 3) {
    const c = g[y * w + x], l4 = g[y * w + x - 3], r4 = g[y * w + x + 3], u4 = g[(y - 3) * w + x], d4 = g[(y + 3) * w + x];
    const lap = 4 * c - l4 - r4 - u4 - d4; ls += lap; lq += lap * lap; m++;
    if (Math.abs(r4 - l4) + Math.abs(d4 - u4) > 24) ed++;
  }
  const mean = ls / Math.max(1, m);
  return { lit: +(lit / n).toFixed(3), innerShare: lit ? +(inner / lit).toFixed(2) : 0, meanR: lit ? +(sumR / lit).toFixed(2) : 0, luma: +(sumL / n).toFixed(1), sat: +(sumS / n).toFixed(3), sharp: +(lq / Math.max(1, m) - mean * mean).toFixed(0), edge: +(ed / Math.max(1, m)).toFixed(3) };
};

async function run(name, variant) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 100)));
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(3500);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(name)) { card = c; break; }
  if (!card) { await ctx.close(); return { name, variant, skip: 'card_not_found' }; }
  await card.click();
  let f = null;
  for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  if (!f) { await ctx.close(); return { name, variant, skip: 'no_iframe', errs }; }
  let out = null, applied = null, phaseSeen = '';
  for (let i = 0; i < 120; i++) {
    await p.waitForTimeout(120);
    const st = await f.evaluate((vb) => {
      const m = /wb-l(\d)/.exec(document.body.className || '');
      const ph = m ? 'L' + m[1] : '';
      if (vb === 'B' && ph === 'L1') {
        try { window.__wbStageLook && window.__wbStageLook.setPreset && window.__wbStageLook.setPreset('L1', 'saturate(1.06) brightness(1.06)'); } catch (e) { }
        try { window.__wbSkeleton && window.__wbSkeleton.setTierStyle && window.__wbSkeleton.setTierStyle({ L1: { colorMix: 0.9 } }); } catch (e) { }
        try { window.__wbOctreeFx && window.__wbOctreeFx.setTierStyle && window.__wbOctreeFx.setTierStyle({ L1: { colorMix: 0.9 } }); } catch (e) { }
      }
      return { ph, look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state().grade : null };
    }, variant).catch(() => null);
    if (!st) continue;
    if (st.ph === 'L1' && phaseSeen !== 'L1') { phaseSeen = 'L1'; applied = st.look; }
    if (st.ph !== 'L1' && phaseSeen === 'L1' && !out) break;
    if (st.ph === 'L1') {
      await p.waitForTimeout(CAP_MS);
      const box = await p.locator('iframe').last().boundingBox();
      const buf = await p.screenshot({ clip: { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } }).catch(() => null);
      if (buf) {
        fs.writeFileSync(`scripts/_ab-l1-${variant}-${name}.png`, buf);
        const look = await f.evaluate(() => ({ grade: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state().grade : null, canvas: (document.getElementById('application-canvas') || {}).style ? document.getElementById('application-canvas').style.filter : null, tierSkel: window.__wbSkeleton && window.__wbSkeleton.tierStyle ? window.__wbSkeleton.tierStyle() : null, tierOct: window.__wbOctreeFx && window.__wbOctreeFx.tierStyle ? window.__wbOctreeFx.tierStyle() : null })).catch(() => null);
        out = { ...metrics(buf), look };
      }
      break;
    }
  }
  await ctx.close();
  return { name, variant, applied, out, errs: errs.slice(0, 2) };
}

for (const m of MODELS) {
  for (const v of ['A', 'B']) {
    const r = await run(m, v);
    console.log('AB', JSON.stringify(r));
  }
}
await b.close();
