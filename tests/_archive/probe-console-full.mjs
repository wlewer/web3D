import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await b.newPage({ viewport: { width: 600, height: 360 } });
const logs = [];
page.on('console', (m) => logs.push('[' + m.type() + '] ' + m.text().slice(0, 260)));
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message.slice(0, 260)));
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i++) { const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, pl: f.playing } : null; }); if (s && s.p >= 0.99 && !s.pl) break; await page.waitForTimeout(1000); }
// 只留错误/警告/invalid/WGSL 相关 + 最后 15 条
const interesting = logs.filter(l => /\[error\]|\[warning\]|invalid|WGSL|shader|Shader|dawn|validation|fail/i.test(l));
console.log('=== INTERESTING (' + interesting.length + ') ===');
console.log(interesting.slice(0, 20).join('\n'));
console.log('=== LAST 12 ===');
console.log(logs.slice(-12).join('\n'));
const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { patched: f.patched, reverted: f.reverted, reason: f.reason, compileErrors: f.compileErrors, lastCompileError: f.lastCompileError, compiledWithFx: f.compiledWithFx, compiledWithoutFx: f.compiledWithoutFx } : null; });
console.log('STATE:', JSON.stringify(st));
await b.close();
