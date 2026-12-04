#!/usr/bin/env node
/**
 * 模型开图质量审计（抽样）
 * 用法：node scripts/audit-v26-models.mjs --n 16 [--start 0] [--out scripts/_audit.json]
 * 指标：覆盖率 / 中心亮 / 平均亮度 / 饱和度 / 相位 / 报错 / 相位起跑耗时
 * 判据（flag）：ERR / BLACK(<4%) / DIM(中心<12 且 sat<0.02) / GREY(sat<0.02) / TINY(bbox<5%) / NOPHASE(stream|lod 无相位)
 */
import fs from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';

const args = process.argv.slice(2);
const getArg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const N = Number(getArg('--n', '12'));
const START = Number(getArg('--start', '0'));
const INDICES = (getArg('--indices', '') || '').split(',').map((x) => Number(x)).filter((x) => Number.isFinite(x));
const LIST = INDICES.length ? INDICES : Array.from({ length: N }, (_, k) => START + k);
const OUT = getArg('--out', 'scripts/_audit.jsonl');
// ★ 可续跑：JSONL 逐条落盘，已存在的 idx 直接跳过
const DONE = new Set();
try {
  if (fs.existsSync(OUT)) {
    for (const ln of fs.readFileSync(OUT, 'utf8').split('\n')) {
      if (!ln.trim()) continue;
      try { const o = JSON.parse(ln); if (Number.isFinite(o.idx)) DONE.add(o.idx); } catch { /* ignore */ }
    }
  }
} catch { /* ignore */ }
const persist = (rec) => { try { fs.appendFileSync(OUT, JSON.stringify(rec) + '\n'); } catch { /* ignore */ } };

const pub = JSON.parse(fs.readFileSync('scripts/_pub_all.json', 'utf8'));
const byName = new Map(pub.map((m) => [m.name, m]));

