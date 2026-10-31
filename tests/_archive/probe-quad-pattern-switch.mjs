/**
 * probe-quad-pattern-switch.mjs —— 非 LOD(quad/GLSL) 图案切换 单次取证
 *
 * 回答三个问题（一次运行采齐）：
 *   Q1 加载完成后模型默认处于什么显形态（是否被 pref.last 恢复的图案接管）？
 *   Q2 点击图案面板按钮后：setStrategy/rebuild/replay 是否成功、时间轴是否重播？
 *   Q3 每次切换画面是否真的变化（PNG 关键帧肉眼对比 + m14/m15 状态）。
 *
 * 用法：CARD_KEYWORD=四合院 DURATION=60000 [REALGPU=1] node tests/probe-quad-pattern-switch.mjs
 * 输出：tests/out/quad-switch/timeline.json + 关键帧 PNG + console 全文
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const DURATION = Number(process.env.DURATION || 60000);
const KEYWORD = process.env.CARD_KEYWORD || '四合院';
const OUT = join(process.cwd(), 'tests', 'out', 'quad-switch');
mkdirSync(OUT, { recursive: true });

const consoleLines = [];
const timeline = [];

const args = ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs', '--disable-http-cache'];
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });
const page = await b.newPage({ viewport: { width: 1100, height: 700 } });

page.on('console', (msg) => {
  const t = Date.now() - T0;
  const txt = `[${t}ms][${msg.type()}] ${msg.text()}`;
  consoleLines.push(txt);
  if (/wb:(pattern|ordertex|skeleton|reveal|strategies)|图案|恢复上次|重播|fillFrom/.test(txt)) {
    console.log(txt.slice(0, 200));
  }
});
page.on('pageerror', (err) => consoleLines.push(`[${Date.now() - T0}ms][pageerror] ${err.message}`));

const T0 = Date.now();

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(3500);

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
console.log('已点开模型卡片，等待渲染就绪…');
await page.waitForTimeout(12000);   // 等四层至少推进到中段

const fh = () => page.$('.sg-modal-iframe');

async function snapState(label) {
  const t = Date.now() - T0;
  let s = { t, label };
  try {
    const h = await fh();
    if (h) {
      Object.assign(s, await h.evaluate((frameEl) => {
        const w = frameEl.contentWindow;
        const sk = w.__wbSkeleton && w.__wbSkeleton.state ? w.__wbSkeleton.state() : null;
        const ot = w.__wbOrderTex && w.__wbOrderTex.state ? w.__wbOrderTex.state() : null;
        const rv = w.__wbReveal && w.__wbReveal.state ? w.__wbReveal.state() : null;
        const lp = w.__wbLoop ? { appFound: w.__wbLoop.appFound(), forced: w.__wbLoop.forced() } : null;
        return { sk, order: ot, reveal: rv, loop: lp };
      }));
    }
  } catch (e) { s.err = String(e).slice(0, 100); }
  try {
    const shot = await page.screenshot({ type: 'png' });
    writeFileSync(join(OUT, `snap-${label}-${Math.round(t / 1000)}s.png`), shot);
  } catch (e) { /* ignore */ }
  timeline.push(s);
  console.log(`[${label}] t=${t} sk=${JSON.stringify(s.sk)}`);
  return s;
}

await snapState('0-loaded');

// 定时采样：观察时间轴 el/stalls 随真实时间的推进
for (const wait of [25, 25, 25, 25]) {
  await page.waitForTimeout(wait * 1000);
  await snapState(`${Math.round((Date.now() - T0) / 1000)}s`);
}

// 收尾：触发一次图案切换，验证 replay 是否可见重播（四层时间轴应回到 L2 起点再走完）
try {
  const h = await fh();
  const sw = await h.evaluate((frameEl) => {
    const w = frameEl.contentWindow;
    const fp = w.__wbFxPanel;
    if (!fp || typeof fp.apply !== 'function') return { error: 'no-facade' };
    const before = fp.state ? fp.state().strategy : null;
    const r = fp.apply('ring', {});
    return { before, result: r, after: fp.state ? fp.state().strategy : null };
  });
  console.log('切换 ring ⇒', JSON.stringify(sw));
} catch (e) { console.log('switch-err', String(e).slice(0, 80)); }
await snapState('switch-1');           // 期望：phase 回落到 L2、el 复位
await page.waitForTimeout(38000);
await snapState('switch-2');           // 期望：回到 L4（done），说明重播真的走完了

writeFileSync(join(OUT, 'timeline.json'), JSON.stringify(timeline, null, 2));
writeFileSync(join(OUT, 'console.log'), consoleLines.join('\n'));
console.log('\n===== 摘要 =====');
for (const s of timeline) console.log(`${s.t}ms [${s.label}] sk=${JSON.stringify(s.sk)} order=${JSON.stringify(s.order)}`);
await b.close();
