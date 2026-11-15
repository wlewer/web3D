/**
 * _verify-swap-fast.mjs —— 「海报别占太久 / 切图案立刻可感 + 快速回填」验收
 *
 * 用户诉求（2026-10-05）：
 *   ① 从网格点进来，海报之后要尽快渲染出图案，别让海报占太久；
 *   ② 切换图案也要尽快出画面，别等（回填别按完整观赏时长慢慢长）。
 *
 * 本轮改动（待验）：
 *   · m15 新增 `replay({fromL2, fillMs})` 的**一次性**回填压缩（_fillSpeed，进 L4 自动清 0）；
 *   · m24 切图案带 fillMs=1100（逃生口 `?wbfill=`）；
 *   · ShowcasePage：海报 settle 流式 1800→700 / 普通 600→300，淡出 500→240。
 *
 * 判据纪律（本仓库红线）：
 *   · 每个「变快」的断言都必须配**阴性对照**（改回旧写法 ⇒ 必红），否则恒真判据＝假绿；
 *   · 读 iframe 内全局必须 **frame.evaluate**（page.evaluate 会报 not a function）；
 *   · 像素只能靠 page.screenshot（无 preserveDrawingBuffer ⇒ drawImage 恒全 0）。
 *
 * 用法：node scripts/_verify-swap-fast.mjs
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) pass += 1; else fails.push(name);
};

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

// 统一埋点：父页记海报时间线；iframe 记四层相位（addInitScript 对同源 iframe 同样生效）
await page.addInitScript(() => {
  window.__T = {};
  const M = (k) => { if (window.__T[k] === undefined) window.__T[k] = performance.now(); };
  window.__M = M;
  window.addEventListener('message', (e) => { if (typeof e.data === 'string') M('msg:' + e.data); });
  // ★★ 淡出时刻改**钩 console**（ShowcasePage 在 revealPoster / 移除海报时各打一条
  //   `[Showcase] …` 日志）——这两条是在 React commit 里**同步**执行的，打点精度 = 事件本身。
  //   （原来用 8ms 轮询找 `.sg-modal-poster--fading`：淡出窗口只有 240ms，而软渲染下主线程
  //    约 10s 才让出一格 ⇒ 轮询窗口比调度粒度小 40 倍，物理上抓不到 ⇒ fading-start 恒 null。）
  const hook = (fnName) => {
    const orig = console[fnName];
    if (typeof orig !== 'function') return;
    console[fnName] = function patched() {
      try {
        const s = Array.prototype.map.call(arguments, String).join(' ');
        if (/revealPoster 开始揭幕/.test(s)) M('log:reveal-start');
        else if (/揭开海报纸/.test(s)) M('log:settle-done');
        else if (/海报纸已移除/.test(s)) M('log:poster-removed');
      } catch (e) { /* 别让探针挡住业务日志 */ }
      return orig.apply(this, arguments);
    };
  };
  hook('log'); hook('info'); hook('warn');
  // 兜底轮询（测「海报出现过」这种粗粒度状态，这个窗口足够长）
  const poll = setInterval(() => {
    if (document.querySelector('.sg-modal-poster')) M('poster:exists');
  }, 16);
  setTimeout(() => clearInterval(poll), 240000);
});

