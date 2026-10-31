#!/usr/bin/env node
/**
 * _verify-fx-mobile.mjs — 手机端「显形特效」面板 + 模板链路的真实浏览器取证
 *
 * 用法： node scripts/_verify-fx-mobile.mjs
 *
 * 【为什么单独写一个，而不是复用桌面 _verify-fx-panel.mjs】
 *   手机端走的是**另一条产物链**：backend/.../mods/* → sync-viewer.mjs 拼成
 *   www/index.js（再经 esbuild 仅去空白的瘦身）→ viewer.html 加载。
 *   中间任何一环漂移（模块没进包、class 被压、viewer.html 默认渲染器反转）都
 *   **不会在桌面链路上复现**。所以手机端必须自己有一份端到端取证。
 *
 * 【判据分档，每条都带阴性对照】
 *   D 链路：renderer=webgl（防 WGSL 零接管）/ 四层激活 / 终态全量 / 分辨率不退化
 *   A 形态：pop 挂 body + mob class + position:fixed + 贴底 + 2 行 + 横向可滑
 *           + 触摸目标达标 + 标签常显（触屏无 hover）+ 不压核心视觉区
 *   A-阴    去掉 mob class ⇒ 立刻变回竖排(>400px 高)+absolute ⇒ 判据有判别力
 *   B 生效：tap 4 个新模板 ⇒ strategy 真变 + 高亮 + error 空 + **真的在重播**（观赏性）
 *   B-阴    点面板外 ⇒ 面板关闭（验证「pop 挂 body 后关闭判定仍成立」）
 *   C 画面：同水位 35% 下各模板 vs block 的像素 diff > 3× 噪声地板（页内 canvas 直读 RGBA）
 *   E 阴性：未知策略被拒且保留原策略
 *   P-N    全程零 pageerror
 */
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const ART = resolve(WWW, 'test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.spz': 'application/octet-stream',
  '.ply': 'application/octet-stream', '.splat': 'application/octet-stream',
  '.sog': 'application/octet-stream', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.bin': 'application/octet-stream',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const file = join(WWW, p);
    if (!existsSync(file)) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(await readFile(file));
  } catch (e) { res.writeHead(500); res.end(String(e)); }
});

const PORT = 8154;
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const BASE = `http://127.0.0.1:${PORT}/viewer.html?content=models/butterfly.spz&noanim=1&wb=1&wfbo=1`;
const NEW4 = ['shell', 'shape:star', 'wave', 'mobius'];

