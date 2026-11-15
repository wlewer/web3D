/**
 * _diag_dust2.mjs —— 「L1 微尘没生效」渲染终审（只读取证）
 *  ① 导出编译产物里含 initCorner 的主 VS 全文（最终组装 GLSL）→ 人工核对尘埃坡道与
 *     modifySplatRotationScale 的相对位置/函数体（是否覆盖 scale）。
 *  ② L1 plateau 上 setProgress(0) 像素对照：证明闸门（⇒ m14 GLSL 路径）真的控制本模型可见像素。
 *  ③ 读回 __wbReveal.state() 与 __wbPhase，确认 pushUniform 输入。
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '曾侯乙编钟';
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');

const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
await page.addInitScript(() => {
  try {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        attrs = (attrs && typeof attrs === 'object') ? attrs : {};
        attrs.preserveDrawingBuffer = true;
      }
      return orig.call(this, type, attrs);
    };
  } catch (e) { }
});
await page.addInitScript(() => {
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (!proto.__wbSsHooked) {
        const orig = proto.shaderSource;
        proto.shaderSource = function (sh, src) {
          try {
            const w = window;
            if (!w.__wbGLSL) w.__wbGLSL = [];
            if (typeof src === 'string' && w.__wbGLSL.length < 400) w.__wbGLSL.push(src);
          } catch (e) { }
          return orig.call(this, sh, src);
        };
        proto.__wbSsHooked = true;
      }
    }
  } catch (e) { }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);
let clicked = false;
for (let i = 0; i < 25 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => { });
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => { });
    clicked = true; break;
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片'); await b.close(); process.exit(2); }
const T0 = Date.now();
await page.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (el) { el.style.transition = 'none'; el.style.opacity = '0'; el.style.pointerEvents = 'none'; }
});

const readState = () => page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow;
  let rev = null, ph = null;
  try { rev = w.__wbReveal ? w.__wbReveal.state() : null; ph = w.__wbPhase || null; } catch { }
  const rc = fr && fr.getBoundingClientRect();
  let canvasInParent = null;
  try {
    const cs = fr.contentDocument ? [...fr.contentDocument.querySelectorAll('canvas')] : [];
    let big = null, ba = -1;
    for (const c of cs) { const r = c.getBoundingClientRect(); const a = r.width * r.height; if (a > ba) { ba = a; big = c; } }
    if (big) { const r = big.getBoundingClientRect(); canvasInParent = { x: Math.round(rc.x + r.x), y: Math.round(rc.y + r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
  } catch { }
  return {
    phase: ph ? ph.phase : null, skelScale: ph ? ph.skelScale : null,
    revCount: rev ? rev.count : null, revRevealK: rev ? rev.revealK : null, manual: rev ? rev.manual : null,
    canvasInParent,
    glslN: w.__wbGLSL ? w.__wbGLSL.length : 0,
  };
});

async function shot(label, r) {
  const f = `${DIR}/${TAG}-2-${label}.png`;
  await page.screenshot({ path: f });
  const png = PNG.sync.read(await readFile(f));
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(png.width, r.x + r.w), y1 = Math.min(png.height, r.y + r.h);
  let lit = 0, n = 0, sum = 0;
  for (let yy = y0; yy < y1; yy += 2) for (let xx = x0; xx < x1; xx += 2) {
    const i = (png.width * yy + xx) << 2;
    const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
    n++; sum += l; if (l > 12) lit++;
  }
  return { litRatio: +(lit / n).toFixed(4), meanLuma: +(sum / n).toFixed(1), file: f };
}

// 等 L1 plateau
let st = null;
for (let s = 0; s < 70 * 5; s++) {
  st = await readState();
  const ss = Number(st.skelScale);
  if (st.phase === 'L1' && st.revCount && st.revRevealK / st.revCount > 0.3 && Math.abs(ss - 0.05) < 0.015) break;
  await page.waitForTimeout(120);
}
if (!st || st.phase !== 'L1') { console.log('❌ 未进 L1 plateau'); await b.close(); process.exit(4); }
console.log(`+${Date.now() - T0}ms L1 plateau: skelScale=${st.skelScale} revealK=${st.revRevealK}/${st.revCount} manual=${st.manual}`);

const r = st.canvasInParent;
const a = await shot('gate_open', r);
console.log(`  闸门开(reveal=0.35): lit=${a.litRatio} luma=${a.meanLuma}`);

// setProgress(0) —— 闸门关
await page.evaluate(() => {
  const fr = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  fr.contentWindow.__wbReveal.setProgress(0);
});
await page.waitForTimeout(900);
const st2 = await readState();
const bpx = await shot('gate_closed', r);
console.log(`  闸门关(setProgress(0), manual=${st2.manual}): lit=${bpx.litRatio} luma=${bpx.meanLuma}`);
await page.evaluate(() => {
  const fr = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  fr.contentWindow.__wbReveal.auto();
});

// 导出主 VS
const dumped = await page.evaluate(() => {
  const fr = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  const arr = (fr && fr.contentWindow && fr.contentWindow.__wbGLSL) || [];
  const mains = arr.filter(s => s.indexOf('initCorner') >= 0);
  return { count: arr.length, mains };
});
for (let i = 0; i < dumped.mains.length; i++) {
  await writeFile(`${DIR}/${TAG}-mainVS-${i}.glsl`, dumped.mains[i], 'utf8');
}
console.log(`\n导出主 VS ${dumped.mains.length}/${dumped.count} 个 → ${DIR}/${TAG}-mainVS-*.glsl`);
await b.close();