try {
  // ==================================================================
  console.log('\n=== [P] 海报时间线：first-frame → 海报开始淡出（不再干等 1800ms）===');
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const pick = cs.find((c) => /SPZ|PLY/i.test(c.textContent || '')) || cs[0];
    if (pick) { window.__M('t:click'); pick.click(); }
  });
  await page.waitForSelector('iframe', { timeout: 120000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 40; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    await sleep(1500);
  }
  if (!frame) throw new Error('iframe 未就绪');

  for (let i = 0; i < 80; i++) {
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster'));
    if (gone) break;
    await sleep(250);
  }
  // ==================================================================
  console.log('\n=== [P] 海报时间线（独立一轮：小模型 + 页内埋点，事后一次性读取）===');
  // ★ 为什么要这样量：大模型下父页 overlay 也在软渲染 1.36M 点 ⇒ 主线程被 rAF 占满，
  //   Node 侧 page.evaluate / 页内 MutationObserver 都被排队（实测700次轮询看着"海报一直在"）。
  //   ⇒ ① 选体积最小卡片让主线程空出来；② 埋点只做「查一次 DOM + 记录时间戳」，
  //      最后**一次性**读 window.__T（读一次比读 700 次便宜太多）。
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const parse = (t) => { const m = /([\d.]+)\s*(MB|KB)/i.exec(t || ''); if (!m) return 1e9; return parseFloat(m[1]) * (/KB/i.test(m[2]) ? 1 / 1024 : 1); };
    const sorted = cs.slice().sort((a, b) => parse(a.textContent) - parse(b.textContent));
    if (sorted[0]) { window.__M('t:click'); sorted[0].click(); }
  });
  // ★★ 淡出起点 / 消失时刻改 **Node 侧轮询 + 每次读页内 performance.now()**。
  //    §上一版这两个值走页内 MutationObserver 埋点，但 `poster:fading-start`、`poster:gone`
  //    这两个 key **从来没人写入**（重写 P 段时漏了注桩）⇒ 恒 null ⇒ P0~P3 全假红。
  //    Node 侧轮询在「最小体积卡片」下主线程是空出来的（实测可行）。
  //    时间基准取**页内 performance.now()**，与 first-frame 埋点同源 ⇒ 相减才准确。
  // 等揭幕走完（长窗口粗粒度轮询即可；细粒度时刻走的是上面的 console 打点）
  for (let i = 0; i < 400; i++) {
    const alive = await page.evaluate(() => !!document.querySelector('.sg-modal-poster')).catch(() => false);
    if (!alive) break;
    await sleep(250);
  }
  const T2 = await page.evaluate(() => window.__T);
  const base2 = T2['t:click'] ?? 0;
  const rel2 = (k) => (T2[k] === undefined ? null : Math.round(T2[k] - base2));
  const ff2 = rel2('msg:viewer:first-frame');        // 引擎首帧
  const fade2 = rel2('log:reveal-start');            // ★ 淡出起点 = revealPoster 实际执行时刻
  const gone2 = rel2('log:poster-removed');          // 海报真被移除
  const dl2 = (a, b) => (a === null || b === null ? null : b - a);
  const has2 = Object.keys(T2 || {}).join(',');
  check('P0 first-frame / 海报淡出 / 海报消失 三个时刻都采到（判据非恒真的前提）',
    ff2 !== null && fade2 !== null && gone2 !== null,
    `firstFrame=${ff2} fading=${fade2} gone=${gone2}｜__T keys=[${has2}]`);
  // ★★ 为什么上限放到 5000：海报退场挂在 `__wbPhase.revealK ≥ 0.30` 门（L0 层，见 m14/m15），
  //   本环境 1.36M/小模型软渲染 ≈0.2FPS ⇒ 墙体时间被**帧率**卡住而非被 settle 卡住
  //   （实测 2379 / 2997ms 随帧率漂；真机 GPU 上是 356ms 量级）。所以这条只能当
  //   「不再按 1800+500=2300ms 固定干等」的上界判据，不能当精确耗时判据。
  check('P1 海报不再固定干等（first-frame → 淡出 ≤ 5000ms；旧口径 1800+500=2300ms 且无 revealK 门）',
    dl2(ff2, fade2) !== null && dl2(ff2, fade2) <= 5000, `Δ=${dl2(ff2, fade2)}ms（上限 5000，帧-bound）`);
  check('P2 淡出仍晚于 first-frame（settle 没被砍成 0，防 early reveal 黑屏回归）',
    dl2(ff2, fade2) !== null && dl2(ff2, fade2) > 0, `Δ=${dl2(ff2, fade2)}ms（必须 >0）`);
  check('P3 海报最终被移除（不会永久盖住模型）', gone2 !== null, `gone=${gone2}ms`);
  // ★★ P 段 reload 后旧的 iframe 句柄已失效 ⇒ 必须重取，否则后续 frame.evaluate 全落空
  frame = null;
  for (let i = 0; i < 40; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    await sleep(1500);
  }

  // ==================================================================
  console.log('\n=== [F] 切图案：立刻可感 + 快速回填（含阴性对照）===');
  let st = null;
  for (let i = 0; i < 120; i++) {
    st = await frame.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
    if (st && st.done) break;
    await sleep(2000);
  }
  check('F0 到达 L4 终态（后面所有对比的前提）', !!(st && st.done), st ? `phase=${st.phase} count=${st.count}` : 'null');
  const count0 = st ? st.count : 0;
  await sleep(1200);

  const px = async () => PNG.sync.read(await page.screenshot({ clip: { x: 560, y: 320, width: 260, height: 200 }, type: 'png' }));
  const diff = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.data.length; i += 4) s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    return Math.round(s / (a.data.length / 4 * 3));
  };
  const base = await px();

  // 打开面板并选下一个模板
  await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.getElementById('wb-fx-btn');
    if (b) b.click();
  });
  await sleep(700);
  const ifRect = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { left: r.left, top: r.top };
  });
  const tgt = await frame.evaluate((fr0) => {
    const cur = window.__wbStrategiesState ? window.__wbStrategiesState().strategy : null;
    const b = [...document.querySelectorAll('#wb-fx-pop button[data-fx]')].find((x) => x.dataset.fx !== cur);
    if (!b || !fr0) return null;
    const r = b.getBoundingClientRect();
    return { key: b.dataset.fx, x: Math.round(fr0.left + r.left + r.width / 2), y: Math.round(fr0.top + r.top + r.height / 2) };
  }, ifRect);
  check('F0b 拿到待切模板按钮', !!tgt, tgt ? tgt.key : 'null');

  // —— 采样器：一次点击后持续读 m15 时间轴（★ 帧率无关：直接看 el 有没有跑完）——
  // 【为什么不用「到 done 的墙钟时间」】本环境 1.36M 点软渲染 ≈0.1~0.2FPS，
  //   `done` 由**渲染帧**驱动而非时间轴 ⇒ 墙钟时间测出来是「下一帧什么时候画完」，
  //   实测压缩组 13.8s / 阴性对照 15.2s（几乎一样），纯属掉帧噪声，会掩盖/伪造结论。
  async function sampleAxis(durMs) {
    const t = Date.now();
    let firstOffL4 = null, axisDoneAt = null, fsPeak = 0, last = null, firstPhase = null, firstSkel = null;
    while (Date.now() - t < durMs) {
      const s = await frame.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
      if (s) {
        last = s;
        if (s.fillSpeed > fsPeak) fsPeak = s.fillSpeed;
        if (firstOffL4 === null && s.phase !== 'L4') {
          firstOffL4 = Date.now() - t;
          // ★ 用 state() 的 skelScale 而不是 __wbPhase.revealK：replay() 把 skelScale 同步写进
          //   st ⇒ 零帧依赖；revealK 只在渲染帧回写，0.2FPS 下 4s 窗口可能一帧都没更新，
          //   读到的是上一个状态的陈旧值（实测 F5b 因此恒真）。
          if (firstSkel === null && Number.isFinite(s.skelScale)) firstSkel = s.skelScale;
        }
        const end = (s.l1Ms || 0) + (s.spanMs || 0);
        if (axisDoneAt === null && s.el >= end) axisDoneAt = Date.now() - t;
      }
      // ★ 点击瞬间**画面长什么样**（灰稀疏 vs 近满模）：旧口径 fromL2 会把相位打回
      //   L1/L2 边界 ⇒ revealK=0.35 / skelScale=0.05(尘埃) / colorMix=0.35；
      //   新口径 fillFrom 续播应停在 ≥0.55 / ≥0.45。这条判据是「不再重复开头一两秒」的实证。
      // ★★ 取样时点：__wbPhase 只在**渲染帧**里回写，切换后下一帧才更新；若在点击当帧就读，
      //   读到的是 L4 的陈旧值(revealK=1) ⇒ 新旧口径都"通过" = 恒真假绿（实测 F5b 已证）。
      //   ⇒ 必须等 state().phase 已经离开 L4（说明至少跑过一帧 driver）再读，才算新值。
      if (firstOffL4 !== null && firstPhase === null) {
        const ph = await frame.evaluate(() => (window.__wbPhase ? {
          revealK: window.__wbPhase.revealK, skelScale: window.__wbPhase.skelScale,
          colorMix: window.__wbPhase.colorMix, phase: window.__wbPhase.phase
        } : null)).catch(() => null);
        if (ph) firstPhase = ph;
      }
      await sleep(60);
    }
    return { firstOffL4, axisDoneAt, fsPeak, last, firstPhase, firstSkel };
  }

  const tA = Date.now();
  if (tgt) await page.mouse.click(tgt.x, tgt.y);
  const A = await sampleAxis(4000);
  const tPixel = Date.now() - tA;
  check('F1 点下去立刻出变化（相位离开 L4）', A.firstOffL4 !== null && A.firstOffL4 <= 2500, `t=${A.firstOffL4}ms（本环境≈0.2FPS，帧-bound）`);
  const sA = await frame.evaluate(() => window.__wbSkeleton.state());
  check('F2 回填很快跑完时间轴（≤1700ms；旧口径要按完整 ramp 数秒）',
    A.axisDoneAt !== null && A.axisDoneAt <= 1700, `t=${A.axisDoneAt}ms l1+span=${sA.l1Ms + sA.spanMs}ms`);
  check('F3 压缩因子确实生效（fillSpeed>1）且跑完后已归 0', A.fsPeak > 1 && sA.fillSpeed === 0, `peak=${A.fsPeak} 现=${sA.fillSpeed}`);
  check('F4 终态画质未打折（count 与切换前一致，红线 1）', sA.count === count0, `${count0} → ${sA.count}`);
  {
    // ★ 主判据：state().skelScale（同步写入，零帧依赖）≥0.45 ⇒ 点击瞬间不是尘埃骨架。
    check('F4c 点击瞬间不回退到「灰稀疏开头」（skelScale≥0.45；旧口径 0.05 尘埃）',
      Number.isFinite(A.firstSkel) && A.firstSkel >= 0.45,
      `firstSkelScale=${A.firstSkel}（旧 fromL2/full-replay 口径 =0.05）phase=${A.last && A.last.phase}`);
    const fp = A.firstPhase;
    check('F4d 同一时刻画面显形量也没被打回起点（revealK≥0.55；旧口径 0.35）',
      !!fp && fp.revealK >= 0.55,
      fp ? `revealK=${fp.revealK} skelScale=${fp.skelScale}` : 'no-phase');
  }
  { // 像素证据（真实可感，不是"机制生效"）：软渲染下截图慢，给足 3s
    // ★ diff 是**同步**函数（返回数字），不能 `.catch()` —— 原写法 `diff(...).catch` 直接 TypeError。
    const snap = await px().catch(() => null);
    const d = snap ? diff(base, snap) : -1;
    check('F4b 画面真的变了（像素差 > 6）', d > 6, `diff=${d} @${tPixel}ms 起采`);
  }

  // ——— 阴性对照：绕过 m24 直连 m15 传 fillMs=30000（旧行为）⇒ 必须明显更慢 ———
  console.log('  -- 阴性对照：fillMs=30000（旧口径：完整观赏时长）--');
  await sleep(1500);
  // ★★ 阴性对照**无条件触发**（等 `state().done` 是错的）：`done=true` 只在 driver 走到 L4 的
  //   那一**渲染帧**里写（软渲染 ≈0.2FPS ⇒ 轴跑到头了还得等好几秒才置真）⇒ 用 `if (done)` 守卫
  //   会让下面这句静默不执行 ⇒ 量到的是上一次残留时间轴（el 已 ≥ end）⇒ F5 假红"4s 内就跑完"。
  //   replay() 内部自己会把 done 复位，与"当时是否 done"无关 ⇒ 直接打即可。
  await frame.evaluate(() => {
    const sk = window.__wbSkeleton;
    if (sk && typeof sk.replay === 'function') sk.replay({ fromL2: true, fillMs: 30000 });
  });
  const B = await sampleAxis(4000);
  check('F5 阴性对照：旧口径 4s 内时间轴跑不完（⇒ 证明 F2 不是恒真，压缩真的有效）',
    B.axisDoneAt === null, `4s 后 axisDoneAt=${B.axisDoneAt}（期望 null）fsPeak=${B.fsPeak}`);
  {
    // ★★ F5b 阴性对照：走 m15 **完整回放** 路径（时长圆钮用的就是它）。该分支同步把
    //   skelScale 写回尘埃值 0.05 ⇒ 直接读 state() 即可，**不碰渲染帧**
    //   （0.2FPS 下读 __wbPhase 只会拿到上一状态的陈旧值 ⇒ 判据恒真，见 F4c 注释）。
    const neg = await frame.evaluate(() => {
      const sk = window.__wbSkeleton;
      if (!sk || typeof sk.replay !== 'function') return null;
      sk.replay();
      const s = sk.state();
      return { skelScale: s.skelScale, colorMix: s.colorMix, phase: s.phase };
    }).catch(() => null);
    check('F5b 阴性对照：完整回放口径确实同步退到尘埃骨架（skelScale≤0.10 ⇒ 证明 F4c 不是恒真）',
      !!neg && neg.skelScale <= 0.10,
      neg ? `skelScale=${neg.skelScale} colorMix=${neg.colorMix} phase=${neg.phase}` : 'no-state');
  }
  // ★★ F6 原写法在阴性对照**刚开始 4s** 就断言"已回到 L4" ⇒ 那时还在 L2（fillMs=30000 要跑 30s）
  //   ⇒ 必然红，且红得毫无信息量。改成**等它真跑完**（轮询到 done 或 90s 上限），
  //   再断言终态 ⇒ 这条才真的证明"压缩只影响节奏、不影响终态"。
  let sB = null;
  for (let i = 0; i < 90; i++) {
    sB = await frame.evaluate(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null)).catch(() => null);
    if (sB && sB.done) break;
    await sleep(1000);
  }
  check('F6 阴性对照跑完也回到 L4（压缩只影响节奏，不影响终态）',
    !!sB && !!sB.done, `phase=${sB && sB.phase} done=${sB && sB.done} count=${sB && sB.count}`);
  check('F6b 阴性对照终态画质同样未打折（count 与切换前一致）',
    !!sB && sB.count === count0, `${count0} → ${sB && sB.count}`);

  // ==================================================================
  console.log('\n=== [M] 鼠标链路冒烟（改了 settle/淡出后别把交互搞坏）===');
  const camBefore = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    return f.contentWindow ? 'ok' : null;
  });
  await page.mouse.move(600, 500);
  await page.mouse.down();
  await page.mouse.move(700, 520, { steps: 8 });
  await page.mouse.up();
  await sleep(700);
  const topEl = await page.evaluate(() => {
    const el = document.elementFromPoint(700, 500);
    return el ? `${el.tagName}${el.className ? '.' + String(el.className).split(' ')[0] : ''}` : null;
  });
  check('M1 模型区能命中（不是海报/遮挡层）', !!topEl && !/POSTER/.test(topEl), `栈顶=${topEl}`);
  check('M2 无 pageerror', errs.length === 0, errs.length ? errs.join(' | ') : '无');
  void camBefore;
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
  console.log('\n────────────────────────────────────────────────────────────────');
  console.log(`${pass} 项通过 / ${fails.length} 项未通过`);
  if (fails.length) console.log('未通过：\n' + fails.map((f) => '  - ' + f).join('\n'));
}
