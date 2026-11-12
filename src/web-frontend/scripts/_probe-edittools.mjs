/**
 * 一次性探针：上传向导第 2 步「移动 / 旋转」官方工具 + 世界网格 实拍取证
 * 用法：node scripts/_probe-edittools.mjs [move|rotate|both]
 * 产物：tests/out/wizard-e2e/probe-move.png / probe-rotate.png / probe-poster.png
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const MODE = process.argv[2] || 'both';
const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const OUT = 'tests/out/wizard-e2e';
const NAME = '编辑工具探针';

const cleanup = async () => {
  const l = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json();
  for (const m of l.data || []) if (m.name === NAME) await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
await cleanup();
const s = await (await fetch(`${API}/models/`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ name: NAME, category: 'other', format: 'spz', model_url: '/static-models/ztx/11/11/%E5%85%84%E5%A6%B9%E4%BF%A9.sog', file_size: 1 }),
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
p.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text().slice(0, 200)); });
const msgs = [];
await p.exposeFunction('__onMsg', (m) => { if (m && typeof m === 'object') msgs.push(m); });
await p.addInitScript(() => {
  window.addEventListener('message', (e) => {
    if (e.data && typeof e.data === 'object' && String(e.data.type || '').startsWith('wb:')) window.__onMsg({ ...e.data, _t: Date.now() });
  });
});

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
const ring = () => frame.evaluate(() => (window.__wbGizmoRing ? window.__wbGizmoRing() : null));
const pose = () => frame.evaluate(() => ({
  rot: window.__wbGetModelRotation ? window.__wbGetModelRotation() : null,
  pos: window.__wbGetModelPosition ? window.__wbGetModelPosition() : null,
  grid: window.__wbGridInfo || null,
}));
const drag = async (x1, y1, x2, y2) => {
  await p.mouse.move(x1, y1);
  await p.mouse.down();
  await p.mouse.move(x2, y2, { steps: 14 });
  await p.mouse.up();
  await p.waitForTimeout(600);
};

console.log('before', JSON.stringify(await pose()));

if (MODE === 'move' || MODE === 'both') {
  await modal.locator('button[data-tool="move"]').click();
  await p.waitForTimeout(3500);
  const st = msgs.filter((m) => m.type === 'wb:gizmo-state').pop();
  console.log('gizmo-state(move)', JSON.stringify(st));
  const r = await ring();
  console.log('ring', JSON.stringify(r));
  const fb = await modal.locator('iframe').first().boundingBox();
  await p.screenshot({ path: `${OUT}/probe-move.png` });
  if (r && r.ok) {
    const cx = fb.x + r.centerN[0] * fb.width;
    const cy = fb.y + r.centerN[1] * fb.height;
    // X 箭头在右侧，Y 箭头在上方：先抓 X
    const before = await pose();
    await drag(cx + r.ringN * fb.width * 0.9, cy, cx + r.ringN * fb.width * 1.5, cy);
    const after = await pose();
    console.log('move X drag', JSON.stringify({ before: before.pos, after: after.pos }));
    await p.screenshot({ path: `${OUT}/probe-move-drag.png` });
  }
}

if (MODE === 'rotate' || MODE === 'both') {
  await modal.locator('button[data-tool="rotate"]').click();
  await p.waitForTimeout(3000);
  const st = msgs.filter((m) => m.type === 'wb:gizmo-state').pop();
  console.log('gizmo-state(rotate)', JSON.stringify(st));
  const r = await ring();
  console.log('ring', JSON.stringify(r));
  const fb = await modal.locator('iframe').first().boundingBox();
  if (r && r.ok) {
    const cx = fb.x + r.centerN[0] * fb.width;
    const cy = fb.y + r.centerN[1] * fb.height;
    const rr = r.ringN * fb.width;
    const before = await pose();
    await drag(cx + rr, cy, cx + rr * 0.7, cy + 16);
    const after = await pose();
    console.log('rotate Y drag', JSON.stringify({ before: before.rot, after: after.rot }));
  }
  await p.screenshot({ path: `${OUT}/probe-rotate.png` });
}

// 海报：工具开着直接抓拍，检查图片里是否带工具（红/蓝轴线、gizmo）
await modal.getByRole('button', { name: /用当前视角抓拍/ }).click();
await p.waitForTimeout(6000);
await p.screenshot({ path: `${OUT}/probe-poster-ui.png` });
const thumb = await (await fetch(`${API}/models/${s.id}/thumbnail?t=${Date.now()}`, { headers: H })).json().catch(() => null);
console.log('thumbnail resp', JSON.stringify(thumb).slice(0, 300));
await b.close();
await cleanup();
