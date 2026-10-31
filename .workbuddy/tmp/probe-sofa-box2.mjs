// 其域-沙发（meta.json SOG）：第一次 vs 第二次加载 —— 全程取证
// 目标：拿到「立方体框」出现的确切时刻与当时的 cap/密度状态
// ★ 抓帧走「页面加载后注册的 rAF + drawImage → toDataURL」（GPU 满载时 Playwright 截屏会超时；
//   且必须后注册，否则 rAF 排在 three.js 渲染前、读到已清空的缓冲 = 全黑）
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5191';
const MODEL = process.env.MODEL ?? '其域-沙发';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

const GRABBER = () => {
  const w = window;
  w.__wbShots = {};
  w.__wbShotReq = null;
  const grab = () => {
    const src = document.querySelector('canvas');
    if (!src || !src.width) return null;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c.toDataURL('image/png');
  };
  const loop = () => {
    const tag = w.__wbShotReq;
    if (tag) { w.__wbShotReq = null; try { w.__wbShots[tag] = grab(); } catch (e) { w.__wbShots[tag] = 'ERR:' + String(e); } }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
};

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
await page.evaluate(GRABBER);

const probe = () =>
  page.evaluate(() => ({
    sil: window.__silDebug ?? null,
    silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
    cap: window.__wbCap ?? null,
    slots: window.__wbFillSlots ?? null,
    fill: window.__wbFill ? { n: window.__wbFill.n, count: window.__wbFill.count, sk: window.__wbFill.sk } : null,
    ramp: window.__wbRamp ? { k: +(window.__wbRamp.k ?? 0).toFixed(3), n: window.__wbRamp.n, done: !!window.__wbRamp.done } : null,
  }));

const runLoad = async (tag) => {
  const t0 = Date.now();
  await page.getByText(MODEL).first().click();
  const seq = [];
  let shot = 0;
  while (Date.now() - t0 < 45_000) {
    const s = await probe();
    const t = Date.now() - t0;
    seq.push({ t, ...s });
    if (t < 14_000 && shot < 14 && t >= shot * 1000) {
      await page.evaluate((tv) => { window.__wbShotReq = tv; }, `${tag}-t${String(Math.round(t / 1000)).padStart(2, '0')}s`);
      await page.waitForTimeout(120);
      shot += 1;
    }
    if (s.ramp?.done || t > 40_000) break;
    await page.waitForTimeout(220);
  }
  return seq;
};

console.log(`① 第一次加载（缓存 miss）: ${MODEL}`);
const first = await runLoad('sofa1');
console.log('② reload → 第二次加载（缓存 hit）');
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
await page.evaluate(GRABBER);
const second = await runLoad('sofa2');

const shots = await page.evaluate(() => window.__wbShots ?? {});
for (const [tag, url] of Object.entries(shots)) {
  if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) { console.log(`  ⚠ ${tag}: ${String(url).slice(0, 60)}`); continue; }
  const buf = Buffer.from(url.split(',')[1], 'base64');
  writeFileSync(resolve(OUT, `${tag}.png`), buf);
}
writeFileSync(resolve(OUT, 'sofa-box.json'), JSON.stringify({ first, second, errs }));

const line = (x) =>
  `  ${String((x.t / 1000).toFixed(2)).padStart(6)}  silN=${String(x.sil?.n ?? '-').padStart(7)} hit=${String(x.sil?.hit ?? '-').padStart(5)}  cell=${String(x.cap?.cellCap ?? '-').padStart(6)} eff=${String(x.cap?.effective ?? '-').padStart(7)}  fill=${String(x.fill?.n ?? '-').padStart(7)}  ramp=${String(x.ramp?.k ?? '-').padStart(5)}  zero=${x.slots?.zeroAfter ?? '-'}`;
console.log('\n════ 第一次 ════');
first.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));
console.log('\n════ 第二次 ════');
second.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));
console.log('\nconsole errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
