// 轻量探针：左栏选中链路 + 商品可见性（不截图，避免软渲染下超时）
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';

const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const p = await b.newPage();
const logs = [];
const msgs = [];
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
await p.waitForTimeout(45000); // 给商品加载留出与底模重叠的时间

// ① 左栏结构
const leftInfo = await p.evaluate(() => {
  const left = document.querySelector('.sc-col--left');
  const btns = Array.from(left?.querySelectorAll('button') || []);
  return {
    html: (left?.innerHTML || '').slice(0, 2600),
    btnInfo: btns.map((b) => ({ cls: b.className.slice(0, 70), title: b.title, txt: b.innerText.replace(/\s+/g, ' ').trim().slice(0, 24) })),
  };
});
console.log('=== 左栏按钮清单 ===');
leftInfo.btnInfo.forEach((x, i) => console.log(`  #${i} cls=${x.cls} | title=${x.title} | txt=${JSON.stringify(x.txt)}`));
console.log('=== 左栏 HTML 片段 ===');
console.log(leftInfo.html);

// ② 逐个点选商品，读右栏首段
const rightHead = () =>
  p.evaluate(() => {
    const r = document.querySelector('.sc-col--right');
    return (r?.innerText || '').replace(/\n+/g, ' / ').replace(/\s+/g, ' ').trim().slice(0, 300);
  });

console.log('');
console.log('=== 点选前后右栏对比 ===');
console.log('[初始]', await rightHead());

const names = ['悟空', '彩虹蝴蝶', '女武士'];
for (const nm of names) {
  const before = logs.length;
  // 用左栏范围内的可点击祖先
  const ok = await p.evaluate((name) => {
    const left = document.querySelector('.sc-col--left');
    if (!left) return 'no-left';
    const all = Array.from(left.querySelectorAll('*'));
    const hit = all.find((el) => el.children.length === 0 && el.textContent && el.textContent.includes(name));
    if (!hit) return 'not-found';
    let cur = hit;
    for (let i = 0; i < 8 && cur; i++) {
      if (cur.getAttribute && (cur.getAttribute('role') === 'button' || cur.tagName === 'BUTTON' || /item|card|row|entry/i.test(cur.className || ''))) break;
      cur = cur.parentElement;
    }
    (cur || hit).click();
    return 'clicked:' + (cur || hit).tagName + '.' + String((cur || hit).className || '').slice(0, 40);
  }, nm);
  await p.waitForTimeout(2000);
  console.log(`[${nm}] click=${ok}`);
  console.log(`     右栏 -> ${await rightHead()}`);
  const newLogs = logs.slice(before).filter((l) => /实例|Instance|挂载|选中|select|加载|error|Error/i.test(l));
  newLogs.slice(0, 5).forEach((l) => console.log('     日志:', l.slice(0, 150)));
}

// ③ 商品加载日志全景
console.log('');
console.log('=== 商品加载相关日志（全量筛选）===');
const kw = logs.filter((l) => /output\.sog|butterfly\.spz|3566a345|23a91fd3|开始加载模型|检测到 SOG|渐进骨架|PCSOGS|骨架退场|渐现完成|实例/i.test(l));
kw.slice(0, 30).forEach((l) => console.log('  ', l.slice(0, 175)));
console.log('TOTAL_LOGS', logs.length);

await b.close();
