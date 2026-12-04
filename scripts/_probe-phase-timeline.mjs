// 相位时间轴：点开模型后每 250ms 记录 相位/海报/骨架计数/CSS滤镜 → 判断 L1-L4 是否被海报遮住或过短
import { chromium } from 'playwright';
const NAME = process.argv[2] || '车八岭自然保护区';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (let i = 0; i < 90 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    const t = await c.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null) || await c.innerText().catch(() => '');
    if ((t || '').includes(NAME)) { card = c; break; }
  }
  if (!card) {
    await p.evaluate(() => { const el = document.querySelector('.app-main') || document.querySelector('main'); if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); } }).catch(() => {});
    await p.mouse.wheel(0, 4000);
    await p.waitForTimeout(700);
  }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
const t0 = Date.now();
await card.dispatchEvent('click');
let f = null;
for (let i = 0; i < 400 && !f; i++) { await p.waitForTimeout(100); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
const rows = [];
for (let i = 0; i < 200; i++) {
  await p.waitForTimeout(250);
  const ms = Date.now() - t0;
  const dom = await p.evaluate(() => {
    const poster = [...document.querySelectorAll('.sg-modal-poster')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    let posterOpacity = null;
    if (poster) { const cs = getComputedStyle(poster); posterOpacity = +(cs.opacity || 1); }
    const body = document.body.className;
    return { poster: !!poster, posterOpacity, body };
  }).catch(() => ({}));
  let st = null;
  try {
    st = await f.evaluate(() => {
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      const pt = window.__wbPoints && window.__wbPoints.state ? window.__wbPoints.state() : null;
      const cv = document.getElementById('application-canvas');
      return {
        sk: sk && { ph: sk.phase, n: sk.count, sk: sk.skelScale },
        oc: oc && { ph: oc.phase, live: oc.liveSplats, k: oc.progress },
        pt: pt && { on: pt.active, n: pt.count, rev: pt.revealed },
        filter: cv ? (cv.style.filter || '') : '',
      };
    });
  } catch (e) { /* frame gone */ }
  rows.push({ ms, ...dom, ...(st || {}) });
  if (ms > 42000) break;
}
// 输出压缩行：状态变化时才打
let last = '';
for (const r of rows) {
  const sig = [r.poster, r.posterOpacity, (r.body || '').replace(/[^l\d-]/g, ''), r.sk && r.sk.ph, r.oc && r.oc.ph, r.filter].join('|');
  if (sig === last) continue;
  last = sig;
  console.log(`${(r.ms / 1000).toFixed(1)}s poster=${r.poster ? (r.posterOpacity == null ? '?' : r.posterOpacity) : '-'} body="${(r.body || '').trim()}" sk=${r.sk ? r.sk.ph + '/' + r.sk.n : '-'} oc=${r.oc ? r.oc.ph + '/live' + r.oc.live : '-'} filter="${r.filter}"`);
}
await b.close();
