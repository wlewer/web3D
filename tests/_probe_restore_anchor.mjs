/**
 * 探针手尾恢复（一次性工具）
 *
 * 为什么要它：_drag_perf_probe.mjs 会真的把商品拖出原位并触发 900ms 自动存盘，
 * 页面重载后编辑器撤销栈是空的（past=[]），Ctrl+Z 再也撤不回来。留下手尾等于改了用户场景数据。
 *
 * 做法：走**用户路径**改回（画布底部变换 HUD 的「位置 X/Y/Z」输入 → 回车 = commit 进 doc → 自动存盘）。
 *   位移量按「世界坐标差」折算：newDocPos = curDocPos + (targetWorld - curWorld)。
 *   这样无论 HUD 写的是世界还是包装体局部，都只补那次被拖出去的差值，不会引入第二种语义。
 *
 * 用法：node tests/_probe_restore_anchor.mjs
 *      TARGET='[16.0814,1.8982,-12.2291]' INST='inst-xxxx' node tests/_probe_restore_anchor.mjs
 */
import { chromium } from 'playwright';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const TARGET = JSON.parse(process.env.TARGET || '[16.0814,1.8982,-12.2291]');
const INST = process.env.INST || 'inst-mvqtymoa-36g';

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(5000);

/** 列表里按 instanceId 找到那一行（行文本含商品名；顺序与左栏一致，故用 doc 下标定位） */
const rowIdx = await page.evaluate((id) => {
  const d = window.__scGizmo?.doc?.();
  if (!d) return -1;
  return d.instances.findIndex((it) => it.instanceId === id);
}, INST);
if (rowIdx < 0) { console.log('FAIL 场景里没有该实例（或文档未就绪）'); await browser.close(); process.exit(1); }
await page.locator('.sc-institem__main').nth(rowIdx).click({ timeout: 5000 });
await page.waitForTimeout(1500);

const read = () => page.evaluate((id) => {
  const g = window.__scGizmo;
  const cam = g?.cam?.();
  const d = g?.doc?.();
  const it = d?.instances?.find((x) => x.instanceId === id);
  const o = g?.tc?.object;
  const world = o && cam ? o.getWorldPosition(new (cam.position.constructor)()).toArray() : null;
  return { docPos: it ? it.transform.position.map((v) => +v.toFixed(4)) : null, world };
}, INST);

const before = await read();
console.log('BEFORE', JSON.stringify(before));
if (!before.world) { console.log('FAIL 未取得世界坐标（Gizmo 未挂载）'); await browser.close(); process.exit(1); }
const delta = before.world.map((v, i) => TARGET[i] - v);
if (delta.every((v) => Math.abs(v) < 0.02)) { console.log('OK 已在目标位，无需恢复'); await browser.close(); process.exit(0); }
const next = before.docPos.map((v, i) => +(v + delta[i]).toFixed(3));
console.log('APPLY docPos→', JSON.stringify(next));

for (const [axis, val] of [['X', next[0]], ['Y', next[1]], ['Z', next[2]]]) {
  const inp = page.locator(`input[aria-label="位置 ${axis}"]`).first();
  await inp.click({ clickCount: 3, timeout: 5000 });
  await inp.fill(String(val));
  await page.waitForTimeout(150);
}
await page.locator('input[aria-label="位置 Z"]').first().press('Enter');
await page.waitForTimeout(2500);   // 等 900ms 自动存盘窗口过去

const after = await read();
const drift = after.world ? after.world.map((v, i) => +(v - TARGET[i]).toFixed(3)) : null;
const ok = !!drift && drift.every((v) => Math.abs(v) < 0.05);
console.log('AFTER', JSON.stringify({ ...after, drift, ok }));
await page.waitForTimeout(3000);   // 再给存盘一点时间，确认落库
await browser.close();
process.exit(ok ? 0 : 1);
