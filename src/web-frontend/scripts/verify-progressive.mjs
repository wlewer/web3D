#!/usr/bin/node
/**
 * 渐进渲染管线 e2e 冒烟（2026-09-26 安全机制第二道）
 *
 * 用途：pointCloudSkeleton.ts 及其消费方任何改动后，跑一遍四步骤管线的不变量检查：
 *   ① 阶段日志序列完整：剪影上屏 → 写实填充完成 → 泼溅接管（无跳步、无报错）；
 *   ② 终态全量：HUD Splats === 日志「开始渐进解码 N 点」的 N（禁降像素红线）；
 *   ③ 写入序不变量卫兵零报警（⚠️ 写入序不变量 出现即失败）；
 *   ④ 加载全程 console 无 error；
 *   ⑤ 截图存档 test-artifacts/（人工抽查中段观感用）。
 *
 * 用法：
 *   node scripts/verify-progressive.mjs            # 快速档：其域沙发（疏密混合场景，blob 金丝雀）
 *   node scripts/verify-progressive.mjs --full     # 加测 西红柿首富（600万大场景）
 *   BASE_URL=http://localhost:5173 node scripts/verify-progressive.mjs
 *
 * 依赖：playwright-core（默认取全局 playwright-cli 内置；可用 PLAYWRIGHT_CORE 覆盖）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch {
  console.error('✗ 未找到 playwright-core：请设 PLAYWRIGHT_CORE=<路径>/playwright-core');
  process.exit(2);
}

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const OUT_DIR = resolve('test-artifacts');
const FULL = process.argv.includes('--full');
const MODELS = [
  { name: 'sofa-mixed-density', url: '/static-models/converted/57d65acc-79d3-4837-b61c-b9a05fce4fb1/meta.json', preset: null },
  ...(FULL ? [{ name: 'tomato-6m', url: null, preset: 'SOG包 西红柿首富' }] : []),
];
const TIMEOUT_MS = 180_000;

mkdirSync(OUT_DIR, { recursive: true });

const browser = await pw.chromium.launch({ channel: 'chrome' });   // 系统 Chrome（免 npx playwright install）
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
let failed = 0;

for (const m of MODELS) {
  const attempts = [];
  const rows = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {   // ★ 无头环境偶发整页节流（rAF/定时器全停），失败自动重试一次
  const errs = [];
  const onConsole = (msg) => { if (msg.type() === 'error') errs.push(msg.text()); };
  const onPageError = (e) => errs.push(String(e).slice(0, 200));
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  try {
    await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.setItem('wb:progressive-speed', '1'));
    await page.reload({ waitUntil: 'domcontentloaded' });
    if (m.url) {
      const inp = page.getByRole('textbox').first();
      await inp.fill(m.url);
      await page.getByText('重新加载').first().click();
    } else {
      await page.getByText(m.preset).first().click();
    }

    const t0 = Date.now();
    let decoded = -1;
    let takeover = false;
    while (Date.now() - t0 < TIMEOUT_MS) {
      const text = await page.evaluate(() => document.body.innerText);
      const dm = text.match(/开始渐进解码 ([\d,]+) 点/);
      if (dm) decoded = Number(dm[1].replace(/,/g, ''));
      takeover = /泼溅接管/.test(text);
      rows.push(...text.split('\n').filter((l) => /^\[\d/.test(l)));
      if (takeover) break;
      await page.waitForTimeout(600);
    }
    if (!takeover) throw new Error(`超时未接管（${TIMEOUT_MS}ms）`);
    // ★ 终态读取必须等渐现跑完（ramp 期间 HUD numSplats 从 1 爬到全量，读早了必假失败）
    const rampT0 = Date.now();
    let hud = '';
    let stable = 0;
    while (Date.now() - rampT0 < 30_000 && stable < 3) {
      await page.waitForTimeout(700);
      const t = await page.evaluate(() => document.body.innerText);
      const s = (t.match(/Splats\s*\n?\s*([\d.]+万|\d+)/) || [])[1] || '';
      if (s && s === hud) stable += 1;
      else stable = 0;
      hud = s;
    }
    const text = await page.evaluate(() => document.body.innerText);
    const splatM = text.match(/Splats\s*\n?\s*([\d.]+万|\d+)/);
    const shot = resolve(OUT_DIR, `${m.name}-final.png`);
    await page.screenshot({ path: shot });

    const checks = [];
    const bad = (name, detail) => { checks.push(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`); failed += 1; };
    const ok = (name, detail) => checks.push(`  ✓ ${name}${detail ? `（${detail}）` : ''}`);

    if (/写入序不变量被破坏/.test(text) || errs.some((e) => /写入序不变量/.test(e))) bad('③ 写入序不变量卫兵零报警');
    else ok('③ 写入序不变量卫兵');

    if (decoded > 0 && splatM) {
      const raw = splatM[1].includes('万') ? Math.round(parseFloat(splatM[1]) * 10_000) : Number(splatM[1]);
      if (Math.abs(raw - decoded) / decoded < 0.02) ok('② 终态全量', `${raw}/${decoded}`);
      else if (attempt === 0) throw new Error(`RETRY: HUD=${raw} 解码=${decoded}（疑似无头节流，重试）`);
      else bad('② 终态全量（禁降像素红线）', `HUD=${raw} 解码=${decoded}，重试仍失败`);
    } else if (attempt === 0) {
      throw new Error('RETRY: 未解析到 Splats/解码点数');
    } else {
      bad('② 终态全量', '未解析到 Splats/解码点数');
    }

    const fatalErrs = errs.filter((e) => !/favicon|AbortError|加载已中止/.test(e));
    if (fatalErrs.length) bad('④ console 无 error', fatalErrs[0].slice(0, 160));
    else ok('④ console 无 error');

    if (/✅ 写实填充完成：\d+ 步/.test(rows.join('\n'))) ok('① 阶段序列完整（填充完成→接管）');
    else bad('① 阶段序列缺「写实填充完成」');

    console.log(`\n■ ${m.name}`);
    for (const c of checks) console.log(c);
    console.log(`  截图：${shot}`);
  } catch (e) {
    const msg = String(e);
    if (attempt === 0 && msg.includes('RETRY')) {
      console.log(`\n■ ${m.name} 第 1 次尝试疑似无头环境节流（${msg.slice(6, 90)}），自动重试…`);
      continue;
    }
    failed += 1;
    console.log(`\n■ ${m.name}\n  ✗ 异常：${msg.slice(0, 200)}`);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    }
  }
  writeFileSync(resolve(OUT_DIR, `${m.name}-stages.log`), [...new Set(rows)].join('\n'));
}

await browser.close();
console.log(failed === 0 ? '\n✅ 渐进管线冒烟全绿' : `\n❌ ${failed} 项失败（详见上方）`);
process.exit(failed === 0 ? 0 : 1);