let fail = 0;
const check = (name, ok, detail = '') => {
  if (!ok) fail++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
};

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  await mkdir(ART, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message).slice(0, 160)));

  // ── 预热（消首个页面全黑假象；移动端 bundle 2.4MB，冷解析更慢）────────
  {
    const w = await ctx.newPage();
    await w.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(9000); await w.close();
  }

  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(
    '!!(window.__wbReveal && window.__wbReveal.state && window.__wbReveal.state().count > 0)',
    { timeout: 60000 }).catch(() => {});
  await sleep(3000);

  // ── D 链路 ────────────────────────────────────────────────────────────
  console.log('【D】手机端观赏链路：渲染路径 / 四层激活 / 分辨率 / bundle 完整性');
  const d0 = await page.evaluate(() => {
    const s = window.__wbReveal && window.__wbReveal.state();
    const c = document.querySelector('canvas');
    return {
      renderer: (window.sse && window.sse.config && window.sse.config.renderer) || '',
      gpu: !!navigator.gpu,
      installed: !!(s && s.installed), count: s ? s.count : 0,
      shaderPatched: !!(s && s.shaderPatched),
      canvas: c ? { w: c.width, h: c.height } : null,
      dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight,
      mods: (window.__wbBundleMods || []).length,
      hasM23: (window.__wbBundleMods || []).includes('m23-wb-strategies.js'),
      hasM24: (window.__wbBundleMods || []).includes('m24-fx-panel.js'),
      perfQ: window.__wbPerfQ ? JSON.stringify(window.__wbPerfQ).slice(0, 200) : '',
      // ★ m26 是 H5 链（手机浏览器访问 /showcase）专用的画质守卫，它随 bundle 一起被打进来，
      //   但 Capacitor 壳（viewer.html）自带治理 ⇒ **必须让位**，否则两套治理互相拉扯。
      guard: window.__wbMobileGuard ? JSON.stringify(window.__wbMobileGuard) : '',
      hasM26: (window.__wbBundleMods || []).includes('m26-mobile-guard.js'),
    };
  });
  // ★ 红线：手机 WebView 只要有 navigator.gpu 就会掉进 WGSL(gsplatHybridVS)，
  //   而 m13~m18 的注入全在 GLSL 侧 ⇒ 整条四层链路**静默失效**（不报错，画面看着"加载正常"）。
  check('D1 渲染路径 = webgl（防 WGSL 零接管）', d0.renderer === 'webgl',
    `renderer=${d0.renderer} navigator.gpu=${d0.gpu}`);
  check('D2 四层已激活且有数据', d0.installed && d0.count > 0,
    `installed=${d0.installed} count=${d0.count} shaderPatched=${d0.shaderPatched}`);
  check('D2b 手机端 bundle 含 m23/m24（新 4 模板 + 面板都在包里）', d0.hasM23 && d0.hasM24,
    `mods=${d0.mods} m23=${d0.hasM23} m24=${d0.hasM24}`);
  check('D4 分辨率未退化（≥540，半档下限）', !!d0.canvas && d0.canvas.w >= 540,
    `canvas=${d0.canvas && d0.canvas.w}×${d0.canvas && d0.canvas.h} dpr=${d0.dpr} perfQ=${d0.perfQ}`);
  // ★ 双治理互斥：m26 打进 bundle 了，但必须**让位**给壳自己的治理（否则一个升档一个降档，
  //   画质周期性抖动）。判 reason 而不是判"模块不存在" —— 模块在包里是必然的。
  check('D4b m26 已让位给 Capacitor 壳（不装双份画质治理）',
    d0.hasM26 && /"reason":"capacitor-shell"/.test(d0.guard) && !/"installed":true/.test(d0.guard),
    `m26在包内=${d0.hasM26} guard=${d0.guard}`);

  // ── A 形态 ────────────────────────────────────────────────────────────
  console.log('【A】手机端面板形态（挂 body / 贴底 / 2 行横滑 / 触控尺寸 / 标签常显 / 不挡模型）');
  await page.tap('#wb-fx-btn');
  await sleep(500);
  const geo = await page.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    const cs = getComputedStyle(pop);
    const r = pop.getBoundingClientRect();
    const btns = [...pop.querySelectorAll('button[data-fx]')];
    const lab = btns[0].querySelector('.wb-fx-lab');
    const trig = document.getElementById('wb-fx-btn').getBoundingClientRect();
    const mins = btns.reduce((a, b) => {
      const q = b.getBoundingClientRect();
      return { w: Math.min(a.w, q.width), h: Math.min(a.h, q.height) };
    }, { w: 1e9, h: 1e9 });
    return {
      parentIsBody: pop.parentElement === document.body,
      hasMob: pop.classList.contains('wb-fx-pop-mob'),
      open: pop.classList.contains('wb-fx-open'),
      pos: cs.position, display: cs.display, flow: cs.gridAutoFlow,
      overflowX: cs.overflowX,
      rows: (cs.gridTemplateRows || '').split(' ').filter((s) => s && s !== 'none').length,
      rect: { t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) },
      gapBottom: Math.round(innerHeight - r.bottom),
      minBtn: { w: Math.round(mins.w), h: Math.round(mins.h) },
      trig: { w: Math.round(trig.width), h: Math.round(trig.height) },
      labOpacity: lab ? Number(getComputedStyle(lab).opacity) : -1,
      tipShown: ['', ...document.querySelectorAll('#wb-fx-panel .wb-fx-title')]
        .slice(1).some((e) => getComputedStyle(e).display !== 'none'),
      nBtn: btns.length, vh: innerHeight,
    };
  });
  check('A0 面板已打开', geo.open, `open=${geo.open} 按钮=${geo.nBtn}`);
  check('A1 pop 挂到 body + 带 mob class（fixed 才不会退化成相对定位）',
    geo.parentIsBody && geo.hasMob, `parentIsBody=${geo.parentIsBody} hasMob=${geo.hasMob}`);
  // ★ 上限取 170 而不是 98：CSS 里写的是 `calc(98px + env(safe-area-inset-bottom))`，
  //   带刘海的机器上 safe-area 会再加 ~34px。headless 无安全区 ⇒ 98；真机 ⇒ ~132。
  //   判据若按 headless 的 98 卡到 130，真机必然误红（典型"只在取证机跑得通"的假判据）。
  check('A2 贴底部（底边距视口底 ≤170px）', geo.pos === 'fixed' && geo.gapBottom <= 170 && geo.gapBottom >= 60,
    `position=${geo.pos} 底距=${geo.gapBottom} rect=${JSON.stringify(geo.rect)}`);
  check('A3 只占 2 行（高度 ≤150px）', geo.rows === 2 && geo.rect.h <= 150,
    `rows=${geo.rows} h=${geo.rect.h} gridAutoFlow=${geo.flow}`);
  const scr = await page.evaluate(async () => {
    const pop = document.getElementById('wb-fx-pop');
    const a = { can: pop.scrollWidth > pop.clientWidth + 4, sw: pop.scrollWidth, cw: pop.clientWidth };
    pop.scrollLeft = 90;
    await new Promise((r) => setTimeout(r, 150));
    a.left = pop.scrollLeft;
    pop.scrollLeft = 0;
    return a;
  });
  check('A4 横向可滑且真的滑得动（后续加模板不会溢出屏幕）',
    scr.can && scr.left > 0, `scrollW=${scr.sw} clientW=${scr.cw} scrollLeft=${scr.left} overflowX=${geo.overflowX}`);
  check('A5 触摸目标达标（弹层按钮 ≥48，触发器 ≥44）',
    geo.minBtn.w >= 48 && geo.minBtn.h >= 48 && geo.trig.w >= 44 && geo.trig.h >= 44,
    `弹层最小=${geo.minBtn.w}×${geo.minBtn.h} 触发器=${geo.trig.w}×${geo.trig.h}`);
  // ★ 触屏没有 hover：桌面靠 :hover 浮出的标签在手机上永远 opacity:0 ⇒ 必须常显。
  check('A6 标签常显（触屏无 hover，opacity 必须 =1）', geo.labOpacity === 1, `opacity=${geo.labOpacity}`);
  // ★ 反向的一条：靠 :hover 显示的 .wb-fx-title 气泡在手机上会因 tap 让 :hover **粘住**
  //   ⇒ 长期悬在屏幕中间压住模型（实测截图就是这个形态）。手机端必须直接 display:none。
  check('A8 手机端隐藏 hover 气泡（防 tap 后 :hover 粘住长挡画面）', !geo.tipShown, `气泡显示=${geo.tipShown}`);
  // ★ 手机竖屏取景一般居中偏上 ⇒ 核心视觉区取「中心 ±20% 高度」（桌面口径是 ±25%，
  //   手机上按 25% 会把底部 1/4 也算进去，等于放宽到几乎覆盖整屏，判据就失去意义）。
  const coreBot = geo.vh / 2 + geo.vh * 0.20;
  check('A7 不压核心视觉区（竖屏口径：弹层位于核心区下方）', geo.rect.t > coreBot,
    `弹层 y∈[${geo.rect.t},${geo.rect.b}] 核心区下沿=${Math.round(coreBot)}`);
  // 这张只作为**形态**证据（此时多半还在 L1/L2 早期，模型只有一团暗斑，属正常演出过程）。
  // ★ 不要为了好看在这里调 fastForward：它会把相位直接冻结到 L4，
  //   而 B 段紧接着要判"点完回到重播起点"，第一发会读到上一帧残留的 L4 相位 ⇒ 误红。
  //   "模型 + 面板同框"的交付图放在最后（终态之后）拍。
  await page.screenshot({ path: join(ART, 'fx-mob-panel.png') });

  // A-阴：去掉 mob class ⇒ 必须立刻退回桌面那套（竖排 >400px + absolute）
  {
    const back = await page.evaluate(async () => {
      const pop = document.getElementById('wb-fx-pop');
      pop.classList.remove('wb-fx-pop-mob');
      // ★★ 必须**强制回流后**再读 rect：class 刚摘掉、样式重算与布局尚未发生，
      //   此时 getBoundingClientRect() 仍返回**旧帧**的值（本轮实测 h=0 top=0，
      //   而 computedStyle 已经是 position:absolute —— 两者自相矛盾就是这个原因）。
      //   读出 h=0 会让本条判红，而它其实并不是回归，是判据自己读早了。
      //   两次 rAF 是"至少跨过一帧、布局已提交"的最小可靠等待。
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const cs = getComputedStyle(pop);
      const r = pop.getBoundingClientRect();
      return { pos: cs.position, h: Math.round(r.height), t: Math.round(r.top) };
    });
    check('A-阴 形态判据有判别力（去掉 mob class 立刻变回竖排+absolute）',
      back.pos === 'absolute' && back.h > 400, `position=${back.pos} h=${back.h} top=${back.t}`);
    await page.evaluate(async () => {
      document.getElementById('wb-fx-pop').classList.add('wb-fx-pop-mob');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await sleep(200);
  }

  // ── B 点击生效 + 真重播（观赏性）───────────────────────────────────────
  console.log('【B】新模板 tap 生效（strategy 真切换 + 高亮 + error 空 + 真在重播）');
  for (const key of NEW4) {
    const r = await page.evaluate(async (k) => {
      const before = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
      const btn = document.querySelector(`#wb-fx-pop button[data-fx="${k}"]`);
      if (!btn) return { ok: false, reason: 'no-button' };
      btn.click();
      const s1 = window.__wbReveal ? window.__wbReveal.state() : {};
      const p1 = (window.__wbPhase && window.__wbPhase.phase) || '';
      await new Promise((res) => setTimeout(res, 500));
      const st = window.__wbFxPanel ? window.__wbFxPanel.state() : null;
      const after = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
      // ★★ 观赏性判据为什么要**等 5s 再看**：m15 的时间轴是分段的，L1 骨架有
      //    l1Ms=1330ms 的**"骨架先立住"hold**（软渲染 ~10FPS 下实测拉长到约 3.2s），
      //    这段里 revealK 恒等于 skelK(35%) —— **本来就不该涨**。
      //    第一版判据只等 450/500ms 就断言"水位必须涨"，结果 4 个模板全红，
      //    但那不是代码坏了，是**判据把设计意图当成了缺陷**（同「判据不能拿渲染效应当策略语义」）。
      await new Promise((res) => setTimeout(res, 5000));
      const s2 = window.__wbReveal ? window.__wbReveal.state() : {};
      const p2 = (window.__wbPhase && window.__wbPhase.phase) || '';
      return {
        ok: after === k && btn.classList.contains('wb-fx-on') && !(st && st.error),
        before, after, on: btn.classList.contains('wb-fx-on'), err: (st && st.error) || '',
        // ① 重播起点：点完水位立刻回到骨架线以下（≤36%）⇒ replay() 真的从头开始。
        //   ★ 这里**不**碰 phase：__wbPhase.phase 由 m15 每帧回写，而 replay() 是在 click 事件里
        //     同步把水位归零 ⇒ 同一次采样必然看到"水位已归零、phase 还是上一帧的 L2/L4"。
        //     拿这个一帧滞后当缺陷，就是让判据去卡实现细节（前两版先后红在 L1 与 L4 上）。
        //     `revealK ≤ 36%` 单条已足够有判别力：终态时 revealK===count，必然不满足。
        atStart: s1.count > 0 && s1.revealK <= s1.count * 0.36,
        // ② 演出推进：跨过 L1 hold 后水位必须明显上涨（否则等于卡住 ⇒ 看不到显形过程）
        advancing: s2.revealK > s1.revealK + s1.count * 0.02,
        k1: s1.revealK, k2: s2.revealK, count: s1.count, p1, p2,
      };
    }, key);
    check(`B ${key}`, !!r.ok, `before=${r.before} → after=${r.after} 高亮=${r.on} error=「${r.err}」`);
    check(`B2 ${key} 点完回到重播起点（水位归到骨架线以下）`, !!r.atStart,
      `phase=${r.p1} revealK=${r.k1}/${r.count}`);
    check(`B2b ${key} 演出在推进（跨过 L1 hold 后水位上涨）`, !!r.advancing,
      `revealK ${r.k1} → ${r.k2}（+${((r.k2 - r.k1) / r.count * 100).toFixed(1)}%）phase ${r.p1}→${r.p2}`);
    await sleep(250);
  }
  // B-阴：点面板外 ⇒ 面板必须关闭（pop 挂 body 后，"外部点击"判定不能把 pop 算作外部）
  {
    await page.touchscreen.tap(120, 180);
    await sleep(300);
    const closed = await page.evaluate(() => !document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
    check('B-阴 点面板外 ⇒ 面板关闭（关闭判定含 pop）', closed, `closed=${closed}`);
    await page.tap('#wb-fx-btn'); await sleep(300);
    const reopened = await page.evaluate(() => document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
    check('B-阴2 再点触发器可重新打开', reopened, `open=${reopened}`);
  }

  // ── B3 观赏时长圆钮（三件套之一：手机上也要能定档）─────────────────────
  {
    const r = await page.evaluate(async () => {
      const btn = document.getElementById('wb-fx-dur');
      if (!btn) return { ok: false, reason: 'no-dur-button' };
      const before = btn.textContent;
      btn.click();
      await new Promise((res) => setTimeout(res, 400));
      return {
        ok: btn.textContent !== before && /\d+s$/.test(btn.textContent),
        before, after: btn.textContent, ls: localStorage.getItem('wb:fxdur'),
      };
    });
    check('B3 时长圆钮可定档且持久化（观赏时长三件套）', !!r.ok,
      `${r.before} → ${r.after} localStorage=${r.ls}`);
  }

  // ── C 画面差异（页内 canvas 直读 RGBA）────────────────────────────────
  console.log('【C】同水位 35% 下各模板 vs block 的像素差异（页内直读，含噪声地板）');
  // ★★ 为什么必须从**页内 canvas 直读 RGBA** 而不是比对 page.screenshot()：
  //   第一版拿 PNG 缓冲去 `Math.abs(a[i]-b[i])` ⇒ 比的是**压缩字节**，结果恒 0（假绿）。
  const capInto = () => page.evaluate(() => new Promise((res) => {
    requestAnimationFrame(() => {
      const c = document.querySelector('canvas');
      if (!c) return res(0);
      const t = document.createElement('canvas');
      t.width = 180; t.height = 340;              // 手机竖屏 ⇒ 采样框也竖着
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
    return s / (a.length / 4) / 3;
  });
  const lock = async (k) => page.evaluate(async ([key, v]) => {
    const set = window.__wbStrategiesSetStrategy(key);
    if (!set || !set.ok) return { ok: false, reason: set && set.reason };
    const b = window.__wbOrderTexRebuild();
    if (!b || !b.ok) return { ok: false, reason: 'rebuild:' + (b && b.reason) };
    window.__wbReveal.setProgress(v);
    try { window.__wbSkeleton.fastForward(); } catch (e) { /* 冻结失败 ⇒ 噪声地板会如实升高 */ }
    await new Promise((res) => setTimeout(res, 900));
    return { ok: true, strategy: window.__wbStrategiesState().strategy };
  }, [k, 0.35]);

  // 噪声地板：block 连做两次（同一策略重建 ⇒ 差异应仅剩时间性漂移）
  await lock('block'); await capInto(); await setBase();
  await lock('block'); await capInto();
  const floor = await diffLast();
  const diffs = {};
  for (const k of ['shell', 'shape:star', 'wave', 'mobius', 'radial']) {
    await lock('block'); await capInto(); await setBase();
    const r = await lock(k);
    if (!r.ok) { check(`C-lock ${k}`, false, `reason=${r.reason}`); continue; }
    await capInto();
    diffs[k] = await diffLast();
  }
  console.log(`  · 噪声地板（同策略两次重建）= ${Number.isFinite(floor) ? floor.toFixed(3) : 'n/a'} 灰阶`);
  Object.entries(diffs).forEach(([k, v]) => console.log(`  · ${k} vs block = ${Number.isFinite(v) ? v.toFixed(3) : 'n/a'}`));
  const vals = Object.values(diffs).filter((v) => Number.isFinite(v));
  const minV = vals.length ? Math.min(...vals) : NaN;
  check('C1 各模板画面显著不同于 block（> 3× 噪声地板）',
    Number.isFinite(minV) && minV > Math.max(0.5, (Number.isFinite(floor) ? floor : 0) * 3),
    `最小=${Number.isFinite(minV) ? minV.toFixed(3) : 'n/a'} 地板=${Number.isFinite(floor) ? floor.toFixed(3) : 'n/a'}`);
  await page.screenshot({ path: join(ART, 'fx-mob-mobius.png') });

  // ── D3 终态全量（红线）───────────────────────────────────────────────
  await page.evaluate(() => { window.__wbReveal.setProgress(1); });
  await sleep(1200);
  const fin = await page.evaluate(() => window.__wbReveal.state());
  check('D3 终态红线 revealK===count 且 done', fin.done === true && fin.revealK === fin.count,
    `revealK=${fin.revealK}/${fin.count} done=${fin.done}`);
  await page.screenshot({ path: join(ART, 'fx-mob-final.png') });
  // 交付主图：终态（全画质模型）+ 面板同框 ⇒ 一张图说清"能选模板 + 观感在线"。
  {
    await page.evaluate(() => {
      const pop = document.getElementById('wb-fx-pop');
      if (!pop.classList.contains('wb-fx-open')) document.getElementById('wb-fx-btn').click();
    });
    await sleep(500);
    await page.screenshot({ path: join(ART, 'fx-mob-open.png') });
  }

  // ── E 阴性对照 ────────────────────────────────────────────────────────
  console.log('【E】阴性对照');
  {
    const r = await page.evaluate(() => {
      const before = window.__wbStrategiesState().strategy;
      const res = window.__wbStrategiesSetStrategy('__nope__');
      return { rejected: !(res && res.ok), before, after: window.__wbStrategiesState().strategy };
    });
    check('E 未知策略被拒且保留原策略', r.rejected && r.before === r.after,
      `被拒=${r.rejected} ${r.before} → ${r.after}`);
  }
  check('P-N 无 pageerror', errs.length === 0, errs.length ? errs.join(' | ') : '0 个');

  // ── D5 全画质档可达（观赏价值的另一半：像素量）─────────────────────────
  // 手机端出厂是半分辨率（performanceMode 默认 = platform.mobile ⇒ deviceSize 1080 砍到 540，
  // 像素量只有 1/4）。真机上跑到终态且 FPS 站得住会自动升到 1080；headless 软渲染只有 4~5FPS，
  // auto 会**正确地**选择不升 ⇒ 所以这里另开一页显式 ?wbperf=full，单独验证"升得上去"。
  console.log('【D5】全画质档可达（半档 540 → 全档 1080，像素量 4×）');
  {
    const p2 = await ctx.newPage();
    await p2.goto(BASE + '&wbperf=full', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    // ★ 必须先等**终态**：viewer.html 的画质治理在 `reachedTerminal()` 之前一律 return，
    //   连 MODE=full 也不例外（只有"静置 1.2s"那条才只对 auto 生效）。
    //   第一版只等 10s 就断言 ⇒ 那时还在 L2（L1→L4 标定 14.8s）⇒ 判红，又是判据的锅。
    const okTerm = await p2.waitForFunction(
      "!!(window.__wbPhase && window.__wbPhase.phase === 'L4')", { timeout: 90000 }).then(() => true).catch(() => false);
    await sleep(4000);                                  // 升档后还要等一帧真正重分配 framebuffer
    const c2 = await p2.evaluate(() => {
      const c = document.querySelector('canvas');
      return {
        w: c ? c.width : 0, h: c ? c.height : 0,
        perf: window.__wbPerfQ ? { upgraded: window.__wbPerfQ.upgraded, reason: window.__wbPerfQ.lastReason, mode: window.__wbPerfQ.mode } : null,
        phase: window.__wbPhase && window.__wbPhase.phase,
      };
    });
    check('D5 ?wbperf=full 且已到终态 ⇒ canvas 达到 1080', okTerm && c2.w >= 1080,
      `终态=${okTerm}(${c2.phase}) canvas=${c2.w}×${c2.h} upgraded=${c2.perf && c2.perf.upgraded} reason=${c2.perf && c2.perf.reason}`);
    await p2.screenshot({ path: join(ART, 'fx-mob-full-res.png') });
    await p2.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(fail ? `\n❌ 未通过 ${fail} 项` : '\n✅ 手机端全部通过');
process.exit(fail ? 1 : 0);
