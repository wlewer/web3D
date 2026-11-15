// 取证：admin 预览弹窗「半加载灰白点尘」根因
// 对 c2b21388 的 lod-meta 流式 URL，分别以 不带wb=1(现状) / 带wb=1 打开 viewer26，
// 读 __wbM14/__wbPhase/__wbDiag + 近景截图。A/B 阴性对照结构。
import { chromium } from 'playwright';

const MODEL = 'c2b21388';
const BASE = 'http://localhost:8000';
const CONTENT = `${BASE}/static-models/supersplat/${MODEL}/lod-meta.json`;
const VIEWER = `${BASE}/app/supersplat-viewer26/index.html`;

const shots = [];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

for (const variant of [{ tag: 'A-no-wb', qs: `content=${encodeURIComponent(CONTENT)}&ministats=true` },
                       { tag: 'B-wb1',    qs: `content=${encodeURIComponent(CONTENT)}&ministats=true&wb=1` }]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const url = `${VIEWER}?${variant.qs}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // 等 LOD 流式加载推进（官方渐进加载 15s + 5s 余量）
  await page.waitForTimeout(20000);
  const diag = await page.evaluate(() => ({
    __wbM14: typeof window.__wbM14 !== 'undefined' ? window.__wbM14 : null,
    phase: window.__wbPhase ? { phase: window.__wbPhase.phase, revealK: window.__wbPhase.revealK } : null,
    diag: window.__wbDiag ? {
      deviceType: window.__wbDiag.deviceType,
      renderer: window.__wbDiag.renderer,
      isWebGPU: window.__wbDiag.isWebGPU,
      splatCount: window.__wbDiag.splatCount ?? window.__wbDiag.count ?? null,
    } : null,
    canvas: (() => { const c = document.querySelector('canvas'); return c ? { w: c.width, h: c.height } : null; })(),
  }));
  const shot = `D:/HBuilderProjects/web3D/outputs/preview-lod-${variant.tag}.png`;
  await page.screenshot({ path: shot });
  shots.push(shot);
  console.log(`[${variant.tag}] url=${url}`);
  console.log(`[${variant.tag}]`, JSON.stringify(diag));
  await page.close();
}
await browser.close();
console.log('SHOTS:', shots.join(' | '));
