import { chromium } from 'playwright';
// 验证：叁月陶艺(原 9.9M SOG 非LOD) 转 LOD 后，揭幕应 ~2.8s（粗层先显），画质不变（满模仍加载）。
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 960 } });
const t0 = Date.now();
const T = () => Date.now() - t0;
const log = (...a) => console.log(...a);
let fastReveal = -1, coarse = -1, l1 = -1;
page.on('console', (m) => {
  const s = m.text();
  if (/fast-reveal/.test(s) && fastReveal < 0) { fastReveal = T(); log(`  ${String(T()).padStart(6)}ms [引擎] fast-reveal`); }
  if (/粗层早揭闩锁/.test(s) && coarse < 0) { coarse = T(); log(`  ${String(T()).padStart(6)}ms [引擎] 粗层早揭闩锁`); }
  if (/L1 起跑/.test(s) && l1 < 0) { l1 = T(); log(`  ${String(T()).padStart(6)}ms [引擎] L1 起跑`); }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
log('  0ms [点击 叁月陶艺]');
await page.evaluate(() => {
  const card = [...document.querySelectorAll('[class*=card]')].filter(c => (c.innerText || '').includes('叁月陶艺'))[0];
  const btn = card && card.querySelector('.sg-card-detail-btn, button');
  (btn || card).click();
});

let reveal = -1;
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(300);
  const op = await page.evaluate(() => {
    const p = document.querySelector('.sg-modal-poster');
    return p ? getComputedStyle(p).opacity : 'gone';
  }).catch(() => 'gone');
  if (op === 'gone' || (+op < 0.05)) { reveal = T(); log(`  ${String(T()).padStart(6)}ms [海报揭开] opacity=${op}`); break; }
}

// 揭幕后确认满模最终加载（画质不变：9.9M 全量应在 LOD 最高级出现）
await page.waitForTimeout(12000);
const stats = await page.evaluate(() => {
  // 引擎若暴露 live splat 数则取，否则标记 n/a
  const w = window;
  return {
    live: w.__wbLiveSplats != null ? w.__wbLiveSplats : 'n/a',
    posterGone: !document.querySelector('.sg-modal-poster'),
  };
}).catch(() => ({ live: 'err', posterGone: false }));

log('\n=== 验证结果 ===');
log(`  揭幕耗时: ${reveal}ms  ${reveal > 0 && reveal <= 4000 ? '✅ PASS(≤4s,LOD目标)' : '❌ 未达 LOD 目标'}`);
log(`  粗层早揭闩锁: ${coarse}ms | fast-reveal: ${fastReveal}ms | L1: ${l1}ms`);
log(`  满模最终 live splats: ${stats.live} | 海报已移除: ${stats.posterGone}`);
await browser.close();
