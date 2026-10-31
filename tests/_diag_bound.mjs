/**
 * _diag_bound.mjs —— sceneBound 飞点撑爆取证（只读）
 *
 * ★ 背景（2026-10-19 用户截图「青岛菩提寺雪景 渲染镜头不是保存海报时镜头」）：
 *   probe.mjs C6 实测该模型 __wbSceneBound.halfLen = 33537m（33.5 公里！）——
 *   m10 的 tightSceneBoundFromCenters（p0.1%/p99.9% 分位紧凑化 + <70% 采纳守卫）
 *   对该模型没有生效 ⇒ 无 camera= 的路径（auto-fit / 网格预览 / 被 saneSavedCam
 *   拦截后的兜底）会按 33km 盒取景 ⇒ 模型缩成中央一小撮（用户截图 #3）。
 * ★ 本脚本取证（不改任何状态）：
 *   1. __wbSceneBound 的 center/halfExtents（引擎最终采用的盒）；
 *   2. gsplatComponent.customAabb（meta means 解码原始盒）；
 *   3. CPU centers（resource._centers）在多组分位下的紧凑盒 halfLen
 *      （q=0.1%/99.9% / 0.5%/99.5% / 1%/99% / 2%/98% / 5%/95%）
 *      ⇒ 判定「分位该取多紧 / 飞点占比多少」，为 m10 参数修订提供数据。
 *
 * 用法：node tests/_diag_bound.mjs "模型名"
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '青岛菩提寺雪景';
const DIR = 'D:/HBuilderProjects/web3D/tests/out/bound';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({
  headless: true,
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
});
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
const fitLogs = [];
page.on('console', m => {
  const t = m.text();
  if (t.includes('[wb:fit]') || t.includes('wb:fit')) fitLogs.push(t.slice(0, 220));
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);

let clicked = false;
for (let i = 0; i < 25 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => {});
    clicked = true; break;
  }
  // ★ 2026-10-20 修：showcase 滚动容器是 `.app-main`（非 body）——只滚 body 会让深页模型找不到
  await page.evaluate(() => {
    const el = document.querySelector('.app-main');
    if (el) el.scrollTop = el.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  }).catch(() => {});
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }
console.log('✅ 已点击卡片，等引擎就绪…');

// 等 __wbSceneBound 就绪（m10 在模型 load 后设置）
let bound = null;
for (let i = 0; i < 120 && !bound; i++) {
  await page.waitForTimeout(1000);
  bound = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
    let fr = null, area = -1;
    for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
    const w = fr && fr.contentWindow; if (!w) return null;
    try {
      const sb = w.__wbSceneBound;
      if (!sb) return null;
      const c = sb.center, h = sb.halfExtents;
      return { halfLen: Math.hypot(h.x, h.y, h.z), center: [c.x, c.y, c.z].map(v => +v.toFixed(2)) };
    } catch { return null; }
  }).catch(() => null);
}
if (!bound) { console.log('❌ __wbSceneBound 60s 未就绪'); await b.close(); process.exit(2); }
console.log('sceneBound:', JSON.stringify(bound));

// 取证：customAabb + centers 分位盒
const data = await page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow; if (!w) return { err: 'no win' };
  try {
    // ★ m25-fit 的既有路径：全局 getApplication() + res.centers（引擎侧 centers 是真实坐标）
    const gaf = w.getApplication || (w.window && w.window.getApplication);
    if (typeof gaf !== 'function') return { err: 'no getApplication' };
    const app = gaf();
    if (!app || !app.root) return { err: 'no app(root)' };
    const comps = app.root.findComponents('gsplat') || [];
    const comp = comps[0];
    if (!comp) return { err: 'no gsplat component' };
    const c = comp.gsplat || comp;
    const res = c.resource || c.gsplatData || null;
    const ca = comp.customAabb;
    const out = {
      entityName: comp.entity && comp.entity.name,
      customAabbHalf: ca ? +(Math.hypot(ca.halfExtents.x, ca.halfExtents.y, ca.halfExtents.z)).toFixed(2) : null,
      // ★ 2026-10-20 扩展：同时看彩色二期要用的 colors/sh0 是否存在（避免"以为有、实际没有"）
      resKeys: res ? Object.keys(res).filter(k => /center|aabb|bound|color|sh[0-9]|dc/i.test(k)) : null,
      resAllKeys: res ? Object.keys(res).slice(0, 24) : null,
      // ★ 彩色二期：gsplatData 是 PlayCanvas 的 CPU 侧数据容器，看它到底有没有颜色属性
      gsplatKeys: res && res.gsplatData ? Object.keys(res.gsplatData).slice(0, 24) : null,
      gsplatProps: res && res.gsplatData && res.gsplatData.properties
        ? Object.keys(res.gsplatData.properties).slice(0, 30) : null,
      // ★ sh0 的形状（彩色二期实现前必须知道：TypedArray 类型 / 每点几字节 / 是否量化）
      sh0Shape: (function () {
        try {
          const s = res && res.gsplatData && res.gsplatData.sh0;
          if (!s) return null;
          const t = Object.prototype.toString.call(s);
          const len = (s && s.length) || (s && s.data && s.data.length) || null;
          const n = res.gsplatData.numSplats || 0;
          return { type: t, len, perSplat: (len && n) ? +(len / n).toFixed(2) : null };
        } catch (e) { return 'ERR:' + String(e).slice(0, 40); }
      })(),
      cbType: (function () {
        try {
          const c = res && res.gsplatData && res.gsplatData.codebookTexture;
          return c ? Object.prototype.toString.call(c) : null;
        } catch (e) { return null; }
      })(),
      // ★★ sh0 / codebook 的**内部形状**（彩色二期实现前最后一道取证）
      sh0Deep: (function () {
        try {
          const s = res && res.gsplatData && res.gsplatData.sh0;
          if (!s) return null;
          const info = {};
          for (const k of Object.keys(s).slice(0, 16)) {
            const v = s[k]; const t = Object.prototype.toString.call(v).slice(8, -1);
            info[k] = (typeof v === 'number') ? v
              : (v && v.length != null) ? t + '[' + v.length + ']'
                : (v && v.width != null) ? t + '(' + v.width + 'x' + v.height + ')'
                  : t;
          }
          return info;
        } catch (e) { return 'ERR:' + String(e).slice(0, 40); }
      })(),
      cbDeep: (function () {
        try {
          const c = res && res.gsplatData && res.gsplatData.codebookTexture;
          if (!c) return null;
          const info = {};
          for (const k of Object.keys(c).slice(0, 16)) {
            const v = c[k]; const t = Object.prototype.toString.call(v).slice(8, -1);
            info[k] = (typeof v === 'number') ? v
              : (v && v.length != null) ? t + '[' + v.length + ']'
                : (v && v.width != null) ? t + '(' + v.width + 'x' + v.height + ')'
                  : t;
          }
          return info;
        } catch (e) { return 'ERR:' + String(e).slice(0, 40); }
      })()
    };
    const centers = res && (res.centers || res._centers);
    if (!centers || !centers.length) { out.centers = null; return out; }
    const n = centers.length / 3;
    out.n = n;
    const axis = (q) => {
      // 三轴分别取分位（与 m10 tightSceneBoundFromCenters 同法），返回 halfLen
      const hs = [];
      for (let a = 0; a < 3; a++) {
        const arr = new Float32Array(n);
        for (let i = 0; i < n; i++) arr[i] = centers[i * 3 + a];
        arr.sort();
        const lo = arr[Math.min(n - 1, Math.max(0, Math.floor(n * q)))];
        const hi = arr[Math.min(n - 1, Math.max(0, Math.floor(n * (1 - q))))];
        hs.push((hi - lo) / 2);
      }
      return +Math.hypot(hs[0], hs[1], hs[2]).toFixed(2);
    };
    out.boxes = {
      'q0.001': axis(0.001), 'q0.005': axis(0.005), 'q0.01': axis(0.01),
      'q0.02': axis(0.02), 'q0.05': axis(0.05)
    };
    return out;
  } catch (e) { return { err: String(e && e.message || e) }; }
});
console.log('取证:', JSON.stringify(data, null, 1));
console.log('\n[wb:fit] 引擎日志:');
fitLogs.slice(0, 12).forEach(l => console.log('  ' + l));
await page.screenshot({ path: DIR + '/' + NAME.slice(0, 8) + '-bound.png' }).catch(() => {});
await b.close();
console.log('DONE');
