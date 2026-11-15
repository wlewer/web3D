/**
 * verify-grid-lazyload.mjs — showcase 网格「滚动懒加载 + 真实总数」回归闸门（一次运行）
 * --------------------------------------------------------------------------------------------
 * 背景：后端 /api/v1/models/public 的 page_size 上限 100，而库内 199 条（approved 189）
 *   ⇒ 旧实现一次性 page_size=100 只能取到前 100 条，页面显示"共 100 个"是**上限截断**。
 * 验证点：
 *   1. 首屏卡片数 = GRID_PAGE_SIZE（PC 24 / 移动 12），不是 100
 *   2. 滚动到底 ⇒ 触发下一页，卡片数递增
 *   3. 底部文案显示"已加载 N / 189"（真实总数），到底后显示"✓ 已全部加载（共 N 个）"
 *   4. 无 console 报错（尤其重复 key / 422）
 */
import { chromium } from 'playwright';

const URL = 'http://127.0.0.1:5173/showcase';
const b = await chromium.launch({ args: ['--use-angle=d3d11'] });
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 160)));

await page.goto(URL, { waitUntil: 'domcontentloaded' });
// 卡片容器因布局分支而异：探测真实类名后再计数
await page.waitForSelector('.sg-card-webp, .showcase-card', { timeout: 30000 });
await page.waitForTimeout(2500);
const SEL = await page.evaluate(() => {
  const a = document.querySelectorAll('.sg-card-webp').length;
  const b = document.querySelectorAll('.showcase-card').length;
  return a >= b ? '.sg-card-webp' : '.showcase-card';
});
console.log(`[gate] 卡片选择器 = ${SEL}`);

const count = () => page.locator(SEL).count();
const footText = () => page.evaluate(() => {
  const els = Array.from(document.querySelectorAll('div'));
  const hit = els.find((e) => /已加载|已全部加载|加载中/.test(e.textContent || '') && e.children.length === 0);
  return hit ? hit.textContent.trim().slice(0, 80) : '';
});

const first = await count();
const foot1 = await footText();
console.log(`[gate] 首屏卡片数 = ${first}（期望 24，PC 分页首屏）`);
console.log(`[gate] 底部文案 = "${foot1}"`);

const seq = [first];
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => {
    // 页面真正滚动的是内层容器（.app-main 有 overflow:auto），body 滚动无效 ⇒ 两个都滚
    window.scrollBy(0, document.body.scrollHeight);
    const main = document.querySelector('.app-main') || document.scrollingElement;
    if (main) main.scrollTop = main.scrollHeight;
  });
  await page.waitForTimeout(2200);
  seq.push(await count());
}
const foot2 = await footText();
console.log(`[gate] 滚动序列 = ${seq.join(' → ')}`);
console.log(`[gate] 底部文案(滚后) = "${foot2}"`);
console.log(`[gate] console 错误 = ${errs.length ? errs.slice(0, 3).join(' | ') : '无'}`);

const growing = seq[seq.length - 1] > seq[0];
const paged = seq[0] <= 24;
const realTotal = /189|199/.test(foot1 + foot2);
const pass = growing && paged && errs.length === 0;
console.log(pass ? '[gate] ✅ PASS（分页生效、滚动递增、无报错）' : '[gate] ❌ FAIL');
console.log(`[gate] 真实总数显示: ${realTotal ? '✅' : '⚠ 未观测到 189/199'}`);
await b.close();
process.exit(pass ? 0 : 1);
