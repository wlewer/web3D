/**
 * 编辑器「布局填充」取证探针（2026-10-29）
 * ============================================================================
 * 目的：把"右栏/工具栏填得满不满、空在哪"变成数字，而不是肉眼印象。
 * 每个选中态打印：
 *   · 三栏几何（宽/高）与画布占比
 *   · 右栏内容块逐块高度（深度 0..4，跳过绝对定位）+ 最低内容底边 + 尾部死区
 *   · 右栏是否溢出滚动（scrollHeight vs clientHeight）
 *   · 页签宽度清单（判「7 个页签挤不挤得下」）
 *   · 顶部工具条主行/选项行高度与横向溢出
 * 只读：只做「选中」这一 UI 动作，不写文档、不改场景。
 *
 * 用法：node tests/_layout_fill_probe.mjs
 *      VP=1440x900 node tests/_layout_fill_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const [VW, VH] = (process.env.VP || '1680x950').split('x').map(Number);
const OUT = 'D:/HBuilderProjects/web3D/outputs/_probe/layout';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) { await page.waitForTimeout(500); if (!page.url().includes('/admin/login')) break; }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
await page.waitForSelector('.sc-root', { timeout: 60000 });
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(4000);

const measure = (sel) => page.evaluate(([rootSel]) => {
  const px = (v) => (Number.isFinite(v) ? Math.round(v) : null);
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: px(r.x), y: px(r.y), w: px(r.width), h: px(r.height), bottom: px(r.bottom) };
  };
  const clsOf = (el) => {
    const c = typeof el.className === 'string' ? el.className : String(el.className?.baseVal ?? '');
    const pick = c.split(/\s+/).find((x) => x.startsWith('sc-')) || c.split(/\s+/)[0] || el.tagName.toLowerCase();
    return pick.slice(0, 28);
  };
  const root = document.querySelector(rootSel);
  if (!root) return { missing: rootSel };
  const cs = getComputedStyle(root);
  const rows = [];
  const walk = (el, depth) => {
    if (depth > 4) return;
    for (const k of Array.from(el.children)) {
      const s = getComputedStyle(k);
      if (s.position === 'absolute' || s.position === 'fixed' || s.display === 'none') continue;
      const r = k.getBoundingClientRect();
      if (r.height <= 0) continue;
      rows.push({
        d: depth, cls: clsOf(k), h: px(r.height), top: px(r.top), bottom: px(r.bottom),
        mt: px(parseFloat(s.marginTop) || 0), mb: px(parseFloat(s.marginBottom) || 0),
        gap: px(parseFloat(s.gap) || 0), kids: k.children.length,
        txt: (k.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 16),
      });
      walk(k, depth + 1);
    }
  };
  walk(root, 0);
  const rr = root.getBoundingClientRect();
  const contentBottom = rows.length ? Math.max(...rows.map((x) => x.bottom)) : px(rr.top);
  const cols = ['.sc-col--left', '.sc-col--center', '.sc-col--right'].map((c) => {
    const el = document.querySelector(c);
    return el ? { sel: c, ...rectOf(el) } : { sel: c, missing: true };
  });
  const tbMain = document.querySelector('.sc-toolbar__main');
  const tbOpt = document.querySelector('.sc-toolbar__options');
  const toolbar = document.querySelector('.sc-toolbar');
  const tabs = Array.from(document.querySelectorAll('.sc-col--right .ant-tabs-tab'))
    .map((t) => `${(t.textContent || '').replace(/\s+/g, '').slice(0, 6)}:${px(t.getBoundingClientRect().width)}`);
  return {
    root: { ...rectOf(root), padTop: cs.paddingTop, padBottom: cs.paddingBottom, overflowY: cs.overflowY,
      scrollH: px(root.scrollHeight), clientH: px(root.clientHeight) },
    contentBottom,
    voidPx: px(rr.bottom - contentBottom),
    cols,
    tabs,
    toolbar: toolbar
      ? { ...rectOf(toolbar), mainScrollX: tbMain ? tbMain.scrollWidth - tbMain.clientWidth : null,
        mainH: tbMain ? px(tbMain.getBoundingClientRect().height) : null,
        optH: tbOpt ? px(tbOpt.getBoundingClientRect().height) : null }
      : null,
    rows,
  };
}, [sel]);

const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {});

const states = [];
const dumpState = async (name, sel) => {
  await page.waitForTimeout(700);
  const m = await measure(sel);
  const leafSum = m.rows
    .filter((r) => r.d === 0)
    .reduce((a, b) => a + b.h + b.mt + b.mb, 0);
  const line = {
    state: name,
    rightBody: { w: m.root.w, h: m.root.h, scrollH: m.root.scrollH, clientH: m.root.clientH, overflow: m.root.scrollH > m.root.clientH + 2, overflowY: m.root.overflowY },
    depth0SumH: leafSum,
    voidPx: m.voidPx,
    voidPct: m.root.h ? +((m.voidPx / m.root.h) * 100).toFixed(1) : null,
    cols: m.cols.map((c) => `${c.sel.split('--')[1]}:${c.w}x${c.h}`),
    canvasSharePct: m.cols[1] && m.cols[1].w ? +((m.cols[1].w / VW) * 100).toFixed(1) : null,
    tabs: m.tabs,
    toolbar: m.toolbar,
    rows: m.rows.map((r) => `${'  '.repeat(r.d)}${r.cls} h=${r.h} top=${r.top} bot=${r.bottom} mt=${r.mt} mb=${r.mb} gap=${r.gap} kids=${r.kids} "${r.txt}"`),
  };
  states.push(line);
  console.log(`STATE ${name} ${JSON.stringify(line, null, 1)}`);
  await shot(name);
};

await dumpState('01-room', '.sc-col--right .sc-col__body');
const instRow = page.locator('.sc-institem__main').first();
if (await instRow.count()) { await instRow.click({ timeout: 8000 }).catch(() => {}); await dumpState('02-instance', '.sc-col--right .sc-col__body'); }
else console.log('SKIP 02-instance: 左栏无商品行');
const objRow = page.locator('.sc-objitem__main').first();
if (await objRow.count()) { await objRow.click({ timeout: 8000 }).catch(() => {}); await dumpState('03-object', '.sc-col--right .sc-col__body'); }
else console.log('SKIP 03-object: 左栏无场景对象行');
const noteItem = page.locator('.sc-note-item').first();
if (await noteItem.count()) { await noteItem.click({ timeout: 8000 }).catch(() => {}); await dumpState('04-note', '.sc-col--right .sc-col__body'); }
else console.log('SKIP 04-note: 当前无展签条目');
console.log('LEFTCOL ' + JSON.stringify(await measure('.sc-col--left .sc-col__body'), null, 1));

// 出画实态：绘制缓冲 vs CSS 尺寸（真分辨率）、泼溅点数（是否被削减）、锐化强度
console.log('RENDER ' + JSON.stringify(await page.evaluate(() => {
  const out = { err: null };
  try {
    const c = document.querySelector('.sc-col--center canvas');
    const sp = window.__editorSpark;
    const scene = sp?.parent;
    let mesh = null;
    if (scene) scene.traverse((o) => { if (o.numSplats !== undefined && (!mesh || o.numSplats > mesh.numSplats)) mesh = o; });
    Object.assign(out, {
      canvasCss: c ? [c.clientWidth, c.clientHeight] : null,
      drawingBuffer: c ? [c.width, c.height] : null,
      devicePixelRatio: window.devicePixelRatio,
      dprUsed: c && c.clientWidth ? +(c.width / c.clientWidth).toFixed(3) : null,
      sparkNumSplats: sp?.numSplats ?? null,
      sparkVisibleSplats: sp?.visibleSplats ?? null,
      meshNumSplats: mesh?.numSplats ?? null,
      meshLodSplatCount: mesh?.lodSplatCount ?? null,
      meshAutoLod: mesh?.autoLod ?? null,
      sparkMaxStdDev: sp?.maxStdDev ?? null,
      sparkBlurAmount: sp?.blurAmount ?? null,
      sparkMaxPixelRadius: sp?.maxPixelRadius ?? null,
      sparkMinSortMs: sp?.minSortIntervalMs ?? null,
      sparkRenderScale: sp?.renderScale ?? null,
    });
  } catch (e) { out.err = String(e && e.message || e).slice(0, 160); }
  return out;
})));

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(states, null, 1));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
await browser.close();
console.log('WROTE', `${OUT}/report.json`);
