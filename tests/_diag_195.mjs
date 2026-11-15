/**
 * _diag_195.mjs —— #195「海报退出黑屏空隙」时间线取证（只读取证，不改业务代码）
 *
 * 已知（2026-10-19）：揭幕闸门 = m15 的「首批 splat 激活(count>0) + 首个 frameend」。
 *   · octree/LOD 模型：首批 = 完整最粗 LOD ⇒ 揭幕即亮（叁月 0.978 / 日晷 0.626）
 *   · flat .sog / meta.json：首批只有几千点 ⇒ 揭幕近乎全黑（好八连 0.0013 / 扬州 0.089）
 * 本脚本回答：**画面到底从哪一刻开始有真内容**，以及那一刻引擎侧有哪些可读信号
 * （live splats / skeleton phase / frame:ready / count），用于选一个「有内容才揭」的判据。
 *
 * 用法：node tests/_diag_195.mjs "模型名" [采样秒数]
 *   前置：frontend 5173 + backend 8000 在线
 */
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '上海贵州路109号“好八连”展馆三层';
const SECS = Number(process.argv[3] || 40);
const DIR = 'D:/HBuilderProjects/web3D/tests/out/195';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });

let T0 = null;
page.on('console', m => {
  const t = m.text();
  if (/fast-reveal|揭幕|海报纸|frame:ready|restoreCameraState|不锁 LOD|时间轴标定|wb:stage|L1 起跑|octree-ready/.test(t)) {
    console.log(`  [+${T0 ? Date.now() - T0 : 'pre'}ms]`, t.slice(0, 160));
  }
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
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }
T0 = Date.now();

const readState = () => page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    const el = document.querySelector('.sg-modal-poster');
    let skel = null, live = 0, frames = 0;
    try {
      skel = w && w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
      live = w ? (w.__wbLiveSplats || 0) : 0;
      frames = skel ? (skel.frames || 0) : 0;
    } catch { }
    return {
      t: 0,
      live, frames,
      phase: skel ? skel.phase : null,
      count: skel ? skel.count : null,
      skelK: skel ? skel.skelK : null,
      done: skel ? skel.done : null,
      posterOp: el ? getComputedStyle(el).opacity : null,
      rect: (() => { const r = fr && fr.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null; })(),
    };
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}).catch(() => ({ err: 'eval fail' }));

/** 画面亮度指标：litRatio=亮像素占比，meanLuma=平均亮度，bboxFrac=亮区外接框占比 */
function analyze(file, rect) {
  try {
    const png = PNG.sync.read(Buffer.from([])); return null;
  } catch { return null; }
}

const rows = [];
let firstRect = null;
for (let s = 0; s < SECS * 4; s++) {
  const st = await readState();
  const t = Date.now() - T0;
  if (st.rect && !firstRect) firstRect = st.rect;
  let px = null;
  // ★ 截图在软件渲染下极慢（数秒/张），会把轮询间隔拉大到十几秒、漏掉相位切换窗口
  //   ⇒ 状态每 250ms 高频轮询，像素只在每第 4 次采样时才取。
  if (firstRect && (s % 4 === 0)) {
    const f = `${DIR}/${NAME.slice(0, 8)}-${String(s).padStart(2, '0')}.png`;
    try {
      await page.screenshot({ path: f });
      const png = PNG.sync.read(await readFile(f));
      const { x, y, w, h } = firstRect;
      const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(png.width, x + w), y1 = Math.min(png.height, y + h);
      let lit = 0, sum = 0, n = 0, minX = 1e9, maxX = -1, minY = 1e9, maxY = -1;
      for (let yy = y0; yy < y1; yy += 2) {
        for (let xx = x0; xx < x1; xx += 2) {
          const i = (png.width * yy + xx) << 2;
          const l = 0.299 * png.data[i] + 0.587 * png.data[i + 1] + 0.114 * png.data[i + 2];
          n++; sum += l;
          if (l > 12) { lit++; if (xx < minX) minX = xx; if (xx > maxX) maxX = xx; if (yy < minY) minY = yy; if (yy > maxY) maxY = yy; }
        }
      }
      const bboxFrac = (maxX < 0) ? 0 : ((maxX - minX) * (maxY - minY)) / Math.max(1, (x1 - x0) * (y1 - y0));
      px = { litRatio: +(lit / n).toFixed(4), meanLuma: +(sum / n).toFixed(1), bboxFrac: +bboxFrac.toFixed(4) };
    } catch { /* 截图/解码失败跳过 */ }
  }
  rows.push({ t, live: st.live, frames: st.frames, phase: st.phase, count: st.count, done: st.done, posterOp: st.posterOp, ...(px || {}) });
  console.log(`  +${String(t).padStart(6)}ms live=${String(st.live).padStart(9)} frames=${String(st.frames).padStart(3)} phase=${st.phase ?? '-'} poster=${st.posterOp ?? '-'}  ` +
    (px ? `litRatio=${px.litRatio} meanLuma=${px.meanLuma} bboxFrac=${px.bboxFrac}` : '(no px)'));
  await page.waitForTimeout(250);
}

console.log('\n==== 汇总：画面首次达到各亮度门槛的时刻 ====');
for (const th of [0.02, 0.05, 0.10, 0.25, 0.50]) {
  const hit = rows.find(r => r.litRatio != null && r.litRatio >= th);
  console.log(`  litRatio ≥ ${th.toFixed(2)} : ${hit ? `+${hit.t}ms（live=${hit.live}, phase=${hit.phase}）` : '未达到'}`);
}
await b.close();
