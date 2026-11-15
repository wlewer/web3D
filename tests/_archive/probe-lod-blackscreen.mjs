/**
 * probe-lod-blackscreen.mjs —— LOD(octree) 黑屏/图案无效 单次全链路取证
 *
 * 回答四个问题（全部一次运行内采齐，不反复弹审批）：
 *   Q1 父页海报何时揭、由哪条通道揭（first-frame / phase 轮询 / 兜底）？
 *   Q2 iframe 侧 m27 状态时间线：patched / renderers / coarseReady 闩锁时刻
 *      （window.__wbOctreeFx.state() 同源直读，权威）。
 *   Q3 海报揭掉后画布是否黑屏（dark 指标）持续多久（pngKB/dark 每 400ms）。
 *   Q4 WGSL 注入是否成功（console: [wb:octree-fx] 全量收集）。
 *
 * 用法：CARD_KEYWORD=石头 DURATION=75000 node tests/probe-lod-blackscreen.mjs
 * 输出：tests/out/lod-blackscreen/timeline.json + 每 2s 截图 + console 全文
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DURATION = Number(process.env.DURATION || 75000);
const STEP = 400;
const KEYWORD = process.env.CARD_KEYWORD || '石头';
const OUT = join(process.cwd(), 'tests', 'out', 'lod-blackscreen');
mkdirSync(OUT, { recursive: true });

const consoleLines = [];
const timeline = [];
let lastKfAt = -10000;   // PNG 关键帧节流

const args = [
  '--enable-unsafe-webgpu',
  '--enable-features=WebGPUAllowUnsafeAPIs',
  '--disable-http-cache',
];
// REALGPU=1 ⇒ 不强制 swiftshader，用真机 GPU 适配器（复现用户 D3D12/Intel 环境；
//   headless Chrome 下 WebGPU 默认走 Dawn 真适配器，与用户浏览器同通道）
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });
const page = await b.newPage({ viewport: { width: 1100, height: 700 } });

page.on('console', (msg) => {
  const t = Date.now() - T0;
  const txt = `[${t}ms][${msg.type()}] ${msg.text()}`;
  consoleLines.push(txt);
  if (/wb:octree-fx|Showcase|wb:octree|first-frame|revealPoster|粗层|闩锁|注入/.test(txt)) {
    console.log(txt.slice(0, 220));
  }
});
page.on('pageerror', (err) => consoleLines.push(`[${Date.now() - T0}ms][pageerror] ${err.message}`));

const T0 = Date.now();

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

// 按 keyword 找卡片（不依赖序号，防卡片顺序漂移）
const card = page.locator('.showcase-card', { hasText: KEYWORD }).first();
if ((await card.count()) === 0) {
  const titles = await page.locator('.showcase-card').allInnerTexts();
  console.log('未找到卡片，现有卡片：', titles.slice(0, 12));
  await b.close();
  process.exit(1);
}
await card.scrollIntoViewIfNeeded();
await card.click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
console.log('已点开模型卡片，开始 ' + DURATION + 'ms 取证…');

const iframeHandle = () => page.$('.sg-modal-iframe');

while (Date.now() - T0 < DURATION) {
  const t = Date.now() - T0;
  let snap = { t };
  try {
    const fh = await iframeHandle();
    if (fh) {
      const inner = await fh.evaluate((el) => {
        const w = el.contentWindow;
        const doc = w.document;
        const fx = w.__wbOctreeFx && w.__wbOctreeFx.state ? w.__wbOctreeFx.state() : null;
        const sk = w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
        const poster = doc.getElementById('poster');
        const canvas = doc.querySelector('canvas');
        return {
          iframePosterDisplay: poster ? poster.style.display : 'no-el',
          canvasOpacityVar: doc.documentElement.style.getPropertyValue('--canvas-opacity') || '(unset)',
          hasCanvas: !!canvas,
          fx,
          skeletonPhase: sk ? sk.phase : null,
        };
      });
      snap.t = t;                 // ★ 保留外层时间戳（此前被整体覆盖丢失）
      Object.assign(snap, inner);
    }
  } catch (e) { snap.fxError = String(e).slice(0, 120); }
  try {
    // 父页海报可见性（.sg-modal-poster / 外层 poster div，取最保守状态）
    snap.parentPosterVisible = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('[class*="poster" i]'));
      const vis = els.filter((e) => e.offsetParent !== null);
      return vis.length > 0;
    });
    // 画面黑度代理：截帧算 png 字节数（黑屏极小；★注意海报可见时会抬高基线，仅作参考）
    const shot = await page.screenshot({ type: 'jpeg', quality: 30 });
    snap.frameKB = Math.round(shot.length / 1024);
    // ★ 每 ~10s 存一张 PNG 关键帧（frameKB 判不了黑，肉眼验收用）
    if (t - lastKfAt > 10000) {
      lastKfAt = t;
      writeFileSync(join(OUT, `kf-${String(Math.round(t / 1000)).padStart(3, '0')}s.png`), shot);
    }
  } catch (e) { snap.shotError = String(e).slice(0, 120); }
  timeline.push(snap);
  await page.waitForTimeout(STEP);
}

// 每 ~4s 存一张 png 关键帧（从 timeline 抽样另存太贵，这里只存 6 张整程截图）
writeFileSync(join(OUT, 'timeline.json'), JSON.stringify(timeline, null, 2));
writeFileSync(join(OUT, 'console.log'), consoleLines.join('\n'));

// 摘要
const firstReady = timeline.find((s) => s.fx && s.fx.coarseReady);
const firstFrameKB = timeline.find((s) => s.frameKB > 40);
const lastFx = [...timeline].reverse().find((s) => s.fx);
console.log('\n===== 摘要 =====');
console.log('coarseReady 闩锁时刻:', firstReady ? firstReady.t + 'ms' : '未闩锁');
console.log('首帧画面变复杂时刻(frameKB>40):', firstFrameKB ? firstFrameKB.t + 'ms' : '全程未出现');
console.log('最终 fx 状态:', lastFx ? JSON.stringify({ patched: lastFx.fx.patched, renderers: lastFx.fx.renderers, coarseReady: lastFx.fx.coarseReady, reason: lastFx.fx.reason, error: lastFx.fx.error }) : '无');
const parentReveal = consoleLines.filter((l) => /revealPoster|海报纸/.test(l));
console.log('父页揭幕日志:', parentReveal.slice(0, 6));
await b.close();
