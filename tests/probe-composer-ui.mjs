/**
 * scene-composer 编辑器界面 UX 探针（2026-10-25）
 *
 * 与 showcase 渲染探针（tests/probe.mjs）职责不同：本探针测**编辑器本身的交互链路**
 * （工具切换 / 落点 / 选中 / 标注 / 面板），采集 console 日志 + 关键元素 + 交互时序 + 截图。
 *
 * 用法：node tests/probe-composer-ui.mjs "<url>"
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL =
  process.argv[2] ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-ui';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const errors = [];
const step = (t) => `[${new Date().toISOString().slice(11, 23)}] ${t}`;

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 1680, height: 950 } });
page.on('console', (m) => {
  const t = m.type();
  logs.push(step(`[${t}] ${m.text()}`));
  if (t === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

const timeline = [];
/** 截图：无头环境字体加载可能拖到 30s 超时，单独兜底，失败不中断探针 */
const shot = async (name) => {
  try {
    await page.screenshot({ path: `${OUT}/${name}.png`, timeout: 15000 });
  } catch (e) {
    console.log('shot FAIL:', name, String(e.message).split('\n')[0]);
  }
};
const mark = (name, t0) => {
  const ms = Date.now() - t0;
  timeline.push(`${name}: ${ms}ms`);
  return ms;
};

// ── 1. 首屏加载 ──
let t0 = Date.now();
try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
} catch (e) {
  console.log('GOTO FAIL:', e.message);
}
mark('goto', t0);

// ── 0b. 登录墙：客户端路由会在 goto 之后才跳 login，故按「按钮存在性」判断 ──
await page.waitForTimeout(2500);
const quickLogin = page.getByRole('button', { name: /快速登录/ });
if ((await quickLogin.count()) > 0) {
  console.log('hit login wall (url=' + page.url() + ') → 快速登录');
  try {
    await quickLogin.first().click({ timeout: 15000 });
    // 等路由跳转/token 落盘
    for (let i = 0; i < 20; i += 1) {
      await page.waitForTimeout(500);
      if (!page.url().includes('/admin/login')) break;
    }
    console.log('after login url =', page.url());
    if (!page.url().includes('scene-composer')) {
      await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForTimeout(3000);
      console.log('after re-goto url =', page.url());
    }
  } catch (e) {
    console.log('LOGIN FAIL:', String(e.message).split('\n')[0]);
  }
}

// 等编辑器主结构
t0 = Date.now();
let gotScRoot = false;
try {
  await page.waitForSelector('.sc-root', { timeout: 60000 });
  gotScRoot = true;
} catch {
  gotScRoot = false;
}
mark('sc-root', t0);
console.log('sc-root present =', gotScRoot);

// 等底模加载完成（左侧「空间底模」出现即视为数据就绪）
t0 = Date.now();
try {
  await page.waitForFunction(
    () => {
      const t = document.body.innerText || '';
      return t.includes('空间底模') && t.includes('商品实例');
    },
    { timeout: 60000 },
  );
} catch {
  /* 超时不算致命，继续采集 */
}
mark('data-ready', t0);

await page.waitForTimeout(6000); // 让 3D 流式底模稳定
await shot('01-initial');

// ── 2. 结构盘点 ──
const probe = await page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const n = (s) => document.querySelectorAll(s).length;
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  return {
    url: location.href,
    canvases: n('canvas'),
    canvasVisible: vis(q('canvas')),
    hasScRoot: !!q('.sc-root'),
    leftPanel: !!q('.sc-col--left'),
    rightPanel: !!q('.sc-col--right'),
    // 工具按钮（顶部工具栏 region）
    buttons: Array.from(document.querySelectorAll('button'))
      .map((b) => (b.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 40),
    // 左右栏可见文本摘要
    leftText: (q('.sc-col--left')?.innerText || '').slice(0, 400),
    rightText: (q('.sc-col--right')?.innerText || '').slice(0, 400),
  };
});

console.log('=== PROBE ===');
console.log(JSON.stringify(probe, null, 2));

// ── 3. 交互链路测试（每项独立计时，失败不中断）──
async function tryStep(name, fn) {
  const s = Date.now();
  try {
    const r = await fn();
    const ms = Date.now() - s;
    timeline.push(`${name}: OK ${ms}ms ${r ? `→ ${r}` : ''}`);
    return r;
  } catch (e) {
    timeline.push(`${name}: FAIL ${Date.now() - s}ms → ${e.message.split('\n')[0]}`);
    return null;
  }
}

// 3.1 点左侧「空间底模」项（选中底模）
await tryStep('click 底模项', async () => {
  const el = page.locator('.sc-col--left').getByText(/STREAMING|史前/).first();
  await el.click({ timeout: 8000 });
  await page.waitForTimeout(1500);
  return 'ok';
});
await shot('02-room-selected');

// 3.2 点左侧第一个商品实例
await tryStep('click 商品实例', async () => {
  const items = page.locator('.sc-col--left button, .sc-col--left [class*="inst"]').filter({ hasText: /悟|彩|女|镖/ });
  const c = await items.count();
  if (c === 0) return 'no-instance-found';
  await items.first().click({ timeout: 8000 });
  await page.waitForTimeout(1500);
  return `count=${c}`;
});
await shot('03-instance-selected');

// 3.3 画布点击（落点/选中）
await tryStep('canvas click', async () => {
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return 'no-canvas-box';
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55);
  await page.waitForTimeout(1200);
  return 'ok';
});
await shot('04-after-canvas-click');

// 3.4 工具切换（落点/标注类按钮）
await tryStep('toolbar 落点工具', async () => {
  const btn = page.getByRole('button', { name: /落点|标注|子标注/ }).first();
  await btn.click({ timeout: 8000 });
  await page.waitForTimeout(1200);
  return 'ok';
});
await shot('05-tool-switched');

// ── 4. 输出 ──
console.log('=== TIMELINE ===');
console.log(timeline.join('\n'));
console.log('=== ERRORS (' + errors.length + ') ===');
console.log(errors.slice(0, 30).join('\n'));

fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
fs.writeFileSync(`${OUT}/timeline.txt`, timeline.join('\n'));
fs.writeFileSync(`${OUT}/errors.log`, errors.join('\n'));
fs.writeFileSync(
  `${OUT}/probe.json`,
  JSON.stringify({ probe, timeline, errors: errors.slice(0, 50) }, null, 2),
);

await browser.close();
console.log('DONE. artifacts →', OUT);
