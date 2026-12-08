// 批量冷启动摸底：对多个 raw SOG（quad）模型记录 点击→firstCount→首帧→海报撤下 + 主线程最长停顿
// 用法：SCENES=鎏金如意,父爱,山苹果,青铜人物雕塑,针织套装,雅鹿展台 node scripts/_probe-coldstart-batch.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENES = (process.env.SCENES || '鎏金如意,父爱,山苹果,青铜人物雕塑,针织套装,雅鹿展台').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_S = Number(process.env.MAX_S || 40);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const rows = [];

for (const SCENE of SCENES) {
  const p = await ctx.newPage();
  try {
    await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(4500);
    await p.mouse.move(700, 500);
    let card = null;
    for (let i = 0; i < 14 && !card; i++) {
      for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
      if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
    }
    if (!card) { rows.push({ scene: SCENE, error: 'NO_CARD' }); console.log('ROW', JSON.stringify(rows[rows.length - 1])); await p.close(); continue; }
    const tClick = Date.now();
    await card.click();
    await p.waitForSelector('iframe', { timeout: 90000 });
    let f = null;
    for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
    if (!f) { rows.push({ scene: SCENE, error: 'NO_FRAME' }); console.log('ROW', JSON.stringify(rows[rows.length - 1])); await p.close(); continue; }
    let st = null, posterGone = null;
    const t0 = Date.now();
    while ((Date.now() - t0) / 1000 < MAX_S) {
      await p.waitForTimeout(600);
      st = await f.evaluate(() => { try { return window.__wbColdStart ? window.__wbColdStart.state() : null; } catch (e) { return null; } }).catch(() => null);
      const ps = await p.evaluate(() => {
        const el = document.querySelector('.sg-modal-poster');
        if (!el) return { present: false };
        const cs = getComputedStyle(el);
        return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display };
      }).catch(() => ({ present: true, op: 1 }));
      if (!posterGone && (!ps.present || ps.op <= 0.02 || ps.disp === 'none')) posterGone = +((Date.now() - tClick) / 1000).toFixed(1);
      if (st && st.firstL4Ms != null && posterGone) break;
    }
    const row = {
      scene: SCENE,
      count: st && st.count,
      firstCountS: st && st.firstCountMs != null ? +(st.firstCountMs / 1000).toFixed(2) : null,
      firstFrameS: st && st.firstFrameMs != null ? +(st.firstFrameMs / 1000).toFixed(2) : null,
      posterGoneS: posterGone,
      maxGapMs: st && st.maxGapMs,
      route: st && st.route
    };
    rows.push(row);
    console.log('ROW', JSON.stringify(row));
  } catch (e) {
    rows.push({ scene: SCENE, error: String(e).slice(0, 120) });
    console.log('ROW', JSON.stringify(rows[rows.length - 1]));
  }
  await p.close();
}
fs.writeFileSync('scripts/_coldstart-batch.json', JSON.stringify(rows, null, 1));
console.log('SUMMARY', JSON.stringify(rows));
await b.close();
