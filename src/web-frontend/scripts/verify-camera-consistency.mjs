/**
 * 「保存镜头 ≠ 前端打开」验收（用户实证：后台海报全身、前台只剩半身）
 *
 * 真因：海报是 1:1 **方形**抓拍（fov 被当纵向用），而宽屏前台把同一个 75° 当**横向**用
 *      ⇒ 纵向可视范围 75°→约 40°，模型被放大近 2 倍。
 * 修法：FOV 统一按**纵向**消费（快照 vfov 优先；旧库 fov 即当时方形海报的纵向值），
 *      海报抓拍也改用"预览当时的纵向 FOV"，三处同口径。
 *
 * 判据（全部对真实像素取数）：
 *   1. 新抓拍落库的 camera_params 含 vfov，且等于预览画面当时的纵向 FOV（±1°）；
 *   2. 海报里模型的**高度占比** 与 前台同机位渲染（1920×912，前端弹框口径）高度占比相差 ≤ 0.12；
 *   3. 旧库（无 vfov）镜头同样成立：前台不再比海报"贴近"。
 * 依赖：backend/_ui_token_wizard.json
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME = '镜头一致性验收';
const MODEL_URL = '/static-models/ztx/11/11/%E5%85%84%E5%A6%B9%E4%BF%A9.sog';
const LEGACY_CAM = '{"position":[1.9437177486694404,1.498989571615099,-0.8524513166551363],"angles":[-17.015339085408453,112.55436615440215,0],"distance":1.9771447783455507,"fov":75}';
const LEGACY_CONTENT = '/static-models/converted/%E9%87%91%E5%8F%91%E5%A5%B3%E5%A3%AB/meta.json';
const LEGACY_POSTER = 'http://127.0.0.1:8000/app/covers/c1fd9a8a_thumb.jpg';
const check = [];
const ok = (n, c, e = '') => check.push([n, !!c, e]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => { for (const m of await list()) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H }); };
await cleanup();
const s = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ name: NAME, category: 'other', format: 'sog', model_url: MODEL_URL, file_size: 1 }),
})).json();
if (!s?.id) throw new Error('创建测试模型失败');

const b = await pw.chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});

// ---------- 1) 后台预览抓拍 ----------
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
}, tok);
const p = await ctx.newPage();
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
for (let i = 0; i < 20; i += 1) {
  const inputs = modal.locator('input.ant-input');
  const n = await inputs.count();
  let removed = false;
  for (let j = 0; j < n; j += 1) {
    const v = await inputs.nth(j).inputValue().catch(() => '');
    if (v && v !== NAME) {
      const del = modal.locator('button:has(.anticon-delete)').nth(j);
      if (await del.count()) { await del.click(); removed = true; break; }
    }
  }
  if (!removed) break;
  await p.waitForTimeout(150);
}
await modal.locator('.ant-modal-footer button.ant-btn-primary').click();
await modal.getByText('模型姿态', { exact: true }).waitFor({ timeout: 20000 });
await p.waitForTimeout(6000);
const frame = p.frames().find((f) => f.url().includes('supersplat-viewer26'));
if (!frame) throw new Error('未找到引擎 iframe');
const canvasInfo = await frame.evaluate(() => {
  const g = window.__wbGlobal();
  const cv = g.app.graphicsDevice.canvas;
  const e = g.app.root.findByName('camera');
  return { w: cv.width, h: cv.height, fov: e.camera.fov, hfov: e.camera.horizontalFov };
});
const aspect = canvasInfo.w / canvasInfo.h;
const expectVfov = canvasInfo.hfov ? (2 * Math.atan(Math.tan((canvasInfo.fov * Math.PI) / 360)) / aspect) * (180 / Math.PI) : canvasInfo.fov;
console.log('预览画面', JSON.stringify(canvasInfo), 'vFOV=', expectVfov.toFixed(2));

await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(9000);
const capLogs = await frame.evaluate(() => (window.__wbLogBuf||[]).map(x=>x.text).filter(t=>/wb:fov/.test(t)));
console.log('capture logs:', JSON.stringify(capLogs));
const savedModel = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
const camRaw = savedModel?.camera_params || savedModel?.cameraParams || '';
let cam = null;
try { cam = camRaw ? JSON.parse(camRaw) : null; } catch { cam = null; }
ok('抓拍落库 camera_params', !!cam && Array.isArray(cam.position), String(camRaw));
ok(`落库含 vfov 且等于预览纵向 FOV（${cam && cam.vfov} vs ${expectVfov.toFixed(2)}）`,
  !!cam && Number.isFinite(cam.vfov) && Math.abs(cam.vfov - expectVfov) < 1.2);

// 海报像素占比
const posterPath = `${OUT}/K4-poster-vfov.jpg`;
const posterSrc = await modal.locator('img[alt="poster"]').first().getAttribute('src').catch(() => null);
if (posterSrc && posterSrc.startsWith('data:')) fs.writeFileSync(posterPath, Buffer.from(posterSrc.split(',')[1], 'base64'));

// ---------- 2) 前端同机位渲染（1920×912，弹框口径） ----------
await ctx.close();
const ctx2 = await b.newContext({ viewport: { width: 1920, height: 1000 } });
const page2 = await ctx2.newPage();
const shotFront = async (content, camJson, outPng) => {
  const url = `http://127.0.0.1:8000/app/supersplat-viewer26/index.html?content=${content}&noui=1${camJson ? `&camera=${encodeURIComponent(camJson)}` : ''}`;
  await page2.goto(url, { waitUntil: 'domcontentloaded' });
  await page2.waitForTimeout(11000);
  await page2.screenshot({ path: outPng });
  return page2.evaluate(() => {
    const g = window.__wbGlobal();
    const e = g.app.root.findByName('camera');
    const p = e.getPosition();
    const r = e.getEulerAngles();
    const sb = window.__wbSceneBound;
    return { fov: e.camera.fov, hfov: e.camera.horizontalFov,
      pos: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)],
      ang: [+r.x.toFixed(1), +r.y.toFixed(1), +r.z.toFixed(1)],
      half: sb ? +sb.halfExtents.length().toFixed(2) : null };
  });
};
const camNoMode = cam ? Object.fromEntries(Object.entries(cam).filter(([k]) => k !== 'mode' && k !== 'cm')) : null;
const legend = camNoMode ? JSON.stringify(camNoMode) : null;
const stNew = await shotFront(MODEL_URL, legend, `${OUT}/K5-front-new.png`);
const stOld = await shotFront(LEGACY_CONTENT, LEGACY_CAM, `${OUT}/K6-front-legacy.png`);
ok(`新镜头前台按纵向 FOV 渲染（fov=${stNew.fov}, hfov=${stNew.hfov}, pos=${JSON.stringify(stNew.pos)}, ang=${JSON.stringify(stNew.ang)}, half=${stNew.half}）`, stNew.hfov === false);
ok(`旧镜头前台也按纵向 FOV 渲染（fov=${stOld.fov}, hfov=${stOld.hfov}）`, stOld.hfov === false);

// 旧库海报（同一张历史缩略图）
const r = await fetch(LEGACY_POSTER);
fs.writeFileSync(`${OUT}/K7-poster-legacy.jpg`, Buffer.from(await r.arrayBuffer()));

// ---------- 3) 像素占比对账（模型高度占画面高度的比例） ----------
const ratioPage = page2;
const ratioOf = async (file) => {
  const dataUrl = `data:image/jpeg;base64,${fs.readFileSync(file).toString('base64')}`;
  return ratioPage.evaluate(async (u) => {
    const img = new Image();
    img.src = u;
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    const cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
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
  }, dataUrl);
};
const rPosterNew = await ratioOf(`${OUT}/K4-poster-vfov.jpg`);
const rFrontNew = await ratioOf(`${OUT}/K5-front-new.png`);
const rPosterOld = await ratioOf(`${OUT}/K7-poster-legacy.jpg`);
const rFrontOld = await ratioOf(`${OUT}/K6-front-legacy.png`);
ok(`新镜头：海报与前台模型占比一致（海报 ${(rPosterNew * 100).toFixed(1)}% vs 前台 ${(rFrontNew * 100).toFixed(1)}%）`,
  rPosterNew > 0.15 && Math.abs(rPosterNew - rFrontNew) <= 0.12);
ok(`旧镜头：前台不再比海报"贴近"（海报 ${(rPosterOld * 100).toFixed(1)}% vs 前台 ${(rFrontOld * 100).toFixed(1)}%）`,
  rPosterOld > 0.15 && Math.abs(rPosterOld - rFrontOld) <= 0.12);
await ctx2.close();
await b.close();

console.log('\n===== CAM CHECKLIST =====');
for (const [n, pass, e] of check) console.log(pass ? 'PASS' : 'FAIL', '-', n, e ? `| ${e}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await cleanup();
console.log('cleanup leftovers:', (await list()).filter((m) => m.name === NAME).length);
process.exit(check.every((c) => c[1]) ? 0 : 1);
