#!/usr/bin/env node
/** 验证非 LOD（quad/m15）模型的 L1→L2→L4 四层相位没被破坏 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase?_wbv=20261119h', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const cards = await p.locator('.showcase-card').all();
const titles = [];
for (const c of cards) titles.push((await c.innerText()).replace(/\s+/g, ' '));
const idx = titles.findIndex((t) => /数学之美/.test(t));
if (idx < 0) { console.log('❌ 未找到 SOG 模型'); await b.close(); process.exit(1); }
console.log('打开', titles[idx]);
await cards[idx].click();
await p.waitForTimeout(4000);
const f = p.frames().find((fr) => fr !== p.mainFrame());
const seen = new Set();
let last = '';
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(120);
  let st;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbSkeleton?.state?.() ?? null;
      return s ? { phase: s.phase, count: s.count, skelK: s.skelK, skelRatio: +Number(s.skelRatio).toFixed(3), skelScale: +Number(s.skelScale).toFixed(3), cm: +Number(s.colorMix).toFixed(2), el: s.el, l1: s.l1Ms, span: s.spanMs, live: window.__wbLiveSplats } : null;
    });
  } catch { continue; }
  if (!st) continue;
  const line = JSON.stringify(st);
  if (st.phase && st.phase !== 'idle') seen.add(st.phase);
  if (line !== last) { console.log('  ', line); last = line; }
  if (st.phase === 'L2' && i > 40) break;
}
console.log('出现过的相位:', [...seen].join(' → ') || '(none)');
await b.close();
