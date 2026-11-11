/**
 * 后台「编辑器外观」面板验收：读得到 / 改得动 / 存得进（且不入场景）
 */
import { chromium } from 'playwright';
const API = 'http://127.0.0.1:8000/api/v1';
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  const token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  assert('登录成功拿到 token', !!token);

  await p.goto('http://localhost:5173/admin/settings/api-keys', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);
  await p.getByRole('tab', { name: /编辑器外观/ }).click();
  await p.waitForTimeout(800);
  const rows = await p.locator('input[type="color"]').count();
  assert('面板渲染出配色行（≥9 行）', rows >= 9, `rows=${rows}`);
  await p.screenshot({ path: 'tests/out/spatial/G7-admin-appearance.png' });

  // 保存（值不变）：验证 PUT 权限与回写链路
  await p.getByRole('button', { name: /保存配色盘/ }).click();
  await p.waitForTimeout(1200);
  const okMsg = await p.locator('.ant-message').innerText().catch(() => '');
  assert('保存成功提示', /已保存/.test(okMsg), okMsg.slice(0, 60));

  const pub = await (await fetch(`${API}/settings/editor-appearance`)).json();
  assert('公开接口返回 ≥9 色且默认色有效', pub?.value?.backgrounds?.length >= 9 && !!pub.value.defaultId, `${pub?.value?.backgrounds?.length}/${pub.value?.defaultId}`);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}
