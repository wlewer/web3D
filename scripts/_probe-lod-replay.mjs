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
const idx = titles.findIndex((t) => /文莱/.test(t));
if (idx < 0) { console.log('❌ 未找到 LOD 模型'); await b.close(); process.exit(1); }
console.log('打开', titles[idx]);
await cards[idx].click();
await p.waitForTimeout(26000);
const f = p.frames().find((fr) => fr !== p.mainFrame());
const seen = new Set();
let last = '';
await f.evaluate(() => window.__wbOctreeFx.apply('radial'));
for (let i = 0; i < 20; i++) {
  await p.waitForTimeout(500);
  let st;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbOctreeFx?.state?.() ?? null;
      return s ? { installed: s.installed, phase: s.phase, count: s.count, contentFrame: s.contentFrame, skelScale: +Number(s.skelScale).toFixed(2), colorMix: +Number(s.colorMix).toFixed(2), done: s.done } : null;
    });
  } catch { continue; }
  if (!st) continue;
  const line = JSON.stringify(st);
  if (st.phase && st.phase !== 'idle') seen.add(st.phase);
  if (line !== last) { console.log('  ', line); last = line; }

}
console.log('出现过的相位:', [...seen].join(' → ') || '(none)');
await b.close();
