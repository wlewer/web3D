// 构建验证探针：验证 D1(enablePan) / D8(左栏选中挂Gizmo) / D6(平面手柄集)
// 不依赖流式高斯几何加载（软件渲染失真），只验证控件配置与挂载结构。
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const OUT = 'D:/HBuilderProjects/web3D/test-artifacts';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
const logs = [];
page.on('console', (m) => logs.push(m.text().slice(0, 200)));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(30000); // 等 wrapper 挂载（S1-1 解串行后 ~3.5s 开始，30s 足够）

// —— 挖 viewer + store api + D1(enablePan) ——
const pre = await page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  const fk = Object.keys(canvas).find((k) => k.startsWith('__reactFiber$'));
  let f = canvas[fk];
  let viewer = null, api = null;
  for (let i = 0; i < 400 && f; i++) {
    const p = f.memoizedProps;
    if (p && p.viewerRef && p.viewerRef.current?.getScene) viewer = p.viewerRef.current;
    if (p && p.value && typeof p.value.select === 'function' && typeof p.value.doc !== 'undefined') api = p.value;
    f = f.return;
  }
  window.__probeViewer = viewer;
  window.__probeApi = api;
  const oc = viewer?.getOrbitControls?.();
  const instances = (api?.doc?.instances ?? []).map((it) => ({ id: it.instanceId, alias: it.alias, fmt: it.model?.format }));
  return {
    hasViewer: !!viewer,
    enablePan: oc ? oc.enablePan : 'NO_OC', // ★ D1：编辑器应 true
    hasApi: !!api,
    instanceCount: instances.length,
    instances,
  };
});
console.log('PRE:', JSON.stringify(pre, null, 1));

// —— D8：左栏选中（select(id,'list')）应挂 Gizmo ——
const WID = pre.instances.find((x) => /女武士|mvb/.test(x.alias || x.id))?.id || 'inst-mvb3moo4-ia';
await page.evaluate((id) => { window.__probeApi?.select(id, 'list'); }, WID);
await page.waitForTimeout(3500);

// —— 读 TC 挂载 + 手柄集（D6）+ 女武士 wrapper 世界位置 ——
const post = await page.evaluate((wid) => {
  const v = window.__probeViewer;
  if (!v) return { err: 'no viewer' };
  const scene = v.getScene();
  const typeCount = {};
  const gizmos = [];
  scene.traverse((o) => {
    typeCount[o.type] = (typeCount[o.type] || 0) + 1;
    if (/Transform|Gizmo|Root/i.test(o.type)) {
      // 递归收集子手柄名（D6 平面手柄集）
      const handles = [];
      o.traverse((c) => { if (c !== o && c.name) handles.push(c.name); });
      gizmos.push({
        type: o.type,
        name: o.name,
        attachedTo: o.object?.name ?? null, // ★ D8：应为 instance wrapper
        visible: o.visible,
        handles: [...new Set(handles)],
      });
    }
  });
  let inst = null;
  scene.traverse((o) => {
    if (o.name === `instance-${wid}`) {
      o.updateMatrixWorld(true);
      const e = o.matrixWorld.elements;
      inst = { name: o.name, worldPos: [e[12], e[13], e[14]].map((n) => +n.toFixed(2)), childCount: o.children.length };
    }
  });
  return { gizmos, instance: inst, typeCount };
});
console.log('POST:', JSON.stringify(post, null, 1).slice(0, 4000));

await page.screenshot({ path: `${OUT}/build_verify.png` }).catch(() => {});
console.log('CONSOLE_TAIL:', JSON.stringify(logs.slice(-8)));
await browser.close();
console.log('DONE_BUILD_VERIFY');
