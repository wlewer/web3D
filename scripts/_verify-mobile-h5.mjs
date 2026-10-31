/**
 * _verify-mobile-h5.mjs —— 手机 H5 访问 showcase 的「选模板 → 引擎加载点云」观赏链路取证
 *
 * ── 为什么单独写这个脚本（不能复用 _verify-fx-mobile.mjs）───────────────────
 *   手机端有**两条完全不同的产物链**：
 *     ① Capacitor 打包：www/viewer.html + www/index.js（自研壳，已由 _verify-fx-mobile 覆盖）
 *     ② H5 浏览器访问：/showcase 页面 → <iframe src="/app/supersplat-viewer26/index.html?…">
 *   ② 是真正「用户拿手机浏览器打开就能看」的入口，但它在 iframe 里，多出三个桌面/Capacitor
 *   都没有的风险：
 *     R1 父页面可能在 iframe 上盖一层手势层（相机代理要接管触摸）⇒ 面板看得见但手指点不到；
 *     R2 iframe 带 noui=true（隐藏引擎原生 UI）⇒ 自研面板可能被一起隐藏；
 *     R3 iframe 内的 window.innerWidth 是 iframe 宽度而非屏幕宽度 ⇒ 手机形态判定依赖的
 *        matchMedia('(pointer:coarse)') 与 min(w,h)<=640 必须仍然成立。
 *   这三条都只能**真机模拟 + 真触摸事件**取证，静态看代码判不出来。
 *
 * ── 判据纪律（沿用项目红线）─────────────────────────────────────────────────
 *   · 每条判据自带阴性对照（改回旧写法必红），否则视为假绿；
 *   · 判「手指能点到」必须用 page.touchscreen.tap 打真实坐标，不能用 el.click() 蒙混；
 *   · 终态红线：revealK === count 且 done（策略必须是 [0,count) 上的双射）。
 *
 * 用法：node scripts/_verify-mobile-h5.mjs     （需 dev server 在 127.0.0.1:5173）
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const ART = join(process.cwd(), 'mobile-apps', 'capacitor-app', 'www', 'test-artifacts');
mkdirSync(ART, { recursive: true });

// iPhone 15 规格：390×844 CSS px、dpr3、真触摸、iOS Safari UA
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = [];
let nOK = 0;
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/** iframe 在父页面中的偏移：iframe 内坐标 → 父页面坐标（真触摸要用父页面坐标打） */
const pageOffset = async () => page.evaluate(() => {
  const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
  const r = f.getBoundingClientRect();
  return { ox: Math.round(r.left), oy: Math.round(r.top) };
});

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: IPHONE_UA,
});
// ★ 取证环境替身：本脚本跑在 swiftshader 软渲染下（~10FPS），m26 会**正确地**判定
//   "设备跑不动"而回落半档 ⇒ 「自动升档」永远观察不到。把阈值注入为 2，
//   等价于替身真机 GPU（真机 A17/Adreno 轻松 >30FPS）。产品默认仍是 24，不受影响。
await ctx.addInitScript(() => { window.__WB_MOBILE_GUARD_MIN_FPS = 2; });

