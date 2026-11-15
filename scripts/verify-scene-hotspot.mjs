/**
 * 编排器落点功能端到端验证（一次性诊断脚本，非产品代码）
 *
 * 目的：回答"落热点/落标注到底修好没有"，不靠猜测——
 *   1. 登录（API 拿 token 注入 localStorage，跳过 UI 登录）
 *   2. 打开 /admin/scene-composer，等空间底模 + 商品实例加载
 *   3. 切「落热点」→ 在画布多点位点击 → 读取 toast 与实例/胶囊状态
 *   4. 切「落标注」→ 点一次 → 读「N 处标注」是否 +1
 *   5. 输出截图到 outputs/
 *
 * 用法：node scripts/verify-scene-hotspot.mjs
 */
import { chromium } from 'playwright-core';

const API = 'http://localhost:8000';
const APP = 'http://localhost:5173';
const OUT = 'D:/HBuilderProjects/web3D/outputs';

const login = await fetch(`${API}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
if (!login?.data?.access_token) throw new Error('登录失败：' + JSON.stringify(login).slice(0, 200));
const token = login.data.access_token;
const userInfo = JSON.stringify({ id: login.data.user.id, username: 'admin', role: 'admin' });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => {
  const t = m.text();
  if (/SceneCanvas|锚定|自动选中/.test(t)) console.log('[console]', t);
});

await page.goto(`${APP}/admin/login`, { waitUntil: 'domcontentloaded' });
await page.evaluate(([t, u]) => {
  localStorage.setItem('access_token', t);
  localStorage.setItem('user_info', u);
}, [token, userInfo]);
await page.goto(`${APP}/admin/scene-composer`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(15000); // 等底模与实例挂载

const snapState = () =>
  page.evaluate(() => ({
    items: [...document.querySelectorAll('.sc-institem')].map((e) => e.innerText.replace(/\n/g, ' | ')),
    pins: [...document.querySelectorAll('.sc-pin')].map((e) => ({
      seq: e.textContent,
      left: e.style.left,
      top: e.style.top,
      stale: e.className.includes('is-stale'),
    })),
    hint: document.querySelector('.sc-toolbar__selhint')?.textContent ?? null,
    toasts: [...document.querySelectorAll('.ant-message-notice-content')].map((e) => e.textContent).join(' | '),
  }));

console.log('=== 初始状态 ===');
console.log(JSON.stringify(await snapState(), null, 1));

const diag = await page.evaluate(() => {
  const vp = document.querySelector('.sc-stage__viewport');
  const r = vp?.getBoundingClientRect();
  return {
    hasViewport: !!vp,
    viewport: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
    canvases: [...document.querySelectorAll('canvas')].map((c) => {
      const cr = c.getBoundingClientRect();
      return { cls: String(c.className), w: c.width, h: c.height, rect: { x: cr.x, y: cr.y, w: cr.width, h: cr.height } };
    }),
  };
});
console.log('=== DOM 诊断 ===');
console.log(JSON.stringify(diag, null, 1));
if (!diag.viewport) throw new Error('未找到画布视口 .sc-stage__viewport');
const box = { x: diag.viewport.x, y: diag.viewport.y, width: diag.viewport.w, height: diag.viewport.h };

// ── ① 落热点：多点位扫描 ──
// 注：antd Segmented 的可点元素是 <label>，Playwright 可操作性检查会拦（内部 input 隐藏），
//     故用 JS 直接派发 click（等价于用户点击）。
const clickSegment = async (i) => {
  await page.evaluate((idx) => {
    const el = document.querySelectorAll('.sc-toolbar__center label')[idx];
    if (el) el.click();
  }, i);
  await page.waitForTimeout(700);
  return page.evaluate(() => ({
    modehint: document.querySelector('.sc-stage__modehint')?.textContent ?? null,
  }));
};

console.log('切落热点 =>', JSON.stringify(await clickSegment(1)));

const scan = [];
for (const [fx, fy] of [
  [0.46, 0.42], [0.5, 0.45],
]) {
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.waitForTimeout(900);
  const toasts = await page.evaluate(() =>
    [...document.querySelectorAll('.ant-message-notice-content')].map((e) => e.textContent).join(' | '),
  );
  scan.push({ fx, fy, toasts });
}
console.log('=== 落热点扫描结果 ===');
console.log(JSON.stringify(scan, null, 1));

console.log('=== 落热点后状态 ===');
console.log(JSON.stringify(await snapState(), null, 1));

// ── ② 落标注：切第 3 项点一次 ──
console.log('切落标注 =>', JSON.stringify(await clickSegment(2)));
await page.mouse.click(box.x + box.width * 0.46, box.y + box.height * 0.42);
await page.waitForTimeout(1200);
console.log('=== 落标注后状态 ===');
console.log(JSON.stringify(await snapState(), null, 1));

await browser.close();
console.log('DONE');
