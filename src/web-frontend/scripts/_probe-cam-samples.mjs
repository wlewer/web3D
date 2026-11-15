/**
 * 抽样对账：已存镜头的模型 —— 海报里模型占比 vs 前台同机位渲染占比
 * 用法：node scripts/_probe-cam-samples.mjs [数量]
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const N = Number(process.argv[2] || 5);
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}` };
const OUT = 'tests/out/wizard-e2e';

const list = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json();
const rows = (list.data || []).filter((m) => {
  const cp = m.cameraParams || m.camera_params;
  const content = m.streamUrl || m.stream_url || m.modelUrl || m.model_url;
  const thumb = m.thumbnailUrl || m.thumbnail_url;
  return cp && content && thumb;
});
// 尽量覆盖不同形态：优先取点开是 SOG/meta 的
const pick = rows.slice(0, N);
console.log('candidates:', pick.length, pick.map((m) => m.name).join(' | '));

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1920, height: 1000 } });
const page = await ctx.newPage();

const ratioOf = (file) => page.evaluate(async (u) => {
  const img = new Image();
  img.src = u;
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  const cv = document.createElement('canvas');
  cv.width = img.width; cv.height = img.height;
  const c = cv.getContext('2d');
  c.drawImage(img, 0, 0);
  const d = c.getImageData(0, 0, cv.width, cv.height).data;
  let top = cv.height; let bot = -1;
  for (let y = 0; y < cv.height; y += 1) {
    let hit = false;
    for (let x = 0; x < cv.width; x += 4) {
      const i = (y * cv.width + x) * 4;
      if (d[i] + d[i + 1] + d[i + 2] > 120) { hit = true; break; }
    }
    if (hit) { if (y < top) top = y; bot = y; }
  }
  return bot < 0 ? 0 : (bot - top + 1) / cv.height;
}, `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`);

const out = [];
for (const m of pick) {
  const cpRaw = m.cameraParams || m.camera_params;
  let cam = null;
  try { cam = JSON.parse(cpRaw); } catch { cam = null; }
  if (!cam) { out.push({ name: m.name, note: 'camera 解析失败' }); continue; }
  const camBody = { ...cam };
  delete camBody.mode; delete camBody.cm;
  let camStr = null;
  if (Array.isArray(cam.angles)) {
    camStr = JSON.stringify(camBody);
  } else if (Array.isArray(cam.position) && Array.isArray(cam.target)) {
    // 与父页同口径：position+target → angles+distance（无 fov 时用引擎默认 75）
    const [px, py, pz] = cam.position; const [tx, ty, tz] = cam.target;
    const dx = px - tx, dy = py - ty, dz = pz - tz;
    const d = Math.hypot(dx, dy, dz) || 1;
    camStr = JSON.stringify({ position: cam.position, angles: [Math.asin(-dy / d) * 180 / Math.PI, Math.atan2(dx, dz) * 180 / Math.PI, 0], distance: d, fov: cam.fov || 75, ...(Number.isFinite(cam.vfov) ? { vfov: cam.vfov } : {}) });
  }
  const content = m.streamUrl || m.stream_url || m.modelUrl || m.model_url;
  const url = `http://127.0.0.1:8000/app/supersplat-viewer26/index.html?content=${encodeURIComponent(content)}&noui=1${camStr ? `&camera=${encodeURIComponent(camStr)}` : ''}`;
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 25; i += 1) {
    await page.waitForTimeout(1000);
    const ready = await page.evaluate(() => {
      try { const g = window.__wbGlobal && window.__wbGlobal(); return !!(g && g.state && g.state.loaded); } catch { return false; }
    }).catch(() => false);
    if (ready) break;
  }
  await page.waitForTimeout(8000);
  const shot = `${OUT}/audit-${out.length}.png`;
  await page.screenshot({ path: shot });
  const st = await page.evaluate(() => {
    const g = window.__wbGlobal();
    const e = g.app.root.findByName('camera');
    return { fov: +e.camera.fov.toFixed(2), hfov: e.camera.horizontalFov };
  });
  const posterFile = `${OUT}/audit-${out.length}-poster.jpg`;
  const thumbUrl = (m.thumbnailUrl || m.thumbnail_url).replace(/^\/app/, 'http://127.0.0.1:8000/app');
  const r = await fetch(thumbUrl);
  fs.writeFileSync(posterFile, Buffer.from(await r.arrayBuffer()));
  const rp = await ratioOf(posterFile);
  const rf = await ratioOf(shot);
  out.push({ name: m.name, poster: +(rp * 100).toFixed(1), front: +(rf * 100).toFixed(1), delta: +((rf - rp) * 100).toFixed(1), fov: st.fov, hfov: st.hfov, hasVfov: Number.isFinite(cam.vfov) });
  console.log(JSON.stringify(out[out.length - 1]));
}
await b.close();
fs.writeFileSync(`${OUT}/audit-summary.json`, JSON.stringify(out, null, 2));
console.log('summary written');
