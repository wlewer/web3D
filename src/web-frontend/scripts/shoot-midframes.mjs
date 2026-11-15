#!/usr/bin/node
/**
 * 渐进渲染「渐现期多档位」截图 + 客观像素分析 v3（2026-09-26）
 *
 * v1 教训（触发逻辑错位，截图全截错阶段）：
 *   - HUD「Splats」在骨架期显示的是**解码进度**，画面却是早已上屏完的骨架 →
 *     拿 HUD 数字当「画面点数」在骨架期毫无意义；
 *   - 「泼溅接管」日志出现在渐现**开始前** → 拿它当结束条件会漏掉后半程档位；
 *   - 深色主体（沙发）与黑画布对比度低 → 单阈值「覆盖率」把暗内容误判为空。
 *
 * v2 规则：
 *   ① 档位观察器放进页面（40ms 高频），只在 window.__wbRamp 存在（渐现已开始）后
 *      按 numSplats 跨档触发，同步记录当时 k（ramp 进度）；
 *   ② 结束条件 = __wbRamp.done === true，再截终态；
 *   ③ 每档截图同时输出：非背景覆盖率、网格覆盖率热力、**亮度热力**（暗主体不再误判）。
 *
 * v3 新增（用户 82 万 splats 截图定位的盲区）：写实填充中段档位。
 *   写实填充（解码期，HUD=解码进度、画面=骨架 bitRev 均匀加密）发生在泼溅接管
 *   **之前**，v2 从未截过——管线新增 window.__wbFill={n,count,sk}，按解码点数
 *   比例（默认 0.17/0.45/0.72 ≈ 30万/80万/130万）在填充中段触发截图。
 *
 * 用法：
 *   node scripts/shoot-midframes.mjs                                  # sofa + 0.5×
 *   node scripts/shoot-midframes.mjs --speed=4 --marks=300000,1000000
 *   node scripts/shoot-midframes.mjs --matrix                        # 0.5×/1×/4× 同档对照
 *   node scripts/shoot-midframes.mjs --dot=user                      # 复现用户面板点径
 *   node scripts/shoot-midframes.mjs --fill=0.3,0.5                  # 写实填充档位（解码比例）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, '../../..');   // web-frontend/scripts → web3D 根（pngjs 在根 node_modules）
const require = createRequire(import.meta.url);

let pw;
try {
  pw = require(process.env.PLAYWRIGHT_CORE
    || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
} catch { console.error('✗ 未找到 playwright-core'); process.exit(2); }
let PNG;
try { PNG = require(resolve(ROOT, 'node_modules/pngjs')).PNG; }
catch { console.error('✗ 未找到根 node_modules/pngjs'); process.exit(2); }

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const DEMO = `${BASE}/test/spark-lod-demo`;
const OUT = resolve(HERE, '../test-artifacts');
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};
const argHas = (k) => process.argv.includes(`--${k}`);
mkdirSync(OUT, { recursive: true });

const MODELS = {
  sofa: { url: '/static-models/converted/57d65acc-79d3-4837-b61c-b9a05fce4fb1/meta.json', total: 1_795_000 },
  cat: { url: '/models/cat-new.ply', total: 0 },
  scene: { url: '/models/scene.ply', total: 0 },
  tomato: { url: '/static-models/ztx/%E8%A5%BF%E7%BA%A2%E6%9F%BF%E9%A6%96%E5%AF%8C.sog', total: 5_970_000 },
};
const pad = (n, w) => String(n).padStart(w, '0');

/* ------------------------------------------------------------------ 像素分析 */
const RAMP = ' .:-=+*#%@';
function analyze(buf) {
  const png = PNG.sync.read(buf);
  const { width, height, data } = png;
  // ① 背景色 = 采样频次最高的量化色（画布底色）
  const freq = new Map();
  for (let y = 0; y < height; y += 3) for (let x = 0; x < width; x += 3) {
    const i = (y * width + x) * 4;
    const kk = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    freq.set(kk, (freq.get(kk) || 0) + 1);
  }
  let bg = 0; let bgN = -1;
  for (const [k, n] of freq) if (n > bgN) { bgN = n; bg = k; }
  const bgR = ((bg >> 10) & 31) << 3; const bgG = ((bg >> 5) & 31) << 3; const bgB = (bg & 31) << 3;

  // ② 双指标：非背景覆盖率（差>30）+ 每格平均亮度（暗主体不再误判为空）
  const GX = 24; const GY = 14;
  const hit = new Array(GX * GY).fill(0); const cnt = new Array(GX * GY).fill(0);
  const lum = new Array(GX * GY).fill(0);
  let lit = 0; let total = 0;
  for (let y = 0; y < height; y += 1) {
    const gy = Math.min(GY - 1, Math.floor((y / height) * GY));
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const L = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
      const d = Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB);
      const gi = gy * GX + Math.min(GX - 1, Math.floor((x / width) * GX));
      cnt[gi] += 1; total += 1; lum[gi] += L;
      if (d > 30) { lit += 1; hit[gi] += 1; }
    }
  }
  const rates = hit.map((h, i) => h / Math.max(1, cnt[i]));
  const cellLum = lum.map((l, i) => l / Math.max(1, cnt[i]));
  const sorted = [...rates].sort((a, b) => a - b);
  return {
    size: `${width}x${height}`,
    coverage: +(lit / total).toFixed(4),
    medianCell: +sorted[Math.floor(sorted.length / 2)].toFixed(3),
    blankCells: rates.filter((r) => r < 0.05).length,
    cells: GX * GY,
    meanLum: +(cellLum.reduce((a, b) => a + b, 0) / cellLum.length).toFixed(1),
    covMap: rates.map((r) => RAMP[Math.min(RAMP.length - 1, Math.floor(r * RAMP.length))]).join(''),
    lumMap: cellLum.map((l) => RAMP[Math.min(RAMP.length - 1, Math.floor((l / 160) * RAMP.length))]).join(''),
  };
}

