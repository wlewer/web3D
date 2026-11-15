/** 巡航全链：画布点航点牌 / 播放与停止 —— 相机、画面、界面三处都要对得上 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const ok = (n, v, d) => console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
const snap = () => p.evaluate(() => {
  const v = window.__spViewer?.current; const c = v?.getCamera?.();
  return { pos: c ? [+c.position.x.toFixed(2), +c.position.y.toFixed(2), +c.position.z.toFixed(2)] : null, frame: v?.getStats?.().frame ?? -1, dbg: window.__spDebug };
});
const dist = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 15; i++) { await p.waitForTimeout(2000); const ok = await p.evaluate(() => !!window.__spViewer?.current?.getScene?.()?.getObjectByName?.('cruise-waypoints')); if (ok) break; }
await p.waitForTimeout(1200);

// ① 画布点航点数字牌（select 工具）
// 先飞到某个航点，保证至少一个数字牌在画布可视区，再点它
await p.evaluate(() => {
  document.querySelectorAll('.sp-panel--l, .sp-panel--r').forEach((el) => { el.dataset.origDisplay = el.style.display; el.style.display = 'none'; });
});
await p.waitForTimeout(200);
const findMarker = () => p.evaluate(() => {
  const v = window.__spViewer?.current; const cam = v?.getCamera?.(); const g = v?.getScene?.()?.getObjectByName?.('cruise-waypoints');
  if (!g || !cam) return null;
  const r = document.querySelector('.sp-viewport canvas').getBoundingClientRect();
  for (const o of g.children.filter((x) => x.userData?.wpId)) {
    const v3 = o.position.clone().project(cam);
    const x = r.left + (v3.x * 0.5 + 0.5) * r.width;
    const y = r.top + (-v3.y * 0.5 + 0.5) * r.height;
    if (v3.z < 1 && x > r.left + 20 && x < r.right - 20 && y > r.top + 20 && y < r.bottom - 20) {
      return { x, y, id: o.userData.wpId };
    }
  }
  return null;
});
let t = null;
for (let k = 0; k < 5 && !t; k += 1) {
  await p.locator('.sp-tl__kf').nth(k).click();
  await p.waitForTimeout(1300);
  t = await findMarker();
}
await p.evaluate(() => {
  document.querySelectorAll('.sp-panel--l, .sp-panel--r').forEach((el) => { el.style.display = el.dataset.origDisplay || ''; });
});
await p.evaluate(() => {
  document.querySelectorAll('.sp-panel--l, .sp-panel--r').forEach((el) => { el.style.display = el.dataset.origDisplay || ''; });
});
const s0 = await snap();
if (t) await p.mouse.click(t.x, t.y);
await p.waitForTimeout(1500);
const s1 = await snap();
ok('画布点航点牌 → 镜头切换', !!t && (dist(s0.pos, s1.pos) > 0.5 || s1.frame - s0.frame > 5), t ? `moved=${dist(s0.pos, s1.pos).toFixed(1)}m Δframe=${s1.frame - s0.frame}` : '无可见航点牌');
ok('画布点航点牌 → 选中态同步（时间轴+画布同一真源）', s1.dbg.waypointId === t?.id && s1.dbg.wpIndex >= 0, `id=${s1.dbg.waypointId} idx=${s1.dbg.wpIndex}`);
ok('时间轴高亮到该航点', (await p.locator('.sp-tl__kf[aria-current="true"]').count()) === 1, `kf=${await p.locator('.sp-tl__kf[aria-current="true"]').first().textContent().catch(()=>'')}`);

// ② 播放
const b0 = await snap();
await p.locator('.sp-tl__btn[aria-label="播放巡航"]').click();
await p.waitForTimeout(1000);
const b1 = await snap();
const ph1 = await p.locator('.sp-tl__ph').first().evaluate((e) => e.style.left).catch(() => '');
await p.waitForTimeout(1400);
const b2 = await snap();
const ph2 = await p.locator('.sp-tl__ph').first().evaluate((e) => e.style.left).catch(() => '');
ok('播放 → 相机移动', dist(b1.pos, b2.pos) > 0.2, `d=${dist(b1.pos, b2.pos).toFixed(2)}`);
ok('播放 → 画面持续重绘', (b1.frame - b0.frame) > 5 && (b2.frame - b1.frame) > 5, `Δ=${b1.frame - b0.frame}/${b2.frame - b1.frame}`);
ok('播放 → 播放头前进（真实进度）', ph1 !== ph2 && b2.dbg.playU !== null && b2.dbg.playU > b1.dbg.playU, `${b1.dbg.playU?.toFixed(3)} → ${b2.dbg.playU?.toFixed(3)}`);
ok('播放 → 界面显示「播放中」', (await p.locator('.sp-tl__live').count()) === 1);
const code = await p.locator('.sp-tl__code').first().textContent().catch(() => '');
const scaleTxt = await p.locator('.sp-tl__scale').first().textContent().catch(() => '');
ok('时间码 = 真实时长（不再是 1.6s/段估算）', /\d{2}:\d{2}:\d{2}/.test(code || '') && code.includes('/ 00:0'), `code=${code}`);
ok('显示预览倍速按钮', /预览\s*\d×/.test(scaleTxt || ''), `scale=${scaleTxt}`);

// ③ 再点一次 = 停止
await p.locator('.sp-tl__btn[aria-label="停止巡航"]').click();
await p.waitForTimeout(500);
const c1 = await snap();
await p.waitForTimeout(1400);
const c2 = await snap();
ok('停止 → 相机定住', dist(c1.pos, c2.pos) < 0.05, `d=${dist(c1.pos, c2.pos).toFixed(3)}`);
ok('停止 → 画面不再重绘（循环归还）', c2.frame - c1.frame === 0, `Δframe=${c2.frame - c1.frame}`);
ok('停止 → 状态归零', c2.dbg.playing === false && c2.dbg.playU === null && (await p.locator('.sp-tl__live').count()) === 0);
ok('无页面异常', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
await b.close();
