import { chromium } from 'playwright-core';

const OFF = process.argv.includes('--off');
const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage();
if (OFF) await p.addInitScript(() => { window.__wbRevealOff = true; });
const logs = [];
p.on('console', (m) => logs.push('[' + m.type() + '] ' + m.text()));
p.on('pageerror', (e) => logs.push('[PAGEERROR] ' + e.message));
await p.goto('http://127.0.0.1:8000/app/supersplat-viewer26/index.html?content=%2Fapp%2F_progressive-test%2Fwall.splat&webgl=1&noui=1&aa=0', { waitUntil: 'load' });
await p.waitForTimeout(14000);
console.log('mode = ' + (OFF ? 'WRAP OFF' : 'WRAP ON'));
console.log(logs.filter((l) => /wb:|PAGEERROR/i.test(l)).join('\n'));
console.log('--- state ---');
console.log(JSON.stringify(await p.evaluate(() => ({
    reveal: window.__wbReveal ? window.__wbReveal.state() : null,
    prog: window.__wbProgressive ? window.__wbProgressive.state() : null,
})), null, 1));
await b.close();
