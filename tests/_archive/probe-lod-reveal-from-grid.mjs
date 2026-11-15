/**
 * probe-lod-reveal-from-grid.mjs —— 复刻用户真实路径的揭幕计时取证（2026-10-14）
 *
 * 背景：真机截图显示粗瓦片大量 (disk cache) 命中（m29 预热+悬停预热生效），但海报 6s 仍未揭。
 *       怀疑闩锁被某个晚于「瓦片就绪」的条件卡住。本探针复刻：3D 展厅 → 滚动找 石头绿植园 → 点开，
 *       逐 200ms 记录海报 DOM 状态 + iframe 内 m27 state，抓完整 console 时间戳链。
 *
 * 用法：REALGPU=1 node tests/probe-lod-reveal-from-grid.mjs
 * 输出：tests/out/lod-reveal/report.json + console.txt
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'lod-reveal');
mkdirSync(OUT, { recursive: true });

const T0 = Date.now();
const ts = () => Date.now() - T0;
const lines = [];
const log = (s) => { lines.push(`[${ts()}ms] ${s}`); console.log(`[${ts()}ms] ${s}`); };

const args = ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'];
if (process.env.REALGPU !== '1') args.push('--use-angle=swiftshader');
const b = await chromium.launch({ headless: true, args });
const page = await b.newPage({ viewport: { width: 1280, height: 800 } });

page.on('console', (msg) => {
  const t = msg.text();
  if (/wb:octree-preload|wb:octree-fx|wb:octree-ready|Showcase|poster|海报|闩锁|无缝|预热|reveal/i.test(t)) {
    lines.push(`[${ts()}ms][console] ${t.slice(0, 300)}`);
  }
});
page.on('pageerror', (err) => lines.push(`[${ts()}ms][pageerror] ${err.message}`));

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
log('页面已打开');

// ── 1.（默认页签即 3D 展厅网格，点击导航反而清空列表，故不点）──────────
await page.waitForSelector('.showcase-card', { timeout: 25000 });
log('网格已渲染');

// ── 2. 虚拟滚动逐屏找 石头绿植园 ─────────────────────────────────────
let clicked = false;
for (let i = 0; i < 60 && !clicked; i++) {
  const card = page.locator('.showcase-card', { hasText: '石头绿植园' }).first();
  if ((await card.count()) > 0) {
    log(`第 ${i} 屏找到卡片，点击`);
    await card.scrollIntoViewIfNeeded();
    await card.click();
    clicked = true;
    break;
  }
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(320);
}
if (!clicked) { log('未找到 石头绿植园 卡片，退出'); writeFileSync(join(OUT, 'console.txt'), lines.join('\n')); await b.close(); process.exit(1); }

// ── 3. 等 iframe 出现，开始逐帧记录 ──────────────────────────────────
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
log('modal iframe 已出现');
const modal = page.locator('.sg-modal, [class*=modal]').first();

const sample = async () => {
  try {
    return await page.evaluate(() => {
      const out = {};
      const poster = document.querySelector('[class*=poster]');
      if (poster) {
        const cs = getComputedStyle(poster);
        out.poster = { cls: poster.className.slice(0, 80), opacity: cs.opacity, display: cs.display, vis: cs.visibility };
      } else out.poster = null;
      const f = document.querySelector('.sg-modal-iframe');
      if (f && f.contentWindow && f.contentWindow.__wbOctreeFx && f.contentWindow.__wbOctreeFx.state) {
        const s = f.contentWindow.__wbOctreeFx.state();
        out.fx = { coarseReady: s.coarseReady, renderers: s.renderers, modeKey: s.modeKey, progress: s.progress, phase: s.phase };
      }
      return out;
    });
  } catch (e) { return { err: String(e.message).slice(0, 120) }; }
};

let liftedAt = -1, latchedAt = -1;
const tModal = ts();
for (let i = 0; i < 150; i++) {   // 上限 30s
  const s = await sample();
  if (s.fx && latchedAt < 0 && s.fx.coarseReady) { latchedAt = ts() - tModal; log(`闩锁 coarseReady=true（+${latchedAt}ms after iframe）`); }
  const p = s.poster;
  const gone = !p || p.opacity === '0' || p.display === 'none' || p.vis === 'hidden';
  if (gone && liftedAt < 0) { liftedAt = ts() - tModal; log(`海报已揭（+${liftedAt}ms after iframe）poster=${JSON.stringify(p)}`); break; }
  if (i % 10 === 0) log(`t+${ts() - tModal}ms poster=${JSON.stringify(p)} fx=${JSON.stringify(s.fx)}`);
  await page.waitForTimeout(200);
}
if (liftedAt < 0) log('30s 内海报未揭！');

// 终态快照
await page.waitForTimeout(2000);
const final = await sample();
log(`终态: ${JSON.stringify(final)}`);

writeFileSync(join(OUT, 'report.json'), JSON.stringify({ liftedAt, latchedAt, final }, null, 2));
writeFileSync(join(OUT, 'console.txt'), lines.join('\n'));
log(`完成 → ${OUT}`);
await b.close();