const printMap = (a) => {
  for (let y = 0; y < 14; y += 1) {
    console.log(`     覆|${a.covMap.slice(y * 24, y * 24 + 24)}|  亮|${a.lumMap.slice(y * 24, y * 24 + 24)}|`);
  }
};

/* ------------------------------------------------------------------ 主流程 */
const browser = await pw.chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const results = [];

const plan = argHas('matrix')
  ? [0.5, 1, 4].map((s) => ({ model: arg('model', 'sofa'), speed: s }))
  : [{ model: arg('model', 'sofa'), speed: Number(arg('speed', 0.5)) }];
const MARKS = arg('marks', '0.1,0.3,0.55,0.8').split(',').map((s) => Number(s));
const FILL_MARKS = arg('fill', '0.17,0.45,0.72').split(',').map((s) => Number(s));
const DOT_USER = argHas('dot') && arg('dot') === 'user';

for (const { model, speed } of plan) {
  const m = MODELS[model];
  if (!m) { console.log(`✗ 未知模型 ${model}`); continue; }
  console.log(`\n■ ${model} @ ${speed}×  渐现期 k 档位 [${MARKS.join(', ')}]`);
  const errs = [];
  const onConsole = (msg) => { if (msg.type() === 'error') errs.push(msg.text()); };
  const onPageError = (e) => errs.push(String(e).slice(0, 200));
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  try {
    await page.goto(DEMO, { waitUntil: 'domcontentloaded' });
    await page.evaluate(([sp, dt, br, hd]) => {
      localStorage.setItem('wb:progressive-speed', String(sp));
      if (dt) localStorage.setItem('wb:skel-dot-tuning', JSON.stringify(dt));
      else localStorage.removeItem('wb:skel-dot-tuning');
      if (br) localStorage.setItem('wb:skel-force-bright', '1');
      else localStorage.removeItem('wb:skel-force-bright');
      if (hd) localStorage.setItem('wb:skel-hide', '1');
      else localStorage.removeItem('wb:skel-hide');
    }, [speed, DOT_USER ? { sizeCoef: 0.005814, holdScale: 2.0, maxPx: 8, minPx: 1.25, gain: 0.75 } : null, argHas('bright'), argHas('hide')]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('textbox').first().fill(m.url);
    // ★ 清掉上一轮调试出口（matrix 连续加载同管线模型时，旧 __wbFill 会让档位观察器
    //   读到上一模型的残留水位）；旧加载循环在 abortCheck 处退出，至多再写一小批
    await page.evaluate(() => { delete window.__wbFill; delete window.__wbRamp; delete window.__wbFillHit; });
    await page.getByText('重新加载').first().click();
    const canvas = page.locator('canvas').first();

    // ⓪⓪⓪ 早期时间线（回答「最开始卡着没有轮廓点云」）：SOG 路径在骨架刚 new 出来、
    //   一个点都没 reveal 时就 onSkeleton → 调用方立即 scene.add ⇒ drawRange=0 ⇒
    //   画面纯黑，直到 Phase A 放出首批剪影点。点击后立刻高频采样画布覆盖率量化黑窗。
    const earlyRows = [];
    if (argHas('early')) {
      const t0 = Date.now();
      for (let i = 0; i < 220; i += 1) {
        let a = null;
        try { a = analyze(await canvas.screenshot()); } catch { /* canvas 尚未就绪 */ }
        // ★ pt = 页面内 performance.now()，与 __wbTl 关键节点同一时间轴，才能证明
        //   「骨架进场景那一刻画面到底有没有内容」而不是各说各话。
        const pt = await page.evaluate(() => +performance.now().toFixed(0)).catch(() => 0);
        if (a) earlyRows.push({ t: +((Date.now() - t0) / 1000).toFixed(2), pt, cov: +(a.coverage * 100).toFixed(2), lum: a.meanLum });
        const el = (Date.now() - t0) / 1000;
        if (el > 75) break;
        const outlineDone = await page.evaluate(() => /轮廓先行/.test(document.body.innerText));
        if (outlineDone) break;
        await page.waitForTimeout(300);
      }
      console.log(`   ⏱ 早期画面时间线（骨架进场景 → 首批剪影点上屏，共 ${earlyRows.length} 次采样）：`);
      for (const r of earlyRows) console.log(`      页面t=${String(r.pt).padStart(5)}ms  覆盖=${String(r.cov).padStart(5)}%  均亮=${r.lum}`);
      const tl = await page.evaluate(() => window.__wbTl || null);
      console.log(`   ⏱ 关键节点 performance.now(ms)=${JSON.stringify(tl)}`);
      // ★ 判定口径：画面「有内容」的时刻 = 覆盖率先 >0 且该采样点晚于 skelAdded。
      //   预热把「骨架 add（drawRange 已有值）→ 画面出现内容」压到近乎 0，所以真正
      //   要看的是 skelAdded 那一刻附近的采样，而不是 Phase A 第一档增量 reveal。
      const afterSkel = earlyRows.filter((r) => tl?.skelAdded && r.pt >= tl.skelAdded);
      const firstVisible = afterSkel.find((r) => r.cov > 0.5);
      if (tl?.skelAdded) {
        console.log(`   ⏱ 骨架进场景(perf ${tl.skelAdded}ms) 后首个非空白采样：` +
          (firstVisible ? `页面t=${firstVisible.pt}ms 覆盖=${firstVisible.cov}%（滞后 ${firstVisible.pt - tl.skelAdded}ms）`
            : '未捕获（采样间隔 300ms 内的空白）'));
      }
      if (tl?.skelAdded && tl?.firstSilhouette) {
        console.log(`   ⏱ Phase A 第一档增量 reveal 在 skelAdded 之后 ${((tl.firstSilhouette - tl.skelAdded) / 1000).toFixed(2)}s（预热后仍再由它铺开全模型剪影）`);
      }
      if (argHas('early-only')) { console.log('（--early-only：早期时间线已采集，提前结束）'); await browser.close(); process.exit(0); }
    }

    // ⓪⓪ 剪影期基准（Phase A 刚结束、写实填充尚未开始）：只有这时的画面才等于
    //    「骨架自己的覆盖率」，是判断填充期是否有画面贡献的唯一对照组。
    try {
      await page.waitForFunction(() => /轮廓先行/.test(document.body.innerText), null, { timeout: 240_000 });
      const aFile = resolve(OUT, `mid-${model}-${speed}-skelA.png`);
      await page.locator('canvas').first().screenshot({ path: aFile });
      const aa = analyze(readFileSync(aFile));
      aa.tag = 'skelA'; aa.file = aFile;
      aa.skSnapA = await page.evaluate(() => window.__wbSkSnapA || null);
      results.push(aa);
      console.log(`   ▸ [skelA] 剪影期刚结束 覆盖=${(aa.coverage * 100).toFixed(1)}% 均亮=${aa.meanLum}`);
      if (aa.skSnapA) console.log(`       剪影期末骨架 绘制=${aa.skSnapA.drawn} 密集盒=${JSON.stringify(aa.skSnapA.denseBox)} 屏幕投影=${aa.skSnapA.screen ? aa.skSnapA.screen.ndc.join('~') : 'n/a'} 零位置=${aa.skSnapA.zeroPos}`);
      if (aa.skSnapA?.up) console.log(`       GPU上传 posV=${aa.skSnapA.up.posV} pos区间=${aa.skSnapA.up.posR} idxV=${aa.skSnapA.up.idxV} idx区间=${aa.skSnapA.up.idxR}`);
      if (aa.skSnapA?.tail) console.log(`       后20% 零位置=${aa.skSnapA.tail.zeroPos}/${aa.skSnapA.tail.total} 索引0=${aa.skSnapA.tail.zeroIdx}`);
    } catch { console.log('  ⚠ 未截到剪影期刚结束帧'); }

    // ⓪ 写实填充中段档位（v3 新增，用户 82 万截图所处阶段）：画面=骨架 bitRev 均匀
    //    加密，HUD=解码进度。按解码比例（count×frac）触发，截图记录实际 n/sk。
    //    PLY/SPZ 路径无 __wbFill → 超时跳过（只 SOG 管线有写实填充档位）。
    try {
      await page.waitForFunction(() => !!window.__wbFill, null, { timeout: 90_000 });
    await page.evaluate((frs) => {
      const f = window.__wbFill;
      window.__wbFillHit = frs.map((frac) => ({ frac, target: Math.round(f.count * frac), hit: false, n: 0, sk: 0 }));
      const tick = () => {
        const cur = window.__wbFill || {};
        for (const h of window.__wbFillHit) {
          if (!h.hit && (cur.n || 0) >= h.target) { h.hit = true; h.n = cur.n; h.sk = cur.sk || 0; h.viz = cur.viz || null; h.cam = (window.__wbCam || {}).pos || null; }
        }
        if (window.__wbFillHit.some((h) => !h.hit) && !(window.__wbRamp && window.__wbRamp.done)) {
          window.__wbFillTimer = setTimeout(tick, 30);
        }
      };
      tick();
    }, FILL_MARKS);
    {
      const pend = [...FILL_MARKS];
      const tf = Date.now();
      while (pend.length && Date.now() - tf < 90_000) {
        const hits = await page.evaluate(() => (window.__wbFillHit || []).filter((h) => h.hit).map((h) => h.frac));
        const ready = pend.filter((f) => hits.includes(f));
        if (ready.length) {
          const info = await page.evaluate((fr) => (window.__wbFillHit || []).find((h) => h.frac === fr) || null, ready[0]);
          const tag = `fill-n${pad(info ? info.n : 0, 7)}`;
          const file = resolve(OUT, `mid-${model}-${speed}-${tag}.png`);
          await canvas.screenshot({ path: file });
          // ★ 连拍（--burst）：同档位连拍 3 张，比对字节判断填充期画面是「实时」还是「冻结旧帧」
          if (argHas('burst')) {
            const hf = (p) => createHash('md5').update(readFileSync(p)).digest('hex').slice(0, 8);
            const seq = [hf(file)];
            const bpaths = [];
            for (let b = 1; b <= 3; b += 1) {
              const bp = resolve(OUT, `mid-${model}-${speed}-${tag}-burst${b}.png`);
              await page.waitForTimeout(400);
              await canvas.screenshot({ path: bp });
              bpaths.push(bp);
              seq.push(hf(bp));
            }
            const st = await page.evaluate(() => { const f = window.__wbFill || {}; return { n: f.n, sk: f.sk }; });
            console.log(`       连拍 ${seq.join(' / ')} 后续__wbFill=${JSON.stringify(st)} ${new Set(seq).size === 1 ? '★画面冻结' : '画面在变'}`);
            void bpaths;
          }
          const a = analyze(readFileSync(file));
          a.tag = tag; a.fillN = info?.n ?? -1; a.skRevealed = info?.sk ?? -1; a.file = file; a.viz = info?.viz ?? null;
          results.push(a);
          console.log(`   ▸ [${tag}] 解码=${(a.fillN / 10000).toFixed(1)}万 骨架已显=${((a.skRevealed || 0) / 10000).toFixed(1)}万 覆盖=${(a.coverage * 100).toFixed(1)}% 均亮=${a.meanLum}`);
          if (a.viz) console.log(`       骨架实况 绘制=${a.viz.drawn} 可见=${a.viz.matVisible} 不透明度=${a.viz.opacity} 点径=${a.viz.size} 屏幕下限=${a.viz.minPx}px 在场景内=${a.viz.inScene}(子节点${a.viz.kids}) 逐点尺寸[${a.viz.ptSize.join(' / ')}] 明暗=${a.viz.shade}`);
          if (a.viz) console.log(`       空间分布 八分位=[${a.viz.octants.join(', ')}] 非模型处(零位置)=${a.viz.zeroPos}`);
          if (info?.cam) console.log(`       相机位置=${JSON.stringify(info.cam)}`);
          if (a.viz?.screen) {
            const s = a.viz.screen;
            console.log(`       屏幕投影 NDC=[x${s.ndc[0]}~${s.ndc[2]}, y${s.ndc[1]}~${s.ndc[3]}] 在屏点=${s.onScreen}/${a.viz.drawn}`);
            for (let y = 0; y < 14; y += 1) console.log(`         投影[${s.grid.slice(y * 24, y * 24 + 24)}]`);
            if (a.viz?.tail) console.log(`       已绘制后20%逐点 尺寸[${a.viz.tail.size.join(' / ')}] 明暗[${a.viz.tail.shade.join(' / ')}] 在屏=${a.viz.tail.onScreen}/${a.viz.tail.total} 零位置=${a.viz.tail.zeroPos}/${a.viz.tail.total} 索引0=${a.viz.tail.zeroIdx}`);
            if (a.viz?.up) console.log(`       GPU上传 posV=${a.viz.up.posV} pos区间=${a.viz.up.posR} idxV=${a.viz.up.idxV} idx区间=${a.viz.up.idxR}`);
          }
          printMap(a);
          pend.shift();
        } else if (await page.evaluate(() => !!(window).__wbRamp && window.__wbRamp.done)) {
          console.log(`   ⚠ 写实填充档位 [${pend.join(', ')}] 未截到（填充快于截图，属正常）`);
          break;
        } else {
          await page.waitForTimeout(30);
        }
      }
    }
    } catch {
      console.log('  ⚠ 无 __wbFill（PLY/SPZ 无写实填充档位），跳过填充期截图');
    }

    // ① 骨架期基准（hold 剪影完整呈现时刻）：等「泼溅接管」出现前先等骨架日志
    await page.waitForFunction(() => /泼溅接管/.test(document.body.innerText), null, { timeout: 240_000 });
    const skFile = resolve(OUT, `mid-${model}-${speed}-skeleton.png`);
    await page.locator('canvas').first().screenshot({ path: skFile });
    const sk = analyze(readFileSync(skFile));
    sk.tag = 'skeleton'; sk.file = skFile; sk.k = -1;
    sk.skSnap = await page.evaluate(() => window.__wbSkSnap || null);
    const camNow = await page.evaluate(() => (window.__wbCam || {}).pos || null);
    if (camNow) console.log(`       相机位置=${JSON.stringify(camNow)}`);
    results.push(sk);
    console.log(`   ▸ [skeleton] 骨架剪影基准 覆盖=${(sk.coverage * 100).toFixed(1)}% 均亮=${sk.meanLum}`);
    if (sk.skSnap) console.log(`       渐现起点骨架实况 绘制=${sk.skSnap.drawn} 可见=${sk.skSnap.matVisible} 不透明度=${sk.skSnap.opacity} 点径=${sk.skSnap.size} 屏幕下限=${sk.skSnap.minPx}px 在场景内=${sk.skSnap.inScene}(子节点${sk.skSnap.kids}) 逐点尺寸[${sk.skSnap.ptSize.join(' / ')}] 明暗=${sk.skSnap.shade}`);
    if (sk.skSnap) console.log(`       渐现起点空间分布 八分位=[${sk.skSnap.octants.join(', ')}] 非模型处(零位置)=${sk.skSnap.zeroPos}`);
    // ② 渐现已开始（__wbRamp 存在）：装页面内 40ms 高频档位观察器。
    //    ★ 按 k（ramp 线性进度）触发而非 numSplats——后者是 easeOut 曲线，k=5% 就冲过
    //      半数点，点数档位一闪而过必错过；k 均匀、且同步记录当时点数供报告。
    await page.waitForFunction(() => !!window.__wbRamp, null, { timeout: 30_000 });
    await page.evaluate((kmarks) => {
      window.__wbHit = kmarks.map((k) => ({ k, hit: false, n: 0, kk: -1 }));
      const tick = () => {
        const t = document.body.innerText;
        const mm = t.match(/Splats\s*[\n\s]*([\d.]+)\s*万/);
        const n = mm ? Math.round(parseFloat(mm[1]) * 10_000) : 0;
        const r = window.__wbRamp || {};
        if (r.k != null) {
          for (const h of window.__wbHit) if (!h.hit && r.k >= h.k) { h.hit = true; h.n = n; h.kk = +r.k.toFixed(3); }
        }
        if (!r.done) window.__wbTimer = setTimeout(tick, 40);
      };
      tick();
    }, MARKS);

    const pending = [...MARKS];
    const t0 = Date.now();
    while (pending.length && Date.now() - t0 < 120_000) {
      const hits = await page.evaluate(() => window.__wbHit.filter((h) => h.hit).map((h) => h.k));
      const ready = pending.filter((k) => hits.includes(k));
      if (ready.length) {
        const mark = ready[0];
        const info = (await page.evaluate((mk) => window.__wbHit.find((h) => h.k === mk) || null, mark));
        const tag = `ramp-k${String(mark).replace('.', '')}-n${pad(info ? info.n : 0, 7)}`;
        const file = resolve(OUT, `mid-${model}-${speed}-${tag}.png`);
        await canvas.screenshot({ path: file });
        const a = analyze(readFileSync(file));
        a.tag = tag; a.actualSplats = info?.n ?? -1; a.k = info?.kk ?? -1; a.file = file;
        results.push(a);
        console.log(`   ▸ [${tag}] k=${a.k} 点数=${(a.actualSplats / 10000).toFixed(1)}万 覆盖=${(a.coverage * 100).toFixed(1)}% 均亮=${a.meanLum}`);
        printMap(a);
        pending.shift();
      } else {
        await page.waitForTimeout(80);
      }
    }
    // ③ 终态：ramp done 后再等 1.5s（骨架完全退场）
    await page.waitForFunction(() => window.__wbRamp && window.__wbRamp.done === true, null, { timeout: 120_000 });
    await page.waitForTimeout(1500);
    const finFile = resolve(OUT, `mid-${model}-${speed}-final.png`);
    await canvas.screenshot({ path: finFile });
    const fin = analyze(readFileSync(finFile));
    fin.tag = 'final'; fin.file = finFile; fin.total = m.total;
    results.push(fin);
    console.log(`   ▸ [final] 覆盖=${(fin.coverage * 100).toFixed(1)}% 格中位=${(fin.medianCell * 100).toFixed(0)}% 均亮=${fin.meanLum}`);
    printMap(fin);

    const fatal = errs.filter((e) => !/favicon|AbortError|加载已中止/.test(e));
    console.log(fatal.length ? `  ✗ console error：${fatal[0].slice(0, 160)}` : '  ✓ console 无 error');
  } catch (e) {
    console.log(`  ✗ 异常：${String(e).slice(0, 220)}`);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
  }
}

await browser.close();
writeFileSync(resolve(OUT, 'midframes-report.json'), JSON.stringify(results, null, 2));
console.log(`\n报告：${resolve(OUT, 'midframes-report.json')}`);
