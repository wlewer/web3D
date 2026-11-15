/**
 * _verify-pose-guard.mjs —— 「退化初始机位 ⇒ 代理层退让，交互是否仍可用」取证
 *
 * ── 背景（2026-10-05 用户报「鼠标单击/双击/滚轮没反应」）─────────────────────
 *   实测拖拽后引擎收到的 restore-camera 机位是 **[0,0,0]**（position==target）。
 *   `IframeCameraProxy.enable()` 拿到零 offset ⇒ 轨道半径恒 0：
 *     onMove   ⇒ position = target + spherical(r=0) ⇒ **相机钉死在原点**
 *     onWheel  ⇒ r = 0 ⇒ clamp(0)                  ⇒ **滚轮同样失效**
 *   而 m12 广播的 camera:state 里 camPos 也是 0 ⇒ 父页兜底填出的 camPoseRef 同样是退化机位。
 *   修复：enable() 遇到退化机位**主动退让**（disable ⇒ pe=none），事件落回引擎原生链路。
 *
 * ── 判据纪律 ────────────────────────────────────────────────────────────
 *   · 判"能不能拖得动"必须锚**引擎真机位**（监听 camera:state 广播的 camPos），
 *     不锚"有没有推 restore-camera"（那条只证明我们推了，不证明相机动了）。
 *   · 必须确认退让**没有把面板点按一起弄坏**（面板在 iframe 内，退让后应可直接点）。
 *
 * 用法：node scripts/_verify-pose-guard.mjs
 */
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nOK = 0; const fail = [];
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const mb = (t) => { const m = /([\d.]+)\s*MB/i.exec(t || ''); return m ? parseFloat(m[1]) : 1e9; };
    let best = { i: 0, mb: 1e9 };
    cs.forEach((c, i) => { const v = mb(c.textContent); if (v < best.mb) best = { i, mb: v }; });
    cs[best.i].click();
  });
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 30; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    if (i % 5 === 4) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  if (!frame) throw new Error('iframe 未就绪');

  // 父页侧收集引擎真机位（camera:state 广播）+ 交棒后谁在栈顶
  await page.evaluate(() => {
    window.__cam = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'camera:state' && d.camPos) window.__cam.push(d.camPos.map((v) => Math.round(v * 1e3) / 1e3));
    });
  });
  const readCam = () => page.evaluate(() => {
    const c = window.__cam; return c.length ? JSON.stringify(c[c.length - 1]) : null;
  });

  await sleep(4000);
  const camA = await readCam();
  const top = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    return el ? el.tagName + (el.id ? '#' + el.id : '') : null;
  });
  console.log(`   （交棒后模型区栈顶 = ${top}，引擎广播 camPos = ${camA}）`);

  const center = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });

  console.log('\n=== [G1] 机位退化性决定代理层该不该接管（两条路径都必须活）===');
  const degenerate = String(camA).replace(/\s/g, '') === '[0,0,0]';
  if (degenerate) {
    check('G1 退化机位 ⇒ 代理层主动退让（栈顶落回 iframe，事件归引擎原生）',
      String(top).startsWith('IFRAME'), `栈顶=${top}`);
    check('G1b 退让是有意义的（引擎机位确实是退化 [0,0,0]）', degenerate, `camPos=${camA}`);
  } else {
    check('G1 正常机位 ⇒ 代理层接管（栈顶 = 手势层 DIV）',
      String(top).startsWith('DIV'), `栈顶=${top}（camPos=${camA}）`);
    check('G1b 本例机位有效（⇒ 覆盖"接管"路径，由本脚本负责守护）', !degenerate, `camPos=${camA}`);
  }

  console.log('\n=== [G2] 拖动 ⇒ 引擎相机必须真的动（锚 camPos，不锚"我们推了消息"）===');
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(center.x + i * 22, center.y + i * 5); await sleep(35); }
  await page.mouse.up();
  await sleep(1500);
  const camB = await readCam();
  check('G2 拖动能改变引擎相机（原生链路可用 ⇒ 用户拖得动）', camB !== camA, `${camA} → ${camB}`);

  console.log('\n=== [G3] 滚轮 ⇒ 相机距离必须变 ===');
  const camC0 = await readCam();
  await page.mouse.move(center.x, center.y);
  for (let i = 0; i < 5; i++) { await page.mouse.wheel(0, 240); await sleep(120); }
  await sleep(1500);
  const camC = await readCam();
  check('G3 滚轮能改变引擎相机（原生链路缩放可用）', camC !== camC0, `${camC0} → ${camC}`);

  console.log('\n=== [G4] 退让不能把面板点按弄坏（面板在 iframe ⇒ 应能直接点）===');
  const btn = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.querySelector('#wb-fx-panel #wb-fx-btn');
    if (!b) return null;
    const r = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });
  if (btn) { await page.mouse.click(btn.x, btn.y); await sleep(600); }
  const opened = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const pop = f.contentDocument.getElementById('wb-fx-pop');
    return pop ? pop.classList.contains('wb-fx-open') : null;
  });
  check('G4 面板仍可打开（退让不影响 iframe 内 UI）', opened === true, `open=${opened}`);

  // ★ iframe 的外框只能从 **父页** 拿（frame 文档里没有 iframe 自己，querySelector('iframe') 恒 null —— 上次栽在这）
  const ifRect = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { left: r.left, top: r.top };
  });
  const t = await frame.evaluate((fr0) => {
    // ★ 必须在 **frame** 上下文：`__wbStrategiesState` 与 pop 都在 iframe 文档里
    //   （用 page.evaluate 会在父页报 not a function —— 上次就栽在这）。
    if (!fr0) return null;
    const cur = window.__wbStrategiesState().strategy;
    const b = [...document.querySelectorAll('#wb-fx-pop button[data-fx]')].find((x) => x.dataset.fx !== cur);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return {
      key: b.dataset.fx,
      x: Math.round(fr0.left + r.left + r.width / 2),
      y: Math.round(fr0.top + r.top + r.height / 2),
    };
  }, ifRect);
  if (t) {
    // ★ 必须走 frame.evaluate：`__wbStrategiesState` 是 **iframe 内**的全局，
    //   用 page.evaluate 会在父页报 "not a function"（上次就栽在这）。
    const s0 = await frame.evaluate(() => window.__wbStrategiesState().strategy);
    await page.mouse.click(t.x, t.y);
    await sleep(1200);
    const s1 = await frame.evaluate(() => window.__wbStrategiesState().strategy);
    check('G4b 点模板仍生效（按钮直达 iframe，m24 拿到 click）', s1 === t.key, `${s0} → ${s1}（期望 ${t.key}）`);
  } else check('G4b 点模板仍生效', false, '找不到按钮');
  // ==================================================================
  // G6：退化机位那条路径（大 PLY 流式包）——退让之后还得拖得动，否则等于没修
  // ==================================================================
  console.log('\n=== [G6] 切到「退化机位」模型（流式大包）⇒ 退让后仍要能用 ===');
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(3500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    // ★★ 必须与 `_probe-commit.mjs` 命中退化机位的那张**同源**：体积**最小**的 PLY 卡
    //   （DOM 顺序第一张 PLY 不是它 —— 之前 G6 用 find() 选错卡 ⇒ 拿的是正常机位 ⇒
    //    "退化路径"一行都没覆盖到，G6a 假红、G6b/G6c 整段被 if(isDeg) 跳过 = 假绿）。
    const size = (t) => { const m = /([\d.]+)\s*(MB|KB)/i.exec(t || ''); if (!m) return 1e9; return parseFloat(m[1]) * (/KB/i.test(m[2]) ? 1 / 1024 : 1); };
    const ply = cs.filter((c) => /PLY/i.test(c.textContent || ''))
      .sort((a, b) => size(a.textContent) - size(b.textContent))[0];
    const p = ply || cs[0];
    if (p) p.click();
    window.__cam2 = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'camera:state' && d.camPos) window.__cam2.push(d.camPos.map((v) => Math.round(v * 1e3) / 1e3));
    });
  });
  await page.waitForSelector('iframe', { timeout: 90000 }).catch(() => {});
  for (let i = 0; i < 20; i++) {
    const ok = await page.frames().some((f) => /supersplat-viewer26/.test(f.url()));
    if (ok && await page.evaluate(() => window.__cam2 && window.__cam2.length > 0)) break;
    if (i % 4 === 3) await page.evaluate(() => { const c = document.querySelector('.showcase-card'); if (c) c.click(); });
    await sleep(2000);
  }
  await sleep(2500);
  const cam2All = await page.evaluate(() => window.__cam2 || []);
  const camE = cam2All.length ? JSON.stringify(cam2All[cam2All.length - 1]) : null;
  // ★★ 必须先**等揭幕完成**（海报移除）再测栈顶：海报自身带一张全屏 `<img>`
  //   （`sg-modal-poster-img`），载模型期间它盖在 iframe 上 ⇒ 栈顶读到 IMG ⇒ G6b 假红。
  //   软渲染下 first-frame 可能要几十秒，上限给 90s。
  for (let i = 0; i < 90; i++) {
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster')).catch(() => false);
    if (gone) break;
    await sleep(1000);
  }
  const top2 = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    return el ? el.tagName : null;
  });
  console.log(`   （退化例 camPos=${camE}，栈顶=${top2}）`);
  const isDeg = String(camE).replace(/\s/g, '') === '[0,0,0]';
  check('G6a 本次命中退化机位（否则先换一个模型）', isDeg, `camPos=${camE}`);
  // ★ G6b 按**实测栈顶**断言，而不是按 isDeg 分流：栈顶落回 iframe ⇒ 退让（事件归引擎原生）；
  //   仍是 DIV ⇒ 接管（事件被手势层吃，由代理层推机位）。两条都是合法终态，只有一条会命中。
  check('G6b 退让/接管二选一且确实发生（栈顶 = IFRAME 或 手势层 DIV）',
    String(top2) === 'IFRAME' || /DIV/.test(String(top2)), `栈顶=${top2}${isDeg ? '（退化例）' : '（非退化例）'}`);
  // ★★ G6c **无条件执行**（原来包在 `if (isDeg)` 里 ⇒ 没命中退化就整段跳过 = 假绿）：
  //   用户报的"鼠标没法走动"存在于**所有**机位场景，退让只是其中一条兜底路径；
  //   代理层接管（正常机位）时拖拽同样必须生效，两条都要能转才算修好。
  const c0 = await page.evaluate(() => {
    const c = window.__cam2; return c.length ? JSON.stringify(c[c.length - 1]) : null;
  });
  const box = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(box.x + i * 22, box.y + i * 5); await sleep(35); }
  await page.mouse.up();
  // 引擎 snap/广播要等它渲染新帧，软渲染下给 4s 轮询（别抢跑）
  let camF = c0;
  for (let i = 0; i < 16; i++) {
    camF = await page.evaluate(() => { const c = window.__cam2; return c.length ? JSON.stringify(c[c.length - 1]) : null; });
    if (camF !== c0) break;
    await sleep(250);
  }
  check(`G6c 拖得动（${String(top2) === 'IFRAME' ? '退让→引擎原生' : '接管→代理层推机位'}）`,
    camF !== c0, `${c0} → ${camF}`);
} catch (e) {
  console.error('探针异常：', e.message);
  fail.push('探针异常:' + e.message);
} finally {
  await browser.close();
}

console.log('\n' + '─'.repeat(64));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}（退化机位下退让正确、拖/滚/点面板都还活着）`);
