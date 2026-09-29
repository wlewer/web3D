/**
 * ★ 画质对比探针（2026-09-29）：首页四层管线终态 vs showcase viewer26 终态
 *
 *   node src/web-frontend/scripts/_probe-quality.mjs [--skip-showcase]
 *
 * 回答的问题：用户实测「同一模型，showcase 引擎清晰锐利、测试界面终态糊+泛灰」。
 * 取证维度（不猜，全实测）：
 *   ① 实际加载的模型 URL（网络层，判断两边是否同源文件）
 *   ② canvas 物理分辨率 vs CSS 尺寸（检测 CSS 拉伸模糊）
 *   ③ renderer pixelRatio / toneMapping 证据（探针字段 + 全局对象）
 *   ④ 终态帧 rAF 抓帧 → 清晰度(平均梯度) / 饱和度 / 均亮 三指标同口径对比
 *
 * 环境铁律沿用 verify-pc-pss.mjs：预热页先行；抓帧只在页面内 rAF。
 */
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = 'd:/HBuilderProjects/web3D/src/web-frontend/scripts';
const OUT = `${HERE}/_quality-shots`;
mkdirSync(OUT, { recursive: true });

const args = process.argv.slice(2);
const skipShowcase = args.includes('--skip-showcase');

const PAGE_EVAL_HELPERS = `
  window.__wbGrab = (label) => new Promise((resolve) => {
    const cv = [...document.querySelectorAll('canvas')].sort((a,b)=>b.clientWidth-a.clientWidth)[0];
    if (!cv) { resolve({ err: 'no canvas' }); return; }
    requestAnimationFrame(() => {
      try {
        const c2 = document.createElement('canvas');
        c2.width = cv.width; c2.height = cv.height;
        c2.getContext('2d').drawImage(cv, 0, 0);
        const px = c2.getContext('2d').getImageData(0, 0, c2.width, c2.height).data;
        // 清晰度 = 亮度平均梯度；饱和度 = (max-min)/max 均值；均亮
        let grad = 0, sat = 0, lum = 0, n = 0;
        const W = c2.width, H = c2.height;
        const L = new Float32Array(W * H);
        for (let i = 0, p = 0; p < px.length; p += 4, i++) {
          L[i] = 0.2126*px[p] + 0.7152*px[p+1] + 0.0722*px[p+2];
          const mx = Math.max(px[p],px[p+1],px[p+2]), mn = Math.min(px[p],px[p+1],px[p+2]);
          sat += mx > 0 ? (mx-mn)/mx : 0; lum += L[i]; n++;
        }
        for (let y = 1; y < H-1; y++) for (let x = 1; x < W-1; x++) {
          const i = y*W+x;
          grad += Math.abs(L[i]-L[i+1]) + Math.abs(L[i]-L[i+W]);
        }
        const shots = window.__wbGrabShots ??= [];
        shots.push({ label, dataUrl: c2.toDataURL('image/png') });
        resolve({
          backing: { w: cv.width, h: cv.height },
          css: { w: cv.clientWidth, h: cv.clientHeight },
          dprEff: +(cv.width / cv.clientWidth).toFixed(3),
          sharpness: +(grad / ((W-2)*(H-2))).toFixed(3),
          saturation: +(sat / n).toFixed(4),
          meanLum: +(lum / n).toFixed(1),
        });
      } catch (e) { resolve({ err: String(e) }); }
    });
  });
  window.__wbTakeShot = (label) => {
    const shots = window.__wbGrabShots ??= [];
    const before = shots.length;
    return window.__wbGrab(label).then(() => shots[shots.length-1]?.dataUrl ?? '');
  };
`;

