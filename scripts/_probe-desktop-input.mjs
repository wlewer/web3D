/**
 * _probe-desktop-input.mjs —— 桌面链（非触屏 / 鼠标）「点图案 + 鼠标交互」现场取证
 *
 * 症状（用户 2026-10-05 反馈）：
 *   ① 选图案没效果（点了模板按钮画面无变化）
 *   ② 鼠标单击/双击/拖动"没反应"（事件没法走动）
 *
 * 取证纪律：一切结论以**运行时事实**为准，不靠猜。
 *   · 渲染路径：navigator.gpu / __wbDiag.deviceType（红线 9：有 gpu ⇒ WGSL ⇒ 零接管）
 *   · 面板可达性：pop 是否展开、按钮 rect、元素命中栈
 *   · 点图案：__wbStrategiesState().strategy 前后 + 画面截图是否真变
 *   · 鼠标：代理层是否 active（pointerEvents/clipPath）+ restore-camera 是否真的推到引擎
 *
 * 用法：node scripts/_probe-desktop-input.mjs      （需 vite 5173 在跑）
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const OUT = join(ROOT, '.workbuddy', 'tmp-probe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({
  viewport: { width: 1600, height: 900 },
  deviceScaleFactor: 1,
  hasTouch: false,
  isMobile: false,
});
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
const clog = [];
page.on('console', (m) => {
  const t = m.text();
  if (/wb-fx|wbStrategies|iframeCameraProxy|wb-reveal/i.test(t)) clog.push(t.slice(0, 160));
});

const say = (k, v) => console.log(`  ${k.padEnd(28)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

try {
  console.log('\n=== [S0] 进入 /showcase（桌面视口 1600×900，非触屏）===');
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const pick = cs.find((c) => /SPZ|PLY/i.test(c.textContent || '')) || cs[0];
    if (pick) pick.click();
  });
  await page.waitForSelector('iframe', { timeout: 60000 }).catch(() => {});
  let frame = null;
  for (let i = 0; i < 24; i++) {
    frame = page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
    if (frame && await frame.evaluate(() => !!(window.__wbReveal && window.__wbReveal.state().count > 0)).catch(() => false)) break;
    await sleep(1500);
  }
  if (!frame) throw new Error('iframe 未就绪');
  console.log('  frame =', frame.url().slice(0, 90));

  console.log('\n=== [S1] 渲染路径 & 四层状态 ===');
  const env = await frame.evaluate(() => ({
    hasGpu: !!(navigator.gpu),
    diag: window.__wbDiag ? { deviceType: window.__wbDiag.deviceType, renderer: window.__wbDiag.renderer } : null,
    phase: window.__wbPhase ? { phase: window.__wbPhase.phase, revealK: window.__wbPhase.revealK } : null,
    strat: window.__wbStrategiesState ? (() => { const s = window.__wbStrategiesState(); return { strategy: s.strategy, error: s.error }; })() : null,
    hasRebuild: typeof window.__wbOrderTexRebuild === 'function',
    hasSkeleton: !!window.__wbSkeleton,
    hasReplay: !!(window.__wbSkeleton && typeof window.__wbSkeleton.replay === 'function'),
  }));
  say('navigator.gpu', env.hasGpu);
  say('__wbDiag.deviceType', env.diag && env.diag.deviceType);
  say('__wbPhase', env.phase);
  say('strategy', env.strat);
  say('orderTexRebuild', env.hasRebuild);
  say('skeleton.replay', env.hasReplay);

  console.log('\n=== [S2] 交棒 / 代理层是否 active ===');
  const handedOff = await page.waitForFunction(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return false;
    const r = f.getBoundingClientRect();
    const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
    if (!top || top.tagName === 'IFRAME') return false;
    const z = Number(getComputedStyle(top).zIndex) || 0;
    return top.tagName === 'DIV' && z >= 30;
  }, { timeout: 180000 }).then(() => true).catch(() => false);
  say('交棒完成(栈顶=手势层)', handedOff);

  const proxy = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    if (!f) return null;
    // 手势层 = 覆盖 iframe 全幅、z=36 的 DIV（camProxyHost）
    const host = f.parentElement;
    const all = [...document.querySelectorAll('div')].filter((d) => {
      const z = Number(getComputedStyle(d).zIndex) || 0;
      const r = d.getBoundingClientRect();
      return z >= 30 && r.width > 200 && r.height > 200;
    });
    const top = all[0] || null;
    if (!top) return { none: true };
    const cs = getComputedStyle(top);
    const r = top.getBoundingClientRect();
    return {
      z: cs.zIndex, pe: cs.pointerEvents,
      clip: (cs.clipPath || '').slice(0, 40),
      rect: { w: Math.round(r.width), h: Math.round(r.height) },
    };
  });
  say('手势层', proxy);

  // 监听引擎真收到的 restore-camera
  await frame.evaluate(() => {
    window.__rc = [];
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (d && d.type === 'restore-camera' && d.content) {
        window.__rc.push({ p: (d.content.position || []).map((v) => Math.round(v * 100) / 100) });
      }
    });
  });
  const rcCount = () => frame.evaluate(() => window.__rc.length);

  console.log('\n=== [S3] 鼠标拖动 ⇒ 相机是否真的动了 ===');
  const box = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  const rc0 = await rcCount();
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) { await page.mouse.move(box.x + i * 25, box.y + i * 6); await sleep(30); }
  await page.mouse.up();
  await sleep(900);
  const rc1 = await rcCount();
  const lastPush = await frame.evaluate(() => window.__rc[window.__rc.length - 1] || null);
  say('restore-camera 增量', rc1 - rc0);
  say('最后一次推送机位', lastPush);

  console.log('\n=== [S4] 点图案（先开 pop，再点一个不同模板）===');
  const popInfo = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const d = f.contentDocument;
    const pop = d.getElementById('wb-fx-pop');
    const panel = d.getElementById('wb-fx-panel');
    const btn = panel && panel.querySelector('#wb-fx-btn');
    const fr = f.getBoundingClientRect();
    const toPage = (r) => ({ x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) });
    const popRect = pop ? pop.getBoundingClientRect() : null;
    return {
      hasPanel: !!panel, hasPop: !!pop, hasBtn: !!btn,
      open: pop ? pop.classList.contains('wb-fx-open') : null,
      popDisplay: pop ? getComputedStyle(pop).display : null,
      popRect: popRect ? { w: Math.round(popRect.width), h: Math.round(popRect.height) } : null,
      btnPage: btn ? toPage(btn.getBoundingClientRect()) : null,
      page: { l: Math.round(fr.left), t: Math.round(fr.top), w: Math.round(fr.width), h: Math.round(fr.height) },
    };
  });
  say('面板/弹窗存在', { panel: popInfo.hasPanel, pop: popInfo.hasPop, btn: popInfo.hasBtn });
  say('pop 展开态', { open: popInfo.open, display: popInfo.popDisplay, rect: popInfo.popRect });

  // 点 #wb-fx-btn 打开 pop（父页真实鼠标点击）
  if (popInfo.btnPage) {
    await page.mouse.click(popInfo.btnPage.x, popInfo.btnPage.y);
    await sleep(600);
  }
  const openState = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const pop = f.contentDocument.getElementById('wb-fx-pop');
    return { open: pop.classList.contains('wb-fx-open'), display: getComputedStyle(pop).display };
  });
  say('点 #wb-fx-btn 之后', openState);

  // 找一个与当前不同的模板
  const target = await frame.evaluate(() => {
    const pop = document.getElementById('wb-fx-pop');
    const cur = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
    const btns = [...pop.querySelectorAll('button[data-fx]')];
    const pick = btns.find((b) => b.dataset.fx !== cur) || btns[0];
    if (!pick) return null;
    const r = pick.getBoundingClientRect();
    return { key: pick.dataset.fx, cur, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
  });
  say('待点模板', target && { key: target.key, cur: target.cur, rect: [target.w, target.h] });

  const before = await frame.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : ''));
  const shotA = await page.screenshot({ clip: { x: 0, y: 0, width: 1600, height: 900 } });
  if (target) {
    const hit = await page.evaluate(({ x, y }) => {
      const f = [...document.querySelectorAll('iframe')].find((e2) => /supersplat-viewer26/.test(e2.src || ''));
      const stack = document.elementsFromPoint(x, y).slice(0, 3).map((e3) => e3.tagName + (e3.id ? '#' + e3.id : '') + (e3.className && typeof e3.className === 'string' ? '.' + e3.className.split(' ')[0] : ''));
      return stack;
    }, { x: target.x, y: target.y });
    say('命中栈(elementsFromPoint)', hit);
    await page.mouse.click(target.x, target.y);
    await sleep(2500);
  }
  const after = await frame.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState().strategy : ''));
  const shotB = await page.screenshot({ clip: { x: 0, y: 0, width: 1600, height: 900 } });
  say('strategy 前后', { before, after, changed: before !== after });
  say('画面是否变化(字节)', shotA.length === shotB.length ? `同长 ${shotA.length}（需慎判）` : `${shotA.length}→${shotB.length} 变了`);
  const phaseAfter = await frame.evaluate(() => window.__wbPhase ? { phase: window.__wbPhase.phase, revealK: Math.round(window.__wbPhase.revealK * 1000) / 1000 } : null);
  say('点击后 phase', phaseAfter);
  writeFileSync(join(OUT, 'shot-before.png'), shotA);
  writeFileSync(join(OUT, 'shot-after.png'), shotB);
  writeFileSync(join(OUT, 'probe-log.txt'), clog.join('\n'));

  console.log('\n=== [S5] 关键控制台 ===');
  for (const l of clog.slice(-14)) console.log('   · ' + l);
  say('pageerror', errs.slice(0, 3));
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
