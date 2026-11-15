/**
 * _diag_196_who.mjs —— 抓「谁把 camera.distance 写成坏机位值」（只读取证，不改业务代码）
 *
 * 现象（_verify_196 实测）：d 轨迹 +815ms:281.213（健康自动取景）→ +2593ms:15.549（坏机位），
 *   而引擎在 +1932ms 已打印「camera 为瞬态坏位…跳过应用 / config.camera 为 null，用默认相机」，
 *   且父页**从未**发出 restore-camera ⇒ 存在第三条写入路径。
 *
 * 手法：在 iframe 内给 camera.distance 装 getter/setter 陷阱，值变化 >1e-6 时打印
 *   新值 + 赋值堆栈 ⇒ 直接定位写入者（文件:行）。
 *
 * 用法：node tests/_diag_196_who.mjs [模型名]
 */
import { chromium } from 'playwright';

const NAME = process.argv[2] || '叁月陶艺工作室';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });

const hits = [];
page.on('console', m => {
  const t = m.text();
  if (/DIST-WRITE|DIAG-RC/.test(t)) { hits.push(t); console.log('  ' + t.slice(0, 900)); }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);

let clicked = false;
for (let i = 0; i < 20 && !clicked; i++) {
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

// 给**所有** content= iframe 装陷阱，并按 DOM 序编号（定位到底是哪一个窗被回灌）
const trapAll = () => page.evaluate(() => {
  let n = 0;
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  cands.forEach((f, idx) => {
    try {
      const w = f.contentWindow;
      if (!w || !w.__wbCamMgr) return;
      const cam = w.__wbCamMgr()?.camera;
      if (!cam || cam.__trapped) return;
      let v = cam.distance;
      Object.defineProperty(cam, 'distance', {
        configurable: true,
        get() { return v; },
        set(nv) {
          if (typeof nv === 'number' && Math.abs(nv - v) > 1e-6) {
            console.log('[DIST-WRITE#' + idx + '] ' + v.toFixed(6) + ' -> ' + nv.toFixed(6)
              + '\n' + (new Error().stack || '').split('\n').slice(1, 7).join('\n'));
          }
          v = nv;
        },
      });
      cam.__trapped = true;
      n++;
    } catch { }
  });
  return n;
}).catch(() => 0);

let installed = 0;
for (let i = 0; i < 80; i++) {
  installed += await trapAll();
  if (installed >= 2) break;
  await page.waitForTimeout(200);
}
console.log(`✅ 已对 ${installed} 个 iframe 装陷阱`);
const srcs = await page.evaluate(() => [...document.querySelectorAll('iframe')]
  .map(f => (f.getAttribute('src') || ''))
  .map(s => s.replace(/^.*\/index\.html\?/, '').slice(0, 150)));
console.log('iframe srcs:\n' + srcs.map((s, i) => `  #${i} ${s}`).join('\n'));

await page.waitForTimeout(20000);
console.log(`\n捕获 ${hits.length} 次 distance 写入`);
await b.close();
