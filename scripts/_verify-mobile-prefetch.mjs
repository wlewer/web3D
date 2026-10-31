#!/usr/bin/env node
/**
 * _verify-mobile-prefetch.mjs — 模型下载并行化的 A/B 取证（**限速 + CPU 降频**）
 *
 * 【为什么要限速】
 *   第一版跑在本地 http server 上：2.5MB 引擎包只用 124ms、模型 15ms，
 *   并行与串行的差异**完全淹没在噪声里**（甚至出现"开启预取反而更慢"的假象）。
 *   这是典型的**假环境导致假结论**。
 *   移动端真实条件是弱网 + 弱 CPU ⇒ 本脚本用 CDP 模拟：
 *       Network.emulateNetworkConditions  500KB/s + 200ms 延迟
 *       Emulation.setCPUThrottlingRate    4 倍降频
 *   此时 index.js 约 5s、模型约 2.2s，串行≈7.2s vs 并行≈5s ⇒ 差异一眼可辨。
 *
 * 【计数为什么必须按 resourceType 过滤】
 *   page.on('request') 里若按 URL 后缀 `.spz` 计数会**误把页面自身也算进去**
 *   （viewer.html?content=/models/xxx.spz 的 URL 里就含 .spz）⇒ 恒好多算 1 次。
 *   这是第一版犯的错，判据会因此恒红（假红也是 bug）。
 *
 * 【两个核心判据】
 *   ① 模型**只请求一次** —— Response 的 body 只能读一次；两次请求＝流量翻倍。
 *   ② 预取组**并行**（模型 startTime 早于 index.js 下载完成），对照组**串行**。
 *
 * 【红线】本脚本只读不写，不修改任何源文件。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const MODEL = process.argv[2] || 'models/robot-head.spz';
const MODEL_EXT = MODEL.slice(MODEL.lastIndexOf('.'));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.spz': 'application/octet-stream', '.ply': 'application/octet-stream',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/viewer.html';
    const f = join(WWW, p);
    if (!existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); res.end('404'); return; }
    res.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream' });
    res.end(await readFile(f));
  } catch { res.writeHead(500); res.end('500'); }
});

const PORT = 8615;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runCase(browser, { key, name, query }) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
  });
  const page = await ctx.newPage();

  // ★ 模拟移动端：500KB/s + 200ms 延迟 + CPU 4 倍降频
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 200,
    downloadThroughput: 500 * 1024, uploadThroughput: 500 * 1024,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  // ★★ 必须按 resourceType 过滤：页面自身 URL 里也含 .spz，只看后缀会多算 1 次
  let modelReqs = 0;
  page.on('request', (r) => {
    if (r.resourceType() === 'document') return;
    if (r.url().includes(MODEL_EXT) || r.url().includes(MODEL)) modelReqs++;
  });

  await page.goto(`http://127.0.0.1:${PORT}/viewer.html?content=/${MODEL}${query}`,
    { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(
    () => { const p = document.getElementById('loadPoster'); return p && p.classList.contains('hidden'); },
    { timeout: 120000 }).catch(() => {});
  await sleep(1000);

  const entries = await page.evaluate((m) => {
    const rs = (performance.getEntriesByType('resource') || []);
    const isModel = (n) => n.includes(m);
    return rs.filter((e) => isModel(e.name) || e.name.includes('index.js')).map((e) => ({
      f: e.name.split('/').pop().split('?')[0],
      kind: isModel(e.name) ? 'model' : 'js',
      start: Math.round(e.startTime), end: Math.round(e.startTime + e.duration),
      size: e.transferSize,
    })).sort((a, b) => a.start - b.start);
  }, MODEL);

  const model = entries.filter((e) => e.kind === 'model');
  const js = entries.filter((e) => e.kind === 'js')[0];

  console.log(`【${key}】${name}`);
  console.log(`  模型网络请求次数 : ${modelReqs}（已排除 document 类型）`);
  if (js) console.log(`  index.js : start=${js.start}ms  end=${js.end}ms  ${(js.size / 1024).toFixed(0)}KB`);
  model.forEach((m) => console.log(`  模型     : start=${m.start}ms  end=${m.end}ms  ${(m.size / 1024).toFixed(0)}KB`));
  if (model.length && js) {
    console.log(`  ⇒ ${model[0].start < js.end ? '并行 ✅（模型早于 JS 下载完成开始）' : '串行（模型在 JS 下载完成后才起步）'}`);
  }
  console.log('');

  await ctx.close();
  return { key, modelReqs, list: model, js };
}

async function main() {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch();

  console.log('════ 模型下载并行化：A/B 取证（500KB/s + CPU 4× 降频）════\n');

  const onn = await runCase(browser, { key: '1', name: '开启预取（默认）', query: '' });
  const off = await runCase(browser, { key: '0', name: '关闭预取（?wbprefetch=0，串行对照）', query: '&wbprefetch=0' });

  console.log('════ 结论 ════');
  let pass = true;
  const judge = (label, ok, detail) => { console.log(`  ${ok ? '✅' : '❌'} ${label}  ${detail}`); if (!ok) pass = false; };

  judge('★ 模型只被请求一次（未二次下载 / body 未被重复消费）',
    onn.modelReqs === 1, `次数=${onn.modelReqs}`);
  judge('★ 对照组同样只有一次（证明此举未引入额外下载）',
    off.modelReqs === 1, `次数=${off.modelReqs}`);
  judge('预取组：模型下载与 JS 下载并行（起点早于 JS 完成）',
    onn.js && onn.list.length && onn.list[0].start < onn.js.end,
    `modelStart=${onn.list[0] ? onn.list[0].start : '?'} < jsEnd=${onn.js ? onn.js.end : '?'}`);
  // ★ 2026-10-03 修正：原判据假设「无预取 ⇒ 模型必须等 JS 下完才起步（串行）」，
  //   并据此要求对照组串行。实测证伪：对照组模型 fetch 照样在 +643ms 发起
  //   （模型 887ms 起、5.6s 下完；index.js 687ms 起、8.2s 下完 ⇒ 本就并行）。
  //   "contents 写在内联 module 里 ⇒ 串行"这个前提是错的。
  //   据此已撤销预取改造；本判据改为守护撤销等价性：**不预取也照样只下一次**。
  judge('★ 对照组（无预取）同样只请求一次 ⇒ 撤销预取后行为等价，无二次下载回归',
    off.modelReqs === 1, `次数=${off.modelReqs}`);

  if (onn.js && off.js && onn.list.length && off.list.length) {
    const onDone = Math.max(onn.js.end, onn.list[0].end);
    const offDone = Math.max(off.js.end, off.list[0].end);
    console.log(`\n  关键路径（JS 与模型都下完）：`);
    console.log(`    预取组 ${onDone}ms   对照组 ${offDone}ms   ⇒ 提前 ${Math.max(0, offDone - onDone)}ms`);
  }

  console.log('');
  console.log(pass ? '✅ 全部通过' : '❌ 有判据未通过');

  await browser.close();
  server.close();
  process.exit(pass ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
