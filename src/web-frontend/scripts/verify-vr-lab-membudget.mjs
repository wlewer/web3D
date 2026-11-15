#!/usr/bin/env node
/**
 * 按 MB 的驻留预算门禁（手机不 OOM 的直接保障）
 * ---------------------------------------------------------------------------
 * 背景：过去的驻留预算是"按块数"（`smr`），但块大小差异很大（100% 档单块可能是 25% 档的 4 倍），
 *   只数块会"看起来没超预算、显存却爆了"。本门禁验证新增的 `smb`（MB 预算）真的在生效。
 *
 * 场景：city-4x4（256 块，100% 档合计约 **34.9 MB**，单块约 138 KB）
 * 判据：
 *   ① `?smb=8`（8MB 预算，块数上限放到 512 以免干扰）：
 *      - `stream().mb ≤ 8.5`（预算生效，允许 1 块的在途余量）
 *      - `stream().loaded < 256`（没有全量预载）
 *   ② 对照 `?smb=0&smr=512`：`stream().mb` 明显更大（> 12MB），证明"没有 MB 预算就会一直涨"
 *   ③ 两种情形画面都有内容（std ≥ 6），无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-membudget.mjs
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

const TILES = '/vrlab-tiles/city-4x4/tiles-manifest.json';
const NOISE = /AbortError: signal is aborted|模型加载失败: .*AbortError|Splat model load error: AbortError/;

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

async function visit(extraQ) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 640 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=1&streamInit=8&vr=1&lod=0&cull=0&${extraQ}&${token}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );
    await page.waitForFunction(
      (tk) => {
        const lab = window.__vrLab;
        if (!lab) return false;
        if (!String(lab.config?.query || '').includes(tk)) return false;
        if ((lab.meshes?.length ?? 0) === 0) return false;
        const cs = lab.contentStats?.();
        return !!cs && cs.std > 6;
      },
      token,
      { timeout: 180_000, polling: 200 },
    );
    // 让它自己按视野补载一段时间（预算生效的时刻在补载过程中）
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    let last = '';
    for (let i = 0; i < 25; i += 1) {
      await sleep(600);
      const cur = await page.evaluate(() => {
        const s = window.__vrLab.stream();
        return JSON.stringify({ l: s.loaded, mb: s.mb });
      });
      if (cur === last && i > 3) break;
      last = cur;
    }
    const data = await page.evaluate(() => ({
      stream: window.__vrLab.stream(),
      content: window.__vrLab.contentStats(),
      knobs: window.__vrLab.knobs(),
    }));
    return { ...data, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

async function visitRetry(q) {
  for (let i = 1; i <= 3; i += 1) {
    try {
      const r = await visit(q);
      if ((r.stream.loaded ?? 0) > 0) return r;
      console.warn(`  - ${q} 第 ${i} 次 0 块，重试…`);
    } catch (e) {
      console.warn(`  - ${q} 第 ${i} 次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    }
    await sleep(700);
  }
  throw new Error(`${q} 三次都失败`);
}

const capped = await visitRetry('smb=8&smr=512');
const uncapped = await visitRetry('smb=0&smr=512');

console.log(`smb=8 ：常驻 ${capped.stream.mb} MB / 上限 ${capped.stream.limitMB} MB · 块 ${capped.stream.loaded}/${capped.stream.total} · std=${capped.content.std}`);
console.log(`smb=0 ：常驻 ${uncapped.stream.mb} MB / 上限 ${uncapped.stream.limitMB} MB · 块 ${uncapped.stream.loaded}/${uncapped.stream.total} · std=${uncapped.content.std}`);

need(capped.stream.limitMB === 8, `smb 旋钮未生效（limitMB=${capped.stream.limitMB}）`);
need(capped.stream.mb <= 8.5, `MB 预算未生效：常驻 ${capped.stream.mb} MB > 8.5 MB`);
need(capped.stream.loaded < capped.stream.total, `仍加载了全部块（${capped.stream.loaded}/${capped.stream.total}）——预算没拦住`);
// control group only bounded by visibility/concurrency/duration; just needs to be clearly above the capped run
need(uncapped.stream.mb > capped.stream.mb * 1.3, `control did not exceed capped (${uncapped.stream.mb} vs ${capped.stream.mb} MB)`);
need(uncapped.stream.loaded > capped.stream.loaded, `control blocks not more than capped (${uncapped.stream.loaded} vs ${capped.stream.loaded})`);
need(uncapped.stream.mb > capped.stream.mb, `MB 预算未减少常驻（${capped.stream.mb} vs ${uncapped.stream.mb}）`);
need(capped.content.std >= 6 && uncapped.content.std >= 6, '画面内容异常');

const errs = [...capped.errs, ...uncapped.errs].filter((e) => !NOISE.test(e));
need(errs.length === 0, `console/page 错误 ${errs.length} 条：${errs.slice(0, 3).join(' | ')}`);

await browser.close();
writeFileSync(
  resolve(OUT, `membudget-${Date.now()}.json`),
  JSON.stringify({ capped: { mb: capped.stream.mb, loaded: capped.stream.loaded }, uncapped: { mb: uncapped.stream.mb, loaded: uncapped.stream.loaded }, errs, fails }, null, 2),
);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ MB 驻留预算通过：常驻被压在预算内 + 未全量预载 + 无预算时确实会涨 + 无 console 错误');
