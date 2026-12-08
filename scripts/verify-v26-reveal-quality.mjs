import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import fs from 'node:fs';
/**
 * viewer26 · L1-L4 观赏价值评测（2026-11-23）
 *
 * 指标（每相位取"中段"截图，避免相位起点空窗误判）：
 *   lit%   前景占比（luma>12）—— 是否"有画"
 *   luma   平均亮度 —— 是否暗场
 *   sat    平均饱和度（HSV S）—— 调色进程（L1≈0 → L4 满）
 *   sharp  Laplacian 方差（downsample 后）—— 颗粒/锐度（越大越"硬"）
 *   edge   边缘密度（梯度>阈占比）—— 细节可读性
 * 时序：
 *   tLift  点开→海报揭掉
 *   dL1/dL2/dL3/L4 各相位驻留（ms）
 *   tL4    tLift→L4
 *   l1_0_5 揭幕 +0.5s 的 lit%（衡量"撤海报瞬间是不是空"）
 *
 * 用法：MODELS="雅鹿展台,车八岭自然保护区" node scripts/verify-v26-reveal-quality.mjs
 */
const MODELS = (process.env.MODELS || '雅鹿展台,车八岭自然保护区,北京十三陵水库纪念碑,金环胡蜂').split(',').map((s) => s.trim()).filter(Boolean);
const OUT = process.env.OUT || 'scripts/_reveal-quality.json';
const PHASE_DWELL = { L1: 200, L2: 2500, L3: 900 };   // 相位中段等待（ms）
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

const metrics = (buf) => {
  const png = PNG.sync.read(buf);
  const { width: w, height: h, data } = png;
  let n = 0, lit = 0, sumL = 0, sumS = 0, sumSL = 0, inner = 0, sumR = 0;
  const cx0 = w / 2, cy0 = h / 2, RR = Math.min(w, h) / 2;
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (w * y + x) << 2;
    const r = data[i], gg = data[i + 1], bb = data[i + 2];
    const l = 0.2126 * r + 0.7152 * gg + 0.0722 * bb;
    g[y * w + x] = l;
    sumL += l; n++;
    const mx = Math.max(r, gg, bb), mn = Math.min(r, gg, bb);
    const s = mx === 0 ? 0 : (mx - mn) / mx;
    sumS += s;
    // ★ 2026-11-24：sat 改为**前景内平均**（satLit）。全帧平均会被黑底稀释——
    //   小目标模型（如金环胡蜂占屏 ~2%）A/B 时 sat 几乎不动（0.004→0.004），
    //   而前景实际已从灰变金。两者都留，判定用 satLit。
    if (l > 12) { const rr = Math.hypot(x - cx0, y - cy0) / RR; lit++; sumR += rr; sumSL += s; if (rr < 0.35) inner++; }
  }
  // Laplacian 方差（步长 3 采样）+ 边缘密度
  let lapSum = 0, lapSq = 0, m = 0, edges = 0;
  for (let y = 3; y < h - 3; y += 3) for (let x = 3; x < w - 3; x += 3) {
    const c = g[y * w + x];
    const l4 = g[y * w + x - 3], r4 = g[y * w + x + 3], u4 = g[(y - 3) * w + x], d4 = g[(y + 3) * w + x];
    const lap = 4 * c - l4 - r4 - u4 - d4;
    lapSum += lap; lapSq += lap * lap; m++;
    const gx = Math.abs(r4 - l4), gy = Math.abs(d4 - u4);
    if (gx + gy > 24) edges++;
  }
  const mean = lapSum / Math.max(1, m);
  return {
    lit: +(lit / n).toFixed(3),
    innerShare: lit ? +(inner / lit).toFixed(2) : 0,
    meanR: lit ? +(sumR / lit).toFixed(2) : 0,
    luma: +(sumL / n).toFixed(1),
    sat: +(sumS / n).toFixed(3),
    satLit: lit ? +(sumSL / lit).toFixed(3) : 0,
    sharp: +(lapSq / Math.max(1, m) - mean * mean).toFixed(1),
    edge: +(edges / Math.max(1, m)).toFixed(3),
  };
};

