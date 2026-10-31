/**
 * _probe-timing.mjs —— 「海报/切图案到底等多久」计时取证
 *
 * 用户诉求（2026-10-05）：
 *   ① 从网格点进来，加载海报之后要**尽快**渲染出图案（四层），别让海报占太久；
 *   ② 切换图案也必须尽快出画面，别等。
 *
 * 本探针只回答**时间**问题，不做任何改动：
 *   [S1] 冷启动时间线：点卡片 → viewer:first-frame → revealPoster → 海报纸消失
 *        → 四层相位首次 != 'off' / revealK 首次上涨，逐段报**毫秒差**；
 *   [S2] 切图案延迟：点模板按钮 → 相位落到 L2 的时刻 + 小区域**像素真的变了**的时刻。
 *
 * 注意事项（踩过的坑）：
 *   - 读 iframe 内全局必须 **frame.evaluate**（page.evaluate 报 not a function）；
 *   - 读 WebGL 像素只能靠 page.screenshot（无 preserveDrawingBuffer ⇒ drawImage 全 0）；
 *   - Playwright 起 http server，**禁 file://**；node 用 managed 版。
 *
 * 用法：node scripts/_probe-timing.mjs
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, '.workbuddy', 'tmp-probe'), { recursive: true });
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${String(k).padEnd(30)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);
const line = (t) => console.log(`  ${String(t).padEnd(30)} = ${t === 0 ? '0ms' : ''}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

// ---- 父页 + iframe 统一埋点（addInitScript 对同源 iframe 也会执行）----
await page.addInitScript(() => {
  window.__T = {};
  const M = (k, t) => { if (window.__T[k] === undefined) window.__T[k] = t === undefined ? performance.now() : t; };
  window.__M = M;
  // 1) 引擎回传字符串消息
  window.addEventListener('message', (e) => {
    if (typeof e.data === 'string') M('msg:' + e.data);
  });
  // 2) 我们推给引擎的消息（restore-camera 交棒起点）
  const rawPM = window.postMessage.bind(window);
  window.postMessage = function (msg, ...rest) {
    if (msg && msg.type === 'restore-camera') M('send:restore-camera');
    return rawPM(msg, ...rest);
  };
  // 3) 海报纸：加/去 fading 类（revealPoster 触发）与 DOM 移除（淡出结束）
  const boot = () => {
    const mo = new MutationObserver(() => {
      const p = document.querySelector('.sg-modal-poster');
      if (p) {
        M('poster:exists');
        if (p.classList.contains('sg-modal-poster--fading')) M('poster:fading-start');
      } else if (window.__T['poster:fading-start'] !== undefined) {
        M('poster:gone');
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  };
  if (document.documentElement) boot(); else window.addEventListener('DOMContentLoaded', boot);
  // 4) iframe 内四层相位（__wbPhase 一存在就带 phase:'off' 初值 ⇒ 判「在跑」必须 !=='off'）
  const iv = setInterval(() => {
    const p = window.__wbPhase;
    if (!p) return;
    if (p.phase && p.phase !== 'off') M('phase:' + p.phase);
    if (typeof p.revealK === 'number' && p.revealK > 0.02) M('revealK>0.02');
  }, 16);
  setTimeout(() => clearInterval(iv), 180000);
});

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(2500);

  console.log('\n=== [S1] 冷启动：点卡片 → 图案出画面（毫秒，相对点卡片瞬间）===');
  // t0 = 点卡片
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

  // 等海报纸彻底消失
  for (let i = 0; i < 60; i++) {
    const gone = await page.evaluate(() => !document.querySelector('.sg-modal-poster'));
    if (gone) break;
    await sleep(250);
  }
  const T1 = await page.evaluate(() => window.__T);
  const t0 = T1['t:click'] || 0;
  const rel = (k) => (T1[k] === undefined ? null : Math.round(T1[k] - t0));
  const rows = [
    ['点卡片', rel('t:click')],
    ['msg:viewer-loaded', rel('msg:viewer-loaded')],
    ['msg:viewer:first-frame', rel('msg:viewer:first-frame')],
    ['poster:fading-start', rel('poster:fading-start')],
    ['poster:gone', rel('poster:gone')],
    ['send:restore-camera', rel('send:restore-camera')],
    ['phase:!=off（四层开跑）', rel('phase:off', 0)],
    ['revealK>0.02', null],
  ];
  for (const [k, v] of rows) {
    if (k === 'phase:!=off（四层开跑）') { const vv = await page.evaluate(() => Object.keys(window.__T).filter((x) => x.startsWith('phase:')).map((x) => [x, Math.round(window.__T[x] - window.__T['t:click'])])); say(k, vv); continue; }
    if (k === 'revealK>0.02') { const vv = await page.evaluate(() => window.__T['revealK>0.02'] === undefined ? null : Math.round(window.__T['revealK>0.02'] - window.__T['t:click'])); say(k, vv); continue; }
    say(k, v);
  }
  say('四层相位（相对点卡片）', await page.evaluate(() => {
    const k = window.__T['t:click'];
    return Object.keys(window.__T).filter((x) => /^phase:/.test(x)).map((x) => `${x}@${Math.round(window.__T[x] - k)}ms`);
  }));
  say('当前四层状态', await frame.evaluate(() => (window.__wbPhase ? { phase: window.__wbPhase.phase, k: +window.__wbPhase.revealK.toFixed(3) } : null)));

  console.log('\n=== [S2] 切图案：点模板 → 画面多久真的变（像素级）===');
  // 打开面板
  await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.getElementById('wb-fx-btn');
    if (b) b.click();
  });
  await sleep(800);
  const ifRect = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { left: r.left, top: r.top, w: r.width, h: r.height };
  });
  say('iframe 尺寸', ifRect);
  const ifr = await frame.evaluate((fr0) => {
    const cur = window.__wbStrategiesState ? window.__wbStrategiesState().strategy : null;
    const b = [...document.querySelectorAll('#wb-fx-pop button[data-fx]')].find((x) => x.dataset.fx !== cur);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { key: b.dataset.fx, x: Math.round(fr0.left + r.left + r.width / 2), y: Math.round(fr0.top + r.top + r.height / 2) };
  }, ifRect);
  say('目标模板', ifr);

  // 取一小块画面做基准（模型中心区域，避开右侧面板）
  const clip = { x: Math.round(ifRect.left + ifRect.w * 0.35), y: Math.round(ifRect.top + ifRect.h * 0.35), width: 240, height: 180 };
  const shot = async () => PNG.sync.read(await page.screenshot({ clip, type: 'png' }));
  const diff = (a, b) => {
    let s = 0;
    for (let i = 0; i < a.data.length; i += 4) s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    return Math.round(s / (a.data.length / 4 * 3));
  };
  const base = await shot();
  const phase0 = await frame.evaluate(() => window.__wbPhase && window.__wbPhase.phase);

  const tClick = Date.now();
  if (ifr) await page.mouse.click(ifr.x, ifr.y);
  const results = [];
  let phaseHit = null;
  for (let i = 0; i < 26; i++) {
    const el = Date.now() - tClick;
    const ph = await frame.evaluate(() => window.__wbPhase && window.__wbPhase.phase).catch(() => null);
    if (!phaseHit && ph && ph !== phase0) phaseHit = { t: el, from: phase0, to: ph };
    try {
      const d = diff(base, await shot());
      results.push({ t: el, d });
      if (d > 6) { results.push({ t: el, d, first: true }); break; }
    } catch (e) { results.push({ t: el, d: 'shot-fail' }); if (i > 4) break; }
    await sleep(60);
  }
  say('相位变化', phaseHit);
  const firstBig = results.find((r) => typeof r.d === 'number' && r.d > 6);
  say('像素明显变化（>6）', firstBig ? firstBig.t + 'ms' : '未在 1.5s 内出现（❌ 切图案无观感）');
  say('逐帧像素差', results.map((r) => `${r.t}:${r.d}`).join(' '));
  say('四层当前', await frame.evaluate(() => (window.__wbPhase ? { phase: window.__wbPhase.phase, k: +window.__wbPhase.revealK.toFixed(3) } : null)));
  say('pageerror', errs.length ? errs : '无');
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
