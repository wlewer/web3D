// 定位探针：确认实例 wrapper 与 TransformControls 实际挂在哪（scene vs splatHost）
import { chromium } from 'playwright';

const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(20000);

const WID = 'inst-mvb3moo4-ia';
await page.evaluate((id) => {
  const canvas = document.querySelector('canvas');
  const fk = Object.keys(canvas).find((k) => k.startsWith('__reactFiber$'));
  let f = canvas[fk];
  let api = null;
  for (let i = 0; i < 400 && f; i++) {
    const p = f.memoizedProps;
    if (p && p.value && typeof p.value.select === 'function') api = p.value;
    f = f.return;
  }
  api?.select(id, 'list');
}, WID);
await page.waitForTimeout(4000);

const r = await page.evaluate((wid) => {
  const canvas = document.querySelector('canvas');
  const fk = Object.keys(canvas).find((k) => k.startsWith('__reactFiber$'));
  let f = canvas[fk];
  let viewer = null;
  for (let i = 0; i < 400 && f; i++) {
    const p = f.memoizedProps;
    if (p && p.viewerRef && p.viewerRef.current?.getScene) viewer = p.viewerRef.current;
    f = f.return;
  }
  const scene = viewer.getScene();
  const host = viewer.getSplatHost?.();
  const collect = (root, tag) => {
    const arr = [];
    if (!root) return arr;
    root.traverse((o) => arr.push({ tag, name: o.name || '(no-name)', type: o.type, vis: o.visible }));
    return arr;
  };
  const all = [...collect(scene, 'scene'), ...collect(host, 'host')];
  const insts = all.filter((o) => /instance/.test(o.name));
  const tcs = all.filter((o) => /Transform|Gizmo|Root/i.test(o.type) || /Transform/i.test(o.name));
  const selectedId = (() => {
    let a = null; let ff = canvas[fk];
    for (let i = 0; i < 400 && ff; i++) { const p = ff.memoizedProps; if (p && p.value && typeof p.value.selectedId !== 'undefined') a = p.value; ff = ff.return; }
    return a?.selectedId;
  })();
  return {
    selectedId,
    sceneHasHost: scene === host,
    instCount: insts.length,
    insts: insts.slice(0, 10),
    tcCount: tcs.length,
    tcs: tcs.slice(0, 6),
    totalObjects: all.length,
  };
}, WID);
console.log('LOCATE:', JSON.stringify(r, null, 1));
await browser.close();
console.log('DONE_LOCATE');
