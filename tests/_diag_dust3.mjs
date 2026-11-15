/**
 * _diag_dust3.mjs —— L1 期 GPU 运行期 uniform 真值回读（终审）
 *  原理：gl.getUniform(prog, loc) 返回该 program 当前 uniform 存储 = 最近一次 draw 所设值。
 *  钩 createProgram 记录所有 program；L1 plateau 时遍历，读 uWbDust/uWbSkelScale/uRevealP/
 *  uRevealK/uWbHash/uWbColorMix/uWbAlpha/uWbRadius —— 拿到 GPU 实际生效值。
 */
import { chromium } from 'playwright';

const NAME = process.argv[2] || '曾侯乙编钟';
const b = await chromium.launch({
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs',
    '--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
// 记录所有 program（挂在各 window.__wbProgs）
await page.addInitScript(() => {
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (proto.__wbProgHooked) continue;
      const orig = proto.createProgram;
      proto.createProgram = function () {
        const p = orig.call(this);
        try {
          const w = window;
          if (!w.__wbProgs) w.__wbProgs = [];
          if (w.__wbProgs.length < 200) w.__wbProgs.push({ gl: this, prog: p });
        } catch (e) { }
        return p;
      };
      proto.__wbProgHooked = true;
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
await page.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (el) { el.style.transition = 'none'; el.style.opacity = '0'; el.style.pointerEvents = 'none'; }
});

const readPhase = () => page.evaluate(() => {
  const fr = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  const w = fr && fr.contentWindow;
  return { phase: w.__wbPhase ? w.__wbPhase.phase : null, skelScale: w.__wbPhase ? w.__wbPhase.skelScale : null };
});

console.log('等待 L1 plateau …');
for (let s = 0; s < 70 * 5; s++) {
  const ph = await readPhase();
  if (ph.phase === 'L1' && ph.skelScale != null && Math.abs(Number(ph.skelScale) - 0.05) < 0.015) { console.log('L1 plateau @+' + (Date.now() % 100000)); break; }
  await page.waitForTimeout(120);
}
await page.waitForTimeout(400); // 让最近一帧 draw 用 L1 值

// 回读所有 program 的关键 uniform
const uni = await page.evaluate(() => {
  const fr = [...document.querySelectorAll('iframe')].find(f => (f.getAttribute('src') || '').includes('content='));
  const w = fr && fr.contentWindow;
  const progs = (w && w.__wbProgs) || [];
  const WANT = ['uWbDust', 'uWbSkelScale', 'uRevealP', 'uRevealK', 'uWbHash', 'uWbColorMix', 'uWbAlpha', 'uWbRadius', 'uWbSkelK', 'uWbTone'];
  const out = [];
  for (const { gl, prog } of progs) {
    try {
      const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      const found = {};
      for (let i = 0; i < n; i++) {
        const info = gl.getActiveUniform(prog, i);
        if (WANT.includes(info.name)) {
          const loc = gl.getUniformLocation(prog, info.name);
          found[info.name] = gl.getUniform(prog, loc);
        }
      }
      if (Object.keys(found).length) out.push({ nUniforms: n, u: found });
    } catch (e) { /* context lost 等 */ }
  }
  return { total: progs.length, withWb: out };
});
console.log(`\n==== GPU 运行期 uniform 真值（programs=${uni.total}，含 wb uniform 的=${uni.withWb.length}）====`);
for (const r of uni.withWb) {
  const parts = Object.entries(r.u).map(([k, v]) => `${k}=${typeof v === 'number' ? +v.toFixed(4) : JSON.stringify(v)}`);
  console.log(`  [${r.nUniforms} uniforms] ${parts.join('  ')}`);
}
await b.close();
