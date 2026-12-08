// 骨骼动态体系 E2E v2：写实人体 + 页签分类 + 网格动作 + 设置抽屉 + 骨骼位移采样
import { chromium } from 'playwright';
import path from 'node:path';

const URL = 'http://localhost:5173/admin/media/skeleton-motion';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then(r => r.json());

const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11'] });
const c = await b.newContext({ viewport: { width: 1440, height: 900 } });
await c.addInitScript(t => localStorage.setItem('access_token', t), login.data.access_token);
const p = await c.newPage();
const errors = [];
p.on('pageerror', e => errors.push(String(e)));
await p.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });

// 1) 侧边栏同级菜单（子菜单需展开）
await p.waitForSelector('.ant-menu', { timeout: 30000 }).catch(() => {});
const menuVisible = await p.evaluate(async () => {
  const has = () => [...document.querySelectorAll('.ant-menu-title-content, .ant-menu-item')]
    .some(el => el.textContent?.includes('骨骼动态体系'));
  if (has()) return true;
  for (let round = 0; round < 3 && !has(); round++) {
    const closed = [...document.querySelectorAll('.ant-menu-submenu-title')].filter(t => !t.closest('.ant-menu-submenu-open'));
    for (const t of closed) { t.click(); await new Promise(r => setTimeout(r, 120)); if (has()) return true; }
    if (!closed.length) break;
  }
  return has();
});

// 2) 写实人体加载（骨骼数 >50 = 真人手指数全在；纹理人体）
await p.waitForFunction(() => window.__skeletonMotion && window.__skeletonMotion.animations.length >= 30, null, { timeout: 120000 });
const handle = await p.evaluate(() => ({
  anims: window.__skeletonMotion.animations.length,
  cats: [...new Set(window.__skeletonMotion.metas.map(m => m.category))],
  joints: window.__skeletonMotion.boneNames.length,
}));

// 3) 打开动态体系抽屉（设置旁的页签按钮）
await p.click('[data-testid="motion-panel"]');
await p.waitForSelector('.ant-drawer-open .ant-tabs', { timeout: 15000 });
const tabCount = await p.locator('.ant-drawer .ant-tabs-tab').count();
const tabLabels = await p.locator('.ant-drawer .ant-tabs-tab').allTextContents();
const tabsOk = tabLabels.some((t) => t.includes('太极')) && tabLabels.some((t) => t.includes('广播体操'));

// 4) 位移页签：点击长片段，采样左手位移与位移量（≥10s 不重复由 manifest 保证）
await p.locator('.ant-drawer .ant-tabs-tab', { hasText: '位移' }).first().click();
await p.locator('[data-testid="motion-Walk_Loop"]').first().click();
const sample = async () => p.evaluate(() => window.__skeletonMotion.getBoneWorld('mixamorig:LeftHand'));
const pts = [];
for (let i = 0; i < 5; i++) { pts.push(await sample()); await p.waitForTimeout(300); }
let maxD = 0;
for (let i = 1; i < pts.length; i++) maxD = Math.max(maxD, Math.hypot(...pts[i].map((v, k) => v - pts[i - 1][k])));

// 5) 功夫套路页签：点击剑术套路，采样位移
await p.locator('.ant-drawer .ant-tabs-tab', { hasText: '功夫套路' }).first().click();
await p.locator('[data-testid="motion-Sword_Heavy_Combo"]').first().click();
await p.waitForTimeout(1500);
const kpts = [];
for (let i = 0; i < 8; i++) { kpts.push(await sample()); await p.waitForTimeout(300); }
let kmax = 0;
for (let i = 1; i < kpts.length; i++) kmax = Math.max(kmax, Math.hypot(...kpts[i].map((v, k) => v - kpts[i - 1][k])));

// 6) 设置抽屉：先关动态抽屉，再开骨架显示
await p.keyboard.press('Escape');
await p.waitForTimeout(500);
await p.click('[data-testid="motion-settings"]');
await p.waitForSelector('.ant-drawer-open');
await p.locator('.ant-drawer .ant-switch').nth(1).click(); // 显示骨架
await p.waitForTimeout(400);
const skeletonOn = await p.evaluate(() => !!document.querySelector('canvas'));
// 6.5) 切换角色：高保真·女 → 高保真·男
await p.locator('.ant-drawer .ant-segmented-item').nth(1).click();
await p.waitForFunction(() => window.__skeletonMotion?.character === 'hi-male' && window.__skeletonMotion.animations.length >= 30, null, { timeout: 180000 });
const maleInfo = await p.evaluate(() => ({
  character: window.__skeletonMotion.character,
  joints: window.__skeletonMotion.boneNames.length,
  anims: window.__skeletonMotion.animations.length,
}));
const mpts = [];
for (let i = 0; i < 4; i++) { mpts.push(await sample()); await p.waitForTimeout(300); }
let mmax = 0;
for (let i = 1; i < mpts.length; i++) mmax = Math.max(mmax, Math.hypot(...mpts[i].map((v, k) => v - mpts[i - 1][k])));
// 6.8) 高保真真人：切换到 高保真·女，等扩展包合并后播功夫套路
await p.locator('.ant-drawer .ant-segmented-item').nth(0).click();
await p.waitForFunction(() => window.__skeletonMotion?.character === 'hi-female', null, { timeout: 180000 });
await p.waitForFunction(() => window.__skeletonMotion.animations.includes('Sword_Heavy_Combo'), null, { timeout: 180000 }).catch(() => {});
const hiInfo = await p.evaluate(() => ({ character: window.__skeletonMotion.character, joints: window.__skeletonMotion.boneNames.length, hasCurated: window.__skeletonMotion.animations.includes('Sword_Heavy_Combo') }));
await p.evaluate(() => window.__skeletonMotion.play('Sword_Heavy_Combo'));
await p.waitForTimeout(1500);
const hpts = [];
for (let i = 0; i < 6; i++) { hpts.push(await p.evaluate(() => window.__skeletonMotion.getBoneWorld('mixamorig:LeftHand'))); await p.waitForTimeout(300); }
let hmax = 0;
for (let i = 1; i < hpts.length; i++) hmax = Math.max(hmax, Math.hypot(...hpts[i].map((v, k) => v - hpts[i - 1][k])));
await p.keyboard.press('Escape');

// 7) 截图（写实人体 + 动作，抽屉全关看全画布）
await p.keyboard.press('Escape');
await p.waitForTimeout(1500);
const shot = path.resolve('shots/skeleton-motion-realistic.png');
await p.screenshot({ path: shot });
await b.close();

const result = { menuVisible, ...handle, tabCount, tabLabels, hiInfo, hiHandMove_m: Math.round(hmax * 1000) / 1000, walkHandMove_m: Math.round(maxD * 1000) / 1000, kungfuHandMove_m: Math.round(kmax * 1000) / 1000, skeletonOn, maleInfo, maleHandMove_m: Math.round(mmax * 1000) / 1000, pageErrors: errors.slice(0, 3), screenshot: shot };
console.log(JSON.stringify(result, null, 1));
const pass = menuVisible && handle.anims >= 30 && handle.joints > 50 && tabsOk && tabCount >= 5 && maxD > 0.02 && kmax > 0.05 && skeletonOn && maleInfo.character === 'hi-male' && maleInfo.joints > 50 && mmax > 0.02 && hiInfo.hasCurated && hmax > 0.02 && errors.length === 0;
console.log(pass ? 'E2E PASS' : 'E2E FAIL');
process.exit(pass ? 0 : 1);