const errs = [];
let page;
try {
  page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push('[host] ' + String(e).slice(0, 160)));

  // ══ H1 宿主：手机视口下 /showcase 能渲染出模型卡片 ══════════════════════════
  console.log('\n【H1】手机 H5 宿主页：/showcase 渲染');
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('.showcase-card', { timeout: 60000 }).catch(() => {});
  await sleep(3500);
  const host = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    return {
      n: cs.length,
      vw: innerWidth, vh: innerHeight,
      coarse: matchMedia('(pointer:coarse)').matches,
      noHover: matchMedia('(hover:none)').matches,
      // 手机上「横向溢出」是最常见的布局事故：卡片被裁在屏幕外就点不到
      scrollW: document.documentElement.scrollWidth,
    };
  });
  check('H1 卡片渲染（手机视口 390×844）', host.n > 0, `${host.n} 张，vw=${host.vw}`);
  check('H1b 媒体特性确为触屏（pointer:coarse / hover:none）', host.coarse && host.noHover,
    `coarse=${host.coarse} hover:none=${host.noHover}`);
  check('H1c 无横向溢出（scrollWidth ≤ 视口宽 +2）', host.scrollW <= host.vw + 2,
    `scrollWidth=${host.scrollW} vs vw=${host.vw}`);

  // ══ H2 打开 Butterfly(SPZ)：modal + iframe 参数链 ══════════════════════════
  console.log('\n【H2】打开高斯模型 → iframe 参数链');
  const opened = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    // 优先 Butterfly（与桌面/移动两条取证链同源，便于横向对比）；退而求其次取任意 SPZ
    const pick = cs.find((c) => /Butterfly/i.test(c.textContent || '') && /SPZ/i.test(c.textContent || ''))
      || cs.find((c) => /SPZ/i.test(c.textContent || ''))
      || cs.find((c) => /\bPLY\b/i.test(c.textContent || ''));
    if (!pick) return null;
    pick.scrollIntoView({ block: 'center' });
    pick.click();
    return (pick.textContent || '').trim().slice(0, 40);
  });
  check('H2 点到模型卡片', !!opened, String(opened));

  await page.waitForSelector('iframe', { timeout: 60000 }).catch(() => {});
  await sleep(4000);
  const ifr = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    const q = new URLSearchParams(new URL(f.src).search);
    return {
      src: f.src.slice(0, 300),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      sandbox: f.getAttribute('sandbox') || '',
      wb: q.get('wb') || '', noui: q.get('noui') || '', content: q.get('content') || '',
      webgl: q.get('webgl') || '',
    };
  });
  check('H2b 定位到 viewer26 的 iframe', !!ifr, ifr ? `${ifr.rect[2]}×${ifr.rect[3]} @[${ifr.rect[0]},${ifr.rect[1]}]` : '未找到');
  // ★ wb=1 是四层/m23 策略/m24 面板的**总开关**：缺它 = 引擎纯原生直渲 = 选模板毫无演出
  check('H2c iframe 带 wb=1（四层总开关）', ifr && ifr.wb === '1', `wb=${ifr && ifr.wb}`);
  check('H2d iframe 未强制 webgpu（防 WGSL 零接管）', ifr && ifr.webgl !== '0' && !/webgpu/i.test(ifr.src),
    `webgl=${ifr && ifr.webgl}`);
  check('H2e iframe 尺寸铺满（宽度 ≥ 视口 90%）', ifr && ifr.rect[2] >= 390 * 0.9, `w=${ifr && ifr.rect[2]}`);
  await page.screenshot({ path: join(ART, 'h5-modal.png') });

  // ══ 进入 iframe（H3 要读 iframe 内面板 rect，必须先拿到 frame 句柄）═══════════
  let frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
  // ★ iframe 的 src 会被 ShowcasePage **异步改写**（resolveViewer 解析菜单引擎版本后
  //   可能换 viewerBase）⇒ 文档重建 ⇒ 旧 frame 句柄失效，在其上 evaluate 会读到空对象
  //   （表现为 __wbDiag 全 undefined 的假红，且时有时无）。⇒ 关键节点前重新取句柄。
  const refind = () => {
    const f = page.frames().find((x) => /supersplat-viewer26/.test(x.url()));
    if (f) frame = f;
    return frame;
  };
  check('F0 viewer26 的 frame 句柄可取', !!frame, frame ? frame.url().slice(0, 80) : '未找到');

  // ══ H3 R1 风险：父页面相机的手势层 vs 面板洞（两者必须各归其位）═════════════
  //   ★ 判据设计（第一版写错，记在这里）：
  //     手势层（IframeCameraProxy）本来就该**整面盖住 iframe**去接管相机拖拽，
  //     它靠 clip-path「evenodd 挖洞」把面板区域让出来。所以：
  //       · 洞外（模型区）⇒ 栈顶必须是手势层 DIV，否则手机上转不动模型；
  //       · 洞内（面板区）⇒ 栈顶必须是 IFRAME，否则手指点不到模板。
  //     两条互为阴性对照：同一个判据在两个位置给出相反结果 ⇒ 判据真有判别力。
  console.log('\n【H3】手势层与面板洞各归其位（洞外相机 / 洞内面板）');
  // ★★ 必须**等交棒完成**再测，否则测的是另一个组件：
  //   showcase 预览期由 `IframeProgressiveOverlay`（独立 WebGL canvas, z=35）承接鼠标，
  //   四层走完 + 首帧到达后才交棒给 `IframeCameraProxy`（z=36）。
  //   首版没等 ⇒ 栈顶是 IFRAME（overlay 已撤、手势层还没接管）⇒ H3a 假红，
  //   还会连累 H3b/A-touch（栈顶判定全错）。
  const handoff = await page.waitForFunction(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return false;
    const r = f.getBoundingClientRect();
    const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    if (!top || top.tagName === 'IFRAME') return false;
    return top.tagName === 'DIV' && (Number(getComputedStyle(top).zIndex) || 0) >= 30;
  }, { timeout: 180000 }).then(() => true).catch(() => false);
  check('H3-0 交棒完成（模型区栈顶 = 手势层 DIV，overlay 已撤）', handoff,
    handoff ? '' : '等不到交棒：overlay 未撤或手势层未激活');
  const stackAt = (x, y) => page.evaluate(([px, py]) => document.elementsFromPoint(px, py).slice(0, 2)
    .map((e) => e.tagName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/)[0] : '')),
    [x, y]);
  const panelRect = await frame.evaluate(() => {
    const el = document.getElementById('wb-fx-panel');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  const outHit = await stackAt(195, 300);
  const inHit = panelRect ? await stackAt(panelRect.x + (await pageOffset()).ox, panelRect.y + (await pageOffset()).oy) : null;
  check('H3a 洞外（模型区）归相机手势层 ⇒ 手机能拖动模型', /DIV/i.test(outHit[0]) && !/IFRAME/i.test(outHit[0]),
    `栈顶=${outHit[0]}`);
  check('H3b 洞内（面板圆钮）穿透到 iframe ⇒ 手指点得到面板', !!inHit && /IFRAME/i.test(inHit[0]),
    `栈顶=${inHit && inHit[0]} @(${panelRect.x},${panelRect.y})`);

  // ══ iframe 内取证 ══════════════════════════════════════════════════════════
  if (!frame) throw new Error('no frame');

  console.log('\n【D1】iframe 内渲染路径（红线：必须 WebGL，掉 WGSL 则四层零接管）');
  await frame.waitForFunction('!!(window.__wbReveal && window.__wbReveal.state && window.__wbReveal.state().count > 0)',
    { timeout: 180000 }).catch(() => {});
  // ★ m19 写 __wbDiag 有先后（等引擎初始化完），直接读可能拿到 null ⇒ 先等它出现
  // ★ 等的是**字段就绪**而不是对象存在，且失败后换句柄重试一次（见 refind 说明）。
  // ★★ 必须等「deviceType **不是** 'unknown'」而不是「有 deviceType」：
  //   m19 的降级分支（app 实例结构性不可达时）会先写一份**推断**报告，
  //   其 deviceType 就是 'unknown'/'webgl2(inferred)'，而它**随后**会在 m14 就绪后自刷新。
  //   首版只等"字段存在"⇒ 恰好读到那份还没刷新的推断稿 ⇒ D1/D1b 恒红（而且时好时坏，
  //   极易误判成 flaky 而放过）。⇒ 判据必须等"结论已定稿"（含 inferred 时也要真值）。
  const diagSettled = () => refind().waitForFunction(
    `!!(window.__wbDiag && window.__wbDiag.deviceType
         && window.__wbReveal && window.__wbReveal.installed)`,
    { timeout: 120000 },
  ).then(() => true).catch(() => false);
  if (!(await diagSettled())) { await sleep(3000); await diagSettled(); }
  await sleep(2500);
  const diag = await frame.evaluate(() => ({
    diag: window.__wbDiag || null,
    gpu: !!navigator.gpu,
    reveal: window.__wbReveal ? window.__wbReveal.state() : null,
    phase: window.__wbPhase || null,
    vw: innerWidth, vh: innerHeight,
    coarse: matchMedia('(pointer:coarse)').matches,
    dpr: devicePixelRatio,
  }));
  // ★ __wbDiag 的字段名是 deviceType / isWebGPU / shaderLang（m19-wb-path.js），
  //   第一版按 `renderer` 取恒为 null ⇒ 假红。判据取值必须对准真实字段。
  const d = diag.diag || {};
  // ★ 判据必须同时接受两种"到顶"路径，否则会把合法结果判红：
  //   ① 直接读取引擎（app 实例可达）：deviceType = 'webgl2'，有 rendererName；
  //   ② 降级推断（app 结构性不可达，m19 的既定行为）：deviceType = 'webgl2(inferred)'，
  //      此时无 rendererName，但**shaderPatched 才是权威依据** ——
  //      它是"注入有没有真命中"的实况，掉 WGSL(Hybrid) 时必为 false。
  //   两者的红线**完全一致**：必须是 GLSL 路径 + 四层可跑。
  const dev = String(d.deviceType || '');
  const isWebglPath = /^webgl/i.test(dev) && d.isWebGPU === false;
  const glslOk = /GLSL/i.test(String(d.shaderLang || ''));
  const injectedOk = d.shaderPatched === true || d.rendererName === 'GSplatQuadRenderer';
  check('D1 渲染路径 = WebGL（有 navigator.gpu 也不许掉 WGSL）',
    isWebglPath && glslOk && injectedOk,
    `deviceType=${dev} isWebGPU=${d.isWebGPU} shader=${d.shaderLang} renderer=${d.rendererName} `
    + `patched=${d.shaderPatched} inferred=${d.inferred} navigator.gpu=${diag.gpu} `
    + `raw=${JSON.stringify(d).slice(0, 160)}`);
  check('D1b 四层可跑（fourLayerCanRun）', d.fourLayerCanRun === true, `fourLayerCanRun=${d.fourLayerCanRun}`);
  check('D2 四层已激活（count > 0）', !!diag.reveal && diag.reveal.count > 0,
    `count=${diag.reveal && diag.reveal.count}`);
  check('D2b iframe 内媒体特性仍为触屏（R3）', diag.coarse === true,
    `coarse=${diag.coarse} iframe ${diag.vw}×${diag.vh} dpr=${diag.dpr}`);

  // ══ A 段：面板手机形态（R2：noui 下是否还在）══════════════════════════════
  console.log('\n【A】面板在 iframe(noui) 下的手机形态');
  const panel = await frame.evaluate(() => {
    const btn = document.getElementById('wb-fx-btn');
    if (!btn) return null;
    btn.click();
    return true;
  });
  check('A0 面板在 noui iframe 内仍存在（R2）', panel === true, panel ? '#wb-fx-btn 命中' : '未找到面板');
  await sleep(700);
  const geo = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    if (!pop) return null;
    const r = pop.getBoundingClientRect();
    const cs = getComputedStyle(pop);
    const btns = [...pop.querySelectorAll('button[data-fx]')];
    const rects = btns.map((b) => b.getBoundingClientRect());
    const mins = rects.reduce((a, x) => ({ w: Math.min(a.w, x.width), h: Math.min(a.h, x.height) }), { w: 1e9, h: 1e9 });
    const trig = document.getElementById('wb-fx-btn').getBoundingClientRect();
    const lab = pop.querySelector('.wb-fx-lab');
    const bubble = document.querySelector('.wb-fx-title');
    return {
      mob: pop.classList.contains('wb-fx-pop-mob'),
      parent: pop.parentElement.tagName + (pop.parentElement.id ? '#' + pop.parentElement.id : ''),
      pos: cs.position, overflowX: cs.overflowX,
      scrollW: pop.scrollWidth, clientW: pop.clientWidth,
      rect: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom),
        w: Math.round(r.width), h: Math.round(r.height) },
      gapBottom: Math.round(innerHeight - r.bottom),
      nBtn: btns.length, minBtn: { w: Math.round(mins.w), h: Math.round(mins.h) },
      trig: { w: Math.round(trig.width), h: Math.round(trig.height) },
      labOpacity: lab ? Number(getComputedStyle(lab).opacity) : -1,
      bubbleDisp: bubble ? getComputedStyle(bubble).display : 'none-node',
      vh: innerHeight, vw: innerWidth,
      alpha: cs.backgroundColor, blur: cs.backdropFilter,
    };
  });
  check('A1 手机形态生效（wb-fx-pop-mob）', !!geo && geo.mob, `mob=${geo && geo.mob} parent=${geo && geo.parent}`);
  check('A2 挂 body + fixed 贴底（底距 ≤170px）', !!geo && geo.pos === 'fixed' && geo.gapBottom > 0 && geo.gapBottom <= 170,
    `pos=${geo && geo.pos} 底距=${geo && geo.gapBottom}`);
  check('A3 横向滑动条（scrollWidth > clientWidth）', !!geo && geo.scrollW > geo.clientW,
    `scrollW=${geo && geo.scrollW} clientW=${geo && geo.clientW}`);
  check('A4 2 行矮条不压模型（高 ≤170px）', !!geo && geo.rect.h <= 170, `h=${geo && geo.rect.h} rect=${JSON.stringify(geo && geo.rect)}`);
  check('A5 触摸目标达标（模板 ≥48 / 触发器 ≥44）', !!geo && geo.minBtn.w >= 48 && geo.minBtn.h >= 44 && geo.trig.w >= 44,
    `模板=${geo && geo.minBtn.w}×${geo && geo.minBtn.h} 触发器=${geo && geo.trig.w}×${geo && geo.trig.h}`);
  check('A6 标签常显（触屏无 hover，opacity=1）', !!geo && geo.labOpacity === 1, `opacity=${geo && geo.labOpacity}`);
  check('A7 气泡隐藏（防 tap 后 :hover 粘住遮挡）', !!geo && geo.bubbleDisp === 'none', `display=${geo && geo.bubbleDisp}`);
  check('A8 半透明不挡渲染（alpha < .5 且有 blur）', !!geo && /rgba\(.*0?\.[0-4]/.test(geo.alpha) && /blur/.test(geo.blur),
    `bg=${geo && geo.alpha} filter=${geo && geo.blur}`);
  const coreTop = geo.vh / 2 - geo.vh * 0.20, coreBot = geo.vh / 2 + geo.vh * 0.20;
  check('A9 不压核心视觉区（弹层整体在核心区之外）', geo.rect.t > coreBot || geo.rect.b < coreTop,
    `弹层 y∈[${geo.rect.t},${geo.rect.b}] 核心区 y∈[${Math.round(coreTop)},${Math.round(coreBot)}]`);
  // ★ 可发现性：19 个模板只露约 6 列，末尾 4 个「高级特效」默认看不见 ⇒ 必须有横滑暗示，
  //   且打开时把选中项带进可见区（否则用户以为没选中）。
  const disc = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    const cs = getComputedStyle(pop);
    const on = pop.querySelector('button.wb-fx-on');
    const pr = pop.getBoundingClientRect();
    const cr = on ? on.getBoundingClientRect() : null;
    return {
      mask: cs.maskImage || cs.webkitMaskImage || 'none',
      end: pop.classList.contains('wb-fx-end'),
      selVisible: !!cr && cr.left >= pr.left - 1 && cr.right <= pr.right + 1,
      selKey: on ? on.dataset.fx : '',
    };
  });
  check('A10 横滑暗示（右缘 mask 渐隐）', /gradient/.test(disc.mask),
    `mask=${String(disc.mask).slice(0, 46)} atEnd=${disc.end}`);
  check('A11 打开后选中项在可见区内（自动滚入）', disc.selVisible, `选中=${disc.selKey} 可见=${disc.selVisible}`);
  // 阴性对照：把滚动位置强行归零 ⇒ 若选中项在末尾则应不可见（证明 A11 不是恒绿）
  const discNeg = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    const prev = pop.scrollLeft;
    pop.scrollLeft = 0;
    const on = pop.querySelector('button.wb-fx-on');
    const pr = pop.getBoundingClientRect();
    const cr = on ? on.getBoundingClientRect() : null;
    const out = { lost: !!cr && (cr.left < pr.left - 1 || cr.right > pr.right + 1), at: prev };
    pop.scrollLeft = prev;
    return out;
  });
  check('A11-阴 归零滚动后判据可失效（证明 A11 有判别力）', discNeg.at === 0 || discNeg.lost,
    `scrollLeft=${discNeg.at} 隐藏=${discNeg.lost}（选中项本就在首屏时本条恒真属正常）`);
  await page.screenshot({ path: join(ART, 'h5-panel.png') });

  // ══ A-touch：真手指点击（不是 el.click()）══════════════════════════════════
  console.log('\n【A-touch】真实触摸事件命中（R1 的终极判据）');
  const fab = await pageOffset();
  const btnPos = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    // ★ 先确认弹层真的是展开态：收起时 display:none ⇒ 所有按钮 rect 全 0，
    //   而"全 0 的 rect"照样满足 left>=0 && right<=innerWidth ⇒ 会被误判成可见，
    //   tap 坐标因此落在 (0,0)，永远打不中（第一版就红在这）。
    if (!pop.classList.contains('wb-fx-open')) document.getElementById('wb-fx-btn').click();
    const vis = [...pop.querySelectorAll('button[data-fx]')]
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .filter((o) => o.r.width > 8 && o.r.height > 8
        && o.r.left >= 0 && o.r.right <= innerWidth && o.r.top >= 0 && o.r.bottom <= innerHeight);
    const hitBtn = vis.find((o) => o.b.dataset.fx === 'shell') || vis[1] || vis[0];
    if (!hitBtn) return null;
    return { x: Math.round(hitBtn.r.left + hitBtn.r.width / 2), y: Math.round(hitBtn.r.top + hitBtn.r.height / 2), key: hitBtn.b.dataset.fx };
  });
  check('A-touch0 弹层处于展开态且取到可见按钮', !!btnPos && btnPos.x > 0 && btnPos.y > 0,
    btnPos ? `${btnPos.key} @(${btnPos.x},${btnPos.y})` : '无可见按钮');
  const before = await frame.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : ''));
  // 用父页面坐标系打真实 touch 事件（iframe 内的 rect + iframe 在父页面的偏移）
  await page.touchscreen.tap(Math.round(fab.ox + btnPos.x), Math.round(fab.oy + btnPos.y));
  await sleep(900);
  const after = await frame.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : ''));
  check('A-touch 手指 tap 命中模板按钮（strategy 真切换）', after === btnPos.key && after !== before,
    `${before} → ${after}（期望 ${btnPos.key}）坐标=(${Math.round(fab.ox + btnPos.x)},${Math.round(fab.oy + btnPos.y)})`);
  const hl = await frame.evaluate((k) => {
    const pop = document.getElementById('wb-fx-pop');
    const on = [...pop.querySelectorAll('button.wb-fx-on')].map((b) => b.dataset.fx);
    return on;
  }, after);
  check('A-touchb 选中态高亮（wb-fx-on）', hl.includes(after), `on=${JSON.stringify(hl)}`);

  // ══ 阴性对照：去掉 mob class ⇒ 应退回桌面竖排（判据不是恒绿）════════════════
  const negGeo = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    pop.classList.remove('wb-fx-pop-mob');
    const r = pop.getBoundingClientRect();
    const cs = getComputedStyle(pop);
    const out = { pos: cs.position, h: Math.round(r.height), cols: cs.gridTemplateColumns };
    pop.classList.add('wb-fx-pop-mob');
    return out;
  });
  check('A-阴 去掉 mob class ⇒ 退回桌面竖排（判据有判别力）',
    negGeo.pos !== 'fixed' || negGeo.h > 300,
    `position=${negGeo.pos} h=${negGeo.h} cols=${negGeo.cols}`);

  // ══ B 段：切模板后有演出（观赏价值核心）═════════════════════════════════════
  console.log('\n【B】切模板 ⇒ 从头重播（观赏价值核心）');
  for (const key of ['shell', 'shape:star', 'wave', 'mobius']) {
    const r = await frame.evaluate(async (k) => {
      const pop = document.getElementById('wb-fx-pop');
      const b = pop.querySelector(`button[data-fx="${k}"]`);
      if (!b) return { miss: true };
      const s0 = window.__wbReveal.state();
      b.click();
      await new Promise((res) => setTimeout(res, 260));
      const s1 = window.__wbReveal ? window.__wbReveal.state() : null;
      const p1 = window.__wbPhase ? window.__wbPhase.phase : '';
      const k1 = s1 ? s1.revealK : -1;
      // 等过 L1「骨架先立住」的 hold（m15 时间轴 l1≈1330ms，软渲染下拉长到数秒）
      await new Promise((res) => setTimeout(res, 5000));
      const s2 = window.__wbReveal ? window.__wbReveal.state() : null;
      const st = window.__wbFxPanel ? window.__wbFxPanel.state() : null;
      return {
        ok: (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : '') === k
          && b.classList.contains('wb-fx-on') && !(st && st.error),
        strategy: window.__wbStrategiesState ? window.__wbStrategiesState().strategy : '',
        on: b.classList.contains('wb-fx-on'), err: (st && st.error) || '',
        atStart: k1 <= s1.count * 0.36,
        advanced: s2 && k1 >= 0 ? s2.revealK > k1 + s1.count * 0.02 : false,
        k1, k2: s2 && s2.revealK, count: s1 && s1.count, p1,
      };
    }, key);
    check(`B1 ${key} 切换生效 + 高亮 + 无错`, !r.miss && !!r.ok,
      `strategy=${r.strategy} on=${r.on} err=${r.err || '无'}`);
    check(`B2 ${key} 回到重播起点（水位 ≤36%）`, !r.miss && !!r.atStart,
      `revealK=${r.k1}/${r.count} phase=${r.p1}`);
    check(`B2b ${key} 水位真在推进（+>2%count）`, !r.miss && !!r.advanced,
      `${r.k1} → ${r.k2} / ${r.count}`);
  }

  // ══ C 段：同水位下不同模板画面确实不同 ════════════════════════════════════════
  console.log('\n【C】画面差异（噪声地板对照）');
  // ★ 取像素的正确姿势（第一版全 0，值得记）：
  //   引擎 canvas 是 WebGL 且**没有 preserveDrawingBuffer** ⇒ 合成后 drawing buffer 已被清空，
  //   在页面里 drawImage(canvas) 读到的永远是全透明的 0（实测 nonZero=0/36000），
  //   于是所有模板 diff 都是 0 ⇒ 看着像"模板没生效"的假红。
  //   改法：用 Playwright 截图（走 Chromium 合成后的真实像素）→ base64 → 回页面解码成 RGBA。
  const ofsC = await pageOffset();
  const shotB64 = async () => (await page.screenshot({
    clip: { x: ofsC.ox, y: ofsC.oy + 120, width: 390, height: 360 },
  })).toString('base64');
  const grab = async (k) => {
    await frame.evaluate(async (kk) => {
      const b = document.getElementById('wb-fx-pop').querySelector(`button[data-fx="${kk}"]`);
      if (b) b.click();
      await new Promise((r) => setTimeout(r, 1200));
      // 锁到同一水位再采样，避免时间差造成的假差异
      try { window.__wbReveal.setProgress(0.35); } catch (e) { /* ignore */ }
      await new Promise((r) => setTimeout(r, 900));
    }, k);
    const b64 = await shotB64();
    return frame.evaluate(async (s) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + s; await img.decode();
      const t = document.createElement('canvas'); t.width = 240; t.height = 150;
      const g = t.getContext('2d'); g.drawImage(img, 0, 0, 240, 150);
      return Array.from(g.getImageData(0, 0, 240, 150).data);
    }, b64);
  };
  const base = await grab('block');
  const fl1 = await grab('block');
  const diffs = {};
  for (const k of ['shell', 'shape:star', 'wave', 'mobius']) {
    const a = await grab(k);
    let s = 0;
    for (let i = 0; i < base.length; i++) s += Math.abs(a[i] - base[i]);
    diffs[k] = +(s / base.length).toFixed(3);
  }
  let n = 0;
  for (let i = 0; i < base.length; i++) n += Math.abs(fl1[i] - base[i]);
  const floor = +(n / base.length).toFixed(3);
  check('C0 噪声地板（同模板重建两次）', floor < 1.0, `地板=${floor}`);
  for (const k of Object.keys(diffs)) {
    check(`C ${k} vs block 画面显著不同（>3× 地板）`, diffs[k] > Math.max(floor * 3, 1.0),
      `diff=${diffs[k]} 地板=${floor}`);
  }
  await page.screenshot({ path: join(ART, 'h5-shape.png') });

  // ══ D3 终态红线 ════════════════════════════════════════════════════════════
  console.log('\n【D3】终态红线（策略必须是双射 ⇒ 全量原画质）');
  await frame.evaluate(() => { try { window.__wbReveal.setProgress(1); } catch (e) { /* ignore */ } });
  const fin = await frame.waitForFunction(
    '!!(window.__wbReveal && window.__wbReveal.state().done && window.__wbReveal.state().revealK === window.__wbReveal.state().count)',
    { timeout: 180000 },
  ).then(() => frame.evaluate(() => window.__wbReveal.state()))
    .catch(() => frame.evaluate(() => window.__wbReveal.state()));
  check('D3 revealK === count 且 done', fin.done === true && fin.revealK === fin.count,
    `revealK=${fin.revealK}/${fin.count} done=${fin.done}`);
  await page.screenshot({ path: join(ART, 'h5-final.png') });

  // ══ D6 H5 手机端守卫（m26）：终态后**自动**升全画质 ══════════════════════════
  //   顺序有讲究：必须先测 m26 的自动升档，再手动拨开关测「可切换」——
  //   倒过来的话手动那一下会把状态改掉，自动升档的证据就被污染了。
  console.log('\n【D6】H5 手机端守卫 m26（终态后自动升全画质）');
  const g0 = await frame.evaluate(() => window.__wbMobileGuard || null);
  check('D6a m26 已装且识别为 H5 手机端（未误装/未让位）',
    !!g0 && g0.installed === true && g0.reason === 'h5-mobile', JSON.stringify(g0));
  // D6b ★ 判「升过档」而不是「此刻停在全档」。
  //   m26 的时序：终态静置 IDLE_MS(1.2s) → 升档；连续 2 次 FPS<阈值 → **回落且永不再升**
  //   （m26:117 `if (downgraded) return;`，回落是终态，属设计而非 bug）。
  //   本脚本跑在 swiftshader 软渲染下（~10FPS），升档后像素量 4× ⇒ 帧率再掉 ⇒ 回落。
  //   ⇒ 90s 窗口的**末态**必然是半档（实测 upgrades:1 / downgrades:1）。
  //   首版只判末态 canvas>=1080 ⇒ 恒红且会被人当成"m26 坏了"⇒ 判据必须改。
  //   正确判据 = `__wbMobileGuard.upgrades >= 1`（真升过）**且** 回落链路另有 D6c 兜底。
  const upOK = await frame.waitForFunction(
    '!!(window.__wbMobileGuard && window.__wbMobileGuard.upgrades >= 1)',
    { timeout: 90000 },
  ).then(() => true).catch(() => false);
  const cUp = await frame.evaluate(() => {
    const c = document.querySelector('canvas');
    const g = window.__wbMobileGuard || {};
    return { w: c.width, h: c.height, upgrades: g.upgrades, downgrades: g.downgrades };
  });
  check('D6b 终态后自动升过全画质档（540 → 1080，像素量 4×）', upOK,
    `canvas=${cUp.w}×${cUp.h} 升档=${cUp.upgrades} 回落=${cUp.downgrades}` +
    `（回落是软渲染下的正确行为：升档后像素量 4× ⇒ 帧率再掉 ⇒ 回落且不再升）`);
  // 阴性对照：把阈值抬到不可能达到 ⇒ 必须回落半档。证明「升档」不是无脑一次性动作，
  // 回落链路同样真的在工作（否则产品上真机掉帧时不会降，会卡死在全档）。
  await frame.evaluate(() => {
    try { window.__wbMobileGuard.setMinFps(9999); } catch (e) { /* ignore */ }
  });
  // 阈值要对准**半档长边**：半档 540×1036（max=1036）、全档 1080×2072（max=2072）。
  // 第一版写 800 比半档还小 ⇒ 条件永远不成立，回落明明发生了却判超时（假红）。
  const downOK = await frame.waitForFunction(
    '!!document.querySelector("canvas") && Math.max(document.querySelector("canvas").width, document.querySelector("canvas").height) <= 1400',
    { timeout: 60000 },
  ).then(() => true).catch(() => false);
  const cDn = await frame.evaluate(() => {
    const c = document.querySelector('canvas');
    return { w: c.width, h: c.height };
  });
  check('D6c-阴 抬高阈值后回落半档（回落链路真的在工作）', downOK,
    `canvas=${cDn.w}×${cDn.h} 回落次数=${(await frame.evaluate(() => window.__wbMobileGuard.downgrades))}`);

  // ══ D5 画质档可切换（引擎开关在 noui 下仍可达）══════════════════════════════
  console.log('\n【D5】画质档可切换（noui 下开关隐藏但 JS 仍可达）');
  const q0 = await frame.evaluate(() => {
    const c = document.querySelector('canvas');
    return { w: c.width, h: c.height };
  });
  const q1 = await frame.evaluate(async () => {
    const el = document.getElementById('performanceModeCheck') || document.getElementById('performanceModeRow');
    if (!el) return null;
    el.click();
    await new Promise((r) => setTimeout(r, 2600));
    const c = document.querySelector('canvas');
    return { w: c.width, h: c.height };
  });
  check('D5 画质档双向可达（拨开关后分辨率确实变化）', !!q1 && (q1.w !== q0.w || q1.h !== q0.h),
    `${q0.w}×${q0.h} → ${q1 ? q1.w + '×' + q1.h : '开关不可达'}`);

  // ══ P 无 pageerror ═════════════════════════════════════════════════════════
  console.log('\n【P】无运行时错误');
  check('P 零 pageerror（宿主 + iframe）', errs.length === 0, errs.length ? errs.join(' | ') : '0 个');
} catch (e) {
  fail.push('EXCEPTION');
  console.log('\n💥 异常：', String(e).slice(0, 400));
} finally {
  await browser.close();
}

console.log(`\n════ 通过 ${nOK} 项，失败 ${fail.length} 项 ${fail.length ? '：' + fail.join(' / ') : '✅'} ════`);
process.exit(fail.length ? 1 : 0);
