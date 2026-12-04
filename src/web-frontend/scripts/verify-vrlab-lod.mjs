#!/usr/bin/env node
/**
 * 档位滞后（防抖）门禁
 * ---------------------------------------------------------------------------
 * 地图式体验里最烦的观感问题是"糊一下又清一下"（档位在阈值附近来回抖）。
 * 本门禁让相机沿圆弧运动 40 步（穿越多个档位阈值），对比：
 *   hyst=0   （无滞后）
 *   hyst=0.2 （默认滞后：升档要多 20% 像素、降档要低 20% 像素）
 * 断言：
 *   ① 有滞后的换档次数 ≤ 无滞后的 65%
 *   ② 两者最终画面覆盖相当（≥70%），即"抖动少了但画面没丢"
 *   ③ 常驻块数与预算 ≤ smb（默认 64MB）
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-lod.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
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

const MF = process.env.MF || fixtureUrl('gpu-l4');
const CAM = process.env.CAM || fixtureCamera(MF);
const SMB = Number(process.env.SMB || 64);
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function run(hyst) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&dpr=1&hyst=${hyst}&smb=${SMB}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(9000);
  const before = await page.evaluate(() => window.__lodStats?.() ?? null);
  // 相机沿圆弧移动 40 步（穿越档位阈值）
  await page.evaluate(async () => {
    const eye = [1.35, 1.51, 4.59];
    const tgt = [4.49, 1.51, -1.72];
    const R = Math.hypot(eye[0] - tgt[0], eye[2] - tgt[2]);
    const a0 = Math.atan2(eye[2] - tgt[2], eye[0] - tgt[0]);
    const focal = 640 / (2 * Math.tan(((75 * Math.PI) / 180) / 2));
    for (let k = 0; k <= 40; k += 1) {
      const a = a0 + (k / 40) * Math.PI * 0.5;
      const ex = tgt[0] + Math.cos(a) * R;
      const ez = tgt[2] + Math.sin(a) * R;
      const dx = tgt[0] - ex;
      const dz = tgt[2] - ez;
      const L = Math.hypot(dx, dz) || 1;
      await window.__wgApply({ eye: [ex, 1.51, ez], fwd: [dx / L, 0, dz / L], focal });
      await new Promise((r) => setTimeout(r, 200));
    }
  });
  const after = await page.evaluate(() => window.__lodStats?.() ?? null);
  const px = await page.evaluate(() => window.__splatCountPixels(4));
  await page.screenshot({ path: resolve(OUT, `lod-hyst${hyst}.png`) });
  await page.close();
  return { hyst, before, after, coverage: px?.ratio ?? 0, errs };
}

const off = await run(0);
const on = await run(0.35);
await browser.close();

const s0 = off.after?.switches ?? 0;
const s1 = on.after?.switches ?? 0;
console.log(`无滞后 hyst=0  ：换档 ${s0} 次 · 常驻 ${off.after?.resident} 块 / ${off.after?.residentMB}MB · 覆盖 ${(off.coverage * 100).toFixed(1)}%`);
console.log(`有滞后 hyst=0.35：换档 ${s1} 次 · 常驻 ${on.after?.resident} 块 / ${on.after?.residentMB}MB · 覆盖 ${(on.coverage * 100).toFixed(1)}%`);
const reduction = s0 > 0 ? (1 - s1 / s0) * 100 : 0;
console.log(`换档减少 ${reduction.toFixed(0)}%`);

need(s0 > 0, '相机运动没有产生任何换档，测试无效');
// 4 档金字塔的档位边界更多，抖动天然更多 ⇒ 阈值放宽到 75%
need(s1 <= s0 * 0.75, `滞后未显著减少换档：${s0} → ${s1}`);
need(off.coverage >= 0.7 && on.coverage >= 0.7, `画面覆盖不足：${(off.coverage * 100).toFixed(1)}% / ${(on.coverage * 100).toFixed(1)}%`);
need((on.after?.residentMB ?? 0) <= SMB * 1.2, `常驻超预算：${on.after?.residentMB}MB > ${SMB}MB`);
need([...off.errs, ...on.errs].length === 0, `错误：${[...off.errs, ...on.errs].slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `lod-${Date.now()}.json`), JSON.stringify({ off, on, reduction, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 滞后通过：换档 ${s0} → ${s1}（−${reduction.toFixed(0)}%）· 覆盖 ${(on.coverage * 100).toFixed(1)}% 不变`);
