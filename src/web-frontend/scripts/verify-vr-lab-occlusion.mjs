#!/usr/bin/env node
/**
 * 遮挡剔除门禁（P0）：被墙挡住的块不该渲染，且**画面不能因此变化**
 * ---------------------------------------------------------------------------
 * 用包厢（32 块 106 万高斯）在室内机位：房间几何天然会产生大量"被墙挡住"的块。
 *   ① `?occ=1` 相比 `?occ=0`：被遮挡块数 > 0，且参与高斯/kept 明显下降
 *   ② 两者画面 SSIM ≥ 0.99（保守判定 ⇒ 不该剔掉看得见的东西）
 *   ③ 单次遮挡判定耗时在可接受范围（< 50ms，300ms 频率）
 *   ④ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-occlusion.mjs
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

// ★ 遮挡剔除只在"分离几何"上可靠（城市格阵）：块之间互不重叠时才谈得上"被前面的挡住"。
//   室内/互相重叠的分块会过度剔除（实测包厢 SSIM 0.28，见方案 §15.1p）⇒ 该项默认关闭。
const TILES = '/vrlab-tiles/layers2/tiles-manifest.json';
const POSE = '0,0.35,1.6,0,0,-1.5';

function ssimGray(a, b) {
  if (!a || !b) return null;
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2, win = 8;
  let acc = 0, n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const va = a.gray[(y + dy) * a.w + (x + dx)];
          const vb = b.gray[(y + dy) * b.w + (x + dx)];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const vA = saa / cnt - ma * ma, vB = sbb / cnt - mb * mb, cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (vA + vB + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });

async function visit(occ) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
  try {
    await page.goto(
      `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&stream=0&vr=1&lod=0&cull=1&occ=${occ}&pose=${encodeURIComponent(POSE)}&fov=75&${token}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );
    // 就绪判据：画面真的出内容（dev 态 StrictMode 会让 ready 来自已销毁实例）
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
      { timeout: 240_000, polling: 250 },
    );
    await sleep(2500);
    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(1200); // 至少一次遮挡判定（300ms 频率）
    const data = await page.evaluate(() => ({
      occ: window.__vrLab.occlusion(),
      tiles: window.__vrLab.tiles(),
      splats: window.__vrSummary().activeSplats.last,
      content: window.__vrLab.contentStats(),
      snap: window.__vrLab.snapshot(128, 72),
      visible: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
    }));
    await page.screenshot({ path: resolve(OUT, `occlusion-${occ ? 'on' : 'off'}.png`) });
    return { ...data, errs };
  } finally {
    await page.close().catch(() => {});
  }
}

// dev 态（StrictMode / GL 抖动）会偶发"加载被重挂打断"，重试一次即可（生产无此现象）
async function visitRetry(occ) {
  try {
    return await visit(occ);
  } catch (e) {
    console.warn(`  ⚠ occ=${occ} 首次失败（${e instanceof Error ? e.message.split('\n')[0] : e}），重试…`);
    await sleep(800);
    return await visit(occ);
  }
}

const off = await visitRetry(0);
console.log(`occ=0：可见 ${off.visible} 块 · 参与高斯 ${off.splats} · std=${off.content.std}`);
const on = await visitRetry(1);
console.log(`occ=1：可见 ${on.visible} 块 · 遮住 ${on.occ.occluded}/${on.occ.tested} · ${on.occ.ms}ms · 参与高斯 ${on.splats} · std=${on.content.std}`);

const ssim = ssimGray(off.snap, on.snap);
console.log(`遮挡前后画面 SSIM = ${ssim}`);

need(on.occ.enabled === true, '遮挡剔除未启用');
need(on.occ.occluded > 0, `没有块被判遮挡（室内机位应至少挡住几块）`);
need(on.visible < off.visible, `可见块未下降（${off.visible} → ${on.visible}）`);
need(on.splats < off.splats, `参与高斯未下降（${off.splats} → ${on.splats}）`);
need(ssim != null && ssim >= 0.99, `遮挡剔错东西了：SSIM=${ssim}（应 ≥0.99）`);
need(on.occ.ms < 50, `单次遮挡判定过慢：${on.occ.ms}ms（应 <50ms）`);
need(on.content.std >= 6 && off.content.std >= 6, '画面内容异常');
await browser.close();
const allErrs = [...off.errs, ...on.errs];
need(allErrs.length === 0, `console/page 错误 ${allErrs.length} 条：${allErrs.slice(0, 3).join(' | ')}`);

const report = { tiles: TILES, pose: POSE, off: { visible: off.visible, splats: off.splats, std: off.content.std }, on: { visible: on.visible, splats: on.splats, std: on.content.std, occ: on.occ }, ssim, errs: allErrs, fails };
writeFileSync(resolve(OUT, `occlusion-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 遮挡剔除门禁通过：确实遮住了块 + 参与高斯下降 + 画面几乎不变 + 判定耗时可控');




