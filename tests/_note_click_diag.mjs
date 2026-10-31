/**
 * 展签徽章点选定位诊断（只读，不改任何数据）
 * 目的：把「点了徽章到底走了哪条分支」一次问清楚——
 *   徽章屏幕点上的 面板拾取 / 标注拾取 / 实例拾取、DOM 命中链、React 是否收到 click、
 *   以及点完之后 selectedId / selectSource / 三把 TC 的挂点。
 */
import { chromium } from 'playwright';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) { await page.waitForTimeout(1000); if (logs.some((l) => l.includes('真高斯渐现完成'))) break; }
await page.waitForTimeout(4000);

// React 侧真实状态：把 store 的选中位与三把 TC 挂点一起报出来
const state = () => page.evaluate(() => {
  const g = window.__scGizmo;
  const el = document.querySelector('[aria-label="世界坐标（只读）"]');
  const hud = document.querySelector('[aria-label="变换数值"]');
  const name = (o) => (o ? `${o.name || o.type}` : null);
  return {
    strip: el ? el.querySelector('.sc-transform-panel__glabel')?.textContent : null,
    hud: !!hud,
    selectedId: g?.selectedId ?? null,
    instObj: name(g?.tc?.object),
    panelObj: name(g?.panelTc?.object),
    noteObj: name(g?.noteTc?.object),
    noteAxis: g?.noteTc?.axis ?? null,
    instAxis: g?.tc?.axis ?? null,
  };
});

const target = await page.evaluate(() => {
  const g = window.__scGizmo;
  const it = (g.doc().instances ?? []).find((x) => (x.notes ?? []).length);
  return it ? { instanceId: it.instanceId, noteId: it.notes[0].id, title: it.notes[0].title } : null;
});
console.log('TARGET', JSON.stringify(target));

// 徽章世界点 → 屏幕点
const ptOf = (key) => page.evaluate((k) => {
  const g = window.__scGizmo;
  const o = g.getNoteObject3D(k);
  const cam = g.cam();
  if (!o || !cam) return null;
  const V = cam.position.constructor;
  const r = document.querySelector('canvas').getBoundingClientRect();
  const p = o.getWorldPosition(new V()).project(cam);
  return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height,
    world: o.getWorldPosition(new V()).toArray().map((v) => Number(v.toFixed(3))) };
}, key);

const key = `${target.instanceId}:${target.noteId}`;
// 先把相机开到商品面前（列表源），但不点画布
const rows = page.locator('.sc-institem__main');
for (let i = 0; i < await rows.count(); i += 1) {
  await rows.nth(i).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1500);
  if (await page.evaluate(() => window.__scGizmo?.selectedId ?? null) === target.instanceId) break;
}
await page.waitForTimeout(1500);
const badge = await ptOf(key);
console.log('BADGE', JSON.stringify(badge));
console.log('BEFORE-CLICK', JSON.stringify(await state()));

// 该点的拾取真相 + DOM 命中链
console.log('PICKS', JSON.stringify(await page.evaluate(({ x, y, k }) => {
  const g = window.__scGizmo;
  const ray = g.rayFromScreen(x, y);
  const hit = document.elementFromPoint(x, y);
  const chain = [];
  let e = hit;
  for (let i = 0; i < 5 && e; i += 1) { chain.push(`${e.tagName}.${String(e.className).slice(0, 40)}`); e = e.parentElement; }
  return {
    panel: g.pickPanel(ray.raycaster)?.id ?? null,
    note: g.pickNote(ray.raycaster)?.id ?? null,
    instance: g.pickInstanceAt(x, y),
    chain,
    panelsNearby: (g.doc().panels ?? []).map((p) => ({ id: p.id, title: p.title, inst: p.instanceId ?? null })),
  };
}, { ...badge, k: key })));

// React 是否真的收到这次 click（在 viewport 上挂一个与业务无关的监听）
await page.evaluate(() => {
  window.__seen = [];
  const vp = document.querySelector('.sc-stage__viewport');
  vp.addEventListener('click', (e) => window.__seen.push(`vp:bubble:${Math.round(e.clientX)},${Math.round(e.clientY)}`), false);
  vp.addEventListener('click', (e) => window.__seen.push(`vp:capture:${Math.round(e.clientX)},${Math.round(e.clientY)}`), true);
});
await page.mouse.click(badge.x, badge.y);
await page.waitForTimeout(900);
console.log('SEEN', JSON.stringify(await page.evaluate(() => window.__seen)));
console.log('AFTER-BADGE', JSON.stringify(await state()));
console.log('AFTER-NOTE-POS', JSON.stringify(await ptOf(key)));

// 再点一次同一点：若第一次是 toggleNote 展开，第二次会收起；观察选中位是否稳定
await page.mouse.click(badge.x, badge.y);
await page.waitForTimeout(900);
console.log('AFTER-BADGE2', JSON.stringify(await state()));
console.log('AFTER-NOTE-POS2', JSON.stringify(await ptOf(key)));

await page.screenshot({ path: 'tests/out/composer-note/diag.png' });
await browser.close();
