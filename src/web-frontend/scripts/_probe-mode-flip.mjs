// 目标：在真实手势序列（拖拽/滚轮/单击/双击/空闲）中，验证「环绕」是否会被任何路径
// 悄悄改回「飞行」。只读探针：不修改页面前端代码，仅在引擎内挂 cameraMode:changed 观察器。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '宁夏大学';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
// 1) 记录 iframe URL 里的保存机位
const src = await iframeEl.getAttribute('src');
try {
  const u = new URL(src, 'http://localhost');
  const cam = u.searchParams.get('camera');
  console.log('0) ?camera=', cam);
} catch (e) { console.log('0) src 解析失败', e.message); }

// 2) 尽早挂观察器（每次轮询尝试，直到全局就绪）
let hooked = false;
for (let i = 0; i < 90 && !hooked; i += 1) {
  hooked = await frame.evaluate(() => {
    try {
      const g = window.__wbGlobal && window.__wbGlobal();
      if (!g) return false;
      window.__modeLog = [];
      g.events.on('cameraMode:changed', (v, p) => {
        window.__modeLog.push({ t: performance.now() | 0, v, p, stack: new Error().stack.split('\n').slice(2, 6).map((s) => s.trim().replace(/https?:\/\/[^\s)]+/g, '')).join(' <- ') });
      });
      return true;
    } catch { return false; }
  }).catch(() => false);
  if (!hooked) await sleep(250);
}
console.log('   观察器已挂:', hooked);
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2500);

const pose = () => frame.evaluate(() => {
  const c = window.__wbCam();
  return { p: c.p.map((x) => +x.toFixed(4)), a: c.a.map((x) => +x.toFixed(2)), d: +c.d.toFixed(3), mode: c.mode };
});
const uiMode = () => page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button[aria-label^="环绕"],button[aria-label^="飞行"],button[aria-label^="行走"]'))
    .find((el) => getComputedStyle(el).backgroundColor.includes('255, 138, 0'));
  return btn ? btn.getAttribute('aria-label') : null;
});
const dist = (a, b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45, cy = fr.y + fr.height * 0.55;
const drag = async (dx = 80, dy = 20) => {
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let k = 1; k <= 8; k += 1) { await page.mouse.move(cx + dx * k / 8, cy + dy * k / 8); await sleep(25); }
  await page.mouse.up(); await sleep(1200);
};
const wheel = async (n = 4, d = 120) => {
  await page.mouse.move(cx, cy);
  for (let i = 0; i < n; i += 1) { await page.mouse.wheel(0, d); await sleep(120); }
  await sleep(1000);
};
const snap = async (tag) => {
  const p = await pose(); const u = await uiMode();
  console.log(`   ${tag}: engine=${p.mode} ui=${u} pos=${p.p.join(',')} yaw=${p.a[1]} d=${p.d}`);
  return p;
};

// 3) 打开即态（真值 vs 高亮）
console.log('1) 打开即态');
let a = await snap('初始');
console.log('   引擎与高亮一致:', a.mode === (await uiMode()) || `引擎=${a.mode} ui=${await uiMode()}`);

// 4) 点击「环绕」后走一遍真实手势序列，逐步看模式是否被改回
console.log('2) 点击「环绕」后的手势序列');
await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(1200);
a = await snap('orbit-起点');
await drag(100, 15); let b = await snap('拖拽后');
console.log(`   环绕拖拽 Δpos=${dist(a, b).toFixed(4)}（纯飞行应≈0）`);
a = await snap('滚轮前'); await wheel(4, 120); b = await snap('滚轮后(zoom out)');
console.log(`   滚轮 Δpos=${dist(a, b).toFixed(4)} d ${a.d}→${b.d}`);
await page.mouse.move(cx, cy); await page.mouse.down(); await sleep(60); await page.mouse.up(); await sleep(1500);
await snap('单击后');
await page.mouse.click(cx, cy, { clickCount: 2, delay: 40 }); await sleep(2500);
await snap('双击后');
await drag(-90, -20); await snap('反向拖拽后');
await sleep(6000); await snap('空闲 6s');

// 5) 还原/回灌类消息是否会改模式：模拟父页揭幕交棒 restore-camera
await frame.evaluate(() => {
  window.parent.postMessage({ type: 'restore-camera', content: { position: [-1.0388, 0.883, 2.1605], target: [-1.0388, 0.6, 1.4] } }, '*');
});
await sleep(1200); await snap('restore-camera 后');

// 6) 模式切换栈
const log = await frame.evaluate(() => window.__modeLog || []);
console.log('3) 模式变化记录（含触发栈）:');
for (const e of log) console.log(`   ${e.p}→${e.v}  @${e.t}ms  ${e.stack}`);
await browser.close();
