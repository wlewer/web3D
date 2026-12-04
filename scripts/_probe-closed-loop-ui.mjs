import { chromium } from 'playwright';

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));

await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2200);
const ins = p.locator('input:not([type=hidden])');
if (await ins.count() >= 2) { await ins.nth(0).fill('admin'); await ins.nth(1).fill('Admin123456'); await p.keyboard.press('Enter'); await p.waitForTimeout(3200); }

// 1) 转换记录页（LOD 配置在页内）
await p.goto('http://localhost:5173/admin/settings/model-convert', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
const body = await p.locator('body').innerText();
console.log('convertPage ok=', /转换记录|路径\/消息|失败|内存/.test(body), '| hasPathCol=', body.includes('路径'));
await p.screenshot({ path: 'scripts/_ui-convert-closedloop.png' });

// 2) 向导提交页（模型多时 footer 是否仍在视口内）
await p.goto('http://localhost:5173/admin/models', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(2500);
await p.getByRole('button', { name: /上传模型|继续上传/ }).first().click();
await p.waitForTimeout(900);
const footer = p.locator('.ant-modal-footer');
const go = footer.getByRole('button', { name: /继续下一步|跳过上传/ }).first();
if (await go.count()) { await go.click().catch(() => {}); await p.waitForTimeout(1000); }
for (let i = 0; i < 6; i++) {
  if (await p.locator('.ant-steps-item-active:has-text("预览")').count()) break;
  const nx = footer.getByRole('button', { name: '保存并下一个' }).first();
  if (!(await nx.count())) break;
  await nx.click().catch(() => {}); await p.waitForTimeout(700);
}
for (let i = 0; i < 6; i++) {
  if (await p.locator('.ant-steps-item-active:has-text("碰撞")').count()) break;
  const nx = footer.getByRole('button', { name: '保存并下一个' }).first();
  if (!(await nx.count())) break;
  await nx.click().catch(() => {}); await p.waitForTimeout(900);
}
const next = footer.getByRole('button', { name: '下一步' }).first();
if (await next.count()) { await next.click().catch(() => {}); await p.waitForTimeout(1500); }
const m = await p.evaluate(() => {
  const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { y: Math.round(b.y), h: Math.round(b.height), bottom: Math.round(b.bottom) }; };
  return { vh: innerHeight, body: r('.ant-modal-body'), footer: r('.ant-modal-footer'), modal: r('.ant-modal-content'), text: (document.querySelector('.ant-modal-footer')?.innerText || '').replace(/\s+/g, ' ') };
});
console.log('step3 footer=', JSON.stringify(m), '| footerInView=', !!(m.footer && m.footer.bottom <= m.vh));
await p.screenshot({ path: 'scripts/_ui-wizard-step3-720.png' });
console.log('pageerrors=', errs.slice(0, 3));
await b.close();
