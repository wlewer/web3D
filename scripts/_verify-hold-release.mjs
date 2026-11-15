/**
 * _verify-hold-release.mjs —— 「交互即释放 L1 hold」验收
 *
 * 用户诉求（2026-10-05）：「海报到 L1 这一步显示有 10 秒之久，这个很不正常的吧？」
 * 定性（m15-wb-skeleton.js:215-216）：超大流式模型 count 边下边涨，`dataSettled` 要求
 *   800ms 无增长 ⇒ 几乎永不成立 ⇒ 一路 hold 到 HOLD_MAX_MS=12000 ⇒ 干等 ~10s 灰微尘。
 *
 * 本轮改动（待验）：
 *   · m15 新增 `releaseHold()` / `holdReleased()`（与 driver 自然释放**同一条路径**：t0 归 L2 起点）；
 *   · m12 新增 `wb:release-hold` 消息通道 + iframe 内首次输入自监听（退让路径）；
 *   · IframeCameraProxy 首次 onDown/onWheel ⇒ 转发 `wb:release-hold`（接管路径）；
 *   · IframeCameraProxy 单击 320ms 延时 `resetToInitial()`（画布单击不再"完全没反馈"）。
 *
 * ★★ 为什么用 `reset()` 重建 hold 窗口（探针方法论）：
 *   首跑直接等真实加载的 hold 窗口 ⇒ 采样时早已自然放完到 L4（A1/A3 假红）。原因是
 *   headless + 本地文件：数据秒到齐 ⇒ `dataSettled` 很快成立 ⇒ hold 只剩 L1_MIN_WATCH(3s)，
 *   而等海报撤完就要几分钟（软渲染）⇒ 窗口必被错过。真机的 10s 是**大包流式下载**，
 *   headless 复现不了 ⇒ 改用 m15 自带的 `reset()`（标定分支 :334 会 `_released=false`
 *   重新武装 hold）造出确定的 hold 窗口才是可复现判据（红线 7：判据必须自带阴性对照）。
 *
 * 判据纪律：
 *   · 每条「交互触发」断言都配**同周期不交互**的阴性对照（比日志增量，不是查变量存在）；
 *   · 锚**行为**：m15 的「交互触发：hold 提前释放」日志 + iframe 收到的 `wb:release-hold` 消息数；
 *   · 读 iframe 全局必须 frame.evaluate。
 *
 * 用法：node scripts/_verify-hold-release.mjs
 */
import { chromium } from 'playwright';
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

// ★ 行为锚点（addInitScript 对同源 iframe 同样生效）：
//   interactLog = m15「交互触发：hold 提前释放」日志命中数；msgCount = iframe 收到的 wb:release-hold 数
await page.addInitScript(() => {
  window.__H = { interactLog: 0, msgCount: 0 };
  const hook = (fn) => {
    const orig = console[fn];
    if (typeof orig !== 'function') return;
    console[fn] = function patched() {
      try {
        const s = Array.prototype.map.call(arguments, String).join(' ');
        if (/交互触发：hold 提前释放/.test(s)) window.__H.interactLog += 1;
      } catch (e) { /* 探针不得挡业务日志 */ }
      return orig.apply(this, arguments);
    };
  };
  hook('log'); hook('info'); hook('warn');
  window.addEventListener('message', (e) => {
    try { if (e && e.data && e.data.type === 'wb:release-hold') window.__H.msgCount += 1; } catch (err) { /* noop */ }
  });
});

const H = () => page.evaluate(() => window.__H || null).catch(() => null);
const iframeH = () => iframeEval(() => window.__H || null);

let frame = null;
const iframeEval = (fn, arg) => (frame ? frame.evaluate(fn, arg) : Promise.resolve(null)).catch(() => null);
const sk = () => iframeEval(() => (window.__wbSkeleton ? window.__wbSkeleton.state() : null));
const hold = () => iframeEval(() => (window.__wbSkeleton && window.__wbSkeleton.holdReleased ? window.__wbSkeleton.holdReleased() : null));

/** 重建一个确定的 hold 窗口：reset() ⇒ 等 m15 重新标定（标定分支会 _released=false 重新武装） */
async function armHoldWindow(budgetMs = 60000) {
  await iframeEval(() => { try { window.__wbSkeleton && window.__wbSkeleton.reset(); } catch (e) { /* noop */ } });
  const t = Date.now();
  while (Date.now() - t < budgetMs) {
    const s = await sk();
    const h = await hold();
    if (s && s.ready && h === false) return { ok: true, s, h };
    await sleep(120);
  }
  return { ok: false, s: await sk(), h: await hold() };
}