async function runModel(name) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  p.on('console', (m) => { const t = m.text(); if (m.type() === 'error' || /context lost|GL_INVALID/i.test(t)) errs.push(t.slice(0, 140)); });
  const t0 = Date.now();
  // ★ 2026-11-24：LOCK=1 ⇒ 禁相机动画（?noanim=1）。有存储动画的模型会在 L3→L4 飞行，
  //   跨相位截图机位不同，中心先行/饱和对比全部失准（雅鹿 L4 曾抓到飞行中途的模糊帧）。
  const ENTRY = process.env.ENTRY || ('http://localhost:5173/showcase' + (process.env.LOCK === '1' ? '?noanim=1' : ''));
  await p.goto(ENTRY, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4000);
  let card = null;
  // ★ 2026-11-25：深列表懒加载必须滚动查找（旧实现只看首屏 ⇒ 3/4 模型 card_not_found）
  const findCard = async () => {
    for (const c of await p.locator('.showcase-card').all()) {
      const t = await c.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null)
        || await c.innerText().catch(() => '');
      if ((t || '').includes(name)) return c;
    }
    return null;
  };
  for (let i = 0; i < 80 && !card; i++) {
    card = await findCard();
    if (!card) {
      await p.evaluate(() => { const el = document.querySelector('.app-main') || document.querySelector('main'); if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); } }).catch(() => {});
      await p.mouse.wheel(0, 4000);
      await p.waitForTimeout(700);
    }
  }
  if (!card) { await ctx.close(); return { name, skip: 'card_not_found' }; }
  await card.click();
  let f = null;
  for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  if (!f) { await ctx.close(); return { name, skip: 'no_iframe', errs }; }
  // 海报揭幕
  let tLift = null;
  for (let i = 0; i < 200; i++) {
    await p.waitForTimeout(400);
    const gone = await p.evaluate(() => {
      const ps = [...document.querySelectorAll('.sg-modal-poster')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      return ps.length === 0 || ps.every((e) => String(e.className).includes('fading') || getComputedStyle(e).opacity === '0');
    }).catch(() => false);
    if (gone) { tLift = Date.now(); break; }
  }
  const box = await p.locator('iframe').last().boundingBox();
  const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
  const shot = async (tag) => {
    const buf = await p.screenshot({ clip }).catch(() => null);
    if (!buf) return null;
    fs.writeFileSync(`scripts/_q-${name}-${tag}.png`, buf);
    const st = await f.evaluate(() => {
      const pt = window.__wbPoints && window.__wbPoints.state ? window.__wbPoints.state() : null;
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      return { pts: pt && { built: pt.built, active: pt.active, count: pt.count }, sk: sk && { phase: sk.phase, count: sk.count }, oc: oc && { phase: oc.phase, live: oc.liveSplats } };
    }).catch(() => null);
    return { ...metrics(buf), st };
  };
  const phaseAt = {}; const caps = {}; let cur = ''; let curAt = 0; let l1_0_5 = null;
  const tStart = tLift || Date.now();
  for (let i = 0; i < 160; i++) {
    await p.waitForTimeout(250);
    const cls = await f.evaluate(() => document.body.className).catch(() => '');
    const m = /wb-l(\d)/.exec(cls || ''); const ph = m ? 'L' + m[1] : '';
    const now = Date.now();
    if (ph && ph !== cur) { cur = ph; curAt = now; phaseAt[ph] = phaseAt[ph] || curAt; }
    if (ph === 'L1' && l1_0_5 == null && now - curAt >= 500) l1_0_5 = (await shot('L1+0.5s'))?.lit ?? null;
    // ★ 2026-11-24：L2 改用**揭示进度锁定**（rev≈1.2M）替代纯时间驻留，避免不同构建/缓存下速率差异
    //   让 A/B 指标自带噪声（实测同一模型两次 lit 0.203 vs 0.164 即此故）。
    if (ph === 'L2' && !caps.L2Lock) {
      const rev = await f.evaluate(() => {
        const pt = window.__wbPoints && window.__wbPoints.state ? window.__wbPoints.state() : null;
        const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
        return (pt && pt.revealed) || (oc && oc.liveSplats) || 0;
      }).catch(() => 0);
      const target = (caps.L1 && caps.L1.st && caps.L1.st.pts && caps.L1.st.pts.count) ? 0 : 1200000;
      if (rev >= target) { caps.L2Lock = await shot('L2'); caps.L2 = caps.L2Lock; }
    }
    const dwell = PHASE_DWELL[cur];
    if (ph === 'L2' && caps.L2Lock) { /* 已按进度抓取，跳过驻留抓取 */ }
    else if (ph && dwell && !caps[cur] && now - curAt >= dwell) caps[cur] = await shot(cur);
    // ★ 2026-11-24：L4 抓拍改到**回合后段**（+2.4s）。1.3s 时 L3→L4 的 tone/colorMix 斜坡
    //   与 CSS 700ms 过渡都未收敛，会把 L3 饱和度对比算歪（车八岭曾测出 satRel 1.32 的假超冲）。
    if (ph === 'L4' && !caps.L4 && now - curAt >= 2400) { caps.L4 = await shot('L4'); break; }
  }
  const t4 = phaseAt.L4 ? (phaseAt.L4 - tStart) : null;
  const dwell = {};
  const ks = ['L1', 'L2', 'L3', 'L4'];
  for (let i = 0; i < ks.length; i += 1) {
    const k = ks[i];
    const start = phaseAt[k];
    const next = phaseAt[ks[i + 1]];
    if (!start) { dwell[k] = null; continue; }
    if (!next) { dwell[k] = null; continue; }   // L4 无下一相位
    dwell[k] = next - start;
  }
  let neutralL4 = null;
  try {
    await p.waitForTimeout(1200);
    const f2 = await f.evaluate(() => { const cv = document.querySelector('canvas'); return (cv && cv.style.filter) || ''; }).catch(() => '');
    neutralL4 = f2 === 'none' || f2 === '';
  } catch { neutralL4 = null; }
  const l4 = caps.L4 || null;
  const norm = {};
  for (const k of ['L1', 'L2', 'L3']) {
    if (caps[k] && l4) norm[k] = {
      litRel: +(caps[k].lit / Math.max(l4.lit, 0.001)).toFixed(2),
      satRel: l4.sat > 0.01 ? +(caps[k].sat / l4.sat).toFixed(2) : null,
      satLitRel: l4.satLit > 0.01 ? +(caps[k].satLit / l4.satLit).toFixed(2) : null
    };
  }
  await ctx.close();
  return { name, neutralL4, norm, tLift: tLift ? +((tLift - t0) / 1000).toFixed(1) : null, tL4: t4 ? +(t4 / 1000).toFixed(1) : null, dwell, l1_0_5, caps, errs: errs.slice(0, 3) };
}

