// 探针：3 个商品实例到底「在不在画布上」？
// 手法：等底模满画质 → 逐个点选商品 → 读右栏变换值 + 截图（选中的商品会挂 Gizmo，位置可见）
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/outputs';

const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await b.newContext({ viewport: { width: 1680, height: 950 } });
const p = await ctx.newPage();
const logs = [];
p.on('console', (m) => logs.push(m.text()));

await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await p.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await p.fill('#login_username', 'admin');
  await p.fill('#login_password', 'Admin123456');
  await p.click('form button[type=submit]').catch(() => {});
  await p.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await p.waitForSelector('canvas', { state: 'attached', timeout: 60000 });

// 等底模满画质（或最多 150s）
const t0 = Date.now();
while (Date.now() - t0 < 150000) {
  await p.waitForTimeout(3000);
  if (logs.some((l) => /真高斯渐现完成|骨架退场/.test(l))) break;
}
console.log('底模就绪耗时(s):', ((Date.now() - t0) / 1000).toFixed(0));

// 复制右栏「位置/旋转/缩放」读数
const readTf = () =>
  p.evaluate(() => {
    const right = document.querySelector('.sc-col--right');
    const t = (right?.innerText || '').replace(/\s+/g, ' ');
    const m = t.match(/位置\s*([-\d.,\s]+?)\s*旋转\s*([-\d.,\s]+?)\s*缩放\s*([-\d.]+)/);
    const alias = (right?.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
    return { alias, raw: m ? { pos: m[1].trim(), rot: m[2].trim(), scale: m[3].trim() } : null, text: t.slice(0, 260) };
  });

const names = ['悟空', '彩虹蝴蝶', '女武士'];
await p.screenshot({ path: `${OUT}/goods-00-overview.png` });

for (let i = 0; i < names.length; i++) {
  const nm = names[i];
  // 点左栏商品条目
  const item = p.locator('.sc-col--left').getByText(nm, { exact: false }).first();
  const cnt = await item.count();
  if (!cnt) { console.log(`[${nm}] 左栏未找到条目`); continue; }
  await item.click({ timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(2500);
  const tf = await readTf();
  console.log(`[${nm}] 选中后右栏:`, JSON.stringify(tf.raw), '| 标题:', JSON.stringify(tf.alias));
  await p.screenshot({ path: `${OUT}/goods-0${i + 1}-${nm}.png` });
}

// 汇总：是否有任何商品的加载完成日志
const done = logs.filter((l) => /悟空|蝴蝶|武士|真高斯渐现完成|实例|Instance/.test(l));
console.log('--- 商品相关日志 ---');
done.slice(-25).forEach((l) => console.log('  ', l.slice(0, 170)));
console.log('TOTAL_LOGS', logs.length);

await b.close();