try {
  // ===================== 载入 =====================
  console.log('\n=== [0] 载入（等终态 + 海报撤掉）===');
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const pick = cs.find((c) => /PLY/i.test(c.textContent || '')) || cs.find((c) => /SPZ/i.test(c.textContent || '')) || cs[0];
    if (pick) pick.click();
  });
  await page.waitForSelector('iframe', { timeout: 120000 }).catch(() => {});
  for (let i = 0; i < 80; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame) {
      const ok = await iframeEval(() => !!(window.__wbSkeleton && window.__wbSkeleton.state().installed && window.__wbSkeleton.state().count > 0));
      if (ok) break;
    }
    await sleep(1500);
  }
  if (!frame) throw new Error('iframe 未就绪（__wbSkeleton 未安装或 count 仍为 0）');
  for (let i = 0; i < 160; i++) {
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster'));
    if (gone) break;
    await sleep(500);
  }
  const s0 = await sk();
  check('0-1 四层已装且终态就绪（前置）', !!s0 && s0.count > 0, `count=${s0?.count} phase=${s0?.phase}`);

  // ===================== A：iframe 内首次输入 ⇒ 交互释放 =====================
  console.log('\n=== [A] iframe 内派发一次真实输入 ⇒ hold 必须由「交互通道」放行 ===');
  const wa = await armHoldWindow();
  check('A1 已重建出 hold 窗口（holdReleased=false 且 ready，前置）', wa.ok,
    `ready=${wa.s?.ready} holdReleased=${wa.h} phase=${wa.s?.phase}`);
  const hA0 = await iframeH();
  await iframeEval(() => {
    window.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }));
  });
  let aHold = await hold();
  for (let i = 0; i < 60 && aHold !== true; i++) { await sleep(250); aHold = await hold(); }
  const hA1 = await iframeH();
  check('A2 输入后 hold 被放行（holdReleased=true）', aHold === true, `holdReleased=${aHold}`);
  check('A3 走的是交互通道（「交互触发：hold 提前释放」日志 +1）',
    !!hA1 && !!hA0 && hA1.interactLog === hA0.interactLog + 1,
    `${hA0?.interactLog} → ${hA1?.interactLog}`);
  // ★ A4 纪律：① `state()` 只在**渲染帧**回写（软渲染 0.2FPS ⇒ 放行后立刻读仍是旧相位，
  //   直接断言必假红）⇒ 必须轮询；② 不能拿 skelScale 当"不回退"——L2 起点 skelScale 本来
  //   就等于尘埃 0.05（它随填充进度 p 才回升到 1）⇒ 正确锚点是 **phase 离开 L1** 且
  //   **时间轴 el 不落到 L1 边界之前**（releaseHold 把 t0 归到 L2 起点）。
  let sA = await sk();
  for (let i = 0; i < 60 && sA && sA.phase === 'L1'; i++) { await sleep(500); sA = await sk(); }
  check('A4 放行后相位离开 L1（不再干等灰微尘）', !!sA && sA.phase !== 'L1', `phase=${sA?.phase}`);
  check('A5 放行不回退：时间轴 el 不早于 L2 起点（el ≥ l1Ms×0.9，红线：相位不倒退）',
    !!sA && sA.el >= (sA.l1Ms || 0) * 0.9, `el=${sA?.el} l1Ms=${sA?.l1Ms} spanMs=${sA?.spanMs}`);

  // ===================== B：阴性对照（同周期不交互）=====================
  console.log('\n=== [B] 阴性对照：同样 reset 但**不交互** ⇒ 交互日志不得增长 ===');
  const wb = await armHoldWindow();
  check('B1 已重建出 hold 窗口（前置）', wb.ok, `ready=${wb.s?.ready} holdReleased=${wb.h}`);
  const hB0 = await iframeH();
  await sleep(9000);                     // > L1_MIN_WATCH(3s)：足以让它自然放行
  const hB1 = await iframeH();
  const bHold = await hold();
  check('B2 不交互时**零**交互触发日志（⇒ 证明 A3 不是恒真）',
    !!hB1 && !!hB0 && hB1.interactLog === hB0.interactLog, `${hB0?.interactLog} → ${hB1?.interactLog}`);
  check('B3 自然放行语义未改坏（不交互最终也会放行，只是不走交互日志）',
    bHold === true || (await sk())?.phase !== 'L1', `holdReleased=${bHold}`);

  // ===================== C：父页代理层转发通道 =====================
  console.log('\n=== [C] 父页真实鼠标点击 ⇒ iframe 必须收到 wb:release-hold ===');
  const wc = await armHoldWindow();
  check('C1 已重建出 hold 窗口（前置）', wc.ok, `ready=${wc.s?.ready} holdReleased=${wc.h}`);
  const hC0 = await iframeH();
  await page.mouse.move(800, 450);
  await page.mouse.down();
  await page.mouse.up();
  for (let i = 0; i < 40; i++) {
    const h1 = await iframeH();
    if (h1 && hC0 && h1.msgCount > hC0.msgCount) break;
    await sleep(250);
  }
  const hC1 = await iframeH();
  check('C2 代理层把 wb:release-hold 转进 iframe（消息数 +≥1）',
    !!hC1 && !!hC0 && hC1.msgCount > hC0.msgCount, `${hC0?.msgCount} → ${hC1?.msgCount}`);

  // ===================== D：阴性对照（不点击 ⇒ 无转发）=====================
  console.log('\n=== [D] 阴性对照：不点击 ⇒ 不得有 wb:release-hold 转发 ===');
  const wd = await armHoldWindow();
  check('D1 已重建出 hold 窗口（前置）', wd.ok, `ready=${wd.s?.ready} holdReleased=${wd.h}`);
  const hD0 = await iframeH();
  await sleep(6000);
  const hD1 = await iframeH();
  check('D2 不点击时转发数不增长（⇒ 证明 C2 不是恒真）',
    !!hD1 && !!hD0 && hD1.msgCount === hD0.msgCount, `${hD0?.msgCount} → ${hD1?.msgCount}`);

  check('E 全程无 JS 异常（pageerror）', errs.length === 0, errs.join(' | ') || 'none');
} catch (e) {
  console.log('\n💥 脚本异常：', e && e.message);
  fails.push('脚本异常：' + (e && e.message));
}

await browser.close();
console.log(`\n===== ${pass} 通过 / ${fails.length} 失败 =====`);
if (fails.length) { console.log('失败项：\n - ' + fails.join('\n - ')); process.exitCode = 1; }
