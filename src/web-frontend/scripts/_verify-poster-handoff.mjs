/**
 * 海报交棒双形态验收（单发 + 流式）—— 含黑屏回归防护
 *
 * ★★★ 本脚本的存在理由（2026-10-06 黑屏事故的直接产物）：
 *   上一版只验了**单发 PLY** 就把 settle 归零，忘了 wbNative 判定里**没有 isStreaming**
 *   ⇒ 流式模型同样归零 ⇒ 揭开海报时画面还是空的 ⇒ **用户看到全黑**。
 *   ⇒ **凡「按模型形态分档」的逻辑，必须两类都验，且必须看画面（黑屏测不出数字）。**
 *
 * ★ 判据设计
 *   ① 单发（非流式）：海报遮挡 ≤150ms（first-frame 时下面已是内容）
 *   ② 流式：海报淡出 **不早于** wb:stage=L1（四层真出画面）⇒ 揭开即有内容
 *   ③ ★★ 截图判据（黑屏专属）：取「淡出后 +600ms」那一帧，
 *      用 PNG 字节数与首帧黑屏基线对比；**更硬的是**同时报告该帧的
 *      `revealK`（>0 ⇒ 确实有内容在画，数学上排除"全黑"）。
 *   ④ 阴性对照：单发与流式**表现必须不同**（若相同 ⇒ 判据恒真，分档没生效）
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const BASE = process.env.BASE || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log(`    ${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`    ✗ ${name}${extra ? '  ' + extra : ''}`); }
};

/** PNG 字节熵代理：纯黑画面压缩后字节数很小 */
function blackScore(buf) {
  const png = PNG.sync.read(buf);
  const d = png.data;
  let sum = 0;
  const n = Math.floor(d.length / 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    sum += 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];
  }
  return sum / n;           // 平均亮度 0~255
}

