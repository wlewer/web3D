import { chromium } from 'playwright';
/**
 * 诊断 /showcase 的 L1–L4 四层观感是否还在（2026-11-23）。
 * 采集：iframe 的 wb 参数、body 的 wb-l1..l4 类、__wbStageLook 档案、__wbEffects、m15/m27 阶段、控制台错误。
 */
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 800 } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
const ENTRY = process.argv[2] || 'http://localhost:5173/showcase';
await p.goto(ENTRY, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
// 选一个高斯模型：优先已有验证过的名字，否则第一张卡
const prefer = ['北京十三陵水库纪念碑', '雅鹿', '鎏金'];
let card = null;
for (const name of prefer) {
  const c = p.locator('.showcase-card').filter({ hasText: name }).first();
  if (await c.count()) { card = c; break; }
}
if (!card) card = p.locator('.showcase-card').first();
for (let i = 0; i < 20 && !(await card.count()); i++) { await p.mouse.wheel(0, 2500); await p.waitForTimeout(600); }
console.log('card =', await card.innerText().catch(() => '?'));
await card.click();
let f = null;
for (let i = 0; i < 150 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
console.log('iframe url =', f ? f.url() : 'NONE');
const seen = new Set();
let last = null;
for (let i = 0; i < 50; i++) {
  await p.waitForTimeout(500);
  if (!f) break;
  const s = await f.evaluate(() => {
    const sl = window.__wbStageLook || null;
    const ef = window.__wbEffects || null;
    const sk = (window.__wbSkeleton && window.__wbSkeleton.state) ? window.__wbSkeleton.state() : null;
    const rv = (window.__wbReveal && window.__wbReveal.state) ? window.__wbReveal.state() : null;
    return {
      body: document.body.className,
      sl: sl ? { v: sl.version, installed: sl.installed, tiers: (sl.tiers || []).map((t) => t.key + ':' + (t.grade || '(none)')) } : null,
      ef: ef ? { applied: ef.applied, reason: ef.reason, src: ef.source } : null,
      sk: sk && sk.phase, rv: rv && (rv.phase || rv.stage),
    };
  }).catch(() => null);
  if (!s) continue;
  for (const m of (s.body || '').match(/wb-l\d/g) || []) seen.add(m);
  last = s;
  if (i % 6 === 0) console.log(((i + 1) * 0.5).toFixed(0) + 's', JSON.stringify(s));
  if (/wb-l4/.test(s.body || '')) break;
}
console.log('classes seen =', [...seen].join(',') || '(none)');
console.log('last =', JSON.stringify(last));
console.log('pageerrors =', JSON.stringify(errs.slice(0, 4)));
const pass = !!last && !!last.sl && last.sl.installed !== false && seen.size > 0;
console.log(pass ? 'PASS 四层观感在' : 'FAIL 四层观感缺失');
await p.screenshot({ path: 'scripts/_sc-l1l4.png' });
await b.close();
process.exit(pass ? 0 : 1);
