#!/usr/bin/env node
/**
 * 距离分档门禁（"地图/变焦：远近清晰度"的最小实现验收）
 * ---------------------------------------------------------------------------
 * 验收点：
 *   ① 同时加载 3 个清晰度档（100% / 50% / 25%），但**同一时刻只显示一档**
 *   ② 相机拉远/推近时档位自动切换（近→100%、中→50%、远→25%）
 *   ③ 参与高斯数随档位单调下降（近档最多、远档最少）
 *   ④ 每个档位画面都有内容（不能切到空档）
 *   ⑤ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-tiers.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const T = ['/vrlab-assets/baoxiang/baoxiang-d100.spz', '/vrlab-assets/baoxiang/baoxiang-d50.spz', '/vrlab-assets/baoxiang/baoxiang-d25.spz'];
const BANDS = '1.5,3';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const token = `t=${Date.now()}`;
const q = `tiers=${T.map(encodeURIComponent).join(',')}&tierBands=${BANDS}&vr=1&lod=0&${token}`;
await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
await page.waitForFunction(
  (tk) => window.__vrLab?.ready === true && !window.__vrLab?.stale
    && String(window.__vrLab?.config?.query || '').includes(tk),
  token,
  { timeout: 300_000 },
);
await sleep(1200);
await page.evaluate(() => window.__vrLab.setOrbit(false));

const init = await page.evaluate(() => window.__vrLab.tiers());
console.log('初始：', JSON.stringify(init));
need(init.enabled === true, '距离分档未启用');
need(init.loaded === 3, `应加载 3 档，实际 ${init.loaded}`);

const rows = [];
for (const d of [1.0, 2.2, 6.0, 2.2, 1.0]) {
  const r = await page.evaluate((dist) => {
    window.__vrLab.setCameraDistance(dist);
    return null;
  }, d);
  await sleep(700);
  const st = await page.evaluate(() => ({
    tiers: window.__vrLab.tiers(),
    content: window.__vrLab.contentStats(),
  }));
  rows.push({ dist: d, active: st.tiers.active, splats: st.tiers.splats, std: st.content.std });
  console.log(`距离 ${d}m ⇒ 第 ${st.tiers.active + 1} 档 · ${st.tiers.splats.toLocaleString()} 高斯 · std=${st.content.std}`);
  need(st.content.std >= 6, `距离 ${d}m 画面内容异常 std=${st.content.std}`);
  void r;
}

// ① 近处用最精细档、远处用最轻档
const near = rows[0];
const far = rows.find((r) => r.dist === 6.0);
need(near.active === 0, `近处应第 1 档，实际第 ${near.active + 1} 档`);
need(far && far.active === 2, `远处应第 3 档，实际第 ${far ? far.active + 1 : '—'} 档`);
// ② 高斯数随距离单调下降
need(near.splats > (far?.splats ?? 0), `近档高斯(${near.splats}) 未多于远档(${far?.splats})`);
const midRow = rows.find((r) => r.dist === 2.2);
need(midRow && midRow.splats < near.splats && midRow.splats > (far?.splats ?? 0), '中档高斯数应介于近/远之间');
// ③ 回推到近处应切回精细档（可逆）
const back = rows[rows.length - 1];
need(back.active === 0, `推回近处未切回第 1 档（${back.active + 1}）`);

await page.screenshot({ path: resolve(OUT, 'tiers-near.png') });
await page.evaluate(() => window.__vrLab.setCameraDistance(6));
await sleep(800);
await page.screenshot({ path: resolve(OUT, 'tiers-far.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { tiers: T, bands: BANDS, init, rows, errors, fails };
writeFileSync(resolve(OUT, `tiers-${Date.now()}.json`), JSON.stringify(report, null, 2));

console.log('\n=== 汇总（同机位，按距离自动换档）===');
console.log('场景   距离    档位   参与高斯');
for (const r of rows) console.log(`${''.padEnd(4)} ${String(r.dist).padStart(5)}m  第${r.active + 1}档 ${String(r.splats).padStart(9)}`);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 距离分档通过：3 档按距离自动切换 + 高斯数单调 + 各档有内容 + 可逆 + 无 console 错误');
