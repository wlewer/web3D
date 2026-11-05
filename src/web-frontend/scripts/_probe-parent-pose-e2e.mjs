// 父页视角端到端验证：复刻 SuperSplatPage 的 iframe（含 sandbox），从父页读 editor/scene、
// 挂 pivot 事件、做一次写入并读回。全绿才动手实现。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTENT = '/static-models/ztx/11/3/赛博蛇女.sog';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('console', (m) => { const t = m.text(); if (/error|adapter|blocked|denied/i.test(t) && t.length < 200) console.log('  console>', t.slice(0, 150)); });

// 父页用 showcase（同源、免登录），挂一个与 SuperSplatPage 完全相同配置的 iframe
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(3000);
const mounted = await page.evaluate((src) => new Promise((resolve) => {
  const f = document.createElement('iframe');
  f.id = '__poseHost';
  f.setAttribute('sandbox', 'allow-same-origin allow-scripts allow-forms allow-popups');
  f.setAttribute('allow', 'xr-spatial-tracking; fullscreen');
  f.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:600px;z-index:99999;border:0';
  f.src = src;
  f.onload = () => resolve({ mounted: true });
  document.body.appendChild(f);
}), `/app/supersplat/index.html?load=${encodeURIComponent(CONTENT)}`);
console.log('① iframe 挂载：', JSON.stringify(mounted));
await sleep(18000);

const probe = await page.evaluate(async () => {
  const f = document.getElementById('__poseHost');
  const w = f && f.contentWindow;
  const out = { canAccessWindow: !!w };
  try { out.canAccessDocument = !!w.document; } catch (e) { out.docBlocked = String(e).slice(0, 80); }
  out.hasScene = !!(w && w.scene);
  out.hasEditor = !!(w && w.editor);
  const s = w.scene;
  const ed = w.editor;
  if (!s || !ed) return out;

  // 父页挂事件（与实现同一路径）
  const fired = [];
  for (const ev of ['pivot.started', 'pivot.moved', 'pivot.ended', 'splat.moved', 'selection.changed']) {
    try { s.events.on(ev, () => fired.push(ev)); } catch (e) { out.hookErr = String(e).slice(0, 80); }
  }
  out.editorEvents = Object.keys(ed).join(',');
  try { ed.on('documentChanged', () => fired.push('editor:documentChanged')); } catch (e) { out.edOnErr = String(e).slice(0, 80); }

  const q2e = (x, y, z, ww) => {
    const sinp = 2 * (ww * x - y * z);
    const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * Math.PI / 2 : Math.asin(sinp);
    const yaw = Math.atan2(2 * (ww * y + x * z), 1 - 2 * (x * x + y * y));
    const roll = Math.atan2(2 * (ww * z + x * y), 1 - 2 * (x * x + z * z));
    return [pitch, yaw, roll].map((r) => +((r * 180) / Math.PI).toFixed(2));
  };
  const read = () => {
    const l = ed.layers.list()[0];
    const el = s.getElementsByType('splat')[0];
    const d = el.docSerialize();
    return {
      viaEditor: { pos: [l.position.x, l.position.y, l.position.z].map((v) => +v.toFixed(3)), euler: q2e(l.rotation.x, l.rotation.y, l.rotation.z, l.rotation.w), scale: l.scale.x, selected: l.selected },
      viaDoc: { pos: d.position.map((v) => +v.toFixed(3)), euler: q2e(d.rotation[0], d.rotation[1], d.rotation[2], d.rotation[3]), scale: Array.isArray(d.scale) ? d.scale[0] : d.scale },
      viaPivot: (() => { const p = s.events.invoke('pivot'); const e = p.transform.rotation.getEulerAngles().toArray(); return e.map((v) => +v.toFixed(2)); })(),
      selectionSplats: s.events.invoke('selection.splats'),
      hasLocalFrame: el.hasLocalFrame,
    };
  };
  out.before = read();

  // 写入：走面板同源路径（pivot），设 euler(90,0,180) —— 即"扶正 + 保持基线"
  const p = s.events.invoke('pivot');
  const Q = p.transform.rotation.constructor;
  const q = new Q(); q.setFromEulerAngles(90, 0, 180);
  p.start();
  p.moveTRS(p.transform.position.clone(), q, p.transform.scale.clone());
  p.end();
  await new Promise((r) => setTimeout(r, 1200));
  out.after = read();
  out.eventsFired = Array.from(new Set(fired));
  // 撤销栈是否可用（写入进了 undo ⇒ 会置 dirty，用户需知道）
  try { out.canUndo = !!(ed.history && (ed.history.canUndo ?? ed.history.canUndo())); } catch (e) { out.histErr = String(e).slice(0, 80); }
  return out;
});
console.log(JSON.stringify(probe, null, 1));
await page.screenshot({ path: 'tests/out/parent-view-pose.png' });
await browser.close();
