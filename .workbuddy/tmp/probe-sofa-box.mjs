// 其域-沙发（meta.json SOG）：第一次 vs 第二次加载 —— 全程取帧 + cap 探针
// 目标：拿到「立方体框」出现的确切时刻与当时的 cap/密度状态
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE_URL ?? 'http://localhost:5190';
const MODEL = process.env.MODEL ?? '其域-沙发';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));

await page.goto(`${BASE}/test/spark-lod-demo`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);

const box = await page.locator('canvas').first().boundingBox();
const clip = box ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined;
const shoot = (p) => page.screenshot({ path: p, clip, animations: 'allow' });

const probe = () =>
  page.evaluate(() => ({
    sil: window.__silDebug ?? null,
    silMs: window.__silMs != null ? Math.round(window.__silMs) : null,
    cap: window.__wbCap ?? null,
    slots: window.__wbFillSlots ?? null,
    cov: window.__wbCov ?? null,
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
    // 前 12 秒每 600ms 抓一帧（覆盖下载→剪影→填充早期）
    if (t < 12_000 && shot < 20 && t >= shot * 600) {
      await shoot(resolve(OUT, `sofa-${tag}-t${String(Math.round(t / 100)).padStart(3, '0')}.png`));
      shot += 1;
    }
    if (s.ramp?.done || t > 40_000) break;
    await page.waitForTimeout(250);
  }
  return seq;
};

console.log(`① 第一次加载（缓存 miss）: ${MODEL}`);
const first = await runLoad('1st');
writeFileSync(resolve(OUT, 'sofa-box-1st.json'), JSON.stringify(first));

console.log('② reload → 第二次加载（缓存 hit）');
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1200);
const second = await runLoad('2nd');
writeFileSync(resolve(OUT, 'sofa-box-2nd.json'), JSON.stringify(second));

const line = (x) =>
  `  ${String((x.t / 1000).toFixed(2)).padStart(6)}  silN=${String(x.sil?.n ?? '-').padStart(7)} hit=${String(x.sil?.hit ?? '-').padStart(5)}  cellCap=${String(x.cap?.cellCap ?? '-').padStart(7)} eff=${String(x.cap?.effective ?? '-').padStart(7)}  fill=${String(x.fill?.n ?? '-').padStart(7)}/${String(x.fill?.count ?? '-').padStart(7)}  ramp=${String(x.ramp?.k ?? '-').padStart(5)}  zero=${x.slots?.zeroAfter ?? '-'}`;

console.log('\n════ 第一次 ════');
first.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));
console.log('\n════ 第二次 ════');
second.filter((x) => x.t % 1000 < 300).forEach((x) => console.log(line(x)));

console.log('\nconsole errors:', errs.length ? errs.slice(0, 3) : '无');
await browser.close();
