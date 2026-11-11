/**
 * 中心三环旋转器：X/Y/Z 三轴拖动 + 未保存态 + 撤销 + 保存落库
 */
import pw from 'playwright-core';
import fs from 'node:fs';

const tok = JSON.parse(fs.readFileSync('../../backend/_ui_token_wizard.json', 'utf8'));
const API = 'http://127.0.0.1:8000/api/v1';
const H = { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' };
const check = [];
const cleanup = async () => {
  const l = await (await fetch(`${API}/models?page=1&page_size=100`, { headers: H })).json();
  for (const m of l.data || []) if (m.name === '旋转器验证') await fetch(`${API}/models/${m.id}`, { method: 'DELETE', headers: H });
};
await cleanup();
const s = await (await fetch(`${API}/models/`, { method: 'POST', headers: H, body: JSON.stringify({ name: '旋转器验证', category: 'other', format: 'spz', model_url: '/static-models/robot-head.spz', file_size: 1 }) })).json();

const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript((t) => { localStorage.setItem('access_token', t.access_token); localStorage.setItem('refresh_token', t.refresh_token); localStorage.setItem('user_info', JSON.stringify(t.user_info)); localStorage.removeItem('web3d:upload-wizard-drafts:v1'); }, tok);
const p = await ctx.newPage();
const gridMsgs = [];
await p.exposeFunction('__onGrid', (m) => gridMsgs.push(m));
await p.addInitScript(() => {
  window.addEventListener('message', (e) => { if (e.data && e.data.type === 'wb:grid-done') window.__onGrid(e.data); });
});
await p.goto('http://127.0.0.1:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
const modal = p.locator('.ant-modal').filter({ hasText: '选模型' });
await modal.locator('.ant-modal-footer button.ant-btn-primary').click();
await modal.getByText('旋转工具').waitFor({ timeout: 20000 });
await p.waitForTimeout(5000);
check.push(['默认不显示旋转器', (await modal.locator('[data-testid="rotate-gizmo"]').count()) === 0]);
const iframeBefore = await modal.locator('iframe').first().boundingBox(); // 基线：进入旋转前的画布位置
await modal.getByRole('button', { name: /旋\s*转/ }).click();
await p.waitForTimeout(900);
check.push(['点「旋转」后出现中心三环', await modal.locator('[data-testid="rotate-gizmo"]').isVisible().catch(() => false)]);
const queueBox = await modal.getByText('队列').first().boundingBox();
const canvasBox0 = await modal.locator('iframe').first().boundingBox();
check.push(['队列移到底部（不占左右两侧）', !!queueBox && !!canvasBox0 && queueBox.y > canvasBox0.y + canvasBox0.height - 4]);
const canvasBox1 = await modal.locator('iframe').first().boundingBox();
check.push(['画布足够宽（≥700px 且不窄于旋转前）', canvasBox1.width >= 700 && canvasBox1.width >= iframeBefore.width - 2]);
check.push(['旋转覆盖层可操控（指针接管）', (await modal.locator('[data-testid="rotate-surface"]').count()) === 1]);
check.push(['世界网格已开启（引擎回执 ok）', gridMsgs.some((m) => m && m.visible === true && m.ok === true)]);
const fb = await modal.locator('iframe').first().boundingBox();
const cx = fb.x + fb.width / 2; const cy = fb.y + fb.height / 2;
const val = async (axis) => Number(await modal.locator(`span[data-axis="${axis}"]`).textContent());
const drag = async (x1, y1, x2, y2) => { await p.mouse.move(x1, y1); await p.mouse.down(); await p.mouse.move(x2, y2, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(500); };

// Y（右侧水平环）
await drag(cx + 80, cy, cx + 40, cy + 6);
const y1 = await val('Y');
// X（顶部竖直环）
await drag(cx, cy - 82, cx - 4, cy - 42);
const x1 = await val('X');
// Z（斜向圆环）
await drag(cx + 58, cy - 58, cx + 78, cy - 30);
const z1 = await val('Z');
check.push(['三轴均可拖动（X/Y/Z 都变化）', y1 !== 0 && x1 !== 0 && Math.abs(z1 - 180) > 0.5]);
check.push(['未保存标记出现', await modal.locator('.ant-tag').filter({ hasText: '未保存' }).first().isVisible().catch(() => false)]);
await p.screenshot({ path: 'tests/out/wizard-e2e/J2-gizmo-xyz.png' });

// 撤销 → 回到原坐标
await modal.getByRole('button', { name: /撤\s*销/ }).click();
await p.waitForTimeout(600);
const x2 = await val('X'); const y2 = await val('Y'); const z2 = await val('Z');
check.push(['撤销回到原坐标', x2 === 0 && y2 === 0 && z2 === 180]);
const before = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
check.push(['未保存时数据库未变', !before?.metadata_json?.renderConfig?.modelTransform]);
await p.screenshot({ path: 'tests/out/wizard-e2e/J3-gizmo-undo.png' });

// 再转 + 保存
await drag(cx + 80, cy, cx + 45, cy);
await modal.getByRole('button', { name: '保存坐标' }).click();
let rot = null;
for (let i = 0; i < 15; i += 1) {
  const d = await (await fetch(`${API}/models/${s.id}`, { headers: H })).json();
  rot = d?.metadata_json?.renderConfig?.modelTransform?.rotation || null;
  if (rot) break;
  await p.waitForTimeout(1000);
}
check.push(['保存后 modelTransform 落库', !!rot && (Math.abs(rot[0]) > 0.02 || Math.abs(rot[1]) > 0.02 || Math.abs(rot[2] - Math.PI) > 0.02)]);
await modal.getByRole('button', { name: /旋\s*转/ }).first().click();
await p.waitForTimeout(1800);
check.push(['退出旋转后网格关闭', gridMsgs.some((m) => m && m.visible === false)]);

console.log('\n===== J2 CHECKLIST =====');
for (const [k, v] of check) console.log(v ? 'PASS' : 'FAIL', '-', k);
console.log(JSON.stringify({ x1, y1, z1, x2, y2, z2, rot }));
await b.close();
await cleanup();
