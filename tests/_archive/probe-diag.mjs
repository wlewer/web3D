import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
const logs = [];
page.on('console', (m) => { const t = m.text(); if (/octree-fx|注入|回退|revert|exc:|Shader|WGSL|error|Error/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 200)); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message.slice(0, 200)));
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i++) { const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; }); if (s && s.p >= 0.99 && !s.pl) break; await page.waitForTimeout(1000); }
const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { patched: f.patched, reverted: f.reverted, reason: f.reason, renderers: f.renderers, count: f.count, compiledWithFx: f.compiledWithFx, compiledWithoutFx: f.compiledWithoutFx } : null; });
console.log('STATE:', JSON.stringify(st));
console.log('LOGS:\n' + logs.slice(0, 25).join('\n'));
await b.close();