const rows = [];
for (const m of MODELS) {
  const r = await runModel(m);
  rows.push(r);
  console.log('ROW', JSON.stringify(r));
}

// ── 观赏规格判定（可审计）：L1 中心先行 / L3 不过冲 / L4 中性 / 时序合理 ──
function judge(r) {
  if (r.skip) return [{ k: 'skip', ok: false, d: r.skip }];
  const out = [];
  const c = r.caps || {}, n = r.norm || {};
  if (c.L1 && c.L4) {
    const wide = c.L4.meanR > 1.0;   // 全幅/全景场景：亮像素本就铺满，中心度不可比 ⇒ n/a
    const closer = c.L1.meanR <= c.L4.meanR * 0.97;
    const denser = c.L1.innerShare >= c.L4.innerShare * 1.15;
    out.push({ k: 'L1 中心先行(meanR/inner 相对 L4)', ok: wide || closer || denser, d: (wide ? 'wide/n-a ' : '') + `L1 r=${c.L1.meanR}/in=${c.L1.innerShare} vs L4 r=${c.L4.meanR}/in=${c.L4.innerShare}` });
  } else if (c.L1) out.push({ k: 'L1 captured', ok: false, d: 'L1有但L4缺失' });
  else out.push({ k: 'L1 captured', ok: false, d: 'missing' });
  if (n.L3) {
    // ★ 2026-11-24：判定优先用前景内饱和（satLitRel），避免黑底稀释；无则退回全帧 satRel
    const sr = (n.L3.satLitRel != null) ? n.L3.satLitRel : n.L3.satRel;
    out.push({ k: 'L3 饱和不过冲(satLitRel≤1.20)', ok: sr == null || sr <= 1.20, d: 'satLitRel=' + n.L3.satLitRel + ' satRel=' + n.L3.satRel });
  }
  if (c.L4) out.push({ k: 'L4 中性(filter)', ok: r.neutralL4 === true, d: 'neutral=' + r.neutralL4 });
  // ★ 2026-11-24：判定原读 r.l4At（从未赋值 ⇒ 该项恒空转）。改读 runModel 实际返回的 tL4。
  if (r.tL4 != null) out.push({ k: 'L4 ≤ 20s', ok: r.tL4 <= 20, d: r.tL4 + 's' });
  if (r.dwell && r.dwell.L3 != null) out.push({ k: 'L3 驻留 ≤ 5.5s', ok: r.dwell.L3 <= 5500, d: r.dwell.L3 + 'ms' });
  out.push({ k: '零报错', ok: !(r.errs && r.errs.length), d: JSON.stringify(r.errs || []) });
  return out;
}
let pass = 0, total = 0;
for (const r of rows) {
  const js = judge(r); const p = js.filter((x) => x.ok).length; const t = js.length;
  pass += p; total += t;
  console.log('JUDGE', r.name, `${p}/${t}`, js.filter((x) => !x.ok).map((x) => x.k + '(' + x.d + ')').join(' | ') || 'ALL OK');
}
console.log(`SPEC ${pass}/${total}`);
fs.writeFileSync(OUT, JSON.stringify(rows, null, 1));
console.log('WROTE', OUT);
await b.close();
