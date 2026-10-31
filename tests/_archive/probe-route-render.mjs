/**
 * probe-route-render.mjs — 对比两条渲染路径的实际画面（LOD 内容）
 * A) 默认（IS_LOD+有 gpu ⇒ webgpu）  B) 强制 &webgl
 * 看 headless 下 WebGPU 到底能否出画（决定我能否在本地验 WGSL 通道）。
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'route');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs,Vulkan', '--use-webgpu-adapter=swiftshader', '--enable-unsafe-swiftshader'] });
for (const [tag, extra] of [['webgpu-default', ''], ['webgl-forced', 'webgl']]) {
  const page = await b.newPage({ viewport: { width: 900, height: 560 } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 120)); });
  page.on('pageerror', (e) => errs.push('[pageerror] ' + e.message.slice(0, 120)));
  const url = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&noui=1' + (extra ? '&' + extra : '');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(25000);
  const buf = await page.screenshot({ type: 'png' });
  writeFileSync(join(OUT, `${tag}.png`), buf);
  console.log(tag, 'pngKB=', Math.round(buf.length / 1024), 'errors=', errs.length);
  if (errs.length) console.log('   err[0]:', errs[0]);
  await page.close();
}
await b.close();
