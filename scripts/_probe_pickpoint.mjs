// 实测 pickPoint：在画布中心及网格点调用 viewer.pickPoint，看返回的世界坐标是否合理（底模在 Y≈2.33 附近）
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0,200)));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then((x) => !!x).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(10000);
const res = await page.evaluate(() => {
  const v = window.__viewer && window.__viewer.current;
  if (!v) return { err: 'no __viewer' };
  const canvas = document.querySelector('canvas');
  const r = canvas.getBoundingClientRect();
  const out = [];
  for (const [fx, fy] of [[0.5,0.5],[0.5,0.6],[0.4,0.5],[0.6,0.5],[0.5,0.4]]) {
    const x = r.left + r.width * fx, y = r.top + r.height * fy;
    let p = null, n = null;
    try { const pr = v.pickPoint(x, y); if (pr) { p = pr.position; n = pr.normal; } } catch (e) { p = 'ERR:' + String(e).slice(0,80); }
    out.push({ fx, fy, p: p && (Array.isArray(p) ? [ +p[0].toFixed(2), +p[1].toFixed(2), +p[2].toFixed(2) ] : p), n: n ? [ +n.x.toFixed(2), +n.y.toFixed(2), +n.z.toFixed(2) ] : null });
  }
  return { out, camPos: (() => { try { const c = v.getCamera(); return [ +c.position.x.toFixed(2), +c.position.y.toFixed(2), +c.position.z.toFixed(2) ]; } catch { return null; } })() };
});
console.log('CAM_POS', JSON.stringify(res.camPos));
console.log('PICKPOINT_SAMPLES');
for (const s of res.out || []) console.log('  ', JSON.stringify(s));
console.log('PAGEERRORS', errs.length, errs.slice(0,3));
await browser.close();
