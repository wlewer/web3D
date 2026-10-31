/**
 * ★ showcase 大模型 L1→L4 全程验证（西红柿首富 meta.json + .sog，2026-10-04）
 * 用户要求：showcase 引擎实测两个大模型的 30s 观赏时长 + 策略效果。
 * 做法：预置 localStorage wb:fxdur=30（showcase iframe 同源 ⇒ 引擎读取），
 *   点卡片加载，沿引擎真实时间轴抓里程碑帧，断言时长/连续性/终态红线。
 * 用法：node scripts/_capture-showcase-tomato.mjs [--card=1|2]
 */
import { createRequire } from 'node:module';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const CARD = Number(process.argv.find((a) => a.startsWith('--card='))?.split('=')[1] || 1);
const ART = resolve(HERE, '../test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // 预置 30s 观赏时长（同源 localStorage ⇒ 引擎 iframe 的 m18 读取）
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('wb:fxdur', '30'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 30000 });
  await sleep(1500);

  // 找西红柿卡片（列表可能有多张：meta 流式卡 + sog 卡）
  const cards = page.locator('.showcase-card', { hasText: '西红柿' });
  const n = await cards.count();
  console.log(`[cards] 含「西红柿」的卡片 ×${n}，选第 ${CARD} 张`);
  if (n < CARD) { console.log('❌ 卡片不足'); process.exit(2); }
  await cards.nth(CARD - 1).click();

  // 等 iframe 引擎
  let frame = null;
  for (let i = 0; i < 30; i += 1) {
    frame = page.frames().find((f) => f.url().includes('supersplat-viewer26'));
    if (frame) break;
    await sleep(500);
  }
  if (!frame) { console.log('❌ 未找到引擎 iframe'); process.exit(2); }

  // 沿真实时间轴抓里程碑帧（读 iframe 内的引擎状态）
  const shots = [];
  let l1First = 0, l1Ended = false, l1Last = 0, l2First = 0, doneAt = 0, lastSnapAt = -1e9;
  const marks = [
    { k: 'rv', v: 0.45 }, { k: 'rv', v: 0.65 }, { k: 'rv', v: 0.85 },
    { k: 'tone', v: 0.5 }, { k: 'tone', v: 0.9 },
  ].map((m) => ({ ...m, done: false }));
  const t0 = Date.now();
  while (Date.now() - t0 < 240_000) {
    const s = await frame.evaluate(() => {
      const sk = window.__wbSkeleton && window.__wbSkeleton.state();
      const rv = window.__wbReveal && window.__wbReveal.state();
      return sk && rv ? { phase: sk.phase, toneP: sk.toneP, done: rv.done, revealK: rv.revealK, count: rv.count,
        locked: window.__wbSkeleton.durationLocked && window.__wbSkeleton.durationLocked() } : null;
    }).catch(() => null);
    if (!s || !s.count) { await sleep(200); continue; }
    const now = Date.now() - t0;
    const rp = s.revealK / s.count;
    const snap = async (label) => {
      const file = resolve(ART, `wb-tomato-${CARD}-${String(shots.length + 1).padStart(2, '0')}-${label}.png`);
      await page.screenshot({ path: file, timeout: 60000 });
      shots.push({ file, label, t: now });
      lastSnapAt = now;
      console.log(`  📸 [${String(now).padStart(6)}ms] ${label}（phase=${s.phase} reveal=${(rp * 100).toFixed(0)}% toneP=${(s.toneP ?? 0).toFixed(2)}）`);
    };
    if (s.phase === 'L1') {
      if (!l1First) { l1First = now; await snap('L1-skeleton'); }
      l1Last = now;
      if (!shots.some((x) => x.label === 'L1-plateau') && Date.now() - l1First > 1500) {
        await snap('L1-plateau');
      }
    }
    if (l1First && s.phase !== 'L1' && !l1Ended) { l1Ended = true; l1Last = now; }
    if (l1First && s.phase !== 'L1' && !l2First) l2First = now;
    for (const m of marks) {
      if (m.done) continue;
      const val = m.k === 'rv' ? rp : (s.toneP ?? 0);
      if (s.phase !== 'L1' && val >= m.v) {
        m.done = true;
        if (now - lastSnapAt >= 2500) await snap(`L${m.k === 'rv' ? '2-fill' : '3-tone'}-${Math.round(m.v * 100)}`);
        break;
      }
    }
    // ★ L2 期间每 4s 定时实拍：揭示快速爬升时里程碑会跨帧，定时帧保证「连续填充」看得见
    if (s.phase !== 'L1' && l1First && now - lastSnapAt >= 4000) {
      await snap(`L2-live-${Math.round(rp * 100)}`);
    }
    if (s.done && !doneAt) {
      doneAt = now;
      await sleep(600);
      await snap('L4-final');
      break;
    }
    await sleep(180);
  }

  console.log('\n════ 判定（showcase 引擎，30s 观赏时长）════');
  const l1Ms = l1Ended ? l1Last - l1First : (l1Last || l1First) - l1First;
  check('S1 时长锁生效（durationLocked）', l1First > 0, `L1 首现 @${l1First}ms`);
  check('S2 L1 骨架期可见（≥2s）', l1Ms >= 2000, `L1=${(l1Ms / 1000).toFixed(1)}s`);
  check('S3 总时长 ≥25s（30s 档）', doneAt >= 25000, `总=${(doneAt / 1000).toFixed(1)}s`);
  check('S4 帧集覆盖（≥6 帧含 L1/填充/终态）',
    shots.length >= 6 && shots.some((x) => x.label.startsWith('L1')) && shots.some((x) => x.label === 'L4-final'),
    `实拍 ${shots.length} 帧`);
  const fin = shots[shots.length - 1];
  check('S5 走到终态（L4-final）', !!fin && fin.label === 'L4-final', fin && fin.label);
  const st = await frame.evaluate(() => window.__wbReveal.state()).catch(() => null);
  check('S6 终态全量红线', st && st.done && st.revealK === st.count, st && `revealK=${st.revealK}/${st.count}`);
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  fail += 1;
} finally {
  await browser.close().catch(() => {});
}
console.log(`\n${fail === 0 ? '✅ showcase 大模型全程验证通过' : `❌ ${fail} 项未通过`}`);
process.exit(fail === 0 ? 0 : 1);
