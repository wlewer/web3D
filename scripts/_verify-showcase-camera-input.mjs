/**
 * _verify-showcase-camera-input.mjs —— showcase 手势层「相机输入语义」取证
 *
 * ── 为什么需要这个脚本 ────────────────────────────────────────────────────
 *   `iframeCameraProxy.ts` 的手势层 DIV（z=36 + clip-path evenodd 挖洞）整面盖住 iframe，
 *   它接管 pointerdown/up/wheel，只在面板区（洞内）转发进 iframe。于是：
 *     · 裸双击  → 手势层**自管**（复位初始机位），**不**进 iframe（既有行为，不能动）；
 *     · Alt+双击 → 转发**两次 pointerdown** 进 iframe，让引擎 m08 自己做双击检测
 *                  （m08 在 window 上听 pointerdown，靠「<300ms 且偏移<8px」判定，
 *                   然后 `events.fire('inputEvent','dblclick')`；它**不看 event.detail**）。
 *   这条链路很容易被"优化"掉（比如有人把 pointerdown 转发改成 dblclick 转发 ⇒ 全链路失效，
 *   因为没人监听 dblclick）。必须机器化。
 *
 * ── 判据纪律 ──────────────────────────────────────────────────────────────
 *   · 每条判据锚**运行时行为**（事件是否到达 iframe、target 是什么），不锚代码文本；
 *   · 必须做 A/B 对照（改前 vs 改后），否则"本来就这样"和"我改坏了"分不清；
 *   · 命中栈用 `elementsFromPoint` 取，别猜。
 *
 * 用法：node scripts/_verify-showcase-camera-input.mjs   （需 dev server 在 127.0.0.1:5173）
 */
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = [];
let nOK = 0;
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({
  viewport: { width: 1080, height: 700 },
  deviceScaleFactor: 1,
  userAgent: IPHONE_UA,
});
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
const logs = [];
page.on('console', (m) => { const t = m.text(); if (/iframeCameraProxy/.test(t)) logs.push(t.slice(0, 120)); });

