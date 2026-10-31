/**
 * ★ showcase 交互取证探针 v2（2026-10-04）
 * v1 结论：面板 handler 正常（el.click 可开/可切策略），但真实坐标点击被父层无名 DIV 拦截。
 * v2 细化：dump modal 全部子层（rect/pe/z/class+祖先链）、等四层终态后再做相机 diff。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 30000 });
  await sleep(1500);
  const name = process.env.CARD_NAME;
  if (name) await page.getByText(name, { exact: false }).first().click();
  else await page.locator('.showcase-card').first().click();
  console.log('[1] 已点卡片');
  for (let i = 0; i < 150; i += 1) {
    await sleep(1000);
    const gone = await page.evaluate(() => {
      const p = document.querySelector('.sg-modal-poster');
      return !p || p.classList.contains('sg-modal-poster--fading');
    });
    if (gone) { console.log(`[2] 海报淡出 @${i + 1}s`); break; }
  }
  // 等四层终态（revealK===count，避免填充期像素变化污染 diff）
  const frame = page.frames().find((f) => f.url().includes('supersplat-viewer26'));
  for (let i = 0; i < 120; i += 1) {
    const done = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state().done).catch(() => false);
    if (done) { console.log(`[3] 四层终态 @+${i + 1}s`); break; }
    await sleep(1000);
  }
  await sleep(2000);

  // ── G1：modal 全子层 dump ────────────────────────────────────────
  const g1 = await page.evaluate(() => {
    const modal = document.querySelector('.sg-modal-viewer');
    if (!modal) return { err: 'no-modal' };
    const mr = modal.getBoundingClientRect();
    const rows = [];
    for (const el of modal.children) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      rows.push({
        tag: el.tagName, cls: String(el.className).slice(0, 40), pe: cs.pointerEvents, z: cs.zIndex,
        rect: `x=${Math.round(r.x)} y=${Math.round(r.y)} w=${Math.round(r.width)} h=${Math.round(r.height)}`,
        stylePe: el.style.pointerEvents || '(unset)',
      });
    }
    // modal 中心 & 面板按钮位置的完整命中栈，含祖先链
    function chain(el) {
      const out = [];
      let cur = el, n = 0;
      while (cur && n < 6) {
        out.push(`<${cur.tagName} class="${String(cur.className && cur.className.baseVal === undefined ? cur.className : '').slice(0, 40)}" pe=${getComputedStyle(cur).pointerEvents} z=${getComputedStyle(cur).zIndex}>`);
        cur = cur.parentElement; n += 1;
      }
      return out.join(' ← ');
    }
    const cx = mr.left + mr.width / 2, cy = mr.top + mr.height / 2;
    const atCenter = document.elementsFromPoint(cx, cy).slice(0, 3).map(chain);
    return { modalRect: `x=${Math.round(mr.x)} y=${Math.round(mr.y)} w=${Math.round(mr.width)} h=${Math.round(mr.height)}`, rows, cx, cy, atCenter };
  });
  console.log('\n════ G1 modal 子层 ════');
  console.log(`  modal rect: ${g1.modalRect}`);
  (g1.rows || []).forEach((r, i) => console.log(`  ${i}: <${r.tag} "${r.cls}"> pe=${r.pe}(inline:${r.stylePe}) z=${r.z} ${r.rect}`));
  console.log('  中心命中栈（含祖先链）:');
  (g1.atCenter || []).forEach((x, i) => console.log(`    ${i}: ${x}`));

  // ── G2：面板按钮真实点击 + 命中者身份 ────────────────────────────
  const panel = await frame.evaluate(() => {
    const btn = document.getElementById('wb-fx-btn');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  if (panel) {
    const ifr = await page.locator('iframe.sg-modal-iframe').boundingBox();
    const px = (ifr ? ifr.x : 0) + panel.x, py = (ifr ? ifr.y : 0) + panel.y;
    const hit = await page.evaluate(([x, y]) => {
      const el = document.elementsFromPoint(x, y)[0];
      const chain = [];
      let cur = el, n = 0;
      while (cur && n < 6) {
        chain.push(`<${cur.tagName} class="${String(cur.className && cur.className.baseVal === undefined ? cur.className : '').slice(0, 40)}" pe=${getComputedStyle(cur).pointerEvents} z=${getComputedStyle(cur).zIndex}>`);
        cur = cur.parentElement; n += 1;
      }
      return { top: el ? el.tagName : null, chain };
    }, [px, py]);
    console.log(`\n════ G2 面板按钮(${px.toFixed(0)},${py.toFixed(0)}) 命中 ════\n  ${hit.chain}`);
    await page.mouse.click(px, py);
    await sleep(600);
    const opened = await frame.evaluate(() => document.getElementById('wb-fx-pop').classList.contains('wb-fx-open'));
    console.log(`  真实点击后 pop 打开=${opened}`);
  }

  // ── G3：终态后拖拽/滚轮相机 diff（用 iframe 真实中心，读引擎相机坐标）────
  const ifrBox = await page.locator('iframe.sg-modal-iframe').boundingBox();
  const ix = ifrBox.x + ifrBox.width / 2, iy = ifrBox.y + ifrBox.height / 2;
  const camPos = () => frame.evaluate(() => {
    try {
      const app = getApplication();
      const cam = app.root.findComponents('camera')[0];
      const p = cam.entity.getPosition();
      return [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, Math.round(p.z * 100) / 100].join(',');
    } catch (e) { return 'err:' + e.message; }
  }).catch(() => 'unreachable');
  const dup = await page.evaluate(() => ({
    viewers: document.querySelectorAll('.sg-modal-viewer').length,
    z36: document.querySelectorAll('.sg-modal-viewer > div[style*="z-index: 36"]').length,
  }));
  console.log(`\n════ G0 结构 ════ .sg-modal-viewer×${dup.viewers} z36代理层×${dup.z36}`);
  const c0 = await camPos();
  const clip = { x: ix - 100, y: iy - 100, width: 200, height: 200 };
  const shot1 = await page.screenshot({ clip });
  await page.mouse.move(ix, iy);
  await page.mouse.wheel(0, -300);
  await sleep(1200);
  const c1 = await camPos();
  const shot2 = await page.screenshot({ clip });
  console.log(`════ G3 交互（iframe 中心 ${ix.toFixed(0)},${iy.toFixed(0)}）════`);
  console.log(`  wheel: 像素=${shot1.equals(shot2) ? 'IDENTICAL' : 'CHANGED'} 相机=${c0} → ${c1}`);
  await page.mouse.move(ix, iy);
  await page.mouse.down();
  await page.mouse.move(ix + 120, iy + 40, { steps: 8 });
  await page.mouse.up();
  await sleep(1200);
  const c2 = await camPos();
  const shot3 = await page.screenshot({ clip });
  console.log(`  drag:  像素=${shot1.equals(shot3) ? 'IDENTICAL' : 'CHANGED'} 相机=${c1} → ${c2}`);
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
  process.exit(1);
} finally {
  await browser.close().catch(() => {});
}
