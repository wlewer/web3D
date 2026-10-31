/**
 * _diag_c5.mjs —— C5 双倍下载定位探针（只读取证，不改业务代码）
 *
 * 复刻 probe.mjs 的「悬浮网格预览 → 点击开弹窗」真实用户路径，
 * 对每一个 .sog/.ply/.spz/.webp 响应记录：
 *   - 发起帧（initiator frame url）：弹窗 iframe / 网格预览 iframe / 父页面
 *   - 状态、content-length、请求 Range 头、是否 fromCache、相对点击时刻
 * 据此判定双倍下载来源：
 *   A) 两个 iframe 各自拉一次（预览 iframe 未卸载）
 *   B) 引擎帧内同 URL 两次 GET（引擎内部双拉 / Range+全量）
 */
import { chromium } from 'playwright';

const NAME = process.argv[2] || '新鲜水果店';
const WITH_HOVER = !process.argv.includes('--nohover');
const DIRECT = process.argv.includes('--direct');
const POLL = 250, MAX = 60000;

const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
page.on('console', m => {
  const t = m.text();
  if (t.includes('[DIAG') || t.includes('[engine]') || t.includes('[wb:fit]') || t.includes('[Showcase]')) {
    console.log('  [browser]', t.slice(0, 260));
  }
});

const recs = [];
let T0 = 0;
page.on('response', r => {
  if (!T0) return;
  const u = r.url();
  const cu = u.split('?')[0];
  if (!/\.(sog|ply|spz|webp)$/i.test(cu) || /meta\.json$|api\//.test(u)) return;
  const f = r.request().frame();
  const frameUrl = f ? f.url() : '(no-frame)';
  recs.push({
    t: Date.now() - T0,
    u: cu.replace(/^https?:\/\/[^/]+/, ''),
    status: r.status(),
    cl: r.headers()['content-length'] || '',
    range: r.request().headerValue('range') || '(none)',
    cache: (() => { try { return r.fromCache(); } catch { return '?' } })(),
    initiator: frameUrl.replace(/^https?:\/\/[^/]+/, '').slice(0, 90),
  });
});

// 目标模型 URL（direct 模式下必填/默认）：
const DEFAULT_SOG = '/static-models/supersplat/8lyjqjzl/model.sog';   // 纹刺绣云肩（raw 单文件 .sog）
const DIRECT_URL = NAME.startsWith('/') ? NAME : DEFAULT_SOG;

if (DIRECT) {
  // ★ 绕过网格懒加载：直接打开 viewer26 引擎页（等价于弹窗 iframe，但父页 overlay 不在）
  const u = `http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=${encodeURIComponent(DIRECT_URL)}&noui=true&noanim=true`;
  T0 = Date.now();
  console.log('DIRECT goto:', u);
  await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 60000 });
} else {
  await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3500);

  // 可选地：悬浮触发网格懒挂载预览 iframe（真实用户路径）
  if (WITH_HOVER) {
    const loc = page.getByText(NAME, { exact: false }).first();
    try { await loc.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); await loc.hover({ force: true }); await page.waitForTimeout(4000); } catch {}
  }

  // 先滚动触发懒加载，直到目标卡片出现在 DOM
  let present = false;
  for (let i = 0; i < 40 && !present; i++) {
    const loc = page.getByText(NAME, { exact: false }).first();
    if (await loc.count() > 0) { present = true; break; }
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    await page.waitForTimeout(500);
  }
  // 点击开弹窗
  let clicked = false;
  for (let i = 0; i < 10 && !clicked; i++) {
    const loc = page.getByText(NAME, { exact: false }).first();
    if (await loc.count() > 0) { await loc.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(400); await loc.click({ force: true }).catch(() => {}); clicked = true; break; }
    await page.waitForTimeout(500);
  }
  T0 = Date.now();
  console.log(`T0 set @ click. withHover=${WITH_HOVER} clicked=${clicked}`);
}

// 记录此刻所有 content= iframe（含面积/发起者归属）
const framesAtClick = await page.evaluate(() => {
  return [...document.querySelectorAll('iframe')].map(f => {
    const rc = f.getBoundingClientRect();
    return { src: (f.getAttribute('src') || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 120), w: Math.round(rc.width), h: Math.round(rc.height) };
  });
});
console.log('iframe@click:', JSON.stringify(framesAtClick, null, 0));

const t0 = Date.now();
while (Date.now() - t0 < MAX) {
  await page.waitForTimeout(POLL);
  // 每 2s 快照 iframe 数量，观察是否有第二个 content= iframe 出现
  if ((Date.now() - t0) % 2000 < POLL) {
    const n = await page.evaluate(() => [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content=')).length);
    if (n >= 2) console.log(`  [t=${Date.now()-T0}ms] 检测到 >=2 个 content= iframe`);
  }
  if (Date.now() - t0 > 35000) break;
}

await page.waitForTimeout(300);
console.log('\n==== .sog/.ply/.spz/.webp 请求明细 ====');
for (const r of recs) console.log(`  +${r.t}ms st=${r.status} cl=${r.cl||'?'} range=${r.range} cache=${r.cache} | ${r.u}`);
console.log('\n==== 按发起帧归类 ====');
const byFrame = {};
for (const r of recs) (byFrame[r.initiator] ??= []).push(r);
for (const [fr, rs] of Object.entries(byFrame)) {
  console.log(`\n[frame] ${fr}`);
  const urls = {};
  for (const r of rs) urls[r.u] = (urls[r.u] || 0) + 1;
  for (const [u, c] of Object.entries(urls)) console.log(`   ${c>1?'❌':'·'} x${c}  ${u}`);
}
await b.close();
console.log('\nDONE');
