// 实测单击/双击导航：①「准度」（目标点是否取到表面近似点——看 __navDbg.hit）
// ②「丝滑」（连续采样 target/dist：渐变=动画；瞬跳=第 1 样就到位）
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then((x) => !!x).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(9000);

const snap = () => page.evaluate(() => {
  const v = window.__viewer && window.__viewer.current;
  if (!v) return { err: 'no viewer' };
  const c = v.getCamera();
  const oc = v.getOrbitControls && v.getOrbitControls();
  const f = (n) => +n.toFixed(2);
  return {
    pos: [f(c.position.x), f(c.position.y), f(c.position.z)],
    target: oc ? [f(oc.target.x), f(oc.target.y), f(oc.target.z)] : null,
    dist: oc ? f(c.position.distanceTo(oc.target)) : null,
  };
});

const box = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
const X = box.x + box.w * 0.5;
const Y = box.y + box.h * 0.30;

console.log('BEFORE           ', JSON.stringify(await snap()));

// ★ 取证：给 oc.target 的 copy/set 打补丁，记录「谁把 target 写回原点」（含调用栈）
await page.evaluate(() => {
  const oc = window.__viewer.current.getOrbitControls();
  const t = oc.target;
  const logs = [];
  window.__tgtLogs = logs;
  const origCopy = t.copy.bind(t);
  const origSet = t.set.bind(t);
  const snap = (via, v) => logs.push({
    via, v: [+v.x?.toFixed?.(2) ?? +v?.toFixed?.(2), +(v.y?.toFixed?.(2) ?? 0), +(v.z?.toFixed?.(2) ?? 0)],
    stack: String(new Error().stack).split('\n').slice(2, 7).join(' ← '),
  });
  t.copy = (v2) => { snap('copy', v2); return origCopy(v2); };
  t.set = (x, y, z) => { snap('set', { x, y, z }); return origSet(x, y, z); };
});

// ① 单击改方位：连续采样 → target 渐变 = 动画（丝滑）；瞬跳 = 第 1 样就到位
await page.mouse.click(X, Y);
const single = [];
for (let i = 0; i < 5; i++) { single.push(await snap()); await page.waitForTimeout(110); }
console.log('SINGLE_SAMPLES（target 渐变=动画）:');
single.forEach((s, i) => console.log(`  t≈${i * 110}ms`, JSON.stringify(s)));
console.log('NAV_DBG(single)  ', JSON.stringify(await page.evaluate(() => window.__navDbg || null)));
console.log('TARGET_WRITES    ', JSON.stringify(await page.evaluate(() => window.__tgtLogs || []), null, 1));
await page.waitForTimeout(700); // 等动画落定再测双击

// ② 双击拉近：连续采样 → dist 渐小 = 动画
await page.mouse.dblclick(X, Y);
const dbl = [];
for (let i = 0; i < 6; i++) { dbl.push(await snap()); await page.waitForTimeout(110); }
console.log('DOUBLE_SAMPLES（dist 渐小=动画）:');
dbl.forEach((s, i) => console.log(`  t≈${i * 110}ms`, JSON.stringify(s)));

console.log('ERRORS', errs.length, errs.slice(0, 3));
await browser.close();
