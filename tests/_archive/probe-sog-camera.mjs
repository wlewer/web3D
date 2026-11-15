/**
 * probe-sog-camera.mjs — 从 streamed-sog 播放器抓实际机位 → 同机位复刻到 LOD viewer（2026-10-14）
 * ① 打开 /app/streamed-sog/（石头绿植园），hook iframe 的 camera:state 消息抓 camPos+view 矩阵；
 * ② 由 view 矩阵反推朝向，target=camPos+forward*k；
 * ③ 同机位发 restore-camera 给 LOD viewer，截图对比「同机位是否=同观感」。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'sog-cam');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });

// ① hook 消息（在页面脚本前注入）
await page.addInitScript(() => {
  window.__camStates = [];
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d && (d.type === 'camera:state' || (typeof d === 'string' && d.startsWith('camera:state')))) {
      try { window.__camStates.push(typeof d === 'string' ? d : JSON.stringify(d).slice(0, 2000)); } catch {}
    }
  });
});
await page.goto('http://127.0.0.1:5173/app/streamed-sog/', { waitUntil: 'domcontentloaded' });
// 点进 石头绿植园（网格卡片）
try {
  const card = page.locator('text=石头绿植园').first();
  await card.waitFor({ state: 'visible', timeout: 20000 });
  await card.click();
  console.log('已点击 石头绿植园 卡片');
} catch (e) { console.log('卡片点击失败:', e.message.slice(0, 80)); }
console.log('等模型与相机稳定…');
await page.waitForTimeout(30000);
await page.screenshot({ path: join(OUT, 'sog-view.png') });
const cams = await page.evaluate(() => (window.__camStates || []).slice(-3));
console.log('捕获 camera:state 条数=', cams.length);
cams.forEach((c, i) => console.log(`cam[${i}]=`, String(c).slice(0, 400)));

// ② 解析最后一条（JSON 对象协议优先）
let pose = null;
for (let i = cams.length - 1; i >= 0 && !pose; i--) {
  try {
    const o = JSON.parse(cams[i]);
    const d = o.content || o;
    if (d.camPos && d.view) {
      // view 矩阵列主序 16 元素；相机前向 = -第三列(z 轴)
      const v = d.view;
      const fwd = [-v[8], -v[9], -v[10]];
      const k = 40;
      pose = { position: d.camPos, target: [d.camPos[0] + fwd[0] * k, d.camPos[1] + fwd[1] * k, d.camPos[2] + fwd[2] * k] };
    }
  } catch {}
}
console.log('解析机位=', JSON.stringify(pose));

// ③ 同机位复刻到 LOD viewer
if (pose) {
  const p2 = await b.newPage({ viewport: { width: 1100, height: 640 } });
  await p2.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i++) {
    const s = await p2.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
    if (s && s.p >= 0.99 && !s.playing) break;
    await p2.waitForTimeout(1000);
  }
  await p2.waitForTimeout(5000);
  const pose2 = JSON.parse(JSON.stringify(pose));
  await p2.evaluate((pm) => window.postMessage({ type: 'restore-camera', content: { position: pm.position, target: pm.target } }, '*'), pose2);
  await p2.waitForTimeout(3500);
  await p2.screenshot({ path: join(OUT, 'lod-same-cam.png') });
  console.log('LOD 同机位截图已存');
  await p2.close();
}
await b.close();