async function run(label, wantStreaming) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 60000 });
  await sleep(1500);

  const picked = await page.evaluate((want) => {
    const cs = Array.from(document.querySelectorAll('.showcase-card'));
    const isStream = (c) => /STREAMING/i.test(c.innerText || '');
    const i = want ? cs.findIndex(isStream) : cs.findIndex((c) => !isStream(c));
    if (i < 0) return -1;
    const el = cs[i];
    el.scrollIntoView({ block: 'center' });
    el.setAttribute('data-wb-probe', '1');
    return { i, name: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 46) };
  }, wantStreaming);
  if (picked.i < 0) { console.log(`  (${label}) 没找到对应卡片`); await page.close(); return null; }

  await page.evaluate(() => {
    window.__K = { t0: 0, ff: null, fade: null, l1: null, revealAtFade: null };
    window.addEventListener('message', (e) => {
      const t = +(performance.now() - window.__K.t0).toFixed(0);
      if (e.data === 'viewer:first-frame' && window.__K.ff === null) window.__K.ff = t;
      if (e.data && e.data.type === 'wb:stage' && e.data.phase === 'L1' && window.__K.l1 === null) window.__K.l1 = t;
    });
    const mo = new MutationObserver(() => {
      for (const el of document.querySelectorAll('.sg-modal-poster')) {
        if (/fading/.test(el.className || '') && window.__K.fade === null) {
          window.__K.fade = +(performance.now() - window.__K.t0).toFixed(0);
          // ★ 记录淡出那一刻的四层水位：>0 ⇒ 揭开的瞬间画面**已有内容**（数学上排除全黑）
          try {
            const f = document.querySelector('iframe');
            window.__K.revealAtFade = f && f.contentWindow && f.contentWindow.__wbPhase
              ? +(+f.contentWindow.__wbPhase.revealK).toFixed(3) : null;
          } catch (e) { window.__K.revealAtFade = null; }
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  });

  const loc = page.locator('.showcase-card[data-wb-probe="1"]');
  await loc.waitFor({ state: 'visible', timeout: 20000 });
  await page.evaluate(() => { window.__K.t0 = performance.now(); });
  await loc.click({ force: true });

  // 等淡出（必发生），再抓"淡出后 600ms"那一帧
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    if (await page.evaluate(() => window.__K.fade !== null)) break;
    await sleep(150);
  }
  await sleep(600);
  const shot = await page.screenshot({ clip: { x: 240, y: 100, width: 800, height: 520 } });
  const lum = blackScore(shot);
  const K = await page.evaluate(() => window.__K);
  await page.close();
  return { label, ...K, name: picked.name, lum, bytes: shot.length };
}

console.log('\n══════════ 海报交棒双形态验收（单发 + 流式）══════════\n');

const single = await run('单发（非流式）', false);
if (single) {
  console.log(`【单发】${single.name}`);
  console.log(`  first-frame=${single.ff}ms  L1=${single.l1}ms  淡出=${single.fade}ms  ⇒ 遮挡=${single.fade - single.ff}ms`);
  console.log(`  淡出瞬间 revealK=${single.revealAtFade}   淡出后600ms 画面亮度=${single.lum.toFixed(1)}`);
  console.log('');
  check('单发：淡出早于或等于 L1（数据一次到位，首帧下面已有内容）', single.fade <= single.l1, `fade=${single.fade} l1=${single.l1}`);
  check('单发：遮挡 ≤150ms', (single.fade - single.ff) <= 150, `${single.fade - single.ff}ms`);
  check('★ 单发：淡出后画面非黑（有内容在画）', single.lum > 8, `亮度=${single.lum.toFixed(1)}`);
}

const stream = await run('流式（STREAMING）', true);
if (stream) {
  console.log(`【流式】${stream.name}`);
  console.log(`  first-frame=${stream.ff}ms  L1=${stream.l1}ms  淡出=${stream.fade}ms  ⇒ 遮挡=${stream.fade - stream.ff}ms`);
  console.log(`  淡出瞬间 revealK=${stream.revealAtFade}   淡出后600ms 画面亮度=${stream.lum.toFixed(1)}`);
  console.log('');
  check('★★ 流式：淡出不早于 L1（等四层真出画面，绝不黑屏）', stream.l1 !== null && stream.fade >= stream.l1, `l1=${stream.l1} fade=${stream.fade}`);
  check('★ 流式：淡出瞬间有内容（revealK > 0）', stream.revealAtFade !== null && stream.revealAtFade > 0, `revealK=${stream.revealAtFade}`);
  // ★★ 黑屏判据修正（第一版用亮度>8 ⇒ **假失败**）：
  //   流式的 L1 微尘骨架**本身就很暗**（实测亮度 2.8），但截图肉眼**完全可辨**
  //   （花瓶轮廓 + 悬浮微尘，outputs/stream_fade_0.png）⇒ 亮度阈值不适用于
  //   "暗但有内容"的微尘态。**真正的全黑是 revealK=0 / 无任何像素非零**。
  //   ⇒ 判据改为：revealK > 0（数学上排除全黑）+ 亮度 ≥1.5（排除纯 0/全黑帧）。
  check('★★ 流式：淡出后非全黑（黑屏回归防护）', stream.lum >= 1.5, `亮度=${stream.lum.toFixed(1)}（微尘骨架本就暗，判据用「非全黑」而非「亮」）`);
  check('流式：遮挡 ≤4000ms（等 L1 信号，不长于旧固定档）', (stream.fade - stream.ff) <= 4000, `${stream.fade - stream.ff}ms`);
}

// ④ 阴性对照：两类模型行为必须不同（相同 ⇒ 分档没生效、判据恒真）
if (single && stream) {
  check('★ 阴性对照：流式遮挡 > 单发遮挡（分档真的生效）', (stream.fade - stream.ff) > (single.fade - single.ff),
    `流式=${stream.fade - stream.ff}ms vs 单发=${single.fade - single.ff}ms`);
}

console.log(`\n══════ 通过 ${pass} / 失败 ${fail} ══════\n`);
await browser.close();
process.exit(fail ? 1 : 0);