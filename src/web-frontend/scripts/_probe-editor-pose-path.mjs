// 3.7.0 姿态通路取证：官方 API 旋转一次后，entity / editor.layers / pivot / 面板 四者是否一致。
// 结论决定「回填读哪个值」。用法：node scripts/_probe-editor-pose-path.mjs ["<模型URL>"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTENT = process.argv[2] || '/static-models/ztx/11/3/赛博蛇女.sog';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  args: ['--enable-unsafe-webgpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('console', (m) => { const t = m.text(); if (/error|adapter/i.test(t) && t.length < 200) console.log('  console>', t.slice(0, 140)); });
await page.goto(`http://127.0.0.1:5173/app/supersplat/index.html?load=${encodeURIComponent(CONTENT)}`,
  { waitUntil: 'domcontentloaded', timeout: 90000 });
await sleep(16000);

const SNAP = `(() => {
  const out = {};
  const s = window.scene;
  out.hasScene = !!s;
  out.hasEditor = !!window.editor;
  out.editorKeys = window.editor ? Object.keys(window.editor).join(',') : '';
  try {
    const els = s.getElementsByType('splat');
    out.splatEls = els.length;
    out.entity = els.map((el) => {
      const d = el.docSerialize ? el.docSerialize() : null;
      const e = el.entity;
      const q = d ? d.rotation : null;
      // 四元数 → 欧拉度（与引擎 setLocalEulerAngles 同 API 族）
      let euler = null;
      try {
        const Q = e.getLocalRotation().constructor;
        euler = e.getLocalRotation().getEulerAngles().toArray ? null : null;
      } catch (err) {}
      return {
        name: d && d.name,
        pos: d && d.position.map((v) => +v.toFixed(3)),
        quat: q && q.map((v) => +v.toFixed(4)),
        scale: d && Array.isArray(d.scale) ? d.scale.map((v) => +v.toFixed(3)) : d && d.scale,
        localEuler: e ? e.localEulerAngles.toArray().map((v) => +v.toFixed(3)) : null,
        hasLocalFrame: typeof el.hasLocalFrame === 'boolean' ? el.hasLocalFrame : String(el.hasLocalFrame),
        numSelected: el.numSelected,
      };
    });
  } catch (e) { out.entityErr = String(e).slice(0, 140); }
  try { out.layers = window.editor.layers.list().map((l) => ({
    id: l.id, name: l.name, selected: l.selected,
    position: l.position, rotation: l.rotation, scale: l.scale })); } catch (e) { out.layersErr = String(e).slice(0, 140); }
  try {
    const p = s.events.invoke('pivot');
    out.pivot = { pos: p.transform.position.toArray().map((v) => +v.toFixed(3)),
      euler: p.transform.rotation.getEulerAngles().toArray().map((v) => +v.toFixed(3)),
      scale: p.transform.scale.toArray().map((v) => +v.toFixed(3)) };
  } catch (e) { out.pivotErr = String(e).slice(0, 120); }
  try { out.selectionSplats = s.events.invoke('selection.splats'); } catch (e) { out.selErr = String(e).slice(0, 90); }
  out.panel = Array.from(document.querySelectorAll('input'))
    .filter((i) => /^[\\s-]?\\d+(\\.\\d+)?$/.test(i.value)).map((i) => i.value).slice(0, 10);
  return out;
})()`;

console.log('=== ① 导入后（用户未操作）===');
console.log(JSON.stringify(await page.evaluate(SNAP), null, 1));

// 用官方 typed API 做一次真实旋转（layer 作用域 = 整模型，落 entity）
const applied = await page.evaluate(async () => {
  const l = window.editor.layers.list()[0];
  if (!l) return { err: 'no layer' };
  try {
    await window.editor.transform(l.id, 'layer', { rotate: [0, 0, 90] });
    return { ok: true, layerId: l.id };
  } catch (e) { return { err: String(e).slice(0, 200) }; }
});
console.log('=== ② 官方 API 旋转 +90°(Z) 结果 ===', JSON.stringify(applied));
await sleep(2500);
console.log(JSON.stringify(await page.evaluate(SNAP), null, 1));

// 再模拟面板直写（与用户手输同一路径）
const viaPivot = await page.evaluate(async () => {
  const s = window.scene;
  const p = s.events.invoke('pivot');
  try {
    p.start();
    const Q = p.transform.rotation.constructor;
    const q = new Q(); q.setFromEulerAngles(0, 0, 180);
    p.moveTRS(p.transform.position.clone(), q, p.transform.scale.clone());
    p.end();
    return { ok: true };
  } catch (e) { return { err: String(e).slice(0, 200) }; }
});
console.log('=== ③ 走 pivot 路径设定 euler(0,0,180) ===', JSON.stringify(viaPivot));
await sleep(2000);
console.log(JSON.stringify(await page.evaluate(SNAP), null, 1));
await page.screenshot({ path: 'tests/out/editor-pose-path.png' });
await browser.close();
