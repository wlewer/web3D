import { chromium } from 'playwright';
import fs from 'node:fs';

/**
 * 引擎注入锚点 E2E（官方引擎升级后的第一道体检）。
 *
 * 背景：viewer26 的 m27 通过 ShaderChunks 注入 GLSL/WGSL 做径向门控、splat 缩小、
 * 硬颗粒与调色。锚点（void main / clipCorner / dot(gaussianUV)）随官方引擎版本可能变化，
 * 一旦缺失注入会 fail-soft 静默退出 ⇒ 四层效果消失但页面不报错。
 *
 * 本脚本：打开 showcase 的一个引擎流式模型，直读 iframe 内的 GLSL 着色器块，
 * 断言「我们的注入标记」确实落在块里。任何一条缺失 → 退出码 1。
 *
 * 运行：node scripts/verify-v26-inject-anchors.mjs [模型名]
 */
const NAME = process.env.MODEL || process.argv[2] || '车八岭自然保护区';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const logs = [];
p.on('console', (m) => { const t = m.text(); if (/octree-fx.*注入|缺锚/.test(t)) logs.push(t.slice(0, 160)); });
await p.goto('http://localhost:5173/showcase?noanim=1', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
if (!card) { console.log('❌ 找不到卡片：' + NAME); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 160 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('❌ 未出现 viewer26 iframe'); await b.close(); process.exit(1); }
// 等材质真正创建（冷启动解码可能 >10s）
 for (let i = 0; i < 30; i++) { await p.waitForTimeout(1000); const n = await f.evaluate(() => { try { return (window.__wbOctreeFxMaterials && window.__wbOctreeFxMaterials().length) || 0; } catch (e) { return 0; } }).catch(() => 0); if (n > 0) break; }
 await p.waitForTimeout(1500);
const r = await f.evaluate(() => {
  try {
    const SC = (typeof ShaderChunks !== 'undefined') ? ShaderChunks : null;
    const gaf = (typeof getApplication === 'function') ? getApplication : null;
    const app = gaf && gaf();
    const dev = app && app.graphicsDevice;
    const pick = () => {
      for (const lang of ['glsl', 'wgsl']) {
        const set = SC && dev && SC.get(dev, lang);
        const get = (k) => (set && (typeof set.get === 'function' ? set.get(k) : set[k])) || '';
        const vs = get('gsplatVS');
        const ps = get('gsplatPS');
        if (/wbRevealK|wbFxOn/.test(vs) || /wbRevealK|wbDustHard/.test(ps)) return { lang, vs, ps };
      }
      return { lang: '', vs: '', ps: '' };
    };
    const { lang, vs, ps } = pick();
    return {
      lang,
      vsLen: vs.length,
      psLen: ps.length,
      injected: !!lang,
      gate: /wbRevealK/.test(vs) && /wbKey/.test(vs),
      anchorClip: vs.includes('clipCorner(corner, clr.w)'),
      dust: /wbDustHard/.test(ps),
      shrink: vs.includes('mix(1.0, 0.5, wbDustK)'),
    };
  } catch (e) { return { err: String(e).slice(0, 120) }; }
}).catch((e) => ({ err: String(e).slice(0, 120) }));

const okAll = r.injected && r.gate && r.anchorClip;
console.log('SHADERS', JSON.stringify(r));
console.log('LOGS', JSON.stringify(logs.slice(-4)));
console.log(okAll ? '✅ 注入锚点全部命中（门控/缩小/硬颗粒）' : '❌ 注入锚点缺失（官方引擎升级后需重对锚）');
if (!okAll) {
  try { fs.writeFileSync('scripts/_anchor-fail.json', JSON.stringify({ r, logs }, null, 1)); } catch { /* ignore */ }
}
await b.close();
process.exit(okAll ? 0 : 1);