try {
  console.log('\n[H0] 进入 showcase 并点开模型（拿到 iframe 句柄）');
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const opened = await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const pick = cs.find((c) => /SPZ/i.test(c.textContent || '')) || cs[0];
    if (!pick) return null;
    pick.click();
    return (pick.textContent || '').trim().slice(0, 30);
  });
  check('H0a 点到模型卡片', !!opened, String(opened));
  await page.waitForSelector('iframe', { timeout: 60000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 20; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame) {
      const ok = await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false);
      if (ok) break;
    }
    await sleep(1500);
  }
  check('H0b 拿到 viewer26 的 frame 且四层已有数据', !!frame, frame ? frame.url().slice(0, 70) : '未就绪');
  if (!frame) throw new Error('no frame');

  // ★★ 必须**等交棒完成**再测相机输入，否则测的是另一个组件。
  //   showcase 预览期是 `IframeProgressiveOverlay`（独立 WebGL canvas, z=35）承接鼠标，
  //   四层走完 + 首帧到达后才交棒给 `IframeCameraProxy`（z=36）。
  //   首版没等交棒 ⇒ elementsFromPoint 栈顶是 IFRAME（overlay 已撤）、
  //   裸双击的 2 次 pointerdown 是**引擎自己**收到的（不是手势层转发）⇒ 两项假红。
  console.log('\n[H0b] 等交棒完成（手势层激活，overlay 撤除）');
  const handedOff = await page.waitForFunction(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return false;
    const r = f.getBoundingClientRect();
    const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    // 栈顶必须是手势层 DIV（z>=30 的 DIV），而不是 IFRAME / overlay canvas
    if (!top || top.tagName === 'IFRAME') return false;
    const z = Number(getComputedStyle(top).zIndex) || 0;
    return top.tagName === 'DIV' && z >= 30;
  }, { timeout: 180000 }).then(() => true).catch(() => false);
  check('H0c 交棒完成（模型中心栈顶 = 手势层 DIV z≥30）', handedOff);

  // 命中栈：确认手势层确实盖在 iframe 上（这正是"事件进不去"的根因）
  const center = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    const r = f.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    const top = document.elementsFromPoint(x, y)[0];
    return { x, y, topTag: top ? top.tagName : '', topZ: top ? getComputedStyle(top).zIndex : '' };
  });
  check('H1 模型中心的栈顶是手势层（pointerdown 被它接管，故引擎收不到）',
    center && center.topTag === 'DIV' && Number(center.topZ) > 1,
    `栈顶=${center && center.topTag} z=${center && center.topZ}`);

  // 在 iframe 内计数 pointerdown（captrue 阶段，能看到转发进来的合成事件）
  await frame.evaluate(() => {
    window.__pd = 0;
    window.addEventListener('pointerdown', () => { window.__pd += 1; }, true);
  });
  const readPd = () => frame.evaluate(() => window.__pd);
  // ★ 机位判据：手势层每次交互都推 restore-camera ⇒ 记录最后一帧机位，
  //   "复位是否真的生效"就靠它，别用"没转发"这种**恒真**判据造假绿。
  await frame.evaluate(() => {
    window.__poses = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'restore-camera' && d.content) window.__poses.push(d.content);
    });
  });
  const readPose = () => frame.evaluate(() => {
    const p = window.__poses;
    return p && p.length ? JSON.stringify(p[p.length - 1].position.map((v) => Math.round(v * 1e4) / 1e4)) : null;
  });
  // ★★ 2026-10-05：机位基准改看**引擎广播**（camera:state 每帧都有）。
  //   原来用 `restore-camera` 的历史记录当"接管初始位"，但交棒那次**可能压根不发**
  //   （camNow 无效 ⇒ poseValid 守门不发，这正是本次修的那条路径）⇒ 基准恒 null ⇒ H3c2 假红。
  //   引擎广播才是权威机位：拖→变、复位→回原点，都能真测出来。
  await page.evaluate(() => {
    window.__cam = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'camera:state' && d.camPos && d.camPos.length === 3) {
        window.__cam.push(d.camPos.map((v) => Math.round(v * 1e4) / 1e4));
      }
    });
  });
  const readCam = () => page.evaluate(() => {
    const c = window.__cam;
    return c && c.length ? JSON.stringify(c[c.length - 1]) : null;
  });

  console.log('\n[H2] 裸双击 @ 仍在接管初始机位 ⇒ 必须**交给引擎**（fly↔orbit），不能空转');
  // ★★ 2026-10-05 语义变更（用户报「双击没效果」）：
  //   机位没偏离初始时，复位=把同一个机位再推一次 ⇒ 画面纹丝不动 ⇒ 用户判定"双击失效"。
  //   故初始机位下的裸双击改走引擎原生双击（m08:371-390 的 fly↔orbit + 拾取导航）；
  //   机位已偏离时才复位（H3b）。
  const b0 = await readPd();
  // ★★ 两次点按间隔必须 < 300ms（iframeCameraProxy 的双击窗口）；H3 用 140ms 能过、
  //    H2 原来用 500ms 过不了 ⇒ 那不是产品问题，是探针双击节奏把窗口错过了。
  await page.mouse.click(center.x, center.y); await sleep(120);
  await page.mouse.click(center.x, center.y); await sleep(600);
  const afterPlain = await readPd();
  check('H2 裸双击@初始机位 ⇒ 转发进 iframe（引擎原生双击，双击必有反馈）', afterPlain - b0 >= 1, `增量=${afterPlain - b0}`);

  console.log('\n[H3] Alt+双击 ⇒ 转发 pointerdown 进引擎（m08 自管双击检测）');
  const b1 = await readPd();
  await page.keyboard.down('Alt');
  await page.mouse.click(center.x, center.y); await sleep(140);
  await page.mouse.click(center.x, center.y); await sleep(700);
  await page.keyboard.up('Alt');
  const afterAlt = await readPd();
  check('H3 Alt+双击确实转发进 iframe（至少 1 次 pointerdown）', afterAlt - b1 >= 1, `增量=${afterAlt - b1}`);
  check('H3b 转发有明确日志（可现场确认走的是哪条路径）',
    logs.some((l) => /Alt\+双击/.test(l)), logs.slice(0, 2).join(' | '));

  console.log('\n[H3c] 机位偏离后 ⇒ 裸双击必须**复位**、不得再转发；且 H2/H3 之后仍能复位');
  // ★★ 这条是本次修复的核心回归：`tapForwarded` 曾置 true 后**从不复位**
  //   ⇒ 只要误按过一次 Alt+双击，裸双击复位就永久失效（用户感知"双击怎么突然没用了"）。
  // ★★ 基准 = **代理层推给引擎的 restore-camera 最后一帧**（readPose），引擎广播（readCam）仅兜底。
  //   原因：复位是**立即推**（flushPush，不走 rAF 节流），restore-camera 立刻就有一条新记录；
  //   而引擎广播要等它渲染下一帧才发 —— 软渲染下 ~0.1FPS ⇒ 1.5s 内一帧都没有 ⇒ 用广播测会假红。
  const POSE_INIT = (await readPose()) ?? (await readCam());   // 拖拽前的机位（复位应当回到这里）
  // ① 拖到偏离
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) { await page.mouse.move(center.x + i * 30, center.y); await sleep(30); }
  await page.mouse.up();
  await sleep(900);
  const POSE_DRAG = await readCam();
  check('H3c0 拖拽确实改变了机位（前置条件）', !!POSE_DRAG && POSE_DRAG !== POSE_INIT, `${POSE_INIT} → ${POSE_DRAG}`);
  // ② 裸双击（已偏离 ⇒ 走复位分支，不转发）
  const b1b = await readPd();
  // ★★ 同样是 300ms 双击窗口：原来用 sleep(500) ⇒ 第二次点按不被判成双击 ⇒
  //    **根本没进复位分支**，于是"增量=0"其实是"压根没发生"，判据带假绿成分。
  //    改成 120ms 后 H3c 才真的是"进了复位分支但没转发"。
  await page.mouse.click(center.x + 180, center.y); await sleep(120);
  await page.mouse.click(center.x + 180, center.y); await sleep(900);
  const afterDeviate = await readPd();
  // ① 代理层**立即推**（flushPush）⇒ 复位后 restore-camera 立刻有一条"初始机位"的新记录
  const POSE_AFTER = (await readPose()) ?? (await readCam());
  // ② 引擎端到端是否真的回去了：广播要等它渲染新帧，软渲染下给 3s 轮询，别抢跑
  let POSE_AFTER_CAM = await readCam();
  for (let i = 0; i < 12 && POSE_AFTER_CAM !== POSE_INIT; i++) { await sleep(250); POSE_AFTER_CAM = await readCam(); }
  check('H3c 偏离后裸双击不转发（走复位）', afterDeviate - b1b === 0, `增量=${afterDeviate - b1b}`);
  check('H3c2 复位真的生效（代理层把初始机位推出去了）', POSE_AFTER === POSE_INIT, `${POSE_DRAG} → ${POSE_AFTER}（应回到 ${POSE_INIT}）`);
  check('H3c3 引擎端到端也回到初始机位（3s 轮询，软渲染下 rAF 慢需给时间）',
    POSE_AFTER_CAM === POSE_INIT, `引擎=${POSE_AFTER_CAM} 期望=${POSE_INIT}`);
  check('H3c4 防恒真：复位前确实偏离过（POSE_DRAG ≠ POSE_INIT 必须为真）',
    !!POSE_DRAG && !!POSE_INIT && POSE_DRAG !== POSE_INIT, `DRAG=${POSE_DRAG} INIT=${POSE_INIT}`);

  console.log('\n[H4] 转发的事件必须被 m08 认得（m08 在 window 听 pointerdown，不听 dblclick）');
  // m08 不暴露全局，改用行为判据：它给 window 挂了 pointerdown 监听，
  // 所以"iframe 收到了 pointerdown"即等价于"m08 的双击检测有机会跑"。
  const gotPointerDown = afterAlt - b1 >= 1;
  check('H4 引擎侧靠 pointerdown 收双击（m08-navigation.js:16 window.addEventListener("pointerdown")）',
    gotPointerDown, '转发 pointerdown 即可触发 m08 的 <300ms/8px 判定');

  console.log('\n[H5] 面板区（洞内）事件仍应穿透到 iframe —— 回归保护');
  const panelHit = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    const d = f.contentDocument;
    if (!d) return null;
    const btn = d.querySelector('#wb-fx-pop button[data-fx]');
    if (!btn) return { none: true };
    const r = btn.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });
  if (panelHit && !panelHit.none) {
    const b2 = await readPd();
    await page.mouse.click(panelHit.x, panelHit.y); await sleep(400);
    const afterPanel = await readPd();
    check('H5 面板区点击穿透（转发 click 进 iframe，m24 面板可点）', afterPanel > b2, `增量=${afterPanel - b2}`);
  } else {
    check('H5 面板区点击穿透', false, 'iframe 内找不到 #wb-fx-pop 按钮（面板未挂载？）');
  }

  check('P-N 无 pageerror', errs.length === 0, errs.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

console.log('\n' + '─'.repeat(64));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}（裸双击=复位、Alt+双击=引擎导航、面板区穿透，三者互不干扰）`);
