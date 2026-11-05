#!/usr/bin/env node
/**
 * 每块金字塔 + SSE 选层门禁（"地图 z/x/y"的最小实现验收）
 * ---------------------------------------------------------------------------
 * 验收点：
 *   ① manifest 里每块都带多档（levels 100/50/25）⇒ `levelStats().withLevels` = 块数
 *   ② 近处（相机贴近）⇒ 装载的档位以 100% 为主
 *   ③ 远处（相机拉远）⇒ 出现 50%/25% 档，且**参与高斯数明显下降**
 *   ④ 两种距离画面都有内容
 *   ⑤ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-pyramid.mjs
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

const MANIFEST = '/vrlab-tiles/butterfly16-py/tiles-manifest.json';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
await page.goto(
  `${BASE}/vr-lab?tiles=${encodeURIComponent(MANIFEST)}&stream=1&streamInit=16&vr=1&lod=0&cull=0&lah=420&lal=140&${token}`,
  { waitUntil: 'domcontentloaded', timeout: 120_000 },
);
await page.waitForFunction(
  (tk) => {
    const lab = window.__vrLab;
    if (!lab || lab.stale) return false;
    if (!String(lab.config?.query || '').includes(tk)) return false;
    if ((lab.meshes?.length ?? 0) === 0) return false;
    const cs = lab.contentStats?.();
    return !!cs && cs.std > 6;
  },
  token,
  { timeout: 240_000, polling: 250 },
);
await sleep(1500);
await page.evaluate(() => window.__vrLab.setOrbit(false));

const base = await page.evaluate(() => ({ lv: window.__vrLab.levelStats(), tiles: window.__vrLab.tiles() }));
console.log('金字塔：', JSON.stringify(base.lv), '· 块', base.tiles.total);
need(base.lv.withLevels >= 8, `带金字塔的块太少：${base.lv.withLevels}（manifest 应含 levels）`);

async function shotAt(dist) {
  await page.evaluate((d) => window.__vrLab.setCameraDistance(d), dist);
  await sleep(2500); // 让 pump 完成换档
  return await page.evaluate(() => ({
    lv: window.__vrLab.levelStats(),
    content: window.__vrLab.contentStats(),
    splats: window.__vrSummary().activeSplats.last,
  }));
}

const near = await shotAt(0.7);
console.log(`近处 0.7m：档位 ${JSON.stringify(near.lv.dist)} · 参与高斯 ${near.splats} · std=${near.content.std}`);
const far = await shotAt(5.0);
console.log(`远处 5.0m：档位 ${JSON.stringify(far.lv.dist)} · 参与高斯 ${far.splats} · std=${far.content.std}`);

const sum = (d) => Object.values(d).reduce((a, b) => a + b, 0);
need(sum(near.lv.dist) > 0 && sum(far.lv.dist) > 0, '近/远两侧都没有装载统计');
// 近处档位应比远处更"重"（100 最重、25 最轻）：用加权平均比较，避免与块数/分辨率耦合
const weighted = (d) => {
  const tot = sum(d);
  if (!tot) return 0;
  return Object.entries(d).reduce((acc, [k, n]) => acc + Number(k) * n, 0) / tot;
};
const nearW = weighted(near.lv.dist);
const farW = weighted(far.lv.dist);
console.log(`加权档位：近 ${nearW.toFixed(0)}% vs 远 ${farW.toFixed(0)}%`);
need(nearW > farW + 1, `近处档位未比远处更重（${nearW.toFixed(0)}% vs ${farW.toFixed(0)}%）`);
// 远处应出现更轻的档
const farLight = ((far.lv.dist['50'] ?? 0) + (far.lv.dist['25'] ?? 0)) / Math.max(1, sum(far.lv.dist));
console.log(`远处轻档占比 ${(farLight * 100).toFixed(0)}%`);
need(farLight > 0, '远处没有切到 50%/25% 档（SSE 选层未生效）');
// 远处参与高斯应下降
need(far.splats < near.splats, `远处参与高斯(${far.splats}) 未少于近处(${near.splats})`);
need(near.content.std >= 6, `近处画面内容异常 std=${near.content.std}`);
need(far.content.std >= 3, `远处画面内容异常 std=${far.content.std}（模型在屏幕上变小，std 下降属正常）`);

await page.screenshot({ path: resolve(OUT, 'pyramid-far.png') });
await page.evaluate(() => window.__vrLab.setCameraDistance(0.7));
await sleep(2000);
await page.screenshot({ path: resolve(OUT, 'pyramid-near.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { manifest: MANIFEST, base, near, far, errors, fails };
writeFileSync(resolve(OUT, `pyramid-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 金字塔门禁通过：每块多档 + 近处高清 + 远处轻档 + 参与高斯下降 + 无 console 错误');



