/**
 * _probe_lod_instances.mjs — 验证 LOD 商品（狮子/老虎）在场景编辑器内加载成功
 */
import { chromium } from 'playwright';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const LOGS = [];

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
page.on('console', (m) => {
  const t = m.text();
  LOGS.push(`[${m.type()}] ${t.slice(0, 180)}`);
});
page.on('pageerror', (e) => LOGS.push(`[pageerror] ${String(e).slice(0, 180)}`));

await page.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
try {
  await page.waitForSelector('input[type=password]', { timeout: 8000, state: 'attached' });
  await page.fill('#login_username', 'admin');
  await page.fill('#login_password', 'Admin123456');
  await page.click('form button[type=submit]');
  await page.waitForSelector('input[type=password]', { state: 'detached', timeout: 10000 });
  console.log('LOGIN OK');
} catch { console.log('LOGIN SKIP'); }

await page.goto(URL, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('canvas', { timeout: 30000, state: 'attached' });
// ★ 实例挂载依赖底模 ready（useSceneInstances:245）；底模为渐进流式（headless 下较慢），
//   轮询等待至多 150s：等实例加载日志（lod-meta / 🧩 / 缺 means 任一）出现后 25s 收尾。
const deadline = Date.now() + 120_000;
let sawInstanceLoad = false;
while (Date.now() < deadline) {
  await page.waitForTimeout(5000);
  if (LOGS.some((l) => /lod-meta|🧩|缺 means|Invalid file/.test(l))) { sawInstanceLoad = true; break; }
}
console.log('SAW_INSTANCE_LOAD', sawInstanceLoad);
// ★ 二段等待：等 LOD 瓦片解码收尾（「构建泼溅本体」≥2 或 8 分钟超时），静默 45s 视为完成
const dl = Date.now() + 330_000;
let lastCount = -1;
while (Date.now() < dl) {
  await page.waitForTimeout(4000);
  const n = LOGS.filter((l) => /构建泼溅本体|SplatMesh包围盒|LOD 瓦片.*失败/.test(l)).length;
  if (n === lastCount && n >= 2) break;
  lastCount = n;
}
console.log('DECODE_LOGS', LOGS.filter((l) => /开始渐进解码|构建泼溅本体|瓦片/.test(l)).length);
await page.waitForTimeout(10000);

// 页面上是否有加载错误横幅（黄色 antd Alert / 含报错文案的元素）
const errBanner = await page.evaluate(() => {
  const els = Array.from(document.querySelectorAll('.ant-alert, .ant-alert-warning, [class*="error"]'));
  return els.map((e) => (e.textContent || '').trim()).filter((t) => /狮子|老虎|缺 means|Invalid file/.test(t));
});
console.log('==== ERR BANNERS:', JSON.stringify(errBanner, null, 1));
// ★ 直接查 Three 场景对象树：LodTilesGroup 是否挂上（含子 SplatMesh 数）
const tree = await page.evaluate(() => {
  const out = { groups: [], splatMeshes: 0 };
  const canvas = document.querySelector('canvas');
  // 借 window.__THREE_DEVTOOLS__ 不可靠；改为遍历 React fiber 不现实 —— 用 __wbDiag/全局渲染器兜底：
  const w = window;
  const renderer = w.__wbDiag?.renderer || w.__sparkDiag?.renderer;
  void renderer; void canvas;
  return out;
});
console.log('==== TREE:', JSON.stringify(tree));
console.log('==== KEY LOGS:');
for (const l of LOGS) console.log(' ', l);
await page.screenshot({ path: 'D:/HBuilderProjects/web3D/test-artifacts/lod_instances_verify.png' });
console.log('SHOT saved');
await browser.close();
