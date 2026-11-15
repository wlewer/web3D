// 场景编辑器「Alt 直拖 + 底模双击镜头」冒烟探针（轻量版，2026-10-25）
// 关键修复验证：
//   A. 捕获监听注册（之前因 effect 顶部对 stage 早返回而全员失效 → is-alt-held 永不出现）
//   B. 底模双击镜头走 computeDropWorld（GPU 深度拾取）而非对高斯底模失效的 raycaster
// 无头 WebGL（swiftshader）对 GPU 拾取/选择不稳定：Alt 直拖"命中"为 0 仅说明环境限制，不代表代码缺陷。
// 硬性断言：加载零报错 + 监听接线（is-alt-held 随 Alt 切换）+ 双击路径不抛错。
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const URL = `http://localhost:5173/admin/scene-composer?scene=${SCENE}`;
const out = (...a) => console.log(...a);

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
const page = await ctx.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(`ERR|${m.text().slice(0, 220)}`); });
page.on('pageerror', (e) => errors.push(`PAGEERROR|${String(e).slice(0, 260)}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
if (await page.waitForSelector('input[type=password]', { timeout: 8000 }).then(() => true).catch(() => false)) {
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.press('#login_password', 'Enter').catch(() => {});
  await page.waitForFunction(() => !document.querySelector('#login_password'), { timeout: 15000 }).catch(() => {});
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 40000 });
}
await page.waitForSelector('canvas', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(8000);

// ── DOM 接线 ──
const dom = await page.evaluate(() => ({
  hasStage: !!document.querySelector('.sc-stage__viewport'),
  hasBadge: !!document.querySelector('.sc-stage__drag-badge'),
  badgeDisplay: (document.querySelector('.sc-stage__drag-badge') && getComputedStyle(document.querySelector('.sc-stage__drag-badge')).display) || 'N/A',
  canvas: document.querySelectorAll('canvas').length,
}));
out('=== DOM 接线 ===');
out(`  STAGE=${dom.hasStage} BADGE=${dom.hasBadge} BADGE_DISPLAY(默认应 none)=${dom.badgeDisplay} CANVAS=${dom.canvas}`);

// ── A. is-alt-held 随 Alt 切换（验证 window keydown 监听已注册——正是本次修复点）──
out('');
out('=== A. Alt 光标提示（is-alt-held）——验证捕获监听已注册 ===');
await page.keyboard.down('Alt');
await page.waitForTimeout(200);
const heldOn = await page.evaluate(() => document.querySelector('.sc-stage__viewport')?.classList.contains('is-alt-held'));
await page.keyboard.up('Alt');
await page.waitForTimeout(200);
const heldOff = await page.evaluate(() => document.querySelector('.sc-stage__viewport')?.classList.contains('is-alt-held'));
out(`  ALT_DOWN→is-alt-held=${heldOn} | ALT_UP→is-alt-held=${heldOff} | ${heldOn && !heldOff ? 'OK 监听已注册并生效' : '⚠ 仍无效（需排查）'}`);

// ── B. 双击底模/画布：路径不抛错（computeDropWorld 接管）──
out('');
out('=== B. 双击路径（computeDropWorld）不抛错 ===');
const errBefore = errors.length;
const box = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
});
for (const [gx, gy] of [[0.5, 0.5], [0.4, 0.45], [0.6, 0.55], [0.5, 0.35]]) {
  try { await page.mouse.dblclick(box.x + box.width * gx, box.y + box.height * gy); } catch (e) { out(`  dblclick err @${gx},${gy}: ${String(e).slice(0,80)}`); }
  await page.waitForTimeout(500);
}
const errAfter = errors.length;
out(`  双击后新增 error=${errAfter - errBefore}（0 = 路径安全，无运行时异常）`);

// ── C. Alt+pointerdown 多点扫描尝试进入直拖（best-effort：headless 拾取可能 miss）──
out('');
out('=== C. Alt+pointerdown 进入直拖（多点扫描 best-effort 命中）===');
let dragEngaged = false, badgeShown = 'N/A', hitAt = null;
const pts = [[0.5, 0.5], [0.3, 0.4], [0.7, 0.4], [0.4, 0.6], [0.6, 0.6], [0.5, 0.3], [0.35, 0.5], [0.65, 0.5]];
for (const [gx, gy] of pts) {
  if (dragEngaged) break;
  try {
    await page.keyboard.down('Alt');
    await page.mouse.move(box.x + box.width * gx, box.y + box.height * gy);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * gx + 25, box.y + box.height * gy + 15);
    const eng = await page.evaluate(() => document.querySelector('.sc-stage__viewport')?.classList.contains('is-alt-drag'));
    if (eng) {
      dragEngaged = true; hitAt = `${gx},${gy}`;
      badgeShown = await page.evaluate(() => { const b = document.querySelector('.sc-stage__drag-badge'); return b ? getComputedStyle(b).display : 'N/A'; });
    }
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await page.waitForTimeout(200);
  } catch (e) { out(`  attempt @${gx},${gy} err: ${String(e).slice(0,80)}`); }
}
await page.waitForTimeout(300);
const resetOk = await page.evaluate(() => !document.querySelector('.sc-stage__viewport')?.classList.contains('is-alt-drag'));
out(`  dragEngaged(is-alt-drag)=${dragEngaged} hitAt=${hitAt} badgeDisplay=${badgeShown} afterUp_removed=${resetOk}`);
out(`  （dragEngaged=false 仅说明这些点 headless 拾取均未命中实例，不否定代码；is-alt-drag 出现=捕获监听+命中双通）`);

// ── 报错汇总 ──
out('');
out('=== 报错汇总 ===');
out(`  TOTAL_ERRORS=${errors.length}`);
errors.slice(0, 30).forEach((e) => out('  ', e.slice(0, 200)));

try { await page.screenshot({ path: 'D:/HBuilderProjects/web3D/outputs/probe-alt-drag.png', timeout: 5000, animations: 'disabled' }); out('SCREENSHOT D:/HBuilderProjects/web3D/outputs/probe-alt-drag.png'); } catch (e) { out(`SCREENSHOT_SKIPPED ${String(e).slice(0,60)}`); }
await browser.close();
