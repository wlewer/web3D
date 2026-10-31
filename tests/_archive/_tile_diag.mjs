import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });

const reqs = new Map(); // url -> {status, failed, size}
page.on('response', (r) => {
  const u = r.url();
  if (u.includes('/70d702d0/')) reqs.set(u, { status: r.status(), ok: r.ok() });
});
page.on('requestfailed', (r) => {
  const u = r.url();
  if (u.includes('/70d702d0/')) reqs.set(u, { status: 'FAILED', err: r.failure()?.errorText });
});
page.on('console', (m) => { const t = m.text(); if (/error|fail|404|abort/i.test(t)) console.log('[console]', t.slice(0, 200)); });

await page.goto(`${BASE}?content=${encodeURIComponent(LOD)}&noui=1&debug=1`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 30; i++) {
  await page.waitForTimeout(1000);
  const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: +f.progress.toFixed(2), c: f.count, pend: f.pendingNow } : null; });
  if (st && st.p >= 1 && st.pend === 0) { console.log('loaded ok at', i + 1, 's', JSON.stringify(st)); break; }
  if (i === 29) console.log('timeout state:', JSON.stringify(st));
}
const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, c: f.count, pend: f.pendingNow } : null; });
console.log('final state:', JSON.stringify(st));

const tiles = [...reqs.entries()].filter(([u]) => /\/[0-3]_\d+\//.test(u) || /[0-3]_\d+\.webp/.test(u));
const bad = tiles.filter(([, v]) => !v.ok);
const metas = [...reqs.entries()].filter(([u]) => u.endsWith('.json'));
console.log(`tile requests: ${tiles.length}, bad: ${bad.length}`);
bad.slice(0, 10).forEach(([u, v]) => console.log('  BAD:', u.split('/').slice(-2).join('/'), JSON.stringify(v)));
console.log('meta requests:', metas.map(([u, v]) => u.split('/').slice(-1)[0] + ':' + v.status).join(', '));
// 所有声明瓦片 vs 实际请求过的
const j = await (await page.request.get('http://127.0.0.1:5173' + LOD)).json();
const declared = j.filenames || [];
const requested = new Set(tiles.map(([u]) => decodeURIComponent(u.split('/').slice(-1)[0].split('?')[0])));
const never = declared.filter(f => !requested.has(f.split('/').pop()));
console.log(`declared: ${declared.length}, never-requested: ${never.length}`, never.slice(0, 8).join(', '));
await b.close();
