/**
 * 验证「密度上限能否从『相机未落定时的小值』自愈」——这是用户「假框架轮廓固定不动」的核心。
 *
 * 步骤：
 *  ① 加载 SOG（首次 miss，正常）
 *  ② 切到别的模型把相机挪走
 *  ③ 点回目标模型（cache hit ⇒ 剪影 400ms 上屏、**取景尚未落定**）→ 页面内每 120ms 记录
 *     `__wbCap`（cellCap / filmCap / effective）与 `__wbCov`（audit 是否成功）
 *  ④ 取景落定后 cap 应**增大**（修复后）——修复前被 Math.min 永久钉死在小值
 *
 * 用法：BASE_URL=http://localhost:5183 MODEL="其域-沙发" OTHER="房间" node ../../.workbuddy/tmp/verify-cap-recover.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5183';
const MODEL = process.env.MODEL || '其域-沙发';
const OTHER = process.env.OTHER || '房间';

const b = await pw.chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
p.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text().slice(0, 120)); });

await p.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await p.evaluate(() => new Promise((res) => {
  const r = indexedDB.deleteDatabase('wb-sil-cache');
  r.onsuccess = r.onerror = r.onblocked = () => res(null);
}));
await p.reload({ waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1200);

// 页面内采样器：每 120ms 记录 cap/cov/sil 状态（Node 侧轮询会漏帧）
const SAMPLER = () => {
  const out = [];
  let timer = null;
  window.__capStart = () => {
    out.length = 0;
    if (timer) clearInterval(timer);
    const t0 = performance.now();
    timer = setInterval(() => {
      const c = window.__wbCap || null;
      out.push({
        t: Math.round(performance.now() - t0),
        cellCap: c?.cellCap ?? null, filmCap: c?.filmCap ?? null, eff: c?.effective ?? null,
        revealed: c?.revealed ?? null, cam: c?.cam ?? null,
        covOk: !!window.__wbCov, silPx: window.__wbCov?.silPx ?? null,
        hit: window.__silDebug?.hit ?? null,
        silMs: window.__silMs ?? null,
        mc: window.__wbMcCalls ?? 0, mcLast: window.__wbMcLast ?? null,
        filmCalls: window.__wbFilmCalls ?? 0,
        capCalls: window.__wbCapCalls ?? 0, capSkip: window.__wbCapSkip ?? null,
        vp: window.__wbVpProbe ?? null,
      });
    }, 120);
    return true;
  };
  window.__capStop = () => { if (timer) clearInterval(timer); timer = null; return out.slice(); };
};

console.log(`① 首次加载「${MODEL}」（miss，写缓存）…`);
await p.getByText(MODEL).first().click();
await p.waitForFunction(() => window.__silMs != null, null, { timeout: 200_000 });
await p.waitForTimeout(5000);   // 保证缓存已落盘

console.log(`② 切到「${OTHER}」把相机挪走…`);
await p.getByText(OTHER).first().click();
await p.waitForTimeout(4000);

console.log(`③ 点回「${MODEL}」（cache hit）→ 页面内每 120ms 采样 …\n`);
await p.evaluate(SAMPLER);
await p.evaluate(() => window.__capStart());
await p.getByText(MODEL).first().click();
await p.waitForTimeout(9000);
const seq = await p.evaluate(() => window.__capStop());

console.log('\n  ★ __wbVpProbe（getViewport 实测）序列：');
const seenVp = new Set();
seq.forEach((s) => {
  if (!s.vp) return;
  const k = JSON.stringify(s.vp);
  if (seenVp.has(k)) return;
  seenVp.add(k);
  console.log(`    t=${s.t}  ${JSON.stringify(s.vp)}`);
});

console.log('\n   t(ms)  hit     silMs   mcCalls filmCalls capCalls capSkip     cellCap  effective');
let prevEff = -1;
let grew = false;
seq.forEach((s) => {
  const mark = s.eff != null && prevEff >= 0 && s.eff > prevEff * 1.5 ? '  ↑↑' : '';
  if (s.eff != null && prevEff >= 0 && s.eff > prevEff * 1.5) grew = true;
  if (s.eff != null) prevEff = s.eff;
  const ml = s.mcLast ? `${s.mcLast.revealed}/${s.mcLast.vp ? 'vp✓' : 'vp✗'}` : '-';
  const cs = s.capSkip ? `n=${s.capSkip.n}${s.capSkip.skipped ? '(skip)' : ''}` : '-';
  console.log(`  ${String(s.t).padStart(5)}  ${String(s.hit ?? '-').padEnd(6)} ${String(s.silMs != null ? Math.round(s.silMs) : '-').padStart(6)}  ${String(s.mc).padStart(6)}  ${ml.padEnd(18)}  ${String(s.filmCalls).padStart(8)} ${String(s.capCalls).padStart(8)}  ${cs.padEnd(11)} ${String(s.cellCap ?? '-').padStart(7)}  ${String(s.eff ?? '-').padStart(9)}${mark}`);
});
const first = seq.find((s) => s.eff != null);
const last = [...seq].reverse().find((s) => s.eff != null);
console.log('\n──── 判定 ────');
console.log(`  首个有效 cap.effective = ${first?.eff ?? 'N/A'}  末个 = ${last?.eff ?? 'N/A'}`);
console.log(`  ★ 上限是否随取景落定而【增大】：${grew ? '✓ 是（自愈成立）' : (last && first && last.eff > first.eff ? '✓ 是' : '✗ 否 —— 被钉死/未恢复')}`);
await b.close();
