import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 体验层验证②：网络感知档位 → 真正收益是**流量**（不是首帧）
 * -------------------------------------------------------------------------
 * 场景：wrapper 打开 euro-d50，net=3g（弱网）。
 *   tier=0 → 强制完整档（euro-d50 LOD）
 *   tier=1 → 弱网自动降档（euro-d25 LOD）
 * 度量：内容字节（CDP，未节流以免影响完成）、首帧（信息性）。
 * 断言：降档省流量 ≥30%，且确实换成轻量资产。
 */
const BASE = 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 1280, H = 720;
const DWELL = Number(process.env.DWELL || 15_000);

async function measure(tierOn) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => {
    try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ }
  });

  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  const urlById = new Map();
  let contentBytes = 0;
  let contentCount = 0;
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const u = urlById.get(e.requestId) || '';
    if (/[/](vrlab-sog|static-models)[/]/.test(u)) {
      contentBytes += e.encodedDataLength || 0;
      contentCount += 1;
    }
  });

  const t0 = Date.now();
  await p.goto(`${BASE}/app/_viewer_xp/index.html?scene=euro-d50&prefetch=0&tier=${tierOn ? 1 : 0}&net=3g`,
    { waitUntil: 'domcontentloaded', timeout: 300_000 });

  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(300);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const state = await p.evaluate(() => window.__xp.state());
  await br.close();
  return {
    tierOn, firstMs,
    asset: state.asset, tier: state.tier,
    contentMB: +(contentBytes / 1048576).toFixed(2),
    requests: contentCount,
  };
}

const off = await measure(0);
console.log(`档位关闭（强制完整）→ 流量 ${off.contentMB} MB / ${off.requests} 请求 · 首帧 ${off.firstMs ?? '—'} ms · 资产 ${off.asset}`);
const on = await measure(1);
console.log(`档位开启（弱网降档）→ 流量 ${on.contentMB} MB / ${on.requests} 请求 · 首帧 ${on.firstMs ?? '—'} ms · 档位 ${on.tier} · 资产 ${on.asset}`);

writeFileSync(resolve(OUT, `xp-tier-${Date.now()}.json`), JSON.stringify({ off, on }, null, 2));

const fails = [];
if (off.contentMB <= 0 || on.contentMB <= 0) fails.push('流量统计为 0（采集失败）');
if (off.firstMs == null || on.firstMs == null) fails.push('有场景未出画');
if (!String(on.asset).includes('euro-d25')) fails.push(`弱网未降档（实际资产 ${on.asset}）`);
const save = off.contentMB > 0 ? (off.contentMB - on.contentMB) / off.contentMB : 0;
if (save < 0.3) fails.push(`降档未显著省流量（${off.contentMB} → ${on.contentMB} MB，${(save * 100).toFixed(0)}%）`);

console.log(`\n流量：${off.contentMB} → ${on.contentMB} MB（省 ${(save * 100).toFixed(0)}%）`);
console.log(`首帧：${off.firstMs} → ${on.firstMs} ms（信息性：首帧由引擎启动主导，降档主要省流量）`);
if (fails.length) { console.error('✗ ' + fails.join(' | ')); process.exit(1); }
console.log('✓ 体验层（网络感知档位）有效：弱网自动降档，流量显著下降');
