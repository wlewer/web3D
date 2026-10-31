import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 960 } });

const t0 = Date.now();
const T = () => Date.now() - t0;
const log = (...a) => console.log(...a);

// 网络：捕获 iframe 内 SOG/模型下载（慢响应）
const slow = [];
const reqStart = new Map();
page.on('request', (r) => reqStart.set(r.url(), Date.now()));
page.on('response', (r) => {
  const u = r.url();
  const s = reqStart.get(u);
  if (s) {
    const dur = Date.now() - s;
    const cl = r.headers()['content-length'];
    if (dur > 400 || (cl && +cl > 500000)) slow.push({ u: u.slice(-60), dur, cl: cl ? (+cl / 1e6).toFixed(1) + 'MB' : '?' });
  }
});

// 引擎日志
const calib = { t: -1 };
page.on('console', (m) => {
  const s = m.text();
  if (/时间轴标定/.test(s)) { calib.t = T(); log(`  ${String(T()).padStart(6)}ms [引擎] 时间轴标定`); }
  if (/fast-reveal/.test(s)) log(`  ${String(T()).padStart(6)}ms [引擎] fast-reveal`);
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);

// 父页高频采样器：记录主线程被阻塞的间隙（iframe 同源同主线程）
await page.evaluate(() => {
  window.__samp = [];
  let last = performance.now();
  window.__iv = setInterval(() => {
    const now = performance.now();
    window.__samp.push(now - last);
    last = now;
  }, 40);
});

log('  0ms [点击 叁月陶艺]');
await page.evaluate(() => {
  const card = [...document.querySelectorAll('[class*=card]')].filter(c => (c.innerText || '').includes('叁月陶艺'))[0];
  const btn = card && card.querySelector('.sg-card-detail-btn, button');
  (btn || card).click();
});

// 轮询海报揭示
let reveal = -1;
for (let i = 0; i < 70; i++) {
  await page.waitForTimeout(400);
  const op = await page.evaluate(() => {
    const p = document.querySelector('.sg-modal-poster');
    return p ? getComputedStyle(p).opacity : 'gone';
  }).catch(() => 'gone');
  if (op === 'gone' || (+op < 0.05)) { reveal = T(); log(`  ${String(T()).padStart(6)}ms [海报揭开] opacity=${op}`); break; }
}

await page.waitForTimeout(2000);
// 收集采样
const samp = await page.evaluate(() => window.__samp || []);
clearInterval(await page.evaluate(() => window.__iv));
// 饿死窗口（单帧间隔 > 150ms 视为被阻塞）
const TH = 150;
let windows = [];
let cur = null;
let total = 0, preCal = 0, postCal = 0;
// 采样索引 → 时间需近似：用累计和重建时间轴
let acc = 0;
for (let i = 0; i < samp.length; i++) {
  acc += samp[i];
  if (samp[i] > TH) {
    if (!cur) cur = { start: acc - samp[i], end: acc, dur: samp[i] };
    else { cur.end = acc; cur.dur += samp[i]; }
    total += samp[i];
    if (calib.t > 0) { if (acc - samp[i] < calib.t) preCal += samp[i]; else postCal += samp[i]; }
  } else if (cur) { windows.push(cur); cur = null; }
}
if (cur) windows.push(cur);

log('\n=== 非 LOD 时间分布（叁月陶艺 9.9M SOG）===');
log(`  点击→标定:   ${calib.t > 0 ? calib.t + 'ms' : 'n/a'}  (含下载+解码+建资源)`);
log(`  标定→揭幕:   ${reveal > 0 && calib.t > 0 ? (reveal - calib.t) + 'ms' : 'n/a'}`);
log(`  点击→揭幕:   ${reveal > 0 ? reveal + 'ms' : 'n/a'}`);
log(`  主线程饿死总时长: ${total}ms （${windows.length} 段，阈值>${TH}ms）`);
log(`    其中 标定前饿死: ${preCal}ms | 标定后饿死: ${postCal}ms`);
log('  饿死窗口:');
windows.slice(0, 12).forEach(w => log(`    [${w.start.toFixed(0)}~${w.end.toFixed(0)}] ${w.dur.toFixed(0)}ms`));
log('\n  慢网络响应(下载阶段候选):');
slow.sort((a, b) => b.dur - a.dur).slice(0, 6).forEach(s => log(`    ${s.dur}ms ${s.cl} ${s.u}`));

await browser.close();
