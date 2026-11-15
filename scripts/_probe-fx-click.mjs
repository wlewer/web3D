/**
 * _probe-fx-click.mjs —— 「点图案按钮为什么没效果」精确定位
 *
 * 上一轮 _probe-desktop-input.mjs 已复现：点 #wb-fx-pop 的模板按钮之后
 *   __wbStrategiesState().strategy 不变（radial→radial）。
 * 本轮只回答一个问题：**这次点击到底停在哪一环**。
 *
 * 链路（候选断点，逐环取证）：
 *   父页真实鼠标 → 父页手势层(z=36)
 *     ├─ 路径 A：clip-path 洞生效 ⇒ 穿透进 iframe（命中栈栈顶=IFRAME）
 *     ├─ 路径 B：洞失效 + inPanelZone ⇒ 转发合成 click 进 iframe（iframe 内收到 click）
 *     └─ 路径 C：两边都不中 ⇒ 被当成相机拖拽吃掉（用户看到"点了没反应"）
 *   → iframe 内 pop 的 click 委托 → closest('button[data-fx]') → apply(key)
 *     → __wbStrategiesSetStrategy → __wbOrderTexRebuild → m15.replay()
 *
 * 用法：node scripts/_probe-fx-click.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.workbuddy', 'tmp-probe');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(26)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();
const clog = [];
page.on('console', (m) => { const t = m.text(); if (/wb-fx|wbStrategies|iframeCameraProxy/i.test(t)) clog.push(t.slice(0, 200)); });

try {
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

  // 等四层走完（终态稳定后再测「点击前后」，避免四层推进伪造 diff）
  await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 240000 }).catch(() => {});
  say('四层终态', await frame.evaluate(() => window.__wbPhase && { phase: window.__wbPhase.phase, k: Math.round(window.__wbPhase.revealK * 100) / 100 }));
  await sleep(1500);

  console.log('\n=== [A] 手势层（z=36）几何与 clip 洞 ===');
  const geo = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const fr = f.getBoundingClientRect();
    // 手势层：z 在 30~60、覆盖大面、pointerEvents=auto 的 DIV
    const host = [...document.querySelectorAll('div')].find((d) => {
      const z = Number(getComputedStyle(d).zIndex) || 0;
      const cs = getComputedStyle(d);
      const r = d.getBoundingClientRect();
      return z >= 30 && z <= 60 && cs.pointerEvents === 'auto' && r.width > 300 && r.height > 300;
    });
    const hr = host ? host.getBoundingClientRect() : null;
    const cs = host ? getComputedStyle(host) : null;
    // 面板与弹窗（iframe 文档内）
    const d = f.contentDocument;
    const panel = d.getElementById('wb-fx-panel');
    const pop = d.getElementById('wb-fx-pop');
    const rel = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
    return {
      iframePage: { l: Math.round(fr.left), t: Math.round(fr.top), w: Math.round(fr.width), h: Math.round(fr.height) },
      host: host ? { z: cs.zIndex, pe: cs.pointerEvents, rect: { l: Math.round(hr.left), t: Math.round(hr.top), w: Math.round(hr.width), h: Math.round(hr.height) }, clipLen: (cs.clipPath || '').length, clip: (cs.clipPath || '').slice(0, 120) } : null,
      panelIframe: rel(panel),
      popIframe: rel(pop),
    };
  });
  say('iframe 页面坐标', geo.iframePage);
  say('手势层', geo.host);
  say('panel rect(iframe内)', geo.panelIframe);
  say('pop rect(iframe内)', geo.popIframe);

  console.log('\n=== [B] 打开 pop（点 #wb-fx-btn）后洞是否跟着更新 ===');
  const btnPage = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.querySelector('#wb-fx-panel #wb-fx-btn');
    if (!b) return null;
    const r = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });
  await page.mouse.click(btnPage.x, btnPage.y);
  await sleep(700);
  const afterOpen = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const d = f.contentDocument;
    const pop = d.getElementById('wb-fx-pop');
    const host = [...document.querySelectorAll('div')].find((x2) => {
      const z = Number(getComputedStyle(x2).zIndex) || 0;
      const cs = getComputedStyle(x2); const r = x2.getBoundingClientRect();
      return z >= 30 && z <= 60 && cs.pointerEvents === 'auto' && r.width > 300 && r.height > 300;
    });
    const r = pop.getBoundingClientRect();
    return {
      popOpen: pop.classList.contains('wb-fx-open'),
      popRect: { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      clip: host ? (getComputedStyle(host).clipPath || '').slice(0, 200) : null,
    };
  });
  say('pop 展开', afterOpen.popOpen);
  say('pop rect', afterOpen.popRect);
  say('手势层 clipPath', afterOpen.clip);

  console.log('\n=== [C] 目标按钮：命中栈 + 手动复算 inPanelZone + iframe 内 elementFromPoint ===');
  const tgt = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const d = f.contentDocument;
    const cur = (window.__wbStrategiesState && window.__wbStrategiesState().strategy) || '';
    const btns = [...d.querySelectorAll('#wb-fx-pop button[data-fx]')];
    const pick = btns.find((b) => b.dataset.fx !== cur) || btns[0];
    const br = pick.getBoundingClientRect();
    const fr = f.getBoundingClientRect();
    const px = Math.round(fr.left + br.left + br.width / 2);
    const py = Math.round(fr.top + br.top + br.height / 2);
    const stack = document.elementsFromPoint(px, py).slice(0, 4).map((e) => e.tagName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : ''));
    // 手动复算 inPanelZone（与 iframeCameraProxy.panelRects 同公式）
    const pad = 6;
    let inZone = false;
    for (const id of ['wb-fx-panel', 'wb-fx-pop']) {
      const el = d.getElementById(id); if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const x0 = fr.left + r.left - pad, x1 = fr.left + r.right + pad;
      const y0 = fr.top + r.top - pad, y1 = fr.top + r.bottom + pad;
      if (px >= x0 && px <= x1 && py >= y0 && py <= y1) inZone = true;
    }
    // iframe 内 elementFromPoint 能不能找到按钮
    const lx = px - fr.left, ly = py - fr.top;
    const inner = d.elementFromPoint(lx, ly);
    return {
      key: pick.dataset.fx, cur, px, py, stack, inZone,
      lx, ly,
      innerTag: inner ? inner.tagName + (inner.id ? '#' + inner.id : '') : null,
      innerIsBtn: !!(inner && inner.closest && inner.closest('button[data-fx]')),
    };
  });
  say('目标按钮', { key: tgt.key, cur: tgt.cur, page: [tgt.px, tgt.py] });
  say('命中栈(父页)', tgt.stack);
  say('inPanelZone(手算)', tgt.inZone);
  say('iframe内命中', { tag: tgt.innerTag, 能找到按钮: tgt.innerIsBtn });

  console.log('\n=== [D] 点下去：iframe 里到底收到没有 ===');
  await frame.evaluate(() => {
    window.__hits = [];
    document.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('button[data-fx]') : null;
      window.__hits.push({ t: e.target.tagName + (e.target.id ? '#' + e.target.id : ''), btn: b ? b.dataset.fx : null });
    }, true);
    window.__setCalls = [];
    const orig = window.__wbStrategiesSetStrategy;
    if (orig) {
      window.__wbStrategiesSetStrategy = function (k, o) {
        window.__setCalls.push(k);
        try { return orig.call(this, k, o); } catch (e) { window.__setCalls.push('ERR:' + e.message); throw e; }
      };
    }
  });
  const hit0 = await frame.evaluate(() => window.__hits.length);
  await page.mouse.click(tgt.px, tgt.py);
  await sleep(2200);
  const res = await frame.evaluate(() => ({
    hits: window.__hits.slice(-4),
    setCalls: window.__setCalls.slice(-3),
    strategy: window.__wbStrategiesState ? window.__wbStrategiesState().strategy : '',
    err: window.__wbStrategiesState ? window.__wbStrategiesState().error : '',
  }));
  say('iframe 收到 click 次数', res.hits.length - hit0);
  say('收到的 click', res.hits);
  say('SetStrategy 调用', res.setCalls);
  say('最终 strategy', { now: res.strategy, want: tgt.key, 生效: res.strategy === tgt.key });
  say('error', res.err);
  writeFileSync(join(OUT, 'fx-click-log.txt'), clog.join('\n'));

  console.log('\n=== [E] 控制台尾 ===');
  for (const l of clog.slice(-10)) console.log('   · ' + l);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
