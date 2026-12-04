// 父页「渲染模式」徽标：四层 L1→L4 ↔ 直接 L4，验证重载/持久化/四层开关
// 用法：SCENE=雅鹿展台 node scripts/_probe-mode-toggle.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
// ★ 不要用 addInitScript 删 wb:mode：它对**每个新 document** 都执行，而 viewer iframe
//   与父页同源（5173 代理）⇒ iframe 重载时会把父页刚写入的值一起删掉（实测把好行为测成 FAIL）。
//   全新 context 本身就是干净的 localStorage。
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
const findFrame = () => p.frames().filter((fr) => /supersplat-viewer26/.test(fr.url()));
const waitFrameWith = async (mark, ms) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const fs = findFrame();
    const f = fs.find((fr) => fr.url().includes(mark));
    if (f) return f;
    await p.waitForTimeout(200);
  }
  return null;
};
let f = await waitFrameWith('supersplat-viewer26', 60000);
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
await p.waitForTimeout(3000);
const badge = p.locator('[aria-label^="Render mode"]');
await badge.waitFor({ state: 'visible', timeout: 20000 }).catch(() => { });
const label0 = await badge.getAttribute('aria-label').catch(() => null);
console.log('MODE0', JSON.stringify({ label: label0, urlHasDirect: f.url().includes('wb=direct') }));

await badge.click();
const lsNow = await p.evaluate(() => { try { return { v: localStorage.getItem('wb:mode'), href: location.href, n: localStorage.length }; } catch (e) { return null; } }).catch(() => null);
console.log('LS_NOW', JSON.stringify(lsNow));
f = await waitFrameWith('wb=direct', 45000);
const ls1 = await p.evaluate(() => { try { return localStorage.getItem('wb:mode'); } catch (e) { return null; } }).catch(() => null);
await p.waitForTimeout(3000);
const directState = f ? await f.evaluate(() => {
  try {
    return {
      urlHasDirect: location.search.includes('wb=direct'),
      coreEnabled: !!(window.__wbCore && window.__wbCore.enabled),
      skInstalled: !!(window.__wbSkeleton && window.__wbSkeleton.state && window.__wbSkeleton.state().installed)
    };
  } catch (e) { return null; }
}).catch(() => null) : null;
console.log('DIRECT', JSON.stringify({ frame: !!f, ls: ls1, state: directState }));

await badge.click();
f = await waitFrameWith('wb=1', 45000);
const ls2 = await p.evaluate(() => { try { return localStorage.getItem('wb:mode'); } catch (e) { return null; } }).catch(() => null);
await p.waitForTimeout(3000);
const progState = f ? await f.evaluate(() => {
  try {
    return {
      urlHasWb1: /[?&]wb=1\b/.test(location.search),
      skInstalled: !!(window.__wbSkeleton && window.__wbSkeleton.state && window.__wbSkeleton.state().installed),
      coreEnabled: !!(window.__wbCore && window.__wbCore.enabled)
    };
  } catch (e) { return null; }
}).catch(() => null) : null;
console.log('PROGRESSIVE', JSON.stringify({ frame: !!f, ls: ls2, state: progState }));
console.log('ERRS', JSON.stringify(errs.slice(0, 3)));
const ok = !!directState && directState.urlHasDirect && ls1 === 'direct' && !directState.coreEnabled
  && !!progState && progState.urlHasWb1 && ls2 === '1' && progState.skInstalled && progState.coreEnabled
  && errs.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
