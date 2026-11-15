/**
 * bufferSubData 越界定位探针（2026-10-28）
 *
 * 现象：编辑器档（setProgressiveSpeed(4) ⇒ BATCH 60k→240k）写实加密后半程冒出 12 条
 *   `WebGL: INVALID_VALUE: bufferSubData: srcOffset + length too large`；
 *   观赏档基线（tests/out/composer-quality/run2.log）为 0 条。
 * 静态读码已排除 skeleton 的 color/index/aPtSize/pos 范围（各自上界都夹在 skCount 内），
 *   故改为**运行时抓栈**：在 bufferSubData 里预判 (srcOffset+length)*BPE > BUFFER_SIZE
 *   即打印 JS 调用栈，一次运行直接定位到真正越界的那次上传，不再靠猜。
 *
 * 用法：node tests/_buffersub_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-buffer';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
  const seen = new Set();
  const patch = (proto) => {
    if (!proto || typeof proto.bufferSubData !== 'function') return;
    const raw = proto.bufferSubData;
    proto.bufferSubData = function (target, dstByteOffset, srcData, srcOffset, length) {
      const hasRange = length !== undefined;
      const off = hasRange ? srcOffset : 0;
      const len = hasRange ? length : srcData.length;
      const need = (off + len) * srcData.BYTES_PER_ELEMENT;
      let size = null;
      try { size = this.getBufferParameter(target, this.BUFFER_SIZE); } catch { /* 未绑定 */ }
      if (size !== null && need > size) {
        const key = `${srcData.constructor.name}:${need > 1e9 ? 'big' : (srcData.constructor.name)}:${new Error().stack?.split('\n').slice(2, 6).join('|')}`;
        if (!seen.has(key)) {
          seen.add(key);
          console.warn(`[BSB-OVERRUN] arr=${srcData.constructor.name} n=${srcData.length} ` +
            `dstByte=${dstByteOffset} srcOff=${off} len=${len} need=${need} bufSize=${size} ` +
            `target=${target === this.ELEMENT_ARRAY_BUFFER ? 'INDEX' : 'ARRAY'}\n${new Error().stack}`);
        }
      }
      return raw.call(this, target, dstByteOffset, srcData, srcOffset, length);
    };
  };
  patch(window.WebGLRenderingContext?.prototype);
  patch(window.WebGL2RenderingContext?.prototype);
});

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(4000);   // 让相机动画落位，再采终态

const overrun = logs.filter((l) => l.includes('[BSB-OVERRUN]'));
const glErr = logs.filter((l) => l.includes('bufferSubData: srcOffset'));
console.log('READY =', ((Date.now() - t0) / 1000).toFixed(1), 's');
console.log('浏览器原生报错条数 =', glErr.length, ' 探针捕获独立栈数 =', overrun.length);
for (const o of overrun) console.log('----\n' + o.slice(0, 1600));
const skel = await page.evaluate(() => {
  const s = window.__editorSpark;
  const mesh = s?.meshes?.[0];
  const pts = (mesh?.childList ?? []).concat(mesh?.children ?? [])
    .find(() => true);
  void pts;
  return { numSplats: mesh?.packedSplats?.numSplats ?? null, hasMesh: !!mesh };
});
console.log('STATE=', JSON.stringify(skel));

fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
fs.writeFileSync(`${OUT}/overrun.json`, JSON.stringify(overrun, null, 2));
await browser.close();
