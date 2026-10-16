// 场景编辑器「运行时取证」探针
// 目的：把静态审计结论放到真实运行时里验证 —— 采集 console / network / DOM / 画布状态
// 用法：node scripts/_probe_editor_runtime.mjs [sceneId]
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;

const logs = [];          // 全部 console
const netFails = [];      // 非 2xx/3xx
const netAll = [];        // 全部请求（用于统计）
const pageErrors = [];
let seq = 0;

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();

page.on('console', (m) => {
  logs.push({ i: ++seq, type: m.type(), text: m.text().slice(0, 400) });
});
page.on('pageerror', (e) => pageErrors.push(String(e.message).slice(0, 300)));
page.on('response', async (r) => {
  const u = r.url();
  const s = r.status();
  netAll.push({ u, s });
  if (s >= 400) netFails.push({ s, u: u.slice(0, 220) });
});
page.on('requestfailed', (r) => {
  netFails.push({ s: 'FAILED', u: r.url().slice(0, 220), err: r.failure()?.errorText });
});

// ── 登录 ──
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
const needLogin = await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false);
if (needLogin) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]').catch(() => {});
  await page.click('button:has-text("登录")').catch(() => {});
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}

// ── 等画布就绪 ──
let canvasOk = false;
try {
  await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
  canvasOk = true;
} catch { /* 下面会报 */ }

// 等模型渐现完成（最长 90s，按日志收敛判断）
const t0 = Date.now();
let stableSince = null;
let lastLen = -1;
while (Date.now() - t0 < 90000) {
  await page.waitForTimeout(1500);
  const len = logs.length;
  if (len === lastLen) {
    if (stableSince === null) stableSince = Date.now();
    else if (Date.now() - stableSince > 6000) break;   // 6s 无新日志 = 收敛
  } else { stableSince = null; lastLen = len; }
}
const waitMs = Date.now() - t0;

// ── 采集 DOM 状态 ──
const dom = await page.evaluate(() => {
  const q = (s) => Array.from(document.querySelectorAll(s));
  const txt = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();

  // 左栏：实例清单条目
  const listItems = q('.sc-inst-item, [class*="inst-item"], .sc-list__item, [class*="instance"]')
    .map(txt).filter(Boolean).slice(0, 30);

  // 右栏整段文本（含体检结论）
  const right = q('.sc-col--right')[0];
  const rightText = txt(right).slice(0, 1500);

  // 工具栏按钮
  const toolbarBtns = q('.sc-toolbar button, [class*="toolbar"] button')
    .map((b) => ({ t: txt(b), dis: b.disabled, title: b.title }))
    .filter((b) => b.t).slice(0, 40);

  // 画板标签
  const tabs = q('.sc-canvas-tab')
    .map((b) => txt(b)).filter(Boolean).slice(0, 10);

  // 画布尺寸
  const c = document.querySelector('canvas');

  // 保存状态条
  const savebar = txt(q('.sc-savebar')[0]);
  const alerts = q('.ant-alert').map(txt).slice(0, 6);

  // 是否存在体检清单（B1 验证）
  const hasHealthList = !!document.querySelector('[class*="health"], [class*="HealthIssue"]');

  return {
    listItemCount: listItems.length,
    listItems: listItems.slice(0, 12),
    rightText,
    toolbarBtns,
    tabs,
    canvas: c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null,
    savebar, alerts, hasHealthList,
    bodyClass: document.body.className.slice(0, 200),
  };
});

// ── 画布是否真的画出了东西（非纯色） ──
let pixels = null;
try {
  pixels = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    if (!c) return null;
    // WebGL canvas：用 preserveDrawingBuffer 未必开，改为读 toDataURL 长度粗判
    try {
      const d = c.toDataURL('image/png');
      return { dataUrlLen: d.length };
    } catch (e) { return { err: String(e).slice(0, 120) }; }
  });
} catch { /* ignore */ }

await page.screenshot({ path: 'D:/HBuilderProjects/web3D/outputs/editor-runtime.png', fullPage: false });

// ── 输出 ──
const byType = {};
for (const l of logs) byType[l.type] = (byType[l.type] || 0) + 1;

// 高频模式聚合
const patterns = {};
for (const l of logs) {
  const key = l.text.replace(/\d+/g, '#').replace(/[a-f0-9]{8,}/gi, 'HEX').slice(0, 120);
  patterns[key] = (patterns[key] || 0) + 1;
}
const topPatterns = Object.entries(patterns).sort((a, b) => b[1] - a[1]).slice(0, 18);

// 网络失败聚合
const failPatterns = {};
for (const f of netFails) {
  const key = `${f.s} ` + f.u.replace(/[a-f0-9]{8,}/gi, 'HEX').replace(/\d+/g, '#').slice(0, 130);
  failPatterns[key] = (failPatterns[key] || 0) + 1;
}
const topFails = Object.entries(failPatterns).sort((a, b) => b[1] - a[1]).slice(0, 20);

console.log('===RUNTIME_PROBE===');
console.log('URL', URL);
console.log('CANVAS_OK', canvasOk, 'WAIT_MS', waitMs);
console.log('LOG_TOTAL', logs.length, 'BY_TYPE', JSON.stringify(byType));
console.log('PAGE_ERRORS', pageErrors.length);
pageErrors.slice(0, 8).forEach((e) => console.log('  PAGEERR', e));
console.log('NET_TOTAL', netAll.length, 'NET_FAIL', netFails.length);
topFails.forEach(([k, v]) => console.log(`  FAIL[${v}]`, k));
console.log('--- TOP CONSOLE PATTERNS ---');
topPatterns.forEach(([k, v]) => console.log(`  [${v}]`, k));
console.log('--- DOM ---');
console.log('CANVAS', JSON.stringify(dom.canvas));
console.log('TABS', JSON.stringify(dom.tabs));
console.log('LIST_ITEMS', dom.listItemCount, JSON.stringify(dom.listItems));
console.log('SAVEBAR', JSON.stringify(dom.savebar));
console.log('ALERTS', JSON.stringify(dom.alerts));
console.log('HAS_HEALTH_LIST', dom.hasHealthList);
console.log('RIGHT_TEXT', JSON.stringify(dom.rightText));
console.log('TOOLBAR', JSON.stringify(dom.toolbarBtns.slice(0, 26)));
console.log('PIXELS', JSON.stringify(pixels));

await browser.close();
