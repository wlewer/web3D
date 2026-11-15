/**
 * 官方 PlayCanvas RotateGizmo 真机验收（上传向导第 2 步「旋转」）
 *
 * 验收口径（必须全部为"真实操控"证据，不接受仅 UI 出现）：
 *   1. 点「旋转」后引擎回执 wb:gizmo-state{ok:true}，并给出环的屏幕位置（centerN/ringN）；
 *   2. 鼠标拖拽环 → **引擎内模型欧拉角真实变化**（iframe 内 __wbGetModelRotation 读取）；
 *   3. 拖拽结束引擎回 wb:gizmo-done{rotation}，前端出现「未保存」；
 *   4. 撤销 → 引擎角度回到基线 0/0/180（未落库）；
 *   5. 保存坐标 → 后端 metadata_json.renderConfig.modelTransform 落库；
 *   6. 退出旋转 → wb:gizmo-state{visible:false} 且网格关闭。
 *
 * 依赖：backend/_ui_token_wizard.json（本机签发，勿提交）
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const check = [];
const NAME = '官方旋转器验证';

const cleanup = async () => {
  const l = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json();
  for (const m of l.data || []) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
await cleanup();
const s = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ name: NAME, category: 'other', format: 'spz', model_url: '/static-models/robot-head.spz', file_size: 1 }),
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
const msgs = { gizmo: [], grid: [], moves: [], dones: [] };
await p.exposeFunction('__onMsg', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'wb:gizmo-state') msgs.gizmo.push(m);
  if (m.type === 'wb:grid-done') msgs.grid.push(m);
  if (m.type === 'wb:gizmo-move') msgs.moves.push(m);
  if (m.type === 'wb:gizmo-done') msgs.dones.push(m);
});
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
// 清掉队列里的其它草稿（只移除队列项，不删模型），只留本次验证对象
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
await p.waitForTimeout(6000); // 等引擎/模型就绪

const frame = p.frames().find((f) => f.url().includes('supersplat-viewer26'));
if (!frame) throw new Error('未找到引擎 iframe');
const euler = async () => frame.evaluate(() => (window.__wbGetModelRotation ? window.__wbGetModelRotation().map((v) => Math.round(v * 10) / 10) : null));
const camPos = async () => frame.evaluate(() => {
  const g = window.__wbGlobal && window.__wbGlobal();
  if (!g || !g.camera) return null;
  const p = g.camera.getPosition();
  return [p.x, p.y, p.z];
});
const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0);

check.push(['默认不显示旋转器（引擎侧未挂载）', (await frame.evaluate(() => !!window.__wbGizmoOn)) === false]);

await modal.locator('button[data-tool="rotate"]').click();
await p.waitForTimeout(8000);

const state = msgs.gizmo.filter((m) => m.visible === true).pop();
check.push(['引擎回执 gizmo ok（官方 RotateGizmo 已挂载）', !!state && state.ok === true]);
const ring = await frame.evaluate(() => (window.__wbGizmoRing ? window.__wbGizmoRing() : null));
const ringPx = ring ? ring.ringN * 800 : 0; // 近似：iframe 宽约 800
check.push([`环已投影（ringN=${ring ? ring.ringN.toFixed(3) : '-'}）`, !!ring && ring.ok === true && ring.ringN > 0.02 && ring.ringN < 0.3]);

const fb = await modal.locator('iframe').first().boundingBox();
const cx = fb.x + ring.centerN[0] * fb.width;
const cy = fb.y + ring.centerN[1] * fb.height;
const R = ring.ringN * fb.width;
check.push([`环半径约 70px（实测 ${Math.round(R)}px，官方恒定尺寸口径）`, R >= 45 && R <= 100]);
const gridInfo = await frame.evaluate(() => window.__wbGridInfo || null);
check.push([`世界网格 1m 一格 + 5m 主线（unit=${gridInfo ? gridInfo.unit : '-'}，extent=${gridInfo ? gridInfo.extent : '-'}m）`,
  !!gridInfo && gridInfo.unit === 1 && gridInfo.majorEvery === 5 && gridInfo.extent >= 12]);

const refreshRing = async () => {
  const r2 = await frame.evaluate(() => (window.__wbGizmoRing ? window.__wbGizmoRing() : null));
  return { x: fb.x + r2.centerN[0] * fb.width, y: fb.y + r2.centerN[1] * fb.height, r: r2.ringN * fb.width };
};

const drag = async (x1, y1, x2, y2) => {
  await p.mouse.move(x1, y1);
  await p.mouse.down();
  await p.mouse.move(x2, y2, { steps: 12 });
  await p.mouse.up();
  await p.waitForTimeout(600);
};

const before = await euler();
// 先量"无输入时的相机漂移"（取景动画/阻尼收敛），用 3×漂移 作为判定阈值
const camA = await camPos();
await p.waitForTimeout(2200);
const camB = await camPos();
const drift = dist(camA, camB);
const cam0 = camB;
// 1) 水平环（+X 方向）：绕 Y
let r1 = await refreshRing();
await drag(r1.x + r1.r, r1.y, r1.x + r1.r * 0.7, r1.y + 14);
const afterY = await euler();
// 2) 竖直环（-Y 方向）：绕 X
r1 = await refreshRing();
await drag(r1.x, r1.y - r1.r, r1.x - 6, r1.y - r1.r * 0.7);
const afterX = await euler();
// 3) 外环 45°：绕 Z
r1 = await refreshRing();
await drag(r1.x + r1.r * 0.707, r1.y - r1.r * 0.707, r1.x + r1.r * 0.5, r1.y - r1.r * 0.86);
const afterZ = await euler();

const diff = (a, b2) => (a && b2 ? Math.max(Math.abs(a[0] - b2[0]), Math.abs(a[1] - b2[1]), Math.abs(a[2] - b2[2])) : 0);
check.push(['拖 Y 环 → 引擎欧拉Y 真实变化', diff(before, afterY) > 3]);
check.push(['拖 X 环 → 引擎欧拉 继续变化', diff(afterY, afterX) > 3]);
check.push(['拖 Z 环 → 引擎欧拉 继续变化', diff(afterX, afterZ) > 3]);
const cam1 = await camPos();
check.push([`拖环时相机不动（移动 ${dist(cam0, cam1).toFixed(3)} ≤ max(0.08, 4×漂移 ${drift.toFixed(3)})）`, dist(cam0, cam1) <= Math.max(0.08, drift * 4)]);

// 空白处拖动 → 相机仍可环绕（官方工具不锁场景交互）
await drag(cx + 120, cy + 90, cx + 170, cy + 90);
const cam2 = await camPos();
check.push(['空白处拖动 → 相机仍可环绕观察', dist(cam1, cam2) > 0.05]);
// 滚轮 → 仍可缩放
const cam3 = await camPos();
await p.mouse.move(cx, cy);
await p.mouse.wheel(0, -400);
await p.waitForTimeout(900);
const cam4 = await camPos();
check.push(['滚轮 → 相机仍可缩放', dist(cam3, cam4) > 0.02]);
check.push(['拖拽过程引擎回传 wb:gizmo-move', msgs.moves.length > 0]);
check.push(['松手引擎回传 wb:gizmo-done', msgs.dones.length > 0]);
check.push(['前端出现「未保存」标记', await modal.locator('.ant-tag').filter({ hasText: '未保存' }).first().isVisible().catch(() => false)]);
await p.screenshot({ path: `${OUT}/J2-gizmo-xyz.png` });

// 撤销 → 引擎回基线
await modal.getByRole('button', { name: /撤\s*销/ }).click();
await p.waitForTimeout(800);
const afterUndo = await euler();
check.push(['撤销 → 引擎回到基线 0/0/180', !!afterUndo && Math.abs(afterUndo[0]) < 1 && Math.abs(afterUndo[1]) < 1 && Math.abs(afterUndo[2] - 180) < 1]);
const beforeDb = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
check.push(['未保存时数据库未变', !beforeDb?.metadata_json?.renderConfig?.modelTransform]);

// 再转 + 保存
r1 = await refreshRing();
await drag(r1.x + r1.r, r1.y, r1.x + r1.r * 0.6, r1.y);
const mid1 = await euler();
if (diff(mid1, afterUndo) <= 3) {
  // 环太细可能擦边：补一次，确保确实改到角度
  r1 = await refreshRing();
  await drag(r1.x, r1.y - r1.r, r1.x, r1.y - r1.r * 0.62);
}
const afterY2 = await euler();
check.push(['保存前确有新的角度变化', diff(afterY2, afterUndo) > 3]);
await modal.getByRole('button', { name: '保存坐标' }).click();
let rot = null;
for (let i = 0; i < 15; i += 1) {
  const d = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
  rot = d?.metadata_json?.renderConfig?.modelTransform?.rotation || null;
  if (rot) break;
  await p.waitForTimeout(1000);
}
const rotDeg = rot ? rot.map((v) => (Math.round((v * 180 / Math.PI) * 10) / 10)) : null;
check.push(['保存后 modelTransform 落库（弧度契约）', !!rot]);
check.push(['落库角度与引擎当前一致（±1°）', !!rotDeg && !!afterY2 && diff(rotDeg, afterY2) < 1.2]);
await p.screenshot({ path: `${OUT}/J3-gizmo-saved.png` });

// 再点一次（纯 toggle）→ gizmo 关闭 + 网格关闭
await modal.locator('button[data-tool="rotate"]').click(); // 纯 toggle：再点一次即关闭
await p.waitForTimeout(1800);
const off = msgs.gizmo.filter((m) => m.visible === false).pop();
check.push(['再点一次（toggle）→ 引擎回执 visible=false', !!off && off.ok === true]);
check.push(['再点一次 → 网格关闭', msgs.grid.some((m) => m && m.visible === false)]);

console.log('\n===== J2(official gizmo) CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ before, afterX, afterY, afterZ, afterUndo, afterY2, rotDeg, R: Math.round(R), ringN: ring?.ringN }));
await b.close();
await cleanup();
