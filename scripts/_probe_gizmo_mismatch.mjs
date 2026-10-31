// 探针 v6：React Fiber 挖 viewerRef → scene graph 实锤 + 相机直飞女武士近景截图
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE = '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const OUT = 'D:/HBuilderProjects/web3D/test-artifacts';

const logs = [];
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
page.on('console', (m) => logs.push(m.text().slice(0, 300)));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(28000);

const grab = async () => page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  const fk = Object.keys(canvas).find((k) => k.startsWith('__reactFiber$'));
  if (!fk) return { err: 'no fiber key' };
  let f = canvas[fk];
  for (let i = 0; i < 120 && f; i++) {
    const props = f.memoizedProps;
    if (props && props.viewerRef && props.viewerRef.current && props.viewerRef.current.getScene) {
      const viewer = props.viewerRef.current;
      const scene = viewer.getScene();
      window.__probeViewer = viewer;

      const worldBox = (o) => {
        let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        o.traverse((c) => {
          const g = c.geometry;
          if (!g) return;
          if (!g.boundingBox) { try { g.computeBoundingBox(); } catch { return; } }
          const b = g.boundingBox; if (!b) return;
          const m = c.matrixWorld, e = m.elements;
          for (const cx of [b.min.x, b.max.x]) for (const cy of [b.min.y, b.max.y]) for (const cz of [b.min.z, b.max.z]) {
            const wx = e[0] * cx + e[4] * cy + e[8] * cz + e[12];
            const wy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
            const wz = e[2] * cx + e[6] * cy + e[10] * cz + e[14];
            mn = [Math.min(mn[0], wx), Math.min(mn[1], wy), Math.min(mn[2], wz)];
            mx = [Math.max(mx[0], wx), Math.max(mx[1], wy), Math.max(mx[2], wz)];
          }
        });
        return mn[0] < Infinity ? { min: mn.map((v) => +v.toFixed(2)), max: mx.map((v) => +v.toFixed(2)) } : null;
      };
      const ser = (o) => {
        o.updateMatrixWorld(true);
        const keep = o.position.clone();
        o.getWorldPosition(o.position);
        const wp = { x: o.position.x, y: o.position.y, z: o.position.z };
        o.position.copy(keep);
        return {
          name: o.name,
          worldPos: [wp.x, wp.y, wp.z].map((v) => +v.toFixed(3)),
          localPos: [o.position.x, o.position.y, o.position.z].map((v) => +v.toFixed(3)),
          rotDeg: [o.rotation.x, o.rotation.y, o.rotation.z].map((v) => +(v * 180 / Math.PI).toFixed(1)),
          scale: [o.scale.x, o.scale.y, o.scale.z].map((v) => +v.toFixed(3)),
          children: o.children.map((c) => ({ name: c.name, type: c.type, localPos: [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(3)), childCount: c.children.length })),
          worldBox: worldBox(o),
        };
      };

      const out = { instances: [], tc: [], camera: null };
      scene.traverse((o) => {
        if (/^instance-/.test(o.name)) out.instances.push(ser(o));
        if (/TransformControls/.test(o.type)) {
          out.tc.push({ type: o.type, visible: o.visible, attachedName: o.object?.name ?? null });
        }
      });
      const cam = viewer.getCamera();
      out.camera = { pos: [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(2)) };
      const oc = viewer.getOrbitControls?.();
      out.target = oc ? [oc.target.x, oc.target.y, oc.target.z].map((v) => +v.toFixed(2)) : null;
      return out;
    }
    f = f.return;
  }
  return { err: 'viewerRef not found' };
});

const graph = await grab();
console.log('=== SCENE GRAPH ===');
console.log(JSON.stringify(graph, null, 1).slice(0, 4000));

// 相机直飞女武士（inst-mvb）
const fly = async () => page.evaluate(() => {
  const v = window.__probeViewer;
  if (!v) return 'no viewer';
  let target = null;
  v.getScene().traverse((o) => { if (o.name === 'instance-inst-mvb') target = o; });
  if (!target) return 'wrapper not found';
  target.updateMatrixWorld(true);
  const keep = target.position.clone();
  target.getWorldPosition(target.position);
  const wp = { x: target.position.x, y: target.position.y, z: target.position.z };
  target.position.copy(keep);
  const cam = v.getCamera();
  const oc = v.getOrbitControls?.();
  cam.position.set(wp.x + 6, wp.y + 4, wp.z + 9);
  if (oc) { oc.target.set(wp.x, wp.y + 1.5, wp.z); oc.update(); }
  cam.lookAt(wp.x, wp.y + 1.5, wp.z);
  try { v.wakeAnimationLoop?.(); } catch (e) { /* ignore */ }
  return { flew: [wp.x, wp.y, wp.z].map((n) => +n.toFixed(2)) };
});

console.log('FLY:', JSON.stringify(await fly()));
await page.waitForTimeout(2500);
let r = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/gizmo_v6_near03.png`, Buffer.from(r.data, 'base64'));
console.log('SHOT near03 (未选中)');

// 左栏选 03 → Gizmo 挂载 → 再飞再截
await page.mouse.click(364, 412);
await page.waitForTimeout(3500);
console.log('FLY2:', JSON.stringify(await fly()));
await page.waitForTimeout(2500);
r = await cdp.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`${OUT}/gizmo_v6_near03_gizmo.png`, Buffer.from(r.data, 'base64'));
console.log('SHOT near03_gizmo (选中后)');

const graph2 = await grab();
console.log('=== SCENE GRAPH (选中后) ===');
console.log(JSON.stringify(graph2, null, 1).slice(0, 4000));

await browser.close();
console.log('DONE_V6');
