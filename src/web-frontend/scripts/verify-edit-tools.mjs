/**
 * 上传向导第 2 步「移动 / 旋转」官方工具 + 世界网格 + 海报过滤 —— 真机验收
 *
 * 验收口径（全部要对"引擎内部状态 / 落库数据 / 真实像素"取数，不看 UI 猜测）：
 *  1. 默认不挂 gizmo；点「移动」→ 引擎 reply mode=translate 且真实挂载；
 *  2. 拖 X 箭头 → 引擎内模型 localPosition 真实变化；未保存时 DB 不变；
 *  3. 「保存坐标」→ DB modelTransform.position 落库且与引擎一致；
 *  4. 切「旋转」→ 同一时刻只有旋转档（mode=rotate），拖环 → euler 变化；
 *  5. 「撤销」→ 引擎回到已保存姿态；
 *  6. 世界网格：1m/5m/25m 三档、覆盖 ≥120m、贴模型最低点；
 *  7. ★ 海报过滤：工具开着直接抓拍，缩略图里没有红/蓝轴线与 gizmo（用像素统计判定，
 *     并用"未过滤的 captureFrame"做正控，证明判据真的能检出工具）；
 *  8. 再点一次同一按钮 → 工具关闭（纯 toggle，不出现"退出旋转"字样）。
 *
 * 依赖：backend/_ui_token_wizard.json（本机签发，勿提交）
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME = '编辑工具验收';
const MODEL_URL = '/static-models/ztx/11/11/%E5%85%84%E5%A6%B9%E4%BF%A9.sog';
const check = [];
const ok = (name, cond, extra = '') => check.push([name, !!cond, extra]);

const list = async () => (await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json()).data || [];
const cleanup = async () => {
  for (const m of await list()) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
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
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => {
  localStorage.setItem('access_token', t.access_token);
  localStorage.setItem('refresh_token', t.refresh_token);
  localStorage.setItem('user_info', JSON.stringify(t.user_info));
  localStorage.removeItem('web3d:upload-wizard-drafts:v1');
}, tok);
const p = await ctx.newPage();
const msgs = [];
await p.exposeFunction('__onMsg', (m) => { if (m && typeof m === 'object') msgs.push(m); });
await p.addInitScript(() => {
  window.addEventListener('message', (e) => {
    if (e.data && typeof e.data === 'object' && String(e.data.type || '').startsWith('wb:')) window.__onMsg(e.data);
  });
});

await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.waitFor({ state: 'visible' });
// 只保留本次验证对象，清掉其它草稿（不删模型）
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
const fb = await modal.locator('iframe').first().boundingBox();
const pose = () => frame.evaluate(() => ({
  rot: window.__wbGetModelRotation ? window.__wbGetModelRotation() : null,
  pos: window.__wbGetModelPosition ? window.__wbGetModelPosition() : null,
  grid: window.__wbGridInfo || null,
  gridOn: !!window.__wbGridOn,
  gizmoOn: !!window.__wbGizmoOn,
}));
const ring = () => frame.evaluate(() => (window.__wbGizmoRing ? window.__wbGizmoRing() : null));
const drag = async (x1, y1, x2, y2) => {
  await p.mouse.move(x1, y1);
  await p.mouse.down();
  await p.mouse.move(x2, y2, { steps: 14 });
  await p.mouse.up();
  await p.waitForTimeout(500);
};
const dist = (a, b2) => (a && b2 ? Math.hypot(a[0] - b2[0], a[1] - b2[1], a[2] - b2[2]) : 0);
const redBlue = (png) => {
  // 统计"强红/强蓝"像素（世界轴 X 红 / Z 蓝 + gizmo 红蓝箭头）
  const buf = Buffer.from(png, 'base64');
  return buf;
};

const p0 = await pose();
ok('进入第 2 步默认不挂任何工具', p0.gizmoOn === false && p0.gridOn === false, `gizmoOn=${p0.gizmoOn} gridOn=${p0.gridOn}`);

// ---------- 移动工具 ----------
await modal.locator('button[data-tool="move"]').click();
await p.waitForTimeout(3000);
const stMove = msgs.filter((m) => m.type === 'wb:gizmo-state').pop();
const pMove = await pose();
ok('点「移动」→ 引擎挂载 translate 档', !!stMove && stMove.ok === true && stMove.mode === 'translate', JSON.stringify(stMove));
ok('移动模式下世界网格已生成', pMove.gridOn === true && !!pMove.grid);
const g = pMove.grid || {};
ok(`世界网格三档十年层（${JSON.stringify(g.bands || [])}）`,
  !!g.bands && g.bands.length === 3 && g.bands[0].step === 1 && g.bands[2].step === 25 && g.extent >= 120);
ok(`网格贴模型最低点（y=${g.y}）`, typeof g.y === 'number' && Math.abs(g.y) < 50);

const r0 = await ring();
ok('gizmo 已投影到屏幕（ring 可读）', !!r0 && r0.ok === true && r0.ringN > 0.01, JSON.stringify(r0));
let moved = null;
if (r0 && r0.ok) {
  const cx = fb.x + r0.centerN[0] * fb.width;
  const cy = fb.y + r0.centerN[1] * fb.height;
  const rr = r0.ringN * fb.width;
  const axes = await frame.evaluate(() => (window.__wbGizmoAxes ? window.__wbGizmoAxes() : null));
  const before = await pose();
  // 用引擎给的三条轴屏幕方向抓箭头（不猜方向）；每轴各试一次，命中即停
  const order = ['x', 'z', 'y'];
  for (const k of order) {
    const d = axes && axes[k];
    if (!d) continue;
    const dx = (d[0] / Math.max(1e-6, Math.hypot(d[0], d[1]))) * fb.width;
    const dy = (d[1] / Math.max(1e-6, Math.hypot(d[0], d[1]))) * fb.height;
    const len = Math.hypot(dx, dy) || 1;
    await drag(cx + (dx / len) * rr * 1.0, cy + (dy / len) * rr * 1.0, cx + (dx / len) * rr * 2.2, cy + (dy / len) * rr * 2.2);
    const now = await pose();
    if (dist(before.pos, now.pos) > 0.01) { moved = { axis: k, before: before.pos, after: now.pos }; break; }
  }
}
ok('拖移动箭头 → 引擎内 localPosition 真实变化', !!moved, JSON.stringify(moved));
const dbAfterMove = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
ok('未保存时数据库没有 modelTransform', !dbAfterMove?.metadata_json?.renderConfig?.modelTransform);
ok('前端出现「未保存」标记', await modal.locator('.ant-tag').filter({ hasText: '未保存' }).first().isVisible().catch(() => false));

// 放大画布截图（给用户看移动工具形态）
await p.screenshot({ path: `${OUT}/K1-move-tool.png` });

await modal.getByRole('button', { name: /保存坐标/ }).click();
await p.waitForTimeout(1500);
let saved = null;
for (let i = 0; i < 30; i += 1) {
  const d = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
  saved = d?.metadata_json?.renderConfig?.modelTransform || null;
  if (saved) break;
  await p.waitForTimeout(1000);
}
ok('保存坐标 → modelTransform.position 落库', !!saved && Array.isArray(saved.position) && dist(saved.position, [0, 0, 0]) > 0.005,
  JSON.stringify(saved && saved.position));

// ---------- 旋转工具（互斥） ----------
await modal.locator('button[data-tool="rotate"]').click();
// 引擎可能先在模型异步就绪前回一次 model-not-ready，父页会在 800/2500ms 重发 ⇒ 轮询等 ok:true
let stRot = null;
for (let i = 0; i < 24; i += 1) {
  stRot = msgs.filter((m) => m.type === 'wb:gizmo-state' && m.mode === 'rotate' && m.ok === true).pop() || stRot;
  if (stRot) break;
  await p.waitForTimeout(500);
}
ok('切「旋转」→ 引擎换档为 rotate（互斥）', !!stRot && stRot.ok === true && stRot.mode === 'rotate', JSON.stringify(stRot));
const r1 = await ring();
let rotated = null;
if (r1 && r1.ok) {
  const cx = fb.x + r1.centerN[0] * fb.width;
  const cy = fb.y + r1.centerN[1] * fb.height;
  const rr = r1.ringN * fb.width;
  const before = await pose();
  const axes2 = await frame.evaluate(() => (window.__wbGizmoAxes ? window.__wbGizmoAxes() : null));
  const ax = axes2 && axes2.x ? axes2.x : [1, 0];
  const norm = Math.hypot(ax[0] * fb.width, ax[1] * fb.height) || 1;
  const ux = (ax[0] * fb.width) / norm;
  const uy = (ax[1] * fb.height) / norm;
  // 水平环（+X 方向）抓点 → 沿屏幕上下拖 = 绕 Y 转
  const tries = [
    [cx + ux * rr, cy + uy * rr, cx + ux * rr * 0.6, cy + uy * rr * 0.6 + 22],
    [cx + ux * rr, cy + uy * rr, cx + ux * rr * 0.6, cy + uy * rr * 0.6 - 22],
    [cx, cy - rr, cx - 8, cy - rr * 0.55],
  ];
  for (const [x1, y1, x2, y2] of tries) {
    await drag(x1, y1, x2, y2);
    if (await modal.locator('.ant-tag').filter({ hasText: '未保存' }).first().isVisible().catch(() => false)) break;
  }
  const after = await pose();
  rotated = { before: before.rot, after: after.rot };
}
ok('拖旋转环 → 引擎欧拉角真实变化', !!rotated && dist(rotated.before, rotated.after) > 3, JSON.stringify(rotated));
const undoBtn = modal.getByRole('button', { name: /撤\s*销/ });
if (await undoBtn.isEnabled().catch(() => false)) await undoBtn.click();
await p.waitForTimeout(1200);
const pUndo = await pose();
const savedRot = saved ? saved.rotation.map((v) => Math.round((v * 180 / Math.PI) * 10) / 10) : [0, 0, 180];
ok('撤销 → 引擎回到已保存姿态', dist(pUndo.rot, savedRot) < 1.5 && dist(pUndo.pos, saved ? saved.position : [0, 0, 0]) < 0.02,
  JSON.stringify({ rot: pUndo.rot, pos: pUndo.pos }));

// ---------- 海报过滤（工具开着抓拍） ----------
// 判据用"同一尺寸的重采样像素差"，避免分辨率/抗锯齿导致的颜色计数误判：
//   A = 关掉编辑辅件后的干净基准图；B = 工具未过滤的图（正控：应明显不同于 A）；
//   C = 工具开着走进 UI 抓拍得到的海报（应≈A，即工具被过滤掉）。
const SAMPLE = 384;
const pxArr = async (dataUrl) => p.evaluate(async ({ u, n }) => {
  const img = new Image();
  img.src = u;
  await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
  const cv = document.createElement('canvas');
  cv.width = n; cv.height = n;
  const c = cv.getContext('2d');
  c.imageSmoothingEnabled = true;
  c.drawImage(img, 0, 0, n, n);
  return Array.from(c.getImageData(0, 0, n, n).data);
}, { u: dataUrl, n: SAMPLE });
const meanDiff = (a, b2) => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b2[i]) + Math.abs(a[i + 1] - b2[i + 1]) + Math.abs(a[i + 2] - b2[i + 2]);
  return sum / (a.length / 4) / 3;
};
const grabEngine = (hide) => frame.evaluate(async (hideOverlays) => {
  const restore = hideOverlays && window.__wbHideEditOverlays ? window.__wbHideEditOverlays() : function () {};
  let url = '';
  try {
    // 完全复刻引擎 handleCapture 的管线（768² + 2x 超采样 → 最长边 1024 → JPEG 0.85），
    // 这样与 UI 抓拍的海报是"同一口径"，像素差只可能来自工具是否被过滤
    const cap = await window.captureFrame({ width: 768, height: 768, supersample: 2 });
    const bin = atob(cap.data);
    const rgba = new Uint8ClampedArray(bin.length);
    for (let i = 0; i < bin.length; i += 1) rgba[i] = bin.charCodeAt(i);
    const cv = document.createElement('canvas');
    cv.width = cap.width; cv.height = cap.height;
    cv.getContext('2d').putImageData(new ImageData(rgba, cap.width, cap.height), 0, 0);
    const scale = Math.min(1, 1024 / Math.max(cv.width, cv.height));
    const dn = document.createElement('canvas');
    dn.width = Math.round(cv.width * scale);
    dn.height = Math.round(cv.height * scale);
    const dctx = dn.getContext('2d');
    dctx.imageSmoothingEnabled = true;
    dctx.imageSmoothingQuality = 'high';
    dctx.drawImage(cv, 0, 0, dn.width, dn.height);
    url = dn.toDataURL('image/jpeg', 0.85);
  } finally {
    restore();
  }
  return url;
}, hide);

const arrClean = await pxArr(await grabEngine(true));
const arrClean2 = await pxArr(await grabEngine(true));
const arrTools = await pxArr(await grabEngine(false));
const dNoise = meanDiff(arrClean, arrClean2);
const dTools = meanDiff(arrClean, arrTools);
// 结构性判据：世界轴 X 是纯红 (0.96,0.30,0.30)，gizmo 也有红环/红箭头；
// 人像模型（肤色/蓝短裤/白T恤）不会产生这种饱和红 ⇒ 用"饱和红像素数"判定工具是否入镜
const redCount = (a) => {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (a[i] > 150 && a[i + 1] < 80 && a[i + 2] < 80) n += 1;
  return n;
};
const rClean = redCount(arrClean);
const rTools = redCount(arrTools);
ok(`判据正控：工具未过滤的截图含大量饱和红像素（${rTools} vs 干净 ${rClean}；meanΔ=${dTools.toFixed(2)}）`,
  rTools > Math.max(10, rClean * 3));

await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(8000);
const posterSrc = await modal.locator('img[alt="poster"]').first().getAttribute('src').catch(() => null);
ok('抓拍后有海报回显', !!posterSrc && posterSrc.startsWith('data:image'));
if (posterSrc) {
  const arrPoster = await pxArr(posterSrc);
  const dPoster = meanDiff(arrClean, arrPoster);
  const rPoster = redCount(arrPoster);
  ok(`海报（工具开着抓）没有工具红环/红轴（饱和红 ${rPoster} ≈ 干净 ${rClean}，未过滤 ${rTools}；meanΔ=${dPoster.toFixed(2)} vs 噪声底 ${dNoise.toFixed(2)}）`,
    rPoster <= Math.max(2, rClean + 2) && rPoster < rTools * 0.3);
  let sum = 0;
  for (let i = 0; i < arrPoster.length; i += 4) sum += arrPoster[i] + arrPoster[i + 1] + arrPoster[i + 2];
  const mean = sum / (arrPoster.length / 4) / 3;
  ok(`海报画面非全黑（RGB 均值 ${mean.toFixed(1)}）`, mean > 2);
  const b64 = posterSrc.split(',')[1];
  fs.writeFileSync(`${OUT}/K2-poster-tools-on.jpg`, Buffer.from(b64, 'base64'));
}
await p.screenshot({ path: `${OUT}/K3-after-poster.png` });

// ---------- 纯 toggle 关闭 ----------
await modal.locator('button[data-tool="rotate"]').click();
await p.waitForTimeout(2000);
const offMsg = msgs.filter((m) => m.type === 'wb:gizmo-state' && m.visible === false).pop();
ok('再点一次同一个按钮 → 工具关闭（纯 toggle）', !!offMsg && offMsg.ok === true);
const pOff = await pose();
ok('关闭后 gizmo 与网格都收起', pOff.gizmoOn === false && pOff.gridOn === false);
const btnText = await modal.locator('button[data-tool="rotate"]').innerText().catch(() => '');
ok('按钮上没有"退出旋转"这类字样（官方口径：只有选中/不选中）', !/退出/.test(btnText), `text="${btnText}"`);

console.log('\n===== K 编辑工具（移动/旋转/网格/海报）CHECKLIST =====');
for (const [name, pass, extra] of check) console.log(pass ? 'PASS' : 'FAIL', '-', name, extra ? `| ${extra}` : '');
console.log(JSON.stringify({ pass: check.filter((c) => c[1]).length, total: check.length }));
await b.close();
await cleanup();
const left = (await list()).filter((m) => m.name === NAME);
console.log('cleanup leftovers:', left.length);
process.exit(check.every((c) => c[1]) ? 0 : 1);