async function probePage(page, { label, doneCheck, timeoutMs }) {
  const t0 = Date.now();
  let doneInfo = null;
  while (Date.now() - t0 < timeoutMs) {
    doneInfo = await page.evaluate(doneCheck).catch(() => null);
    if (doneInfo && doneInfo.done) break;
    await page.waitForTimeout(1000);
  }
  const probe = await page.evaluate(async () => {
    const grab = await window.__wbGrab('final');
    return {
      grab,
      ramp: window.__wbRamp ?? null,
      tone: window.__wbTone ?? null,
      fill: window.__wbFill ?? null,
      res: performance.getEntriesByType('resource')
        .map((r) => r.name)
        .filter((u) => /\.(ply|spz|splat|ksplat|sog|zip|meta\.json|json)(\?|$)/i.test(u))
        .slice(-12),
    };
  });
  const shot = await page.evaluate(() => window.__wbTakeShot('final'));
  const file = `${OUT}/${label}.png`;
  if (shot) writeFileSync(file, Buffer.from(shot.split(',')[1], 'base64'));
  return { probe, doneInfo, waitedMs: Date.now() - t0, shotFile: file };
}

const browser = await chromium.launch({ channel: 'chrome' });

// 铁律①：预热页（同 browser 首页必黑）
{
  const w = await browser.newPage({ viewport: { width: 1080, height: 540 } });
  await w.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
  await w.waitForTimeout(9000);
  await w.close();
  console.log('[warmup] done');
}

// ── 页 A：首页（四层管线终态）──
{
  const page = await browser.newPage({ viewport: { width: 1080, height: 540 } });
  await page.addInitScript(PAGE_EVAL_HELPERS);
  await page.goto('http://localhost:5173/', { waitUntil: 'domcontentloaded' });
  const r = await probePage(page, {
    label: 'home-final',
    timeoutMs: 180000,
    doneCheck: () => ({ done: !!(window.__wbRamp && window.__wbRamp.done) }),
  });
  console.log('=== HOME ===');
  console.log(JSON.stringify(r, null, 2));
  await page.close();
}

// ── 页 B：showcase（viewer26 iframe）──
if (!skipShowcase) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 540 } });
  await page.addInitScript(PAGE_EVAL_HELPERS);
  await page.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  // 等待 iframe 出现并就绪，再在 iframe 内注册抓帧器 + 等待 viewer 就绪
  await page.waitForSelector('iframe', { timeout: 30000 });
  const frameEl = await (await page.$('iframe')).contentFrame();
  await frameEl.addInitScript?.(); // no-op, iframe 已加载
  await frameEl.evaluate(PAGE_EVAL_HELPERS).catch((e) => console.log('iframe eval err', String(e).slice(0, 120)));
  const r = await probePageOnFrame(page, frameEl);
  console.log('=== SHOWCASE ===');
  console.log(JSON.stringify(r, null, 2));
  await page.close();
}

async function probePageOnFrame(page, frame) {
  const t0 = Date.now();
  let doneInfo = null;
  while (Date.now() - t0 < 180000) {
    doneInfo = await frame.evaluate(() => {
      const eng = window.app ?? window.viewer ?? window.pc?.app;
      const ready = document.querySelector('canvas')?.width > 0;
      // viewer26 无统一 done 标志：以「有 canvas 且 progress 隐藏/无 loading 遮罩」近似
      const maskGone = !document.querySelector('.loading, .progress, [class*=loading]');
      return { done: ready && maskGone, hasEng: !!eng };
    }).catch(() => null);
    if (doneInfo && doneInfo.done) break;
    await page.waitForTimeout(1500);
  }
  const probe = await frame.evaluate(async () => {
    const grab = await window.__wbGrab('final');
    return {
      grab,
      res: performance.getEntriesByType('resource')
        .map((r) => r.name)
        .filter((u) => /\.(ply|spz|splat|ksplat|sog|zip|meta\.json|json)(\?|$)/i.test(u))
        .slice(-12),
    };
  }).catch((e) => ({ err: String(e).slice(0, 200) }));
  const shot = await frame.evaluate(() => window.__wbTakeShot('final')).catch(() => '');
  const file = `${OUT}/showcase-final.png`;
  if (shot) writeFileSync(file, Buffer.from(shot.split(',')[1], 'base64'));
  return { probe, doneInfo, waitedMs: Date.now() - t0, shotFile: file };
}

await browser.close();
console.log('PROBE_DONE');
