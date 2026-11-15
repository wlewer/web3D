/**
 * ★ 策略切换深查（西红柿首富 meta.json，596 万点）——ring 切换后画面只差 0.21% 的根因
 *   H1 纹理上传延迟（23MB R32U 在 SwiftShader 下 >900ms）⇒ +1s/+4s 双拍对比
 *   H2 纹理对象根本没换 ⇒ 检查 __wbOrderTexTex 身份 + m22 stats
 *   H3 block（最强空间图案）对照
 */
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const URL_M = '/static-models/converted/西红柿首富/meta.json';

const browser = await pw.chromium.launch({
  channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 560 } });
  await page.goto(`${BASE}/app/supersplat-viewer26/index.html?wb=1&content=${encodeURIComponent(URL_M)}&noanim=1&wbdur=30`,
    { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 40; i += 1) {
    const s = await page.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
    if (s && s.done) break;
    await sleep(2000);
  }
  // 锁 35% 水位（图案差异最大的水位）
  await page.evaluate(() => { window.__wbReveal.setProgress(0.35); try { window.__wbSkeleton.fastForward(); } catch (e) {} });
  await sleep(800);
  const tex0 = await page.evaluate(() => {
    const r = window.__wbStrategiesSetStrategy('random');
    const b = window.__wbOrderTexRebuild();
    return { texId: window.__wbOrderTexTex && window.__wbOrderTexTex.__id || String(window.__wbOrderTexTex).slice(0, 30), rebuilt: b && b.ok };
  });
  await sleep(1500);
  const f0 = 'D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/big-sw-random.png';
  await page.screenshot({ path: f0, timeout: 60000 });
  const id0 = await page.evaluate(() => String(window.__wbOrderTexTex && window.__wbOrderTexTex.name));

  // 切 block（最强图案）并观察纹理身份与两时点画面
  const sw = await page.evaluate(() => {
    const before = window.__wbOrderTexTex;
    const r = window.__wbStrategiesSetStrategy('block');
    const b = window.__wbOrderTexRebuild();
    return { ok: r && r.ok, rebuild: b, texChanged: window.__wbOrderTexTex !== before,
      strategy: window.__wbStrategiesState().strategy };
  });
  console.log('切 block:', JSON.stringify(sw));
  await sleep(1000);
  const f1 = 'D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/big-sw-block-1s.png';
  await page.screenshot({ path: f1, timeout: 60000 });
  await sleep(4000);
  const f2 = 'D:/HBuilderProjects/web3D/src/web-frontend/test-artifacts/big-sw-block-5s.png';
  await page.screenshot({ path: f2, timeout: 60000 });

  const read = async (p) => `data:image/png;base64,${(await readFile(p)).toString('base64')}`;
  const diff = await page.evaluate(async ([ua, ub]) => {
    const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    const [ia, ib] = await Promise.all([load(ua), load(ub)]);
    const c = document.createElement('canvas'); c.width = 480; c.height = 320;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const grab = (img) => { ctx.clearRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height); return ctx.getImageData(0, 0, c.width, c.height).data; };
    const da = grab(ia), db = grab(ib);
    let diff = 0;
    for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 30) diff += 1;
    return diff / (da.length / 4);
  }, [await read(f0), await read(f2)]);
  console.log(`random↔block@35% 画面 diff=${(diff * 100).toFixed(2)}%（>2%=策略真改变渲染）`);
} catch (e) {
  console.log(`FATAL ${e && e.stack}`);
} finally {
  await browser.close().catch(() => {});
}
