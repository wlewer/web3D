/**
 * _probe-fx-click3.mjs —— 决定性取证
 *   Q1：终态稳定后，鼠标拖动是否**真的**让画面动了（不只是推了 restore-camera）
 *   Q2：点模板按钮的**成功率**（同一按钮连点 N 次），每次同时记录
 *       命中栈 / 洞是否覆盖该点 / inPanelZone 手算 / iframe 收到 click / strategy
 *
 * 用法：node scripts/_probe-fx-click3.mjs
 */
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.workbuddy', 'tmp-probe');
const BASE = process.env.BASE || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (k, v) => console.log(`  ${k.padEnd(24)} = ${typeof v === 'object' ? JSON.stringify(v) : v}`);

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, hasTouch: false });
const page = await ctx.newPage();

try {
  await page.goto(BASE + '/showcase', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  const nCard = await page.evaluate(() => document.querySelectorAll('.showcase-card').length);
  say('卡片数', nCard);
  await page.evaluate(() => {
    const cs = [...document.querySelectorAll('.showcase-card')];
    const pick = cs.find((c) => /SPZ|PLY/i.test(c.textContent || '')) || cs[0];
    if (pick) pick.click();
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
  say('frame url', frame.url().slice(-40));

  console.log('\n=== [Q1] 等四层终态（软渲染很慢，给足超时）===');
  const reached = await frame.waitForFunction(() => window.__wbPhase && window.__wbPhase.phase === 'L4', { timeout: 300000 })
    .then(() => true).catch(() => false);
  say('到达 L4 终态', reached);
  await sleep(2500);

  // 引擎侧是否真的把相机动了 —— 直接问引擎（m12 有 viewer 吗？用 postMessage 自问 + 广播）
  await frame.evaluate(() => {
    window.__rc = [];
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'restore-camera' && e.data.content) {
        window.__rc.push((e.data.content.position || []).map((v) => Math.round(v * 100) / 100));
      }
    });
  });

  console.log('\n=== [Q1b] 终态下拖动 ⇒ 画面像素级是否变化 ===');
  const center = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  const clip = { x: 200, y: 200, width: 900, height: 500 };
  const shotA = await page.screenshot({ clip });
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(center.x - i * 20, center.y + i * 4); await sleep(40); }
  await page.mouse.up();
  await sleep(1200);
  const shotB = await page.screenshot({ clip });
  const rcN = await frame.evaluate(() => window.__rc.length);
  const lastP = await frame.evaluate(() => window.__rc[window.__rc.length - 1] || null);
  say('restore-camera 次数', rcN);
  say('最后推送机位', lastP);
  say('画面字节', { a: shotA.length, b: shotB.length, 相同: shotA.equals(shotB) });

  console.log('\n=== [Q2] 点模板：连点 6 次，逐次记录判据 ===');
  // 打开 pop
  const btnPage = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const b = f.contentDocument.querySelector('#wb-fx-panel #wb-fx-btn');
    if (!b) return null;
    const r = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
    return { x: Math.round(fr.left + r.left + r.width / 2), y: Math.round(fr.top + r.top + r.height / 2) };
  });
  if (btnPage) { await page.mouse.click(btnPage.x, btnPage.y); await sleep(700); }

  const keys = await frame.evaluate(() => [...document.querySelectorAll('#wb-fx-pop button[data-fx]')].map((b) => b.dataset.fx));
  say('模板列表', keys.length + ' 个: ' + keys.slice(0, 6).join(','));

  await frame.evaluate(() => {
    window.__hits = [];
    document.addEventListener('click', () => {
      const b = (e => e.target.closest ? e.target.closest('button[data-fx]') : null)(window.event || {});
      window.__hits.push(1);
    }, true);
  });

  let okCount = 0;
  for (let i = 0; i < 6; i++) {
    const info = await page.evaluate((k) => {
      const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
      const d = f.contentDocument;
      const b = d.querySelector('#wb-fx-pop button[data-fx="' + k + '"]');
      if (!b) return null;
      const br = b.getBoundingClientRect(); const fr = f.getBoundingClientRect();
      const px = Math.round(fr.left + br.left + br.width / 2);
      const py = Math.round(fr.top + br.top + br.height / 2);
      const stack = document.elementsFromPoint(px, py).slice(0, 3).map((e) => e.tagName + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : ''));
      // 洞是否覆盖该点（复算 clip 多边形，evenodd）
      const host = [...document.querySelectorAll('div')].find((x2) => {
        const z = Number(getComputedStyle(x2).zIndex) || 0;
        const cs2 = getComputedStyle(x2); const r = x2.getBoundingClientRect();
        return z >= 30 && z <= 60 && cs2.pointerEvents === 'auto' && r.width > 300;
      });
      const clipStr = host ? getComputedStyle(host).clipPath : '';
      const hostR = host ? host.getBoundingClientRect() : null;
      let holeHit = null;
      if (clipStr.startsWith('polygon') && hostR) {
        const nums = clipStr.replace(/polygon\((evenodd\s*,?\s*)?/, '').match(/-?[\d.]+px\s+-?[\d.]+px/g) || [];
        const pts = nums.map((s) => s.replace('px', '').split(/\s+/).map(Number));
        let inside = false;
        for (let i2 = 0, j = pts.length - 1; i2 < pts.length; j = i2++) {
          const [xi, yi] = pts[i2], [xj, yj] = pts[j];
          const cross = ((xi - px) * (yj - py) - (xj - px) * (yi - py)) < 0;
          if (cross !== (((xi - px) * (yj - py) - (xj - px) * (yi - py)) < 0)) inside = !inside;
        }
        const localX = px - hostR.left, localY = py - hostR.top;
        let ins = false;
        for (let i2 = 0, j = pts.length - 1; i2 < pts.length; j = i2++) {
          const [xi, yi] = pts[i2], [xj, yj] = pts[j];
          if (((yi > localY) !== (yj > localY)) &&
              (localX < (xj - xi) * (localY - yi) / (yj - yi) + xi)) ins = !ins;
        }
        holeHit = ins;
      }
      // inPanelZone 手算
      let inZone = false;
      for (const id of ['wb-fx-panel', 'wb-fx-pop']) {
        const el = d.getElementById(id); if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        if (px >= fr.left + r.left - 6 && px <= fr.left + r.right + 6 && py >= fr.top + r.top - 6 && py <= fr.top + r.bottom + 6) inZone = true;
      }
      return { key: k, px, py, stack, holeHit, inZone };
    }, keys[(i * 3) % keys.length]);

    if (!info) continue;
    const k = keys[(i * 3) % keys.length];
    const h0 = await frame.evaluate(() => window.__hits.length);
    const s0 = await frame.evaluate(() => window.__wbStrategiesState && window.__wbStrategiesState().strategy);
    await page.mouse.click(info.px, info.py);
    await sleep(1600);
    const h1 = await frame.evaluate(() => window.__hits.length);
    const s1 = await frame.evaluate(() => window.__wbStrategiesState && window.__wbStrategiesState().strategy);
    // ★ 关键：strategy 变了 ≠ 画面变了（红线：机制生效≠体验达标）。终态下做像素级 diff
    const pBefore = await page.screenshot({ clip });
    await sleep(1800);
    const pAfter = await page.screenshot({ clip });
    const phase = await frame.evaluate(() => window.__wbPhase && window.__wbPhase.phase);
    const changed = s1 === k;
    const pix = pBefore.equals(pAfter) ? '画面未变' : '画面变';
    if (changed) okCount++;
    console.log(`  #${i + 1} ${String(k).padEnd(10)} 点(${info.px},${info.py}) 栈=${info.stack[0]} 洞=${info.holeHit} zone=${info.inZone} click+${h1 - h0} strategy ${s0}→${s1} phase=${phase} ${changed ? '配置✅' : '配置❌'} ${pix}${phase !== 'L4' ? '（非终态，像素差含四层推进）' : ''}`);
    await sleep(400);
  }
  say(`点模板成功率`, `${okCount}/6`);

  console.log('\n=== [Q3] 裸双击 ⇒ 是否复位（视觉可感？）===');
  const c2 = await page.evaluate(() => {
    const f = [...document.querySelectorAll('iframe')].find((x) => /supersplat-viewer26/.test(x.src || ''));
    const r = f.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  });
  const d0 = await page.screenshot({ clip });
  await page.mouse.click(c2.x, c2.y); await sleep(400);
  await page.mouse.click(c2.x, c2.y); await sleep(1500);
  const d1 = await page.screenshot({ clip });
  say('裸双击前后画面', { 相同: d0.equals(d1) });
  writeFileSync(join(OUT, 'q3-before.png'), d0);
  writeFileSync(join(OUT, 'q3-after.png'), d1);
} catch (e) {
  console.error('探针异常：', e.message);
} finally {
  await browser.close();
}