const stats = async (buf) => {
  const meta = await sharp(buf).metadata();
  const x = Math.floor(meta.width * 0.02), y = Math.floor(meta.height * 0.02);
  const w = meta.width - 2 * x, h = meta.height - 2 * y;
  const raw = await sharp(buf).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0, lit = 0, sat = 0, n = 0;
  let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
  for (let i = 0, p = 0; i < raw.data.length; i += 3, p++) {
    const R = raw.data[i], G = raw.data[i + 1], B = raw.data[i + 2];
    const l = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    sum += l; if (l > 24) {
      lit++;
      const px = p % w, py = (p / w) | 0;
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    sat += mx ? (mx - mn) / mx : 0;
    n++;
  }
  const bbox = (minX <= maxX) ? ((maxX - minX + 1) * (maxY - minY + 1)) / (w * h) : 0;
  return { luma: +(sum / n).toFixed(1), sat: +(sat / n).toFixed(3), cover: +(lit / n).toFixed(3), bbox: +bbox.toFixed(3) };
};

const box = async (buf, r) => {
  const meta = await sharp(buf).metadata();
  const x = Math.floor(meta.width * r[0]), y = Math.floor(meta.height * r[1]);
  const w = Math.max(2, Math.floor(meta.width * r[2])), h = Math.max(2, Math.floor(meta.height * r[3]));
  const raw = await sharp(buf).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0, sat = 0, n = 0;
  for (let i = 0; i < raw.data.length; i += 3) {
    const R = raw.data[i], G = raw.data[i + 1], B = raw.data[i + 2];
    sum += 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    sat += mx ? (mx - mn) / mx : 0;
    n++;
  }
  return { luma: +(sum / n).toFixed(1), sat: +(sat / n).toFixed(3) };
};

const launch = () => chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
let b = await launch();
const rows = [];
let skipped = 0;
const emit = (r) => { rows.push(r); persist(r); };

for (const idx of LIST) {
  if (DONE.has(idx)) { console.log(`⏭ #${idx} 已审（续跑跳过）`); continue; }
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  const logs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  p.on('console', (m) => { const t = m.text(); if (/Threepipe|SparkEngineAdapter/.test(t)) logs.push(t.slice(0, 120)); });
  try {
    await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(4000);
    // 滚到第 idx 张卡（懒加载）
    // 深列表：滚到底触发懒加载，直到卡片数 > idx
    let cnt = 0, last = -1;
    for (let k = 0; k < 160; k++) {
      cnt = await p.locator('.showcase-card').count();
      if (cnt > idx) break;
      await p.evaluate(() => {
        const el = document.querySelector('.app-main') || document.querySelector('main');
        if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); }
        window.scrollTo(0, document.body.scrollHeight);
      }).catch(() => {});
      await p.mouse.wheel(0, 4000).catch(() => {});
      await p.waitForTimeout(700);
      if (cnt === last && k > 6 && k % 20 === 0) {
        console.warn('  … 列表停在 ' + cnt + ' 张（目标 ' + (idx + 1) + '），已滚动 ' + k + ' 次');
      }
      last = cnt;
    }
    const card = p.locator('.showcase-card').nth(idx);
    if (!(await card.count())) { skipped++; emit({ idx, name: '(not loaded, cards=' + cnt + ')', flag: 'SKIP' }); await ctx.close(); continue; }
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await p.waitForTimeout(300);
    const name = (await card.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null))
      || (await card.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const meta = byName.get(name) || {};
    const route = meta.has_lod ? 'lod' : (meta.has_streaming ? 'stream' : 'sog');
    await card.dispatchEvent('click');
    let f = null;
    for (let i = 0; i < 160 && !f; i++) {
      await p.waitForTimeout(250);
      f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null;
      if (!f && i > 20 && await p.locator('.sg-modal-viewer').count()) break;   // 非 iframe 引擎（glb/gltf/stl…）走 canvas
    }
    if (!f && !(await p.locator('.sg-modal-viewer').count())) {
      emit({ idx, name, route, flag: 'NOMODAL', errs: errs.length });
      await ctx.close();
      continue;
    }
    const t0 = Date.now();
    let phase = 'off';
    if (f && route !== 'sog') {
      const _waitN = ((meta.file_size || 0) > 300e6) ? 600 : 240;
      for (let i = 0; i < _waitN; i++) {
        await p.waitForTimeout(100);
        const ph = (await f.evaluate(() => (window.__wbPhase || {}).phase || 'off').catch(() => 'off'));
        if (ph && ph !== 'off') { phase = ph; break; }
      }
    }
    const phaseMs = phase === 'off' ? -1 : Date.now() - t0;
    // ★ 终态采样：先等 L4（超时也行），再等「覆盖率稳定」（连续 2 次变化 <1%）才量
    if (f) {
      for (let i = 0; i < 400; i++) {
        const ph2 = await f.evaluate(() => (window.__wbPhase || {}).phase || 'off').catch(() => 'off');
        if (ph2 === 'L4') break;
        if (ph2 === 'off' && i > 40) break;          // 6s 后仍 off ⇒ 无时间轴（SOG），属最终态
        await p.waitForTimeout(150);
      }
    }
    {
      let prevC = -1, stable = 0;
      for (let i = 0; i < 24; i++) {
        await p.waitForTimeout(2000);
        const cb = await p.screenshot({ clip: await p.locator('.sg-modal-viewer').last().boundingBox().catch(() => null) }).catch(() => null);
        if (!cb) break;
        const cs = await stats(cb);
        if (Math.abs(cs.cover - prevC) < 0.01) { stable++; } else { stable = 0; }
        prevC = cs.cover;
        if (stable >= 2) break;
      }
    }
    let clip = (await p.locator('.sg-modal-viewer').last().boundingBox().catch(() => null))
      || (await p.locator('iframe').last().boundingBox().catch(() => null));
    if (!clip) {   // ★ 布局竞态（弹框尚未定尺）⇒ 等 1.5s 重试一次
      await p.waitForTimeout(1500);
      clip = (await p.locator('.sg-modal-viewer').last().boundingBox().catch(() => null))
        || (await p.locator('iframe').last().boundingBox().catch(() => null));
    }
    if (!clip) { emit({ idx, name, route, flag: 'NOCLIP' }); await ctx.close(); continue; }
    const buf = await p.screenshot({ clip });
    if (f) { phase = await f.evaluate(() => (window.__wbPhase || {}).phase || 'off').catch(() => phase); }   // 采样时相位
    const all = await stats(buf);
    const c = await box(buf, [0.36, 0.30, 0.28, 0.34]);
    const flags = [];
    if (errs.length) flags.push('ERR');
    // ★ 判据以「内容包围盒 + 中心区」为准（黑底上的单体展品全图亮度必然偏低）
    if (all.bbox < 0.02) flags.push('BLACK');
    if (all.bbox > 0 && all.bbox < 0.06) flags.push('TINY');
    if (c.luma < 20 && c.sat < 0.05) flags.push('DARK');
    if (all.cover >= 0.5 && all.sat < 0.02 && (meta.format || '') !== 'stl') flags.push('GREY');   // 仅「满屏且无彩」可疑；黑底单体不算
    // LOD(WebGPU) 本来就没有 m15 相位；只有"无相位且内容没出来"才是缺陷
    if (route === 'stream' && phase === 'off' && all.cover < 0.5) flags.push('NOPHASE');
    let engine = 'iframe';
    if (!f) {
      try {
        const ce = await p.evaluate(() => { const c = document.querySelector('.sg-modal-viewer canvas'); return c ? { eng: c.dataset ? c.dataset.engine || '' : '' } : null; });
        engine = logs.some((l) => /Threepipe/.test(l)) ? 'threepipe' : (ce ? 'spark/canvas' : 'none');
      } catch { engine = 'unknown'; }
    }
    const recObj = {
      idx, name, route, engine, fmt: meta.format || '?', mb: meta.file_size ? +(meta.file_size / 1e6).toFixed(1) : null,
      poster: !!meta.thumbnail_url, camera: !!meta.camera_params,
      phase, phaseMs, iframe: !!f, cover: all.cover, luma: all.luma, sat: all.sat, bbox: all.bbox,
      centre: c, errs: errs.slice(0, 2), logs: logs.slice(-2), flag: flags.join(',') || 'OK',
    };
    emit(recObj);
    await p.screenshot({ clip, path: `scripts/_audit-${idx}-${flags[0] || 'OK'}.png` });   // 每个都存快照，便于复核
    console.log(`${flags.length ? '⚠️' : '✅'} #${idx} ${name} [${route}/${recObj.fmt}] cover=${(recObj.cover * 100).toFixed(1)}% luma=${recObj.luma} sat=${recObj.sat} phase=${phase}${flags.length ? ' → ' + recObj.flag : ''}`);
  } catch (e) {
    emit({ idx, flag: 'THROW', err: String(e).slice(0, 160) });
    console.log(`❌ #${idx} THROW ${String(e).slice(0, 120)}`);
    if (/closed|Target page|crash/i.test(String(e))) {
      try { await b.close(); } catch { /* ignore */ }
      b = await launch();            // ★ 崩溃自动重启（后续模型不再连坐）
      console.log('   ↻ 浏览器已重启');
    }
  } finally {
    await ctx.close().catch(() => {});
  }
}

await b.close();
fs.writeFileSync(OUT.replace(/\.jsonl$/, '') + '-summary.json', JSON.stringify({ when: new Date().toISOString(), rows }, null, 1));
const bad = rows.filter((r) => r.flag && r.flag !== 'OK');
console.log(`\n审计完成：${rows.length - bad.length}/${rows.length} 正常，${bad.length} 异常${skipped ? `，${skipped} 跳过` : ''} → ${OUT}`);
process.exit(0);
