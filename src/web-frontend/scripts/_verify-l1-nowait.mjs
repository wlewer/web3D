/**
 * L1 干等待修复的 A/B/A 验收（含阴性对照）
 *
 * ★★ 为什么要**直开引擎页**而不是走 showcase：
 *   showcase 的 iframe src 由 React 渲染（`key={model.id}`，ShowcasePage.tsx:2592），
 *   外部无法可靠改写它的 query。第一版用 addInitScript 改 location.search，
 *   实测打印 `iframe search=(无 wbhold)` —— **参数根本没进去，B 成了假对照**，
 *   于是 A=383ms / B=863ms / A2=858ms 全是软渲染噪声（波动 2 倍多）。
 *   ⇒ 改为直开 viewer（`?wb=1` 是纯 URL 开关，index.html:38）⇒ 参数 100% 可控。
 *
 * ★ 判据锚**真身** window.__wbSkeleton.state() + **帧序号**（不用墙钟、不用轮询打点）：
 *   headless 软渲染帧间隔 66~2000ms，墙钟不可信；driver 每渲染帧调一次 ⇒ 帧数是硬事实。
 *
 * ★ 必测：参数生效断言（旧版就是死在这一条）+ 终态红线 + A2 复跑抗 flaky。
 */
import { chromium } from 'playwright';

const VIEWER_BASE = process.env.VIEWER_BASE || 'http://localhost:5173';
const BASE = process.env.BASE || 'http://localhost:5173';
const IDX = parseInt(process.env.INDEX || '0', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});

