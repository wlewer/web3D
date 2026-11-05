// 取证：官方编辑器导入知天下模型时的**初始基线姿态**，以及父页能读到哪些句柄。
// 用法：node scripts/_probe-editor-pose-baseline.mjs ["<static-models 路径>"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONTENT = process.argv[2] || '/static-models/ztx/11/3/赛博蛇女.sog';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
page.on('console', (m) => { const t = m.text(); if (/error|fail/i.test(t) && t.length < 200) console.log('  console>', t); });
const url = `http://127.0.0.1:5173/app/supersplat/index.html?load=${encodeURIComponent(CONTENT)}`;
console.log('打开：', decodeURIComponent(url));
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(8000);
const READ = `(() => {
  const out = {};
  const s = window.scene;
  out.hasScene = !!s;
  if (s) out.sceneKeys = Object.keys(s).slice(0, 24).join(',');
  // 编辑器版本（右下角徽标）
  out.badge = (Array.from(document.querySelectorAll('div,span'))
    .map((e) => e.textContent || '').find((t) => /SUPERSPLAT v[0-9.]+/i.test(t)) || '').slice(0, 40);
  out.htmlVer = (document.documentElement.innerHTML.match(/"version\":\"[0-9.]+\"/) || [''])[0];
  const app = s && s.app;
  if (app) {
    const comps = app.root.findComponents ? app.root.findComponents('gsplat') : [];
    out.entities = comps.map((c) => {
      const e = c.entity;
      const q = e.getLocalRotation();
      // 与引擎侧 setLocalEulerAngles 同一套 API，读回度
      return {
        name: e.name,
        localEuler: e.localEulerAngles.toArray().map((v) => +v.toFixed(3)),
        pos: [e.getPosition().x, e.getPosition().y, e.getPosition().z].map((v) => +v.toFixed(3)),
        scale: e.getLocalScale().toArray().map((v) => +v.toFixed(3)),
        quat: [q.x, q.y, q.z, q.w].map((v) => +v.toFixed(4)),
      };
    });
    out.numComps = comps.length;
  }
  // 左侧「变换」面板 DOM 读数（对比是否被 precision 截断）
  out.panelInputs = Array.from(document.querySelectorAll('input'))
    .filter((i) => /^[\\s-]?\\d+(\\.\\d+)?$/.test(i.value))
    .map((i) => i.value).slice(0, 12);
  // pivot 句柄可用性
  try {
    const p = s && s.events && s.events.invoke ? s.events.invoke('pivot') : null;
    out.pivot = p && p.transform ? {
      pos: p.transform.position.toArray().map((v) => +v.toFixed(3)),
      euler: p.transform.rotation.getEulerAngles().toArray().map((v) => +v.toFixed(3)),
      scale: p.transform.scale.toArray().map((v) => +v.toFixed(3)),
    } : null;
  } catch (e) { out.pivotErr = String(e).slice(0, 120); }
  // 同源是否真的存在 SW / 缓存（决定要不要做缓存自愈）
  return Promise.resolve()
    .then(async () => {
      out.swRegs = (await navigator.serviceWorker?.getRegistrations?.() || []).map((r) => r.scope);
      out.cacheKeys = await (window.caches?.keys?.() || Promise.resolve([]));
      return out;
    });
})()`;
for (let i = 0; i < 3; i += 1) {
  const r = await page.evaluate(READ).catch((e) => ({ err: String(e).slice(0, 300) }));
  console.log(`--- 采样 ${i} ---`);
  console.log(JSON.stringify(r, null, 1));
  await sleep(6000);
}
await page.screenshot({ path: 'tests/out/editor-baseline.png' });
await browser.close();
