/**
 * _diag_dumpps.mjs —— 运行时 dump gsplatPS / gsplatVS 片段源串（找 m27 fragment 注入锚点用）
 * 用法：node tests/_diag_dumpps.mjs "模型名" [秒数]
 * 输出：tests/out/dust/gsplatPS.glsl.txt / gsplatPS.wgsl.txt / gsplatVS.glsl.txt
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const NAME = process.argv[2] || '苏州狮子山广场公';
const SECS = Number(process.argv[3] || 20);
const TAG = NAME.slice(0, 8).replace(/\s+/g, '');
const DIR = 'D:/HBuilderProjects/web3D/tests/out/dust';
mkdirSync(DIR, { recursive: true });


const b = await chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization',
    '--disable-webgpu', '--disable-features=WebGPU']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
page.on('pageerror', e => console.log('[PAGEERROR]', String(e).slice(0, 400)));
// 钩住 shaderSource 真实 GLSL（编译产物），存进每个窗 __wbGLSL
await page.addInitScript(() => {
  try {
    for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
      if (!C) continue;
      const proto = C.prototype;
      if (!proto.__wbSsHooked) {
        const orig = proto.shaderSource;
        proto.shaderSource = function (sh, src) {
          try {
            const w = (typeof window !== 'undefined') ? window : globalThis;
            if (!w.__wbGLSL) w.__wbGLSL = [];
            if (typeof src === 'string' && w.__wbGLSL.length < 600) w.__wbGLSL.push(src);
          } catch (e) {}
          return orig.call(this, sh, src);
        };
        proto.__wbSsHooked = true;
      }
    }
  } catch (e) {}
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3000);
let clicked = false;
for (let i = 0; i < 25 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) { await loc.scrollIntoViewIfNeeded().catch(() => { }); await page.waitForTimeout(400); await loc.click({ force: true }).catch(() => { }); clicked = true; break; }
  await page.evaluate(() => { const el = document.querySelector('.app-main'); if (el) el.scrollTop = el.scrollHeight; window.scrollTo(0, document.body.scrollHeight); }).catch(() => { });
  await page.waitForTimeout(600);
}
if (!clicked) { console.log('❌ 没找到卡片'); await b.close(); process.exit(2); }
await page.waitForTimeout(SECS * 1000);

const dump = await page.evaluate(() => {
  try {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const r = f.getBoundingClientRect(); const a = r.width * r.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow;
    const pc = w && w.pc;
    const dev = pc && pc.app && pc.app.graphicsDevice;
    const SC = w && w.ShaderChunks;
    const get = (lang, name) => {
      try { const set = SC.get(dev, lang); return set && set.get ? set.get(name) : (set && set[name]); } catch (e) { return 'ERR:' + e.message; }
    };
    const glsl = w.__wbGLSL || [];
    return { src: (fr.getAttribute('src')||'').slice(0,80), glslCount: glsl.length, all: glsl };
  } catch (e) { return { err: String(e).slice(0, 400) }; }
});

console.log('src=%s glslCount=%s fragLen=%s', dump.src, dump.glslCount, dump.fragLen);
if (dump.err) { console.log('ERR', dump.err); await b.close(); process.exit(1); }
const write = (fn, v) => { const s = (typeof v === 'string') ? v : JSON.stringify(v, null, 1); writeFileSync(DIR + '/' + fn, s); console.log(fn, 'len=', s.length); };
for (let i=0;i<dump.all.length;i++){ const t=dump.all[i]||''; const nm='glsl_'+String(i).padStart(2,'0')+'_'+((t.match(/SHADER_NAME ([^;]+)/)||[])[1]||'x').replace(/[^A-Za-z0-9]/g,'_').slice(0,40)+'.txt'; writeFileSync(DIR+'/'+nm, t); }
await b.close();
console.log('DONE');
