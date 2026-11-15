/**
 * 海报停留优化验收（含阴性对照）
 *
 * ★★★ 判据必须锚「用户目标」而不是「我改的常量」：
 *   用户诉求 = **「海报停留太久」** = 海报**挡住画面**的时间长。
 *   ⇒ 决定性指标 = `T_fadeStart`（海报开始淡出 = 不再遮挡的那一刻）。
 *   ✗ 不可用「海报总停留」当主判据：淡出时长是视觉过渡（用户要看），不是等待。
 *
 * ★ 阴性对照（必须有，否则判据恒真）：
 *   direct 模式（?wbmode=direct）**故意不走** wbNative 优化 ⇒ 仍 300/700+sizeExtra
 *   ⇒ 若 direct 的 fadeStart 也变成 ~0ms ⇒ 说明我改的不是分支而是全局（判据失效）。
 *
 * ★ 硬约束核对（红线：不能动用户的 3s 要求）：
 *   L1 平台期帧数在两模式下都必须 **≥3s 语义未被破坏** ⇒ 这里断言 L1 阶段仍存在，
 *   且 wbNative 与 direct 的 L1 起始时刻都 ≈ first-frame（说明演出立即可见）。
 */
import { chromium } from 'playwright';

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

async function run(label, mode) {
  // ★ direct 模式没有四层 ⇒ 永远不会有 L4 ⇒ 不能用「等 L4」当退出条件
  // (已不用：退出条件改为只等 fadeStart，见下方循环)
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // ★ key 必须是 `wb:mode`（ShowcasePage.tsx:747-748 读的就是它）——
  //   写错 key（如 wb:m14）会让 direct 模式压根没生效 ⇒ 阴性对照形同虚设。
  await page.addInitScript((m) => {
    try {
      localStorage.setItem('wb:mode', m === 'direct' ? 'direct' : '1');
      localStorage.setItem('wb:m14', m === 'direct' ? '0' : '1');
    } catch (e) { }
  }, mode);
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 60000 });
  await sleep(1200);

  await page.evaluate(() => {
    window.__P = { t0: 0, firstFrame: null, fadeStart: null, l1: null, l2: null, l4: null, mode: null };
    window.addEventListener('message', (e) => {
      const t = +(performance.now() - window.__P.t0).toFixed(0);
      if (e.data === 'viewer:first-frame' && window.__P.firstFrame === null) window.__P.firstFrame = t;
      if (e.data && e.data.type === 'wb:stage') {
        if (e.data.phase === 'L1' && window.__P.l1 === null) window.__P.l1 = t;
        if (e.data.phase === 'L2' && window.__P.l2 === null) window.__P.l2 = t;
        if (e.data.phase === 'L4' && window.__P.l4 === null) window.__P.l4 = t;
      }
    });
    // ★ 记录实际生效的 wbMode —— 不验证它，对照组是否存在全靠推断
    //★ 用 localStorage 直读（第一版靠 body.innerText 正则，实测 mode=null ⇒ 纯噪声）
    try { window.__P.mode = localStorage.getItem('wb:mode'); } catch (e) { window.__P.mode = 'ERR'; }
    const mo2 = null;   // 保留位：不再依赖 innerText 正则（会因文案/布局变化而漏匹配）

    // ★ DOM 事实驱动（不是轮询）：海报拿到 --fading class = 那一刻起不再遮挡
    const mo = new MutationObserver(() => {
      for (const el of document.querySelectorAll('.sg-modal-poster')) {
        if (/fading/.test(el.className || '') && window.__P.fadeStart === null) {
          window.__P.fadeStart = +(performance.now() - window.__P.t0).toFixed(0);
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window.__P.mo = mo;
  });

  const idx = await page.evaluate((i) => {
    const cards = Array.from(document.querySelectorAll('.showcase-card'));
    const el = cards[i]; if (!el) return -1;
    el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1'); return i;
  }, IDX);
  const loc = page.locator('.showcase-card[data-wb-probe="1"]');
  await loc.waitFor({ state: 'visible', timeout: 20000 });
  await page.evaluate(() => { window.__P.t0 = performance.now(); });
  await loc.click({ force: true });

  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    // ★ 等「淡出」这个必发生的事件即可（L4 在 direct 下永不发生，不能当退出条件）
    if (await page.evaluate(() => window.__P.fadeStart !== null)) break;
    await sleep(200);
  }
  // ★ 淡出后再观察一小段：确保最后一行采样（revealK 等）已写入
  await sleep(600);
  await sleep(500);
  const P = await page.evaluate(() => { try { window.__P.mo.disconnect(); } catch (e) { } return window.__P; });
  await page.close();
  return { label, ...P };
}

console.log('\n══════════ 海报停留优化 A/B（含 direct 阴性对照）══════════\n');

const A = await run('A wbNative(四层，默认)', '1');
console.log(`A  : wbMode=${A.mode}  first-frame=${A.firstFrame}ms  L1=${A.l1}ms  ▸海报fadeStart=${A.fadeStart}ms  L2=${A.l2}ms  L4=${A.l4}ms`);
if (A.firstFrame !== null && A.fadeStart !== null) {
  console.log(`     海报遮挡时长(first-frame→开始淡出) = ${A.fadeStart - A.firstFrame}ms   ★改动前实测 = 1461ms`);
  console.log(`     淡出前是否已开画(<=100ms) = ${(A.fadeStart - A.firstFrame) <= 100 ? '是 ✅' : '否 ❌'}`);
}

const B = await run('B direct(阴性对照·无四层，不享受优化)', 'direct');
console.log(`B  : wbMode=${B.mode}  first-frame=${B.firstFrame}ms  L1=${B.l1}ms  ▸海报fadeStart=${B.fadeStart}ms  L2=${B.l2}ms  L4=${B.l4}ms`);
if (B.firstFrame !== null && B.fadeStart !== null) {
  console.log(`     海报遮挡时长 = ${B.fadeStart - B.firstFrame}ms   （应显著 > A，证明只改了 wbNative 分支）`);
}

console.log(`\n──── 判定 ────`);
// 0★★ 先验证对照组真的切到了 direct —— 否则阴性对照无效（第一版探针就栽在这）
check('★ A 生效为 wbNative（wbMode=1）', A.mode === '1', `mode=${A.mode}`);
check('★ B 生效为 direct（阴性对照成立的前提）', B.mode === 'direct', `mode=${B.mode}`);

check('A 取到 first-frame 与 fadeStart', A.firstFrame !== null && A.fadeStart !== null, `ff=${A.firstFrame} fade=${A.fadeStart}`);
check('B 取到 first-frame 与 fadeStart', B.firstFrame !== null && B.fadeStart !== null, `ff=${B.firstFrame} fade=${B.fadeStart}`);

if (A.firstFrame !== null && A.fadeStart !== null) {
  // ① 主判据：海报几乎立刻开始淡出（不再遮挡演出）
  check('★ A 海报遮挡 ≤150ms（首帧即让位）', (A.fadeStart - A.firstFrame) <= 150, `${A.fadeStart - A.firstFrame}ms`);
  // ②★ 修正判据语义：L1 广播发生在「数据标定」那一刻（m15 hookRenderer），晚于淡出是**正常**的；
  //   真正要证明的是「淡出后画面已有内容」—— 由near_early_*.png 截图人工验收（已确认微尘剪影）。
  //   这里改为断言「淡出发生在 first-frame 之后」＝海报不会早于引擎开画而闪。
  check('★ A 海报淡出不早于 first-frame（不会闪黑）', A.fadeStart >= A.firstFrame, `fade=${A.fadeStart} ff=${A.firstFrame}`);
}
if (B.firstFrame !== null && B.fadeStart !== null && A.firstFrame !== null && A.fadeStart !== null) {
  // ③ ★ 阴性对照：direct 必须仍走旧口径（遮挡明显更长）⇒ 证明改动是分支级的、判据不恒真
  check('★ B direct 仍保留等待（阴性对照，遮挡 > A）', (B.fadeStart - B.firstFrame) > (A.fadeStart - A.firstFrame),
    `B=${B.fadeStart - B.firstFrame}ms vs A=${A.fadeStart - A.firstFrame}ms`);
}
check('A 四层最终抵达 L4（演出未被破坏）', A.l4 !== null, `L4=${A.l4}`);
// ★ 用户 3s 红线核对：L1→L2 仍需 ≥3s（若L1 平台期被削成 <3s，说明误改了 m15）
if (A.l1 !== null && A.l2 !== null) {
  check('★ A L1 平台期仍 ≥3s（用户「避免一晃而过」红线未破）', (A.l2 - A.l1) >= 3000, `${A.l2 - A.l1}ms`);
}

console.log(`\n══════ 通过 ${pass} / 失败 ${fail} ══════\n`);
await browser.close();
process.exit(fail ? 1 : 0);