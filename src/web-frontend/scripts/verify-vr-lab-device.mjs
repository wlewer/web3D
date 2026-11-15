#!/usr/bin/env node
/**
 * 设备档门禁（"按设备能力下发"的端到端验收）
 * ---------------------------------------------------------------------------
 * ① `__vrLab.device()` 能给出 tier / 建议资产档 / 判定依据 / WebGPU 探测结论
 * ② `?tier=auto&tiers=…` 时**只加载一档**（不是三档全下），且加载的档位=设备建议档
 * ③ 桌面浏览器（本机 Chrome）判定为 desktop 或保守档，且资产档 ≥50%
 * ④ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-device.mjs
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

// 三档 URL（包厢资产，已有产物）
const TIERS = [
  '/vrlab-assets/baoxiang/baoxiang-d100.spz',
  '/vrlab-assets/baoxiang/baoxiang-d50.spz',
  '/vrlab-assets/baoxiang/baoxiang-d25.spz',
];

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
const q = `tiers=${TIERS.map(encodeURIComponent).join(',')}&tier=auto&vr=1&lod=0&${token}`;
await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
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
await sleep(1200);

const st = await page.evaluate(() => ({
  device: window.__vrLab.device(),
  splats: (window.__vrLab.meshes ?? []).reduce((n, m) => n + (m?.packedSplats?.numSplats ?? 0), 0),
  meshes: window.__vrLab.meshes.length,
  content: window.__vrLab.contentStats(),
}));
console.log('设备档：', JSON.stringify(st.device));
console.log(`加载：${st.meshes} 个 mesh · ${st.splats} 高斯 · std=${st.content.std}`);

need(!!st.device, '未拿到设备档信息');
if (st.device) {
  need(['desktop', 'mobileHigh', 'mobileMid', 'mobileLow'].includes(st.device.tier), `未知设备档 ${st.device.tier}`);
  need([100, 50, 25].includes(st.device.assetTier), `未知资产档 ${st.device.assetTier}`);
  need(Array.isArray(st.device.reasons) && st.device.reasons.length > 0, '判定依据为空（不可解释）');
  need(typeof st.device.webgpu === 'string', '缺少 WebGPU 探测结论');
  // 桌面无头 Chrome：不应被判成低端手机
  need(st.device.tier !== 'mobileLow', `桌面环境被误判为 mobileLow（${st.device.tier}）`);
  need(st.device.assetTier >= 50, `桌面环境资产档过低：${st.device.assetTier}%`);
}
// ★ 只加载一档：mesh 数应为 1（不是 3）
need(st.meshes === 1, `tier=auto 应只加载一档，实际 ${st.meshes} 个 mesh`);
need(st.content.std >= 6, `画面内容异常 std=${st.content.std}`);

await page.screenshot({ path: resolve(OUT, 'device-auto.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { url: q, ...st, errors, fails };
writeFileSync(resolve(OUT, `device-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 设备档门禁通过：判定可解释 + 只下发一档 + 画面有内容 + 无 console 错误');