let pass = 0, fail = 0;
const check = (name, ok, extra) => {
  if (ok) { pass++; console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`); }
};

/**
 * ★★ 参数注入走**网络层路由拦截**（page.route），不改任何业务代码。
 *   走过的三条错路，别再走：
 *   ① showcase 的 iframe src 由 React 渲染（`key={model.id}`）⇒ 外部改不了query；
 *   ② addInitScript 改 location.search ⇒ 实测 `search=(无 wbhold)`，iframe 文档
 *      的 location 不可重定义，参数没进去 ⇒ B 成假对照；
 *   ③ 直开 viewer 页⇒ `__wbSkeleton` 根本不存在（四层未注入）⇒ 整轮无效。
 *   ⇒ 唯一可靠：在 iframe 发请求时把 `wbhold` 追加进去（m15 在模块 IIFE 顶层读
 *     location.search，加载即冻结 ⇒ 必须在请求时就带上）。
 */
async function run(label, extraParam) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  await page.route('**/*', async (route) => {
    const req = route.request();
    if (!/supersplat-viewer26\/index\.html/.test(req.url())) return route.continue();
    if (extraParam && !/wbhold=/.test(req.url())) {
      const u = new URL(req.url());
      u.searchParams.set('wbhold', extraParam);
      return route.continue({ url: u.toString() });
    }
    return route.continue();
  });

  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 60000 });
  await sleep(1200);

  await page.evaluate(() => {
    window.__W = { rows: [], done: false, search: '', t0: performance.now() };
    window.addEventListener('message', (e) => {
      if (e.data === 'viewer:first-frame' && !window.__W.ff) window.__W.ff = +(performance.now() - window.__W.t0).toFixed(0);
    });
  });

  const idx = await page.evaluate((i) => {
    const cards = Array.from(document.querySelectorAll('.showcase-card'));
    const el = cards[i]; if (!el) return -1;
    el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
  }, IDX);
  const loc = page.locator('.showcase-card[data-wb-probe="1"]');
  await loc.waitFor({ state: 'visible', timeout: 20000 });
  await loc.click({ force: true });

  // ★ 必须等 iframe 里四层就位（此时其 URL 已定型，可验证参数真的进去了）
  await page.waitForFunction(() => {
    for (const f of document.querySelectorAll('iframe')) {
      try { if (f.contentWindow && f.contentWindow.__wbSkeleton) { window.__W.search = f.contentWindow.location.search; return true; } } catch (e) { /* */ }
    }
    return false;
  }, null, { timeout: 90000 });

  await page.evaluate(() => {
    const rows = [];
    window.__W.rows = rows;
    let w = null;
    for (const f of document.querySelectorAll('iframe')) { try { if (f.contentWindow && f.contentWindow.__wbSkeleton) { w = f.contentWindow; break; } } catch (e) { } }
    if (!w) return;
    let frame = 0;
    const loop = () => {
      frame++;
      try {
        const st = w.__wbSkeleton.state();
        const ph = w.__wbPhase;
        rows.push({
          t: +(performance.now() - window.__W.t0).toFixed(0), frame,
          phase: st.phase, count: st.count,
          revealK: ph ? +(+ph.revealK).toFixed(3) : -1, done: st.done ? 1 : 0
        });
        if (st.phase === 'L4') { window.__W.done = true; return; }
      } catch (e) { /* 重建中 */ }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  const t0 = Date.now();
  while (Date.now() - t0 < 150000) {
    if (await page.evaluate(() => window.__W.done)) break;
    await sleep(250);
  }
  const W = await page.evaluate(() => window.__W);
  await page.close();

  const S = W.rows || [];
  const first = S.find((s) => s.count > 0);
  const l1End = S.find((s) => s.phase && !['L1', 'off', 'idle'].includes(s.phase));
  const l4 = S.find((s) => s.phase === 'L4');
  return {
    label, search: W.search, ff: W.ff,
    tFirst: first ? first.t : null, tL1End: l1End ? l1End.t : null, tL4: l4 ? l4.t : null,
    l1Wall: (first && l1End) ? l1End.t - first.t : null,
    l1Frames: (first && l1End) ? l1End.frame - first.frame : null,
    countAtL1End: l1End ? l1End.count : null,
    finalReveal: l4 ? l4.revealK : null,
  };
}

console.log('\n══════════ L1 干等待修复 A/B/A（路由拦截注入，含阴性对照）══════════');
console.log(`卡片 = index ${IDX}\n`);

const A = await run('A 默认(新逻辑)', null);
console.log(`A  : L1 平台期= ${A.l1Wall}ms / ${A.l1Frames} 帧   first-frame=${A.ff}ms  进 L2 时 count=${A.countAtL1End}  L4=${A.tL4}ms  终态 revealK=${A.finalReveal}`);

const B = await run('B ?wbhold=0(阴性对照=旧硬等)', '0');
console.log(`B  : L1 平台期= ${B.l1Wall}ms / ${B.l1Frames} 帧   first-frame=${B.ff}ms  进 L2 时 count=${B.countAtL1End}  L4=${B.tL4}ms  终态 revealK=${B.finalReveal}`);

const A2 = await run('A2 默认复跑', null);
console.log(`A2 : L1 平台期= ${A2.l1Wall}ms / ${A2.l1Frames} 帧   first-frame=${A2.ff}ms  进 L2 时 count=${A2.countAtL1End}  L4=${A2.tL4}ms  终态 revealK=${A2.finalReveal}`);

console.log(`\n──── 判定 ────`);
// 0★★ 参数注入必须真的生效（旧版就是死在这一条，整轮成假对照）
check('★ B 的 ?wbhold=0 真的进了 iframe URL', /[?&]wbhold=0/.test(B.search), (B.search || '(空)').slice(0, 130));
check('★ A 的 URL 确实无 wbhold', !/wbhold/.test(A.search), (A.search || '(空)').slice(0, 130));
check('★ A2 的 URL 确实无 wbhold', !/wbhold/.test(A2.search), (A2.search || '(空)').slice(0, 130));

// ① 终态红线（hold 只改「何时进 L2」，不改终态）
check('A 抵达 L4 且终态 revealK=1（终态红线）', A.tL4 !== null && A.finalReveal === 1, `revealK=${A.finalReveal}`);
check('B 抵达 L4 且终态 revealK=1（终态红线）', B.tL4 !== null && B.finalReveal === 1, `revealK=${B.finalReveal}`);
check('A2 抵达 L4 且终态 revealK=1（终态红线）', A2.tL4 !== null && A2.finalReveal === 1, `revealK=${A2.finalReveal}`);

// ② 数据必须真到齐（否则"不等数据"无从谈起）
check('进 L2 时数据已全部到齐（三组 count 相同）',
  A.countAtL1End > 100000 && A.countAtL1End === B.countAtL1End && A.countAtL1End === A2.countAtL1End,
  `A=${A.countAtL1End} B=${B.countAtL1End} A2=${A2.countAtL1End}`);

if (A.l1Wall !== null && B.l1Wall !== null) {
  check('默认 L1 帧数 < 阴性对照（旧硬等）', A.l1Frames < B.l1Frames, `A=${A.l1Frames}帧 vs B=${B.l1Frames}帧`);
  check('默认 L1 帧数 <= 2（干等待已消除）', A.l1Frames <= 2, `A=${A.l1Frames}帧`);
  check('A2 复跑 L1 帧数 <= 2（可复现）', A2.l1Frames <= 2, `A2=${A2.l1Frames}帧`);
  check('A/A2 帧数一致（波动 ≤1 帧，判据不 flaky）',
    Math.abs(A.l1Frames - A2.l1Frames) <= 1, `A=${A.l1Frames} A2=${A2.l1Frames}`);
  console.log(`\n  ▸ 净削减 = ${B.l1Wall - A.l1Wall}ms 墙钟（${B.l1Frames}帧 → ${A.l1Frames}帧）`);
} else {
  check('采到 L1 平台期数据', false, `A=${A.l1Wall} B=${B.l1Wall}`);
}

console.log(`\n══════ 通过 ${pass} / 失败 ${fail} ══════\n`);
await browser.close();
process.exit(fail ? 1 : 0);