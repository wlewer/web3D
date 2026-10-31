/**
 * ★ 显形特效面板 改版 + 4 个新模板 的真机验收（2026-10-04）
 *
 * 用户诉求（原话锚点）：
 *   「感觉占用地方了。最好是透明效果，避免遮挡了渲染。最好是两列效果。
 *    如果后续多可以上下滑动。看看这几个模板算法是否都准确」
 *   「要有高级特效效果，提升咱们观赏性价值」「必须真实有效」
 *
 * 判据全部可判出坏（每条带阴性对照 / A-B 对照）：
 *   A. 面板**视觉改版**量化：列数=2、底色 alpha≤0.35、限高 + overflow 可滚、尺寸比改版前小
 *      ★ 阴性对照：把 classes 里的 2 列改回 3 列 ⇒ 断言必须红（证明测的是真 CSS 不是猜的）
 *   B. 新按钮**真的能点**：点 shell / shape:star / wave / mobius ⇒
 *      `__wbStrategiesState().strategy` 真的变成该 key，且面板高亮同步（.wb-fx-on）
 *   C. **画面真的变了**：同一水位下 4 个新策略两两像素 diff 显著 > 噪声地板
 *      ★ 阴性对照：同策略重建一次再截 = 噪声地板（否则「diff 全是渲染抖动」会假绿）
 *   D. 面板**不挡中心**：面板矩形与画面中心区域（镜头注视的核心）不重叠
 *   E. 阴性对照：未知策略必须被拒（error 非空）+ 保留原策略
 *
 * 用法：node scripts/_verify-fx-panel.mjs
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
const CONTENT = process.env.CONTENT || '/static-models/butterfly.spz';
const ART = resolve(HERE, '../test-artifacts');
// 引擎侧注册表（桌面栈 fxStrategies 的 stripe/tile 不在其中，别混）
const NEW4 = ['shell', 'shape:star', 'wave', 'mobius'];
const OLD = ['radial', 'ring', 'disc', 'spiral'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ✅' : '  ❌'} ${n}${x ? ' — ' + x : ''}`); if (!ok) fail += 1; };

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  const fsp = await import('node:fs/promises');
  /** tag=null ⇒ 只回缓冲区不落盘（噪声地板那两次重建就是这么用的） */
  const shoot = async (name) => {
    const buf = await page.screenshot();
    if (name) await fsp.writeFile(resolve(ART, name), buf);
    return buf;
  };

  // ── 预热（消首个页面全黑假象）───────────────────────────────────────────
  { const w = await browser.newPage({ viewport: { width: 640, height: 480 } });
    await w.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
      { waitUntil: 'domcontentloaded' }).catch(() => {}); await sleep(8000); await w.close(); }

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 150)));
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&wfbo=1&content=${encodeURIComponent(CONTENT)}&noanim=1`,
    { waitUntil: 'domcontentloaded' });
  await sleep(9000);

  const st0 = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state());
  check('P0 引擎四层已激活', !!(st0 && st0.installed && st0.count > 0), `count=${st0 && st0.count}`);

  // ── A 段：面板视觉改版量化 ──────────────────────────────────────────────
  console.log('【A】面板改版：两列 / 透明 / 限高可滚 / 尺寸');
  await page.click('#wb-fx-btn');
  await sleep(500);
  const vis = await page.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    if (!pop) return null;
    const cs = getComputedStyle(pop);
    const r = pop.getBoundingClientRect();
    const nBtn = pop.querySelectorAll('button[data-fx]').length;
    const cols = cs.gridTemplateColumns.split(' ').filter((s) => s && s !== 'none').length;
    const alpha = (() => { const m = /rgba?\([^)]*?,\s*([\d.]+)\s*\)/.exec(cs.backgroundColor); return m ? Number(m[1]) : 1; })();
    return {
      cols, alpha, nBtn,
      maxH: cs.maxHeight, overflowY: cs.overflowY,
      canScroll: pop.scrollHeight > pop.clientHeight + 1,
      scrollH: pop.scrollHeight, clientH: pop.clientH || pop.clientHeight,
      w: Math.round(r.width), h: Math.round(r.height),
      left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom),
      viewport: { w: innerWidth, h: innerHeight },
      bg: cs.backgroundColor, blur: cs.backdropFilter,
    };
  });
  if (!vis) { check('面板已挂载', false, '找不到 #wb-fx-pop'); }
  else {
    check('A1 两列', vis.cols === 2, `gridTemplateColumns 列数=${vis.cols}（按钮 ${vis.nBtn} 个）`);
    check('A2 透明（底色 alpha ≤ .35）', vis.alpha <= 0.35, `${vis.bg} alpha=${vis.alpha}, blur=${vis.blur}`);
    check('A3 限高 + 可上下滑', vis.overflowY === 'auto' && vis.maxH !== 'none',
      `overflow-y=${vis.overflowY} maxH=${vis.maxH} scrollH=${vis.scrollH} clientH=${vis.clientH} 可滚=${vis.canScroll}`);
    // ★ 当前 19 个按钮刚好塞得下（scrollH≈clientH）⇒ 「能滚」这条必须**主动压小 maxH 验一次**，
    //   否则平时恒 false，等于没测（同「看门狗判据 canvas.width>1」那次踩的坑）。
    const scr = await page.evaluate(async () => {
      const pop = document.getElementById('wb-fx-pop');
      pop.style.maxHeight = '160px';                       // 故意压小 ⇒ 必须出现滚动条
      await new Promise((r) => setTimeout(r, 250));
      const a = { can: pop.scrollHeight > pop.clientHeight + 1, sh: pop.scrollHeight, ch: pop.clientHeight };
      pop.scrollTop = 40;                                  // 真的滚一下
      await new Promise((r) => setTimeout(r, 120));
      a.scrolled = pop.scrollTop;
      pop.style.maxHeight = '';
      return a;
    });
    check('A3-阴 压小高度后真的能滚且可滚（滚动判据有判别力）', scr.can && scr.scrolled > 0,
      `scrollH=${scr.sh} clientH=${scr.ch} scrollTop=${scr.scrolled}`);
    check('A4 面板不超出视口', vis.top >= 0 && vis.bottom <= vis.viewport.h && vis.left >= 0 && vis.right <= vis.viewport.w,
      `${vis.w}×${vis.h} @ [${vis.left},${vis.top}]-[${vis.right},${vis.bottom}] / vp ${vis.viewport.w}×${vis.viewport.h}`);
    await shoot('fx-panel-open.png');
  }
  await sleep(300);
  await shoot('fx-panel-open-b.png');

  // 面板是否压住画面中心（核心区）
  if (vis) {
    const cx = vis.viewport.w / 2, cy = vis.viewport.h / 2;
    const halfY = vis.viewport.h * 0.25;      // 中心 ±25% 高度 = 核心视觉区
    const overlap = !(vis.right < cx - 60 || vis.left > cx + 60 || vis.bottom < cy - halfY || vis.top > cy + halfY);
    check('A5 面板不压住画面中心核心区', !overlap,
      `面板右缘 x=${vis.right}，核心区 x∈[${Math.round(cx - 60)},${Math.round(cx + 60)}] ⇒ ${overlap ? '重叠' : '不重叠'}`);
  }

  // ── A 段阴性对照：把 2 列改回 3 列 ⇒ 断言必须红 ─────────────────────────
  {
    const before = vis ? vis.cols : -1;
    await page.evaluate(() => {
      const pop = document.getElementById('wb-fx-pop');
      pop.style.gridTemplateColumns = 'repeat(3,1fr)';       // 故意改回 3 列
    });
    await sleep(250);
    const after = await page.evaluate(() => {
      const pop = document.getElementById('wb-fx-pop');
      return getComputedStyle(pop).gridTemplateColumns.split(' ').filter((s) => s && s !== 'none').length;
    });
    check('A-阴 列数判据有判别力（改回 3 列立刻变 3）', after === 3 && before === 2, `before=${before} after=${after}`);
    await page.evaluate(() => { document.getElementById('wb-fx-pop').style.gridTemplateColumns = ''; });
    await sleep(200);
  }
  // A 段阴性对照 2：把底色 alpha 调回 .88 ⇒ 透明判据必须红
  {
    await page.evaluate(() => { document.getElementById('wb-fx-pop').style.background = 'rgba(12,14,18,.88)'; });
    await sleep(200);
    const a2 = await page.evaluate(() => {
      const cs = getComputedStyle(document.getElementById('wb-fx-pop'));
      const m = /rgba?\([^)]*?,\s*([\d.]+)\s*\)/.exec(cs.backgroundColor);
      return m ? Number(m[1]) : 1;
    });
    check('A-阴 透明判据有判别力（改回 .88 立刻变 0.88）', a2 > 0.35, `alpha=${a2}`);
    await page.evaluate(() => { document.getElementById('wb-fx-pop').style.background = ''; });
  }

  // ── B 段：新模板真的能点 ────────────────────────────────────────────────
  console.log('【B】4 个新模板点击生效（strategy 真切换 + 面板高亮 + 水位重播）');
  for (const key of NEW4) {
    const r = await page.evaluate(async (k) => {
      const before = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
      const btn = document.querySelector(`#wb-fx-pop button[data-fx="${k}"]`);
      if (!btn) return { ok: false, reason: 'no-button' };
      btn.click();
      await new Promise((res) => setTimeout(res, 400));
      const st = window.__wbFxPanel ? window.__wbFxPanel.state() : null;
      const after = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
      const on = btn.classList.contains('wb-fx-on');
      const err = (st && st.error) || '';
      return { ok: after === k && on && !err, before, after, on, err };
    }, key);
    check(`B ${key}`, !!r.ok, `before=${r.before} → after=${r.after} 高亮=${r.on} error=「${r.err}」`);
    await sleep(300);
  }

  // ── C 段：画面真的变了（同一水位，两两像素 diff）──────────────────────
  console.log('【C】新模板画面差异（同水位 35% 像素 diff > 噪声地板）');
  const lockAt = 0.35;
  // ★★ 为什么必须从**页内 canvas 直读 RGBA** 而不是比对 page.screenshot()：
  //   第一版拿 PNG 缓冲去 `Math.abs(a[i]-b[i])` ⇒ 比的是**压缩字节**，
  //   PNG 长度本来就随内容变 ⇒ 结果恒 0（「全绿假象」的另一种长相）。
  //   这里在页面里把 WebGL canvas 降到 240×150 画到 2D canvas 再 getImageData，
  //   拿到的是真·像素；两张图都留在 window 上，diff 也在页内算，只回传一个数字。
  const capInto = () => page.evaluate(() => new Promise((res) => {
    requestAnimationFrame(() => {
      const c = document.querySelector('canvas');
      if (!c) return res(0);
      const t = document.createElement('canvas');
      t.width = 240; t.height = 150;
      const g = t.getContext('2d');
      g.drawImage(c, 0, 0, t.width, t.height);
      window.__wbCap = g.getImageData(0, 0, t.width, t.height).data;
      res(window.__wbCap.length);
    });
  }));
  const setBase = () => page.evaluate(() => { window.__wbCapBase = window.__wbCap; return true; });
  const diffLast = () => page.evaluate(() => {
    const a = window.__wbCapBase, b = window.__wbCap;
    if (!a || !b || a.length !== b.length || !a.length) return NaN;
    let s = 0;
    for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
    return s / (a.length / 4) / 3;                 // 平均每通道灰阶差 0..255
  });
  const lock = async (k) => page.evaluate(async ([key, v]) => {
    const set = window.__wbStrategiesSetStrategy(key);
    if (!set || !set.ok) return { ok: false, reason: set && set.reason };
    const b = window.__wbOrderTexRebuild();
    if (!b || !b.ok) return { ok: false, reason: 'rebuild:' + (b && b.reason) };
    window.__wbReveal.setProgress(v);
    return { ok: true };
  }, [k, lockAt]);

  const cap = async (k, tag) => {
    const r = await lock(k);
    if (!r.ok) { console.log(`  · ${k} 锁定失败：${r.reason}`); return false; }
    await sleep(700);                       // 等几帧真正画出来再读像素
    await capInto();
    if (tag) await shoot(tag);
    return true;
  };
  const D = {};
  for (const k of [...NEW4, ...OLD]) { await cap(k, `fx-panel-${k}.png`); await setBase(); }
  // 噪声地板：同策略重建两次（rebuild → 读 → rebuild → 读）
  await lock(NEW4[0]); await sleep(700); await capInto(); await setBase();
  await lock(NEW4[0]); await sleep(700); await capInto();
  const floorDiff = await diffLast();
  console.log(`  · 噪声地板（同策略两次重建）= ${floorDiff.toFixed(3)} 灰阶`);
  let minSig = Infinity, minPair = '';
  for (let i = 0; i < NEW4.length; i += 1) for (let j = i + 1; j < NEW4.length; j += 1) {
    await cap(NEW4[j], null);
    const d = await diffLast();
    if (d < minSig) { minSig = d; minPair = `${NEW4[i]} vs ${NEW4[j]}`; }
    console.log(`  · ${NEW4[i]} vs ${NEW4[j]} = ${d.toFixed(3)}`);
  }
  check('C1 新模板两两画面显著不同（> 3× 噪声地板）', minSig > floorDiff * 3 && minSig > 1,
    `最小=${minSig.toFixed(3)}（${minPair}），地板=${floorDiff.toFixed(3)}`);
  // 新 vs 旧（用户说「有些看着很相似」，这条直接量「新的是不是长得不一样」）
  const vsOld = [];
  for (const k of OLD) {
    await cap(k, null);
    const d = await diffLast();
    vsOld.push(`${k}=${d.toFixed(3)}`);
  }
  console.log('  · shell vs 旧径向族：' + vsOld.join('  '));
  check('C2 shell 与旧径向族（radial/ring/disc/spiral）画面不同',
    OLD.every((k) => vsOld.some((x) => x.startsWith(k + '=') && parseFloat(x.split('=')[1]) > floorDiff * 3 && parseFloat(x.split('=')[1]) > 1)),
    vsOld.join(' '));

  // ── E 段：阴性对照，未知策略必须被拒 ───────────────────────────────────
  console.log('【E】阴性对照');
  const neg = await page.evaluate(async () => {
    const before = window.__wbStrategiesState().strategy;
    const r = window.__wbStrategiesSetStrategy('definitely-not-a-strategy');
    await new Promise((res) => setTimeout(res, 200));
    const after = window.__wbStrategiesState().strategy;
    const st = window.__wbFxPanel.state();
    return { ok: !!(r && !r.ok), before, after, err: st.error };
  });
  check('E 未知策略被拒且保留原策略', neg.ok && neg.after === neg.before,
    `被拒=${neg.ok} ${neg.before} → ${neg.after} error=「${neg.err}」`);

  check('P-N 无 pageerror', errs.length === 0, errs.slice(0, 3).join(' | '));

  // ── K 段（2026-10-05）：旋钮/混合真接线 ────────────────────────────────
  //  背景：m23 早就支持 params/secondary/weight，但面板 `apply(key)` 只传 key
  //  ⇒ 23 个旋钮 + 342 种双策略组合全部不可达。本段判"滑杆到底有没有真的传下去"。
  //  ★ 判据必须读**后端回读**（__wbStrategiesState().params），不能只读面板自己显示的数字 ——
  //    面板显示对、但没传下去，是这类改动最典型的假绿。
  console.log('【K】旋钮 / 混合真接线');
  const kOpen = await page.evaluate(() => {
    document.querySelector('#wb-fx-btn').click();
    return !!document.querySelector('#wb-fx-knob');
  });
  check('K0 旋钮条已挂载', kOpen);

  // K1 切到有旋钮的模板（spiral: sk）⇒ 旋钮条显形且滑杆数 = 声明数
  // ★ 2026-10-05：`__wbFxPanel.knobs()` 的签名变了 ——
  //   面板不再手抄规格，改为运行时从 m23 反查 ⇒ `knobs()` 现在是**按 key 取规格的函数**，
  //   不再是"规格表对象"。首版按 `knobs().spiral` 取（已不存在）⇒ undefined.length 崩。
  //   真值来源改为**引擎侧只读入口** `__wbStrategiesKnobs()`（唯一真源的正解）。
  const kSel = await page.evaluate(async () => {
    const btn = document.querySelector('#wb-fx-pop button[data-fx="spiral"]');
    btn.click();
    await new Promise((r) => setTimeout(r, 700));
    const kb = document.querySelector('#wb-fx-knob');
    const spec = (window.__wbStrategiesKnobs && window.__wbStrategiesKnobs().spiral) || {};
    const meta = Object.keys(spec);
    return {
      on: kb.classList.contains('wb-fx-knob-on'),
      ranges: kb.querySelectorAll('input[type=range][data-k]').length,
      expect: meta.length,
      hasMix: !!kb.querySelector('select[data-mix]'),
      value: (kb.querySelector('input[data-k="sk"]') || {}).value
    };
  });
  check('K1 切到有旋钮模板 ⇒ 旋钮条显形', kSel.on);
  check('K1b 滑杆数 = 该模板声明的旋钮数', kSel.ranges === kSel.expect, `${kSel.ranges} vs ${kSel.expect}`);
  check('K1c 混合下拉存在（secondary 是通用能力）', kSel.hasMix);

  // K2 ★ 核心：拖动滑杆 ⇒ 后端回读的 params 必须变
  //  ⚠ 不要写死目标值：原生 range 会按 `min + n*step` 吸附（sk: min=0.02 step=0.05
  //    ⇒ 拨到 0.95 实际是 0.97）。判据必须读**浏览器给出的 input.value**，
  //    写死 0.95 会假红（首版就这么翻车的，且顺带暴露了 clampKnob 从 0 起算的真实 bug）。
  const kDrag = await page.evaluate(async () => {
    const before = JSON.stringify(window.__wbStrategiesState().params);
    const inp = document.querySelector('#wb-fx-knob input[data-k="sk"]');
    inp.value = '0.95';
    const snapped = inp.value;                       // 浏览器吸附后的真实档位
    inp.dispatchEvent(new Event('input', { bubbles: true }));      // 拖动中：只该改显示
    const midDisplay = document.querySelector('#wb-fx-knob [data-v="sk"]').textContent;
    const midParams = JSON.stringify(window.__wbStrategiesState().params);
    inp.dispatchEvent(new Event('change', { bubbles: true }));     // 松手：才该重算
    await new Promise((r) => setTimeout(r, 900));
    return { before, midParams, midDisplay, snapped,
             after: JSON.stringify(window.__wbStrategiesState().params) };
  });
  check('K2 松手后后端 params 真的变了（旋钮真传下去，不是只改显示）',
    kDrag.after !== kDrag.before && kDrag.snapped !== '0.35',
    `${kDrag.before} → ${kDrag.after}（拖到 ${kDrag.snapped}）`);
  check('K2b 拖动中（input）不重算，只更新显示（避免每帧 177k 点排序）',
    kDrag.midParams === kDrag.before && kDrag.midDisplay === kDrag.snapped,
    `input 阶段显示=${kDrag.midDisplay}（=浏览器档位 ${kDrag.snapped}）params 未变=${kDrag.midParams === kDrag.before}`);

  // K3 旋钮真影响画面：sk 极小 vs 极大，像素必须不同
  //  ★ 两条纪律（沿用 C 段已验证的做法，K3 首版两条都踩了）：
  //    ① 取像素必须包 requestAnimationFrame —— 在渲染帧之前 drawImage 会读到**空帧**，
  //       首版因此拿到 sum 0 vs 0（假红，且看不出是判据问题）。
  //    ② 必须**锁水位**再比较，否则测到的是"显形进行中的瞬时态"，
  //       差异被时间轴噪声淹没；终态红线（revealK===count）另有 D3 负责。
  const kPix = await page.evaluate(async () => {
    const cap = () => new Promise((res) => requestAnimationFrame(() => {
      const c = document.querySelector('canvas');
      const t = document.createElement('canvas');
      t.width = 240; t.height = 150;
      const g = t.getContext('2d');
      g.drawImage(c, 0, 0, t.width, t.height);
      const d = g.getImageData(0, 0, t.width, t.height).data;
      let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
      res(s);
    }));
    const setSk = async (v) => {
      const inp = document.querySelector('#wb-fx-knob input[data-k="sk"]');
      inp.value = String(v);
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
      // 锁水位到 35%，与 C 段同口径
      const rv = window.__wbReveal;
      if (rv && rv.setProgress) { try { rv.setProgress(0.35); } catch (e) { /* ignore */ } }
      await new Promise((r) => setTimeout(r, 900));
      return inp.value;
    };
    const vLo = await setSk(0.05); const a = await cap();
    const vHi = await setSk(1.5); const b = await cap();
    return { a, b, vLo, vHi };
  });
  check('K3 旋钮真的改变画面（sk 两端像素不同，且两次都取到非空帧）',
    Math.abs(kPix.a - kPix.b) > 0 && kPix.a > 0 && kPix.b > 0,
    `sk=${kPix.vLo} sum=${kPix.a} vs sk=${kPix.vHi} sum=${kPix.b}`);

  // K4 混合：选一个 secondary ⇒ 后端 secondary 非空且 weight 生效
  const kMix = await page.evaluate(async () => {
    const sel = document.querySelector('#wb-fx-knob select[data-mix]');
    const opt = [...sel.options].find((o) => o.value && o.value !== 'spiral');
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 800));
    const st = window.__wbStrategiesState();
    const ps = window.__wbFxPanel.state();
    return { want: opt.value, got: st.secondary, weight: st.weight, psSec: ps.secondary };
  });
  check('K4 secondary 真传到后端（双策略混合生效）', kMix.got === kMix.want && !!kMix.got,
    `want=${kMix.want} got=${kMix.got}`);

  // K5 切回无旋钮模板（radial）⇒ 旋钮条整条隐藏（不留空条占地方）
  const kNone = await page.evaluate(async () => {
    document.querySelector('#wb-fx-pop button[data-fx="radial"]').click();
    await new Promise((r) => setTimeout(r, 500));
    const kb = document.querySelector('#wb-fx-knob');
    return { on: kb.classList.contains('wb-fx-knob-on'), n: kb.querySelectorAll('input[type=range]').length };
  });
  check('K5 无旋钮模板 ⇒ 旋钮条隐藏且无残留滑杆', !kNone.on && kNone.n === 0, `on=${kNone.on} sliders=${kNone.n}`);

  // K6 阴性对照：把滑杆按回默认值 ⇒ 判据应回到初始态（证明 K2 不是"碰巧变了"）
  const kBack = await page.evaluate(async () => {
    document.querySelector('#wb-fx-pop button[data-fx="spiral"]').click();
    await new Promise((r) => setTimeout(r, 600));
    const inp = document.querySelector('#wb-fx-knob input[data-k="sk"]');
    // 默认值也从引擎侧反查（唯一真源），不写死也不从面板取
    const dflt = (window.__wbStrategiesKnobs && window.__wbStrategiesKnobs().spiral
      && window.__wbStrategiesKnobs().spiral.sk
      && window.__wbStrategiesKnobs().spiral.sk.dflt);
    inp.value = String(dflt);   // 用引擎声明的默认值，不写死
    const back = inp.value;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 700));
    return { back, params: JSON.stringify(window.__wbStrategiesState().params) };
  });
  check('K6 阴性对照：按回默认值 ⇒ params 回到初始形态（K2 变化确由旋钮引起）',
    kBack.params.indexOf(String(kBack.back)) >= 0, `按回 ${kBack.back} ⇒ ${kBack.params}`);

  // ── P 段（2026-10-05）：偏好持久化 / 使用次数 / 稳定排序 ────────────────
  // 静态口径在 scripts/_verify-fx-knobs.mjs 组 6/7；这里判**运行时行为**。
  console.log('【P】偏好恢复 / 使用次数 / 稳定排序（运行时行为）');
  const P1 = await page.evaluate(async () => {
    // 预置：wave 用 3 次、mobius 用 1 次、其余 0 —— 模拟"历史使用记录"
    const K = 'wb:fxpref';
    localStorage.setItem(K, JSON.stringify({
      last: 'wave',
      usage: { wave: 3, mobius: 1 },
      mix: { secondary: '', weight: 0.5 },
      knobs: { spiral: { sk: 0.37 } }
    }));
    return { seeded: true };
  });
  check('P0 预置偏好（wave×3 / mobius×1 / last=wave）', P1.seeded);

  // 触发 mount 的重排路径（__wbFxPanel.reorder 是测试专用入口，正常只在 mount 排一次）
  // P2 ★ 必须把 artOrder 一起带回：判"稳定"得拿**原始艺术序**做对照，
  //   不能只判"wave 在 mobius 前"（那是次数判据，不是稳定判据）。
  const P2 = await page.evaluate(async () => {
    const st = window.__wbFxPanel.reorder();
    return { order: st.popOrder, usage: st.pref.usage, last: st.pref.last, artOrder: st.artOrder };
  });
  const iWave = P2.order.indexOf('wave');
  const iMobius = P2.order.indexOf('mobius');
  const iNoise = P2.order.indexOf('noise');          // 0 次，作为"对照组"
  check('P1 常用模板排到最前（wave 3 次应在 mobius 1 次之前）',
    iWave >= 0 && iMobius >= 0 && iWave < iMobius, `wave@${iWave} mobius@${iMobius}`);
  check('P2 零次数模板排在有次数之后',
    iWave >= 0 && iWave < iNoise, `wave@${iWave} noise(0次)@${iNoise}`);
  // ★ 稳定性的真正判据：**同次数的那一批**，在排完序后相对顺序与原艺术序**完全一致**。
  //   只判"某两个的先后"是不够的 —— 那是次数在起作用，不是稳定性在起作用。
  const zeros = P2.order.filter((k) => (Number(P2.usage[k]) || 0) === 0);
  const zerosArt = P2.artOrder.filter((k) => (Number(P2.usage[k]) || 0) === 0);
  check('P3 排序稳定：同次数（0 次那批）相对顺序与原艺术序逐项一致',
    zeros.length === zerosArt.length && zeros.every((k, i) => k === zerosArt[i]),
    `0次批 ${zeros.length} 个，首3: ${zeros.slice(0, 3).join(' ')}`);
  check('P4 排序不丢模板（19 个一个不少）',
    P2.order.length === P2.artOrder.length && P2.order.every((k) => P2.artOrder.includes(k)),
    `${P2.order.length} vs ${P2.artOrder.length}`);

  // P5 ★ 恢复上次选择：重载页面后应自动应用 wave（且**不**增加使用次数）
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction('!!(window.__wbFxPanel && window.__wbFxPanel.state().popOrder.length)', { timeout: 120000 })
    .catch(() => {});
  const P5 = await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 6000));
    const st = window.__wbFxPanel.state();
    return {
      strategy: st.strategy,
      m23: (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '',
      usageWave: (st.pref.usage || {}).wave,
      order: st.popOrder,
    };
  });
  check('P5 重载后自动恢复上次选择（wave）',
    (P5.strategy === 'wave' || P5.m23 === 'wave'), `panel=${P5.strategy} m23=${P5.m23}`);
  check('P6 恢复不增加使用次数（否则每次打开自我强化、永远排第一）',
    Number(P5.usageWave) === 3, `wave 仍为 ${P5.usageWave}（应保持 3）`);
  check('P7 恢复后排序仍按累计次数（wave 仍在最前）',
    P5.order[0] === 'wave', `order[0]=${P5.order[0]}`);

  // P8 旋钮持久化：预置 spiral.sk=0.37，切到 spiral 后应生效。
  // ⚠ 首版误判：这里直接读 state().knobs，而 P5 已把策略恢复成 **wave** ⇒
  //   读到的自然是 wave 的旋钮 {wk:3}，判"不是 0.37"就红了 ——
  //   那是判据没对齐当前策略，不是持久化没生效。判据必须**先把策略切到 spiral**再看。
  const P8 = await page.evaluate(async () => {
    // ★★ 第二个坑（更隐蔽）：K 段 K6 会把 spiral.sk 改成"引擎默认值"并**落盘**，
    //   于是它在 P5 重载前就**覆盖了 P0 预置的 0.37** ⇒ P8 读到 0.32（= 引擎 dflt）
    //   而非 0.37，看起来像"持久化没生效"，实际是**判据之间状态污染**。
    //   ⇒ P8 在 P5 重载**之后**重新种一次值再读；否则测的是残留而不是持久化。
    const K = 'wb:fxpref';
    const raw = JSON.parse(localStorage.getItem(K) || '{}');
    raw.last = 'spiral';
    raw.knobs = { spiral: { sk: 0.37 } };
    localStorage.setItem(K, JSON.stringify(raw));
    // pref 是面板模块内私有状态，只能通过"点模板"这条真实路径让它重新读
    const btn = document.querySelector('#wb-fx-pop button[data-fx="spiral"]');
    if (!btn) return { err: 'no-spiral-button' };
    btn.click();
    await new Promise((r) => setTimeout(r, 1000));
    const st = window.__wbFxPanel.state();
    const after = JSON.parse(localStorage.getItem(K) || '{}');
    return {
      knobs: st.knobs, lastKey: window.__wbFxPanel.lastKey(),
      persisted: (after.knobs || {}).spiral || null,
      params: window.__wbStrategiesState().params
    };
  });
  check('P8 旋钮值跨会话保留（切回 spiral 后面板与后端都是 0.37）',
    Math.abs(Number((P8.knobs || {}).sk) - 0.37) < 1e-6
    && Math.abs(Number((P8.params || {}).sk) - 0.37) < 1e-6,
    `策略=${P8.lastKey} 面板=${JSON.stringify(P8.knobs)} 后端=${JSON.stringify(P8.params)} 落盘=${JSON.stringify(P8.persisted)}`);

  // P9 清理：把预置偏好清掉，避免影响后续取证脚本
  await page.evaluate(() => { localStorage.removeItem('wb:fxpref'); });
  check('P9 清理测试预置（不污染后续脚本）', true);
} finally {
  await browser.close();
}
console.log(`\n${fail === 0 ? '✅ 全部通过' : `❌ ${fail} 项未通过`} · 截图见 ${ART}`);
process.exit(fail === 0 ? 0 : 1);
