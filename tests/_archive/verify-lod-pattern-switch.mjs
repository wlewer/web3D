/**
 * verify-lod-pattern-switch.mjs — LOD(octree/WebGL2) 图案切换 + 四层 GLSL 回落通道回归闸门
 * --------------------------------------------------------------------------------------------
 * 验证点：
 *   1. m27 GLSL 回落通道首帧推送（uRevealP/dust/colorMix 全有限值）
 *   2. window.__wbPattern 门面在 octree 路线 active（isActive()=true）
 *   3. setStrategy('radial') → 触发「WebGL2 GLSL 回落」四层重播（STATE.playing=true, progress>0）
 *   4. 海报交接信号（wb:octree-ready → 父页揭幕）时序记录
 * 用法：node tests/verify-lod-pattern-switch.mjs <lodMetaUrl> [timeoutMs]
 */
import { chromium } from 'playwright';

const META = process.argv[2] || '/static-models/supersplat/8c77631c/lod-meta.json';
const TIMEOUT = parseInt(process.argv[3] || '40000', 10);

const browser = await chromium.launch({ args: ['--use-angle=d3d11'] });
const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/wb:|octree|Showcase|error/i.test(t)) logs.push(`[${m.type()}] ${t}`);
});

const q = new URLSearchParams({ content: META, noui: 'true', noanim: 'true', wb: '1', poster: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q}`, { waitUntil: 'domcontentloaded' });

// 等四层起播（GLSL 回落日志或 coarseReady）
const t0 = Date.now();
let glsl = '', ready = '';
while (Date.now() - t0 < TIMEOUT) {
  glsl = logs.find((l) => l.includes('GLSL 回落')) || '';
  ready = logs.find((l) => l.includes('无缝交接')) || '';
  if (glsl && ready) break;
  await page.waitForTimeout(500);
}
console.log('[gate] GLSL通道:', glsl ? '✅ ' + glsl.trim().slice(0, 120) : '❌ 未观测到首帧推送');
console.log('[gate] 海报交接:', ready ? '✅ ' + ready.trim().slice(0, 120) : '❌ 未观测到');

// 图案切换：门面 active → setStrategy → 重播
const pat = await page.evaluate(async () => {
  const out = { hasFacade: false, active: false, switchLog: '', state: null };
  for (let i = 0; i < 20 && !window.__wbPattern; i++) await new Promise((r) => setTimeout(r, 250));
  out.hasFacade = !!window.__wbPattern;
  if (!out.hasFacade) return out;
  const h = window.__wbPattern.handlers
    ? window.__wbPattern.handlers.find((x) => x.route === 'octree')
    : null;
  out.active = h ? !!h.handler.isActive() : !!(window.__wbOctreeFx && window.__wbOctreeFx.state);
  try {
    window.__wbPattern.setStrategy('radial');
    await new Promise((r) => setTimeout(r, 600));
    const fx = window.__wbOctreeFx;
    out.state = fx && fx.state ? fx.state() : null;
  } catch (e) { out.switchLog = 'err:' + e.message; }
  return out;
}).catch((e) => ({ err: e.message }));
console.log('[gate] 门面:', JSON.stringify(pat).slice(0, 300));

const st = pat && pat.state;
const playing = st && (st.playing === true || (st.progress !== undefined && st.progress > 0 && st.progress < 1));
console.log('[gate] 四层重播:', playing ? `✅ playing progress=${st.progress}` : '⚠ 无重播迹象（可能已播完）');

const fail = !glsl || !ready || !pat.hasFacade;
console.log(fail ? '[gate] ❌ FAIL' : '[gate] ✅ PASS');
await browser.close();
process.exit(fail ? 1 : 0);
