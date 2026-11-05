#!/usr/bin/env node
/**
 * 换档交叉淡入门禁（同一页面内 A/B，避免跨会话噪声）
 * ---------------------------------------------------------------------------
 * 为什么同页 A/B：相机路径/光照/排序随机性一致，只有 lodf 不同 —— 这样"跳变峰值"才可比
 *   （跨会话两次同配置实测差到 58.9 vs 35.0，噪声太大）。
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-lodfade.mjs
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

const TILES = process.env.TILES || '/vrlab-tiles/euro-living/tiles-manifest.json';
const HEADFUL = process.env.HEADFUL === '1';
const NOISE = /Worker terminate|AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError/;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized'] : ['--enable-unsafe-swiftshader'],
});

const page = await browser.newPage({ viewport: { width: 900, height: 540 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', (e) => errs.push(String(e)));
const token = 't=' + Date.now();

try {
  await page.goto(
    BASE + '/vr-lab?tiles=' + encodeURIComponent(TILES) + '&stream=1&streamInit=256&fpr=25&lodf=0&vr=1&lod=0&cull=1&' + token,
    { waitUntil: 'domcontentloaded', timeout: 120000 },
  );
  await page.waitForFunction(
    (tk) => {
      const l = window.__vrLab;
      if (!l || (l.meshes?.length ?? 0) === 0) return false;
      if (!String(l.config?.query || '').includes(tk)) return false;
      return (l.contentStats?.()?.nonBg ?? 0) > 0.05;
    },
    token,
    { timeout: 240000, polling: 200 },
  );
  await page.evaluate(() => window.__vrLab.setOrbit(false));

  const setFar = () =>
    page.evaluate(() => {
      const b = window.__vrLab.bounds();
      const sx = b.max[0] - b.min[0], sy = b.max[1] - b.min[1], sz = b.max[2] - b.min[2];
      const cx = (b.min[0] + b.max[0]) / 2, cy = b.min[1] + sy * 0.5, cz = (b.min[2] + b.max[2]) / 2;
      window.__vrLab.setPose([cx + sx * 1.2, cy + sy * 0.6, cz + sz * 1.3, cx, cy, cz]);
    });

  const hiCount = (d) => Object.entries(d).reduce((n, [k, v]) => n + (Number(k) >= 100 ? v : 0), 0);

  /** 拉到足够远，直到 100% 档的块数降到 <=2（否则没有升档动作可测） */
  async function goLow() {
    await setFar();
    for (let i = 0; i < 24; i += 1) {
      await sleep(500);
      const d = await page.evaluate(() => window.__vrLab.levelStats().dist);
      if (hiCount(d) <= 2) return d;
      await page.evaluate(() => window.__vrLab.setCameraDistance(60));
    }
    return await page.evaluate(() => window.__vrLab.levelStats().dist);
  }

  /**
   * 关键：**相机不动**，只改"选层阈值"来触发换档 —— 否则相机移动的画面变化会把 pop 淹没
   * （实测：拉近测法两次都是 ~60，看不出淡入效果）。
   */
  /**
   * 只统计"档位真的发生变化"的那几帧差（相机保持不动，用阈值触发换档）。
   * 之前按固定节奏采样会漏掉换档瞬间（实测同一配置两次能给出 49 与 3.6 的峰值）。
   */
  async function measure(fadeMs) {
    await page.evaluate((f) => window.__vrLab.setParams({ lodFadeMs: f }), fadeMs);
    await page.evaluate(() => window.__vrLab.setParams({ lodAreaHi: 4000, lodAreaLo: 3000 }));
    await sleep(2600);
    const lowDist = await page.evaluate(() => window.__vrLab.levelStats().dist);
    const hi0 = Object.entries(lowDist).reduce((n, [k, v]) => n + (Number(k) >= 100 ? v : 0), 0);

    await page.evaluate(() => window.__vrLab.setParams({ lodAreaHi: 420, lodAreaLo: 140 }));
    const samples = [];
    for (let i = 0; i < 60; i += 1) {
      const [g, d] = await page.evaluate(() => [
        window.__vrLab.snapshot(64, 36).gray,
        JSON.stringify(window.__vrLab.levelStats().dist),
      ]);
      samples.push({ g, d });
      const hiN = Object.entries(JSON.parse(d)).reduce((n, [k, v]) => n + (Number(k) >= 100 ? v : 0), 0);
      if (hiN > hi0 && i > 3) break;
      await sleep(60);
    }
    await sleep(1500);
    const highDist = await page.evaluate(() => window.__vrLab.levelStats().dist);

    // 只在"档位分布变化"的相邻样本上算差
    let maxDelta = 0;
    let events = 0;
    for (let i = 1; i < samples.length; i += 1) {
      if (samples[i].d === samples[i - 1].d) continue;
      events += 1;
      const a = samples[i - 1].g, b = samples[i].g;
      let s2 = 0;
      for (let k = 0; k < a.length; k += 1) s2 += Math.abs(a[k] - b[k]);
      const dlt = s2 / a.length;
      if (dlt > maxDelta) maxDelta = dlt;
    }
    return { fadeMs, lowDist, highDist, maxDelta: +maxDelta.toFixed(3), events };
  }

  const hard = await measure(0);
  const soft = await measure(400);

  const hi = (d) => Object.entries(d).reduce((n, [k, v]) => n + (Number(k) >= 100 ? v : 0), 0);
  console.log('lodf=0   : ' + JSON.stringify(hard.lowDist) + ' -> ' + JSON.stringify(hard.highDist) + ' · maxDelta ' + hard.maxDelta);
  console.log('lodf=400 : ' + JSON.stringify(soft.lowDist) + ' -> ' + JSON.stringify(soft.highDist) + ' · maxDelta ' + soft.maxDelta);

  need(hi(hard.highDist) > hi(hard.lowDist), 'lodf=0 未触发升档');
  need(hi(soft.highDist) > hi(soft.lowDist), 'lodf=400 未触发升档');
  need(soft.maxDelta <= hard.maxDelta * 0.7, '淡入未显著降低跳变峰值 (' + hard.maxDelta + ' -> ' + soft.maxDelta + ')');

  await page.close();
  const realErrs = errs.filter((e) => !NOISE.test(e));
  need(realErrs.length === 0, 'console/page 错误 ' + realErrs.length + ' 条：' + realErrs.slice(0, 3).join(' | '));

  writeFileSync(resolve(OUT, 'lodfade-' + Date.now() + '.json'), JSON.stringify({ hard, soft, errs: realErrs, fails }, null, 2));
  await browser.close();

  if (fails.length) {
    console.error('\n✗ ' + fails.length + ' 项未通过：');
    for (const f of fails) console.error('  -', f);
    process.exit(1);
  }
  const drop = Math.round((1 - soft.maxDelta / Math.max(1e-6, hard.maxDelta)) * 100);
  console.log('\n✓ 换档淡入通过：跳变峰值 ' + hard.maxDelta + ' -> ' + soft.maxDelta + ' (-' + drop + '%)');
} catch (e) {
  console.error('✗ 运行失败：', e instanceof Error ? e.message : e);
  await page.close().catch(() => {});
  await browser.close().catch(() => {});
  process.exit(1);
}
