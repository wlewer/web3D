// 保存机位合理性检查：好机位不告警、差机位告警（引擎侧，非阻断）
import { chromium } from 'playwright';

const rel = process.argv[2] || '/static-models/supersplat/2d0c6f93/meta.json';
const url = `http://127.0.0.1:8000/app/supersplat-viewer26/index.html?content=${encodeURIComponent(rel)}&webgpu&noui=1`;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const warns = [];
const msgs = [];
await p.exposeFunction('__wbWarn', (s) => warns.push(s));
await p.exposeFunction('__wbMsg', (s) => msgs.push(s));
await p.addInitScript(() => {
  window.addEventListener('message', (e) => {
    if (typeof e.data !== 'string') return;
    if (e.data.startsWith('camera-warn:')) window.__wbWarn(e.data.slice(12));
    else if (e.data.startsWith('camera-saved:') || e.data.startsWith('thumbnail-')) window.__wbMsg(e.data.slice(0, 40));
  });
});
await p.goto(url, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(25000);
const info = await p.evaluate(() => {
  const sb = window.__wbSceneBound; const cm = window.__wbCamMgr && window.__wbCamMgr();
  return {
    bound: sb ? { c: [sb.center.x, sb.center.y, sb.center.z].map((v) => +v.toFixed(2)), h: [sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z].map((v) => +v.toFixed(2)) } : null,
    cam: cm ? { p: [cm.camera.position.x, cm.camera.position.y, cm.camera.position.z].map((v) => +v.toFixed(2)), d: +(+cm.camera.distance).toFixed(2) } : null,
  };
});
const shoot = async (ms = 4000) => { await p.evaluate(() => window.postMessage('capture-thumbnail', '*')); await p.waitForTimeout(ms); };

await shoot(); const a = warns.slice(); warns.length = 0;
// 把相机搬到离内容 20 个对角之外（保留指向），模拟"在别处摆好镜头再回来保存"
await p.evaluate(() => {
  const sb = window.__wbSceneBound; const cm = window.__wbCamMgr();
  const d = 2 * Math.hypot(sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z);
  const Vec = cm.camera.position.constructor;
  const c = sb.center;
  cm.flyTo(new Vec(c.x + d * 20, c.y + d * 5, c.z + d * 20), new Vec(c.x + d * 20, c.y + d * 4, c.z + d * 19), 0.05);
});
await p.waitForTimeout(4000);
const camAfter = await p.evaluate(() => { const c = window.__wbCamMgr().camera; return [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(2)); });
await shoot(); const bb = warns.slice();
console.log(JSON.stringify({ info, camAfter, good: a, bad: bb, msgs: msgs.slice(-4), warnCount: { good: a.length, bad: bb.length } }, null, 1));
await b.close();
